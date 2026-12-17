package lab.home.mealplan

import android.content.Context
import android.content.Intent
import androidx.core.content.FileProvider
import okhttp3.Request
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.security.MessageDigest

data class AppUpdateInfo(
    val versionCode: Int,
    val versionName: String,
    val sha256: String,
    val sizeBytes: Long,
    val notes: String,
    val downloadUrl: String,
)

data class UpdateCheckResult(
    val ok: Boolean,
    val update: AppUpdateInfo? = null,
    val remoteVersionName: String? = null,
    val remoteVersionCode: Int? = null,
    val message: String,
)

data class UpdateDownloadResult(
    val ok: Boolean,
    val file: File? = null,
    val message: String,
)

/**
 * Self-updater that talks directly to the user's self-hosted Meal Plan server
 * (`/api/mobile/latest` and `/api/mobile/download`), honoring the app's homelab TLS setting
 * and verifying SHA-256 integrity before handing off to Android's native package installer.
 */
object AppUpdater {

    fun purgeOldUpdates(cacheDir: File) {
        try {
            val dir = File(cacheDir, "updates")
            if (dir.exists()) {
                dir.listFiles()?.forEach { f ->
                    try {
                        f.delete()
                    } catch (_: Exception) {
                    }
                }
            }
        } catch (_: Exception) {
        }
    }

    fun checkForUpdate(
        proxy: LocalLoopbackProxy,
        rawServerUrl: String,
        allowHomelabTls: Boolean,
        currentVersionCode: Int = BuildConfig.VERSION_CODE,
    ): UpdateCheckResult {
        val base = LocalLoopbackProxy.normalizeBaseUrl(rawServerUrl)
        if (base.isEmpty()) {
            return UpdateCheckResult(ok = false, message = "No server configured")
        }

        val url = "$base/api/mobile/latest"
        return try {
            val client = proxy.httpClientFor(base, allowHomelabTls, followRedirects = true, readSec = 15)
            val req = Request.Builder()
                .url(url)
                .get()
                .header("Accept", "application/json")
                .header("Cache-Control", "no-cache")
                .build()

            client.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) {
                    return UpdateCheckResult(
                        ok = false,
                        message = "Server returned HTTP ${resp.code} checking for updates.",
                    )
                }
                val body = resp.body?.string().orEmpty()
                val json = JSONObject(body)
                if (!json.optBoolean("available", false)) {
                    return UpdateCheckResult(
                        ok = true,
                        update = null,
                        message = "No Android update package published on server yet.",
                    )
                }

                val remoteCode = json.optInt("versionCode", 0)
                val remoteName = json.optString("versionName", "").trim().ifEmpty { "build $remoteCode" }
                val sha256 = json.optString("sha256", "").trim().lowercase()
                val sizeBytes = json.optLong("sizeBytes", 0L)
                val notes = json.optString("notes", "").trim()
                val downloadPath = json.optString("downloadUrl", "/api/mobile/download").trim()
                    .ifEmpty { "/api/mobile/download" }

                if (remoteCode > currentVersionCode) {
                    UpdateCheckResult(
                        ok = true,
                        update = AppUpdateInfo(
                            versionCode = remoteCode,
                            versionName = remoteName,
                            sha256 = sha256,
                            sizeBytes = sizeBytes,
                            notes = notes,
                            downloadUrl = downloadPath,
                        ),
                        remoteVersionName = remoteName,
                        remoteVersionCode = remoteCode,
                        message = "Version v$remoteName (build $remoteCode) is available.",
                    )
                } else {
                    UpdateCheckResult(
                        ok = true,
                        update = null,
                        remoteVersionName = remoteName,
                        remoteVersionCode = remoteCode,
                        message = "You're up to date (v${BuildConfig.VERSION_NAME}, build $currentVersionCode).",
                    )
                }
            }
        } catch (e: Exception) {
            UpdateCheckResult(
                ok = false,
                message = "Update check failed: ${e.message ?: e.javaClass.simpleName}",
            )
        }
    }

    fun downloadAndVerifyApk(
        proxy: LocalLoopbackProxy,
        rawServerUrl: String,
        allowHomelabTls: Boolean,
        update: AppUpdateInfo,
        cacheDir: File,
        onProgress: (percent: Int, downloadedBytes: Long, totalBytes: Long) -> Unit,
    ): UpdateDownloadResult {
        val base = LocalLoopbackProxy.normalizeBaseUrl(rawServerUrl)
        if (base.isEmpty()) {
            return UpdateDownloadResult(ok = false, message = "No server configured")
        }

        val fullUrl = when {
            update.downloadUrl.startsWith("http://", ignoreCase = true) ||
                update.downloadUrl.startsWith("https://", ignoreCase = true) -> update.downloadUrl
            update.downloadUrl.startsWith("/") -> "$base${update.downloadUrl}"
            else -> "$base/${update.downloadUrl}"
        }

        val updatesDir = File(cacheDir, "updates").apply { mkdirs() }
        val safeName = "meal-plan-v${update.versionName.replace(Regex("[^A-Za-z0-9._-]"), "_")}-b${update.versionCode}.apk"
        val partFile = File(updatesDir, "$safeName.part")
        val finalFile = File(updatesDir, safeName)

        try {
            if (partFile.exists()) partFile.delete()
            if (finalFile.exists()) finalFile.delete()

            val client = proxy.httpClientFor(fullUrl, allowHomelabTls, followRedirects = true, readSec = 120)
            val req = Request.Builder()
                .url(fullUrl)
                .get()
                .header("Accept", "application/vnd.android.package-archive, application/octet-stream, */*")
                .build()

            client.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) {
                    return UpdateDownloadResult(ok = false, message = "Download failed (HTTP ${resp.code}).")
                }
                val body = resp.body
                    ?: return UpdateDownloadResult(ok = false, message = "Empty APK response from server.")

                val expectedTotal = body.contentLength().takeIf { it > 0 } ?: update.sizeBytes
                val digest = MessageDigest.getInstance("SHA-256")
                var downloaded = 0L
                var lastReportedPct = -1

                body.byteStream().use { input ->
                    FileOutputStream(partFile).use { output ->
                        val buffer = ByteArray(16 * 1024)
                        while (true) {
                            val read = input.read(buffer)
                            if (read == -1) break
                            output.write(buffer, 0, read)
                            digest.update(buffer, 0, read)
                            downloaded += read
                            val pct = if (expectedTotal > 0) {
                                ((downloaded * 100L) / expectedTotal).toInt().coerceIn(0, 100)
                            } else {
                                -1
                            }
                            if (pct != lastReportedPct || downloaded == expectedTotal) {
                                lastReportedPct = pct
                                onProgress(pct, downloaded, expectedTotal)
                            }
                        }
                        output.flush()
                    }
                }

                if (downloaded < 50_000L) {
                    partFile.delete()
                    return UpdateDownloadResult(ok = false, message = "Downloaded APK was unexpectedly small ($downloaded bytes).")
                }

                val expectedSha = update.sha256.trim().lowercase()
                if (!Regex("^[0-9a-f]{64}$").matches(expectedSha)) {
                    partFile.delete()
                    return UpdateDownloadResult(
                        ok = false,
                        message = "Release manifest is missing a valid SHA-256 checksum.",
                    )
                }

                val actualSha = digest.digest().joinToString("") { "%02x".format(it) }
                if (!actualSha.equals(expectedSha, ignoreCase = true)) {
                    partFile.delete()
                    return UpdateDownloadResult(
                        ok = false,
                        message = "APK integrity check failed (SHA-256 mismatch). Try again.",
                    )
                }

                if (!partFile.renameTo(finalFile)) {
                    partFile.copyTo(finalFile, overwrite = true)
                    partFile.delete()
                }
                return UpdateDownloadResult(ok = true, file = finalFile, message = "Ready to install v${update.versionName}.")
            }
        } catch (e: Exception) {
            try {
                partFile.delete()
            } catch (_: Exception) {
            }
            return UpdateDownloadResult(
                ok = false,
                message = "Download error: ${e.message ?: e.javaClass.simpleName}",
            )
        }
    }

    fun buildInstallIntent(context: Context, apkFile: File): Intent {
        val contentUri = FileProvider.getUriForFile(
            context,
            "${BuildConfig.APPLICATION_ID}.fileprovider",
            apkFile,
        )
        return Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(contentUri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
    }
}

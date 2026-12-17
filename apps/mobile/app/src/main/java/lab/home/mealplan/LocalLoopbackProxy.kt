package lab.home.mealplan

import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.ConnectException
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketTimeoutException
import java.net.URI
import java.net.UnknownHostException
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.X509Certificate
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLHandshakeException
import javax.net.ssl.TrustManager
import javax.net.ssl.X509TrustManager

data class ServerProbeResult(
    val ok: Boolean,
    val normalizedUrl: String,
    val statusCode: Int? = null,
    val message: String,
)

/**
 * Local-only loopback HTTP/1.1 reverse proxy bound strictly to 127.0.0.1.
 *
 * Proxying through 127.0.0.1 gives Android System WebView a W3C Secure Context
 * (`window.isSecureContext === true`) even when the homelab server runs over LAN HTTP
 * or uses a local homelab CA, enabling Voice Mode mic, camera, GPS, cookies, and live SSE.
 */
class LocalLoopbackProxy(
    initialTargetUrl: String = "",
    initialTrustHomelabTls: Boolean = false,
    private val preferredPort: Int = 18473,
) {
    @Volatile
    var targetBaseUrl: String = normalizeBaseUrl(initialTargetUrl)
        set(value) {
            field = normalizeBaseUrl(value)
        }

    @Volatile
    var trustHomelabTls: Boolean = initialTrustHomelabTls

    private val sessionToken: String = ByteArray(24).let { bytes ->
        SecureRandom().nextBytes(bytes)
        bytes.joinToString("") { "%02x".format(it) }
    }

    var boundPort: Int = preferredPort
        private set

    private val running = AtomicBoolean(false)
    private var serverSocket: ServerSocket? = null
    private var acceptThread: Thread? = null
    private val workers: ExecutorService = Executors.newCachedThreadPool()

    private val standardClient: OkHttpClient = buildClient(trustLocalSelfSigned = false, readSec = 190, connectSec = 10)
    private val homelabTlsClient: OkHttpClient = buildClient(trustLocalSelfSigned = true, readSec = 190, connectSec = 10)

    fun localOrigin(): String = "http://127.0.0.1:$boundPort"

    fun bootUrl(nextPath: String = "/m"): String {
        val safeNext = if (nextPath.startsWith("/")) nextPath else "/$nextPath"
        val encNext = java.net.URLEncoder.encode(safeNext, "UTF-8")
        return "${localOrigin()}/_nomkin_boot?token=$sessionToken&next=$encNext"
    }

    fun start(): Int {
        if (running.getAndSet(true)) return boundPort

        val loopback = InetAddress.getByName("127.0.0.1")
        var socket: ServerSocket? = null
        for (port in preferredPort..(preferredPort + 10)) {
            try {
                socket = ServerSocket(port, 64, loopback)
                boundPort = port
                break
            } catch (_: Exception) {
                // try next port
            }
        }
        if (socket == null) {
            socket = ServerSocket(0, 64, loopback)
            boundPort = socket.localPort
        }
        serverSocket = socket

        acceptThread = Thread({
            while (running.get()) {
                val incoming = try {
                    socket.accept()
                } catch (_: Exception) {
                    break
                }
                workers.execute { handleConnection(incoming) }
            }
        }, "mealplan-loopback-accept").apply {
            isDaemon = true
            start()
        }
        return boundPort
    }

    fun stop() {
        if (!running.getAndSet(false)) return
        try {
            serverSocket?.close()
        } catch (_: Exception) {
        }
        serverSocket = null
        workers.shutdownNow()
    }

    fun httpClientFor(
        rawUrl: String,
        allowHomelabTls: Boolean,
        followRedirects: Boolean = true,
        readSec: Long = 30,
    ): OkHttpClient {
        val host = try {
            URI(rawUrl).host.orEmpty()
        } catch (_: Exception) {
            ""
        }
        val trustSelfSigned = allowHomelabTls &&
            rawUrl.startsWith("https://", ignoreCase = true) &&
            isPrivateOrHomelabHost(host)
        val baseClient = if (trustSelfSigned) homelabTlsClient else standardClient
        return baseClient.newBuilder()
            .followRedirects(followRedirects)
            .followSslRedirects(followRedirects)
            .readTimeout(readSec, TimeUnit.SECONDS)
            .build()
    }

    fun probeServer(rawUrl: String, allowHomelabTls: Boolean): ServerProbeResult {
        val normalized = normalizeBaseUrl(rawUrl)
        if (normalized.isEmpty()) {
            return ServerProbeResult(false, "", null, "Please enter your Nomkin server URL (e.g. https://nomkin.example.com or http://192.168.1.50:3000).")
        }
        val uri = try {
            URI(normalized)
        } catch (_: Exception) {
            return ServerProbeResult(false, normalized, null, "Invalid URL format. Example: https://nomkin.example.com or http://192.168.1.50:3000")
        }
        val host = uri.host
        if (host.isNullOrBlank()) {
            return ServerProbeResult(false, normalized, null, "Could not parse host from \"$rawUrl\". Example: https://nomkin.example.com")
        }

        val probeClient = buildClient(
            trustLocalSelfSigned = allowHomelabTls && isPrivateOrHomelabHost(host),
            readSec = 6,
            connectSec = 6,
        )

        return try {
            val req = Request.Builder()
                .url("$normalized/api/auth/me")
                .header("Accept", "application/json")
                .get()
                .build()
            probeClient.newCall(req).execute().use { resp ->
                val code = resp.code
                val body = resp.body?.string().orEmpty()
                when {
                    code in 200..299 && (body.contains("\"authenticated\"") || body.contains("\"user\"") || body.contains("\"ok\"")) ->
                        ServerProbeResult(true, normalized, code, "Connected to Nomkin ($normalized)")
                    code in 200..399 ->
                        ServerProbeResult(true, normalized, code, "Server responded (HTTP $code)")
                    code == 401 || code == 403 ->
                        ServerProbeResult(true, normalized, code, "Server reached (HTTP $code — sign in inside the app)")
                    else ->
                        ServerProbeResult(false, normalized, code, "Server returned HTTP $code at $normalized/api/auth/me")
                }
            }
        } catch (e: UnknownHostException) {
            ServerProbeResult(
                false,
                normalized,
                null,
                "DNS lookup failed for \"$host\". Check your Wi-Fi / DNS, or try the server IP directly (e.g. http://192.168.1.50:3000).",
            )
        } catch (e: ConnectException) {
            val portHint = if (uri.port > 0) ":${uri.port}" else ""
            ServerProbeResult(
                false,
                normalized,
                null,
                "Connection refused at $host$portHint. Make sure Nomkin is running and reachable from this network.",
            )
        } catch (e: SocketTimeoutException) {
            ServerProbeResult(
                false,
                normalized,
                null,
                "Timed out connecting to $host. Check that your phone is on home Wi-Fi or Tailscale and the IP/port is right.",
            )
        } catch (e: SSLHandshakeException) {
            ServerProbeResult(
                false,
                normalized,
                null,
                "HTTPS certificate error for $host. Enable \"Trust local/homelab HTTPS\" below (or try http://).",
            )
        } catch (e: Exception) {
            ServerProbeResult(
                false,
                normalized,
                null,
                "Could not reach $normalized: ${e.message ?: e.javaClass.simpleName}",
            )
        }
    }

    private fun selectClient(upstreamHost: String?): OkHttpClient {
        return if (trustHomelabTls && !upstreamHost.isNullOrBlank() && isPrivateOrHomelabHost(upstreamHost)) {
            homelabTlsClient
        } else {
            standardClient
        }
    }

    private fun handleConnection(socket: Socket) {
        socket.use { s ->
            try {
                s.soTimeout = 190_000
                val input = BufferedInputStream(s.getInputStream(), 16 * 1024)
                val output = BufferedOutputStream(s.getOutputStream(), 16 * 1024)

                val requestLine = readAsciiLine(input) ?: return
                val parts = requestLine.split(' ')
                if (parts.size < 2) return
                val method = parts[0].uppercase()
                val rawTarget = parts[1]

                val headers = mutableListOf<Pair<String, String>>()
                var contentLength = -1L
                var isChunked = false
                var contentType: String? = null

                while (true) {
                    val line = readAsciiLine(input) ?: break
                    if (line.isEmpty()) break
                    val idx = line.indexOf(':')
                    if (idx <= 0) continue
                    val name = line.substring(0, idx).trim()
                    val value = line.substring(idx + 1).trim()
                    headers.add(name to value)
                    when {
                        name.equals("Content-Length", ignoreCase = true) -> {
                            contentLength = value.toLongOrNull() ?: -1L
                        }
                        name.equals("Transfer-Encoding", ignoreCase = true) && value.contains("chunked", ignoreCase = true) -> {
                            isChunked = true
                        }
                        name.equals("Content-Type", ignoreCase = true) -> {
                            contentType = value
                        }
                    }
                }

                // Local loopback boot endpoint issues HttpOnly session cookie scoped to this process
                if (method == "GET" && rawTarget.startsWith("/_nomkin_boot")) {
                    val query = rawTarget.substringAfter('?', "")
                    val params = query.split('&').mapNotNull { kv ->
                        val eq = kv.indexOf('=')
                        if (eq <= 0) null
                        else java.net.URLDecoder.decode(kv.substring(0, eq), "UTF-8") to
                            java.net.URLDecoder.decode(kv.substring(eq + 1), "UTF-8")
                    }.toMap()
                    val tok = params["token"]
                    val nextRaw = params["next"] ?: "/m"
                    val safeNext = if (nextRaw.startsWith("/") && !nextRaw.startsWith("//")) nextRaw else "/m"
                    if (tok == null || !MessageDigest.isEqual(tok.toByteArray(Charsets.UTF_8), sessionToken.toByteArray(Charsets.UTF_8))) {
                        writeSimpleError(output, 403, "Forbidden: invalid loopback token")
                        return
                    }
                    val resp = "HTTP/1.1 302 Found\r\n" +
                        "Location: $safeNext\r\n" +
                        "Set-Cookie: __nomkin_proxy=$sessionToken; Path=/; HttpOnly; SameSite=Strict\r\n" +
                        "Content-Length: 0\r\n" +
                        "Connection: close\r\n\r\n"
                    output.write(resp.toByteArray(Charsets.US_ASCII))
                    output.flush()
                    return
                }

                val cookieHeader = headers.firstOrNull { it.first.equals("cookie", ignoreCase = true) }?.second.orEmpty()
                val cookieMatch = cookieHeader
                    .split(';')
                    .map { it.trim() }
                    .firstOrNull { it.startsWith("__nomkin_proxy=") }
                    ?.substringAfter("__nomkin_proxy=")
                if (cookieMatch == null || !MessageDigest.isEqual(cookieMatch.toByteArray(Charsets.UTF_8), sessionToken.toByteArray(Charsets.UTF_8))) {
                    writeSimpleError(output, 403, "Forbidden: missing local proxy session")
                    return
                }

                val bodyBytes: ByteArray? = when {
                    isChunked -> readChunkedBody(input)
                    contentLength > 0 -> readFixedBody(input, contentLength.toInt())
                    else -> null
                }

                val base = targetBaseUrl
                if (base.isEmpty()) {
                    writeSimpleError(output, 503, "No server URL configured.")
                    return
                }

                val upstreamUrl = buildUpstreamUrl(base, rawTarget)
                val upstreamUri = try {
                    URI(base)
                } catch (_: Exception) {
                    null
                }
                val upstreamOrigin = if (upstreamUri != null) {
                    val portPart = if (upstreamUri.port > 0) ":${upstreamUri.port}" else ""
                    "${upstreamUri.scheme}://${upstreamUri.host}$portPart"
                } else {
                    base
                }

                val reqBuilder = Request.Builder().url(upstreamUrl)
                for ((name, value) in headers) {
                    val lower = name.lowercase()
                    if (lower in SKIP_REQ_HEADERS) continue
                    val rewritten = when (lower) {
                        "origin" -> upstreamOrigin
                        "referer" -> value.replace(localOrigin(), upstreamOrigin)
                        else -> value
                    }
                    reqBuilder.addHeader(name, rewritten)
                }

                val okBody: RequestBody? = when {
                    method in METHODS_WITH_BODY -> {
                        val bytes = bodyBytes ?: ByteArray(0)
                        bytes.toRequestBody(contentType?.toMediaTypeOrNull())
                    }
                    else -> null
                }
                reqBuilder.method(method, okBody)

                val httpClient = selectClient(upstreamUri?.host)
                httpClient.newCall(reqBuilder.build()).execute().use { resp ->
                    val statusLine = "HTTP/1.1 ${resp.code} ${resp.message.ifEmpty { statusText(resp.code) }}\r\n"
                    output.write(statusLine.toByteArray(Charsets.US_ASCII))

                    val respHeaders = resp.headers
                    var hasContentLength = false
                    for (i in 0 until respHeaders.size) {
                        val hName = respHeaders.name(i)
                        val hVal = respHeaders.value(i)
                        val lower = hName.lowercase()
                        if (lower in SKIP_RESP_HEADERS) continue
                        val outVal = when (lower) {
                            "set-cookie" -> rewriteSetCookie(hVal)
                            "location" -> rewriteLocation(hVal, upstreamOrigin)
                            else -> hVal
                        }
                        if (lower == "content-length") hasContentLength = true
                        output.write("$hName: $outVal\r\n".toByteArray(Charsets.ISO_8859_1))
                    }
                    output.write("Connection: close\r\n".toByteArray(Charsets.US_ASCII))
                    output.write("\r\n".toByteArray(Charsets.US_ASCII))
                    output.flush()

                    if (method != "HEAD") {
                        val respBody = resp.body
                        if (respBody != null) {
                            val stream = respBody.byteStream()
                            val buf = ByteArray(16 * 1024)
                            while (true) {
                                val read = stream.read(buf)
                                if (read == -1) break
                                output.write(buf, 0, read)
                                if (!hasContentLength) output.flush()
                            }
                            output.flush()
                        }
                    }
                }
            } catch (e: Exception) {
                try {
                    val out = BufferedOutputStream(s.getOutputStream())
                    writeSimpleError(out, 502, "Proxy upstream error (${targetBaseUrl}): ${e.message ?: e.javaClass.simpleName}")
                } catch (_: Exception) {
                }
            }
        }
    }

    private fun writeSimpleError(out: BufferedOutputStream, code: Int, msg: String) {
        val payload = msg.toByteArray(Charsets.UTF_8)
        val resp = "HTTP/1.1 $code ${statusText(code)}\r\n" +
            "Content-Type: text/plain; charset=utf-8\r\n" +
            "Content-Length: ${payload.size}\r\n" +
            "Connection: close\r\n\r\n"
        out.write(resp.toByteArray(Charsets.US_ASCII))
        out.write(payload)
        out.flush()
    }

    private fun buildUpstreamUrl(base: String, rawTarget: String): String {
        return if (rawTarget.startsWith("http://") || rawTarget.startsWith("https://")) {
            rawTarget
        } else if (rawTarget.startsWith("/")) {
            "$base$rawTarget"
        } else {
            "$base/$rawTarget"
        }
    }

    private fun rewriteLocation(location: String, upstreamOrigin: String): String {
        return if (location.startsWith(upstreamOrigin, ignoreCase = true)) {
            localOrigin() + location.substring(upstreamOrigin.length)
        } else {
            location
        }
    }

    private fun rewriteSetCookie(cookie: String): String {
        val parts = cookie.split(';').map { it.trim() }.filter { it.isNotEmpty() }
        val kept = parts.filterNot { part ->
            part.equals("Secure", ignoreCase = true) || part.startsWith("Domain=", ignoreCase = true)
        }
        return kept.joinToString("; ")
    }

    private fun readAsciiLine(input: InputStream): String? {
        val baos = ByteArrayOutputStream(128)
        var sawAny = false
        while (true) {
            val b = input.read()
            if (b == -1) return if (sawAny) baos.toString("ISO-8859-1") else null
            sawAny = true
            if (b == '\n'.code) break
            if (b != '\r'.code) baos.write(b)
        }
        return baos.toString("ISO-8859-1")
    }

    private fun readFixedBody(input: InputStream, length: Int): ByteArray {
        val out = ByteArray(length)
        var offset = 0
        while (offset < length) {
            val r = input.read(out, offset, length - offset)
            if (r == -1) break
            offset += r
        }
        return if (offset == length) out else out.copyOf(offset)
    }

    private fun readChunkedBody(input: InputStream): ByteArray {
        val baos = ByteArrayOutputStream()
        while (true) {
            val sizeLine = readAsciiLine(input) ?: break
            val semi = sizeLine.indexOf(';')
            val hex = (if (semi >= 0) sizeLine.substring(0, semi) else sizeLine).trim()
            val chunkSize = hex.toIntOrNull(16) ?: break
            if (chunkSize == 0) {
                while (true) {
                    val trailer = readAsciiLine(input) ?: break
                    if (trailer.isEmpty()) break
                }
                break
            }
            val chunk = readFixedBody(input, chunkSize)
            baos.write(chunk)
            readAsciiLine(input)
        }
        return baos.toByteArray()
    }

    private fun statusText(code: Int): String = when (code) {
        200 -> "OK"
        201 -> "Created"
        204 -> "No Content"
        301 -> "Moved Permanently"
        302 -> "Found"
        303 -> "See Other"
        304 -> "Not Modified"
        307 -> "Temporary Redirect"
        400 -> "Bad Request"
        401 -> "Unauthorized"
        403 -> "Forbidden"
        404 -> "Not Found"
        500 -> "Internal Server Error"
        502 -> "Bad Gateway"
        503 -> "Service Unavailable"
        else -> "HTTP"
    }

    companion object {
        private val SKIP_REQ_HEADERS = setOf(
            "host",
            "connection",
            "keep-alive",
            "proxy-connection",
            "transfer-encoding",
            "content-length",
            "accept-encoding",
        )
        private val SKIP_RESP_HEADERS = setOf(
            "connection",
            "keep-alive",
            "proxy-connection",
            "transfer-encoding",
        )
        private val METHODS_WITH_BODY = setOf("POST", "PUT", "PATCH", "DELETE")

        fun normalizeBaseUrl(raw: String): String {
            var s = raw.trim()
            if (s.isEmpty()) return ""
            if (!s.startsWith("http://", ignoreCase = true) && !s.startsWith("https://", ignoreCase = true)) {
                // Default to https:// for hostnames without explicit port, http:// when a custom port or raw IP is typed
                val looksLikeIp = Regex("^\\d+\\.\\d+\\.\\d+\\.\\d+(:\\d+)?(/.*)?$").matches(s)
                val hasCustomPort = s.contains(':') && !s.endsWith(":443")
                s = if (looksLikeIp || hasCustomPort) "http://$s" else "https://$s"
            }
            // Strip any trailing /m or / path so base URL is always origin
            return try {
                val uri = URI(s)
                val scheme = uri.scheme?.lowercase() ?: "http"
                val host = uri.host ?: return s.trimEnd('/')
                val port = if (uri.port > 0) ":${uri.port}" else ""
                "$scheme://$host$port"
            } catch (_: Exception) {
                s.trimEnd('/')
            }
        }

        /**
         * Returns true ONLY for private LAN / Tailscale IPs and local homelab domains (.home.lab, .local, .lan, .arpa).
         * Public internet domains always use strict Android system CA verification.
         */
        fun isPrivateOrHomelabHost(host: String): Boolean {
            val h = host.lowercase().trim()
            if (h == "localhost" || h == "127.0.0.1") return true
            if (h.endsWith(".home.lab") || h.endsWith(".home.arpa") || h.endsWith(".local") || h.endsWith(".lan") || h.endsWith(".internal")) {
                return true
            }
            val octets = h.split('.')
            if (octets.size == 4) {
                val a = octets[0].toIntOrNull() ?: return false
                val b = octets[1].toIntOrNull() ?: return false
                if (a == 10) return true
                if (a == 192 && b == 168) return true
                if (a == 172 && b in 16..31) return true
                if (a == 100 && b in 64..127) return true // Tailscale CGNAT
            }
            return false
        }

        private fun buildClient(trustLocalSelfSigned: Boolean, readSec: Long, connectSec: Long): OkHttpClient {
            val builder = OkHttpClient.Builder()
                .connectTimeout(connectSec, TimeUnit.SECONDS)
                .readTimeout(readSec, TimeUnit.SECONDS)
                .writeTimeout(60, TimeUnit.SECONDS)
                .followRedirects(false)
                .followSslRedirects(false)
                .retryOnConnectionFailure(true)

            if (trustLocalSelfSigned) {
                val trustAll = object : X509TrustManager {
                    override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {}
                    override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {}
                    override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
                }
                val sslContext = SSLContext.getInstance("TLS")
                sslContext.init(null, arrayOf<TrustManager>(trustAll), SecureRandom())
                builder.sslSocketFactory(sslContext.socketFactory, trustAll)
                builder.hostnameVerifier(HostnameVerifier { hostname, _ -> isPrivateOrHomelabHost(hostname) })
            }
            return builder.build()
        }
    }
}

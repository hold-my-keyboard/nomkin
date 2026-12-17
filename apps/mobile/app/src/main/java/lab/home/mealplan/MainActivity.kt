package lab.home.mealplan

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.provider.Settings
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.webkit.CookieManager
import android.webkit.GeolocationPermissions
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.Executors

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var setupOverlay: ScrollView
    private lateinit var loadingOverlay: LinearLayout
    private lateinit var errorOverlay: LinearLayout

    // Setup screen widgets
    private lateinit var setupInput: EditText
    private lateinit var setupTrustTlsCheck: CheckBox
    private lateinit var setupStatusText: TextView
    private lateinit var setupConnectBtn: Button
    private lateinit var setupConnectAnywayBtn: Button
    private lateinit var setupCancelBtn: Button
    private lateinit var setupSpinner: ProgressBar
    private lateinit var setupRecentContainer: LinearLayout

    // Loading & error widgets
    private lateinit var loadingDetailText: TextView
    private lateinit var errorDetailView: TextView

    // Native 1-tap OTA self-updater banner
    private lateinit var updateBanner: LinearLayout
    private lateinit var updateTitleText: TextView
    private lateinit var updateSubtitleText: TextView
    private lateinit var updateProgressBar: ProgressBar
    private lateinit var updateActionBtn: Button
    private lateinit var updateLaterBtn: Button

    private lateinit var proxy: LocalLoopbackProxy
    private val mainHandler = Handler(Looper.getMainLooper())
    private val ioExecutor = Executors.newSingleThreadExecutor()
    private val updateExecutor = Executors.newSingleThreadExecutor()
    private var connectTimeoutRunnable: Runnable? = null
    private var hasActiveSessionPage = false
    private var didAutoCheckUpdate = false
    private var dismissedUpdateCode: Int = -1
    private var availableUpdate: AppUpdateInfo? = null
    private var downloadingUpdate = false
    private var downloadedUpdateApk: File? = null
    private var downloadedUpdateKey: String? = null
    private var pendingInstallApk: File? = null

    private val unknownSourcesLauncher =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) {
            val apk = pendingInstallApk
            if (apk != null && apk.exists()) {
                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || packageManager.canRequestPackageInstalls()) {
                    pendingInstallApk = null
                    launchSystemInstaller(apk)
                } else {
                    Toast.makeText(
                        this,
                        "Enable 'Allow from this source' for Nomkin to install updates.",
                        Toast.LENGTH_LONG,
                    ).show()
                }
            }
        }

    private var pendingWebPermissionRequest: PermissionRequest? = null
    private var pendingGeoOrigin: String? = null
    private var pendingGeoCallback: GeolocationPermissions.Callback? = null

    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var pendingCameraPhotoUri: Uri? = null

    private val runtimePermissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { results ->
            pendingWebPermissionRequest?.let { req ->
                val grantedResources = mutableListOf<String>()
                for (res in req.resources) {
                    when (res) {
                        PermissionRequest.RESOURCE_AUDIO_CAPTURE -> {
                            if (results[Manifest.permission.RECORD_AUDIO] == true || hasPermission(Manifest.permission.RECORD_AUDIO)) {
                                grantedResources.add(res)
                            }
                        }
                        PermissionRequest.RESOURCE_VIDEO_CAPTURE -> {
                            if (results[Manifest.permission.CAMERA] == true || hasPermission(Manifest.permission.CAMERA)) {
                                grantedResources.add(res)
                            }
                        }
                        else -> grantedResources.add(res)
                    }
                }
                if (grantedResources.isNotEmpty()) {
                    req.grant(grantedResources.toTypedArray())
                } else {
                    req.deny()
                }
                pendingWebPermissionRequest = null
            }

            pendingGeoCallback?.let { cb ->
                val origin = pendingGeoOrigin
                val ok = results[Manifest.permission.ACCESS_FINE_LOCATION] == true ||
                    results[Manifest.permission.ACCESS_COARSE_LOCATION] == true ||
                    hasPermission(Manifest.permission.ACCESS_FINE_LOCATION) ||
                    hasPermission(Manifest.permission.ACCESS_COARSE_LOCATION)
                if (origin != null) cb.invoke(origin, ok, false)
                pendingGeoOrigin = null
                pendingGeoCallback = null
            }
        }

    private val fileChooserLauncher =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            val cb = filePathCallback
            filePathCallback = null
            if (cb == null) return@registerForActivityResult

            if (result.resultCode != Activity.RESULT_OK) {
                cb.onReceiveValue(null)
                pendingCameraPhotoUri = null
                return@registerForActivityResult
            }

            val data = result.data
            val uris: Array<Uri>? = when {
                data?.clipData != null -> {
                    val clip = data.clipData!!
                    Array(clip.itemCount) { i -> clip.getItemAt(i).uri }
                }
                data?.data != null -> arrayOf(data.data!!)
                pendingCameraPhotoUri != null -> arrayOf(pendingCameraPhotoUri!!)
                else -> null
            }
            pendingCameraPhotoUri = null
            cb.onReceiveValue(uris)
        }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val savedServer = getServerUrl()
        val trustTls = getTrustHomelabTls()
        proxy = LocalLoopbackProxy(savedServer, trustTls)
        proxy.start()

        val root = FrameLayout(this).apply {
            setBackgroundColor(Color.parseColor("#0E110E"))
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
        }

        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime())
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }

        webView = WebView(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
            )
            setBackgroundColor(Color.parseColor("#0E110E"))
            visibility = View.GONE
        }

        CookieManager.getInstance().apply {
            setAcceptCookie(true)
            setAcceptThirdPartyCookies(webView, true)
        }

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = true
            allowContentAccess = true
            mediaPlaybackRequiresUserGesture = false
            mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            cacheMode = WebSettings.LOAD_DEFAULT
            userAgentString = "$userAgentString MealPlanAndroid/${BuildConfig.VERSION_NAME}"
        }

        webView.addJavascriptInterface(AndroidBridge(), "MealPlanAndroid")

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val uri = request?.url ?: return false
                val host = uri.host ?: return false
                if (host == "127.0.0.1" || host == "localhost") return false
                return try {
                    startActivity(Intent(Intent.ACTION_VIEW, uri))
                    true
                } catch (_: Exception) {
                    false
                }
            }

            override fun onPageCommitVisible(view: WebView?, url: String?) {
                super.onPageCommitVisible(view, url)
                if (errorOverlay.visibility != View.VISIBLE && setupOverlay.visibility != View.VISIBLE) {
                    markWebReady()
                }
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                CookieManager.getInstance().flush()
                if (errorOverlay.visibility != View.VISIBLE && setupOverlay.visibility != View.VISIBLE) {
                    markWebReady()
                }
            }

            override fun onReceivedError(
                view: WebView?,
                request: WebResourceRequest?,
                error: WebResourceError?,
            ) {
                super.onReceivedError(view, request, error)
                if (request?.isForMainFrame == true) {
                    showErrorOverlay("Could not connect to ${proxy.targetBaseUrl}\n(${error?.description ?: "Network error"})")
                }
            }

            override fun onReceivedHttpError(
                view: WebView?,
                request: WebResourceRequest?,
                errorResponse: WebResourceResponse?,
            ) {
                super.onReceivedHttpError(view, request, errorResponse)
                if (request?.isForMainFrame == true && (errorResponse?.statusCode == 502 || errorResponse?.statusCode == 503)) {
                    showErrorOverlay(
                        "Server unreachable at ${proxy.targetBaseUrl}.\n" +
                            "Check that your phone is on home Wi-Fi (or Tailscale) and the Nomkin server is running.",
                    )
                }
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                runOnUiThread {
                    val needed = mutableListOf<String>()
                    for (res in request.resources) {
                        if (res == PermissionRequest.RESOURCE_AUDIO_CAPTURE && !hasPermission(Manifest.permission.RECORD_AUDIO)) {
                            needed.add(Manifest.permission.RECORD_AUDIO)
                        }
                        if (res == PermissionRequest.RESOURCE_VIDEO_CAPTURE && !hasPermission(Manifest.permission.CAMERA)) {
                            needed.add(Manifest.permission.CAMERA)
                        }
                    }
                    if (needed.isEmpty()) {
                        request.grant(request.resources)
                    } else {
                        pendingWebPermissionRequest = request
                        runtimePermissionLauncher.launch(needed.toTypedArray())
                    }
                }
            }

            override fun onGeolocationPermissionsShowPrompt(
                origin: String,
                callback: GeolocationPermissions.Callback,
            ) {
                runOnUiThread {
                    if (hasPermission(Manifest.permission.ACCESS_FINE_LOCATION) || hasPermission(Manifest.permission.ACCESS_COARSE_LOCATION)) {
                        callback.invoke(origin, true, false)
                    } else {
                        pendingGeoOrigin = origin
                        pendingGeoCallback = callback
                        runtimePermissionLauncher.launch(
                            arrayOf(
                                Manifest.permission.ACCESS_FINE_LOCATION,
                                Manifest.permission.ACCESS_COARSE_LOCATION,
                            ),
                        )
                    }
                }
            }

            override fun onShowFileChooser(
                webView: WebView?,
                callback: ValueCallback<Array<Uri>>,
                params: FileChooserParams,
            ): Boolean {
                filePathCallback?.onReceiveValue(null)
                filePathCallback = callback

                val acceptTypes = params.acceptTypes.joinToString(",")
                val wantsImage = acceptTypes.isBlank() || acceptTypes.contains("image")

                val contentIntent = Intent(Intent.ACTION_GET_CONTENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = if (wantsImage) "image/*" else "*/*"
                }

                val extraIntents = mutableListOf<Intent>()
                if (wantsImage && packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)) {
                    try {
                        val photoFile = createCaptureFile()
                        val photoUri = FileProvider.getUriForFile(
                            this@MainActivity,
                            "${BuildConfig.APPLICATION_ID}.fileprovider",
                            photoFile,
                        )
                        pendingCameraPhotoUri = photoUri
                        val camIntent = Intent(MediaStore.ACTION_IMAGE_CAPTURE).apply {
                            putExtra(MediaStore.EXTRA_OUTPUT, photoUri)
                            addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        }
                        extraIntents.add(camIntent)
                    } catch (_: Exception) {
                        pendingCameraPhotoUri = null
                    }
                }

                val chooser = Intent.createChooser(contentIntent, "Select or capture photo").apply {
                    if (extraIntents.isNotEmpty()) {
                        putExtra(Intent.EXTRA_INITIAL_INTENTS, extraIntents.toTypedArray())
                    }
                }

                return try {
                    fileChooserLauncher.launch(chooser)
                    true
                } catch (_: Exception) {
                    filePathCallback = null
                    false
                }
            }
        }

        setupOverlay = buildSetupOverlay()
        loadingOverlay = buildLoadingOverlay()
        errorOverlay = buildErrorOverlay()
        updateBanner = buildUpdateBanner()

        root.addView(webView)
        root.addView(updateBanner)
        root.addView(loadingOverlay)
        root.addView(errorOverlay)
        root.addView(setupOverlay)
        setContentView(root)

        // Clean up old downloaded update APKs from previous runs
        updateExecutor.execute { AppUpdater.purgeOldUpdates(cacheDir) }

        onBackPressedDispatcher.addCallback(
            this,
            object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    when {
                        setupOverlay.visibility == View.VISIBLE && hasActiveSessionPage -> {
                            setupOverlay.visibility = View.GONE
                            webView.visibility = View.VISIBLE
                        }
                        setupOverlay.visibility == View.VISIBLE || errorOverlay.visibility == View.VISIBLE -> finish()
                        webView.canGoBack() -> webView.goBack()
                        else -> finish()
                    }
                }
            },
        )

        if (savedServer.isBlank()) {
            showSetupOverlay(allowCancel = false)
        } else {
            connectAndLoad(savedServer, trustTls)
        }
    }

    override fun onDestroy() {
        cancelConnectTimeout()
        CookieManager.getInstance().flush()
        proxy.stop()
        ioExecutor.shutdownNow()
        updateExecutor.shutdownNow()
        super.onDestroy()
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    private fun roundedBg(fillHex: String, strokeHex: String? = null, radiusDp: Int = 14): GradientDrawable {
        return GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = dp(radiusDp).toFloat()
            setColor(Color.parseColor(fillHex))
            if (strokeHex != null) {
                setStroke(dp(1), Color.parseColor(strokeHex))
            }
        }
    }

    private fun cancelConnectTimeout() {
        connectTimeoutRunnable?.let { mainHandler.removeCallbacks(it) }
        connectTimeoutRunnable = null
    }

    private fun markWebReady() {
        cancelConnectTimeout()
        hasActiveSessionPage = true
        loadingOverlay.visibility = View.GONE
        errorOverlay.visibility = View.GONE
        setupOverlay.visibility = View.GONE
        webView.visibility = View.VISIBLE
        if (!didAutoCheckUpdate) {
            didAutoCheckUpdate = true
            checkForAppUpdate(silent = true)
        }
    }

    private fun connectAndLoad(serverUrl: String, trustTls: Boolean) {
        val normalized = LocalLoopbackProxy.normalizeBaseUrl(serverUrl)
        if (normalized.isEmpty()) {
            showSetupOverlay(allowCancel = false)
            return
        }
        proxy.targetBaseUrl = normalized
        proxy.trustHomelabTls = trustTls

        setupOverlay.visibility = View.GONE
        errorOverlay.visibility = View.GONE
        webView.visibility = View.GONE
        loadingDetailText.text = "Connecting to $normalized…"
        loadingOverlay.visibility = View.VISIBLE

        cancelConnectTimeout()
        val timeoutTask = Runnable {
            if (loadingOverlay.visibility == View.VISIBLE) {
                webView.stopLoading()
                showErrorOverlay(
                    "Timed out connecting to $normalized.\n" +
                        "Check your Wi-Fi / Tailscale connection or update the server address.",
                )
            }
        }
        connectTimeoutRunnable = timeoutTask
        mainHandler.postDelayed(timeoutTask, 12_000L)

        webView.loadUrl(proxy.bootUrl("/m"))
    }

    private fun showErrorOverlay(message: String) {
        runOnUiThread {
            cancelConnectTimeout()
            errorDetailView.text = message
            loadingOverlay.visibility = View.GONE
            setupOverlay.visibility = View.GONE
            webView.visibility = View.GONE
            errorOverlay.visibility = View.VISIBLE
        }
    }

    private fun showSetupOverlay(allowCancel: Boolean) {
        runOnUiThread {
            cancelConnectTimeout()
            val current = getServerUrl()
            setupInput.setText(current)
            setupInput.setSelection(setupInput.text.length)
            setupTrustTlsCheck.isChecked = getTrustHomelabTls()
            setupStatusText.text = ""
            setupStatusText.visibility = View.GONE
            setupConnectAnywayBtn.visibility = View.GONE
            setupSpinner.visibility = View.GONE
            setupConnectBtn.isEnabled = true
            setupCancelBtn.visibility = if (allowCancel && hasActiveSessionPage) View.VISIBLE else View.GONE
            refreshRecentServerChips()

            loadingOverlay.visibility = View.GONE
            errorOverlay.visibility = View.GONE
            webView.visibility = View.GONE
            setupOverlay.visibility = View.VISIBLE
        }
    }

    private fun runProbeAndConnect() {
        val raw = setupInput.text.toString().trim()
        val trustTls = setupTrustTlsCheck.isChecked
        val normalized = LocalLoopbackProxy.normalizeBaseUrl(raw)

        if (normalized.isEmpty()) {
            setupStatusText.setTextColor(Color.parseColor("#F87171"))
            setupStatusText.text = "Enter a server address first (e.g. https://nomkin.example.com or http://192.168.1.50:3000)."
            setupStatusText.visibility = View.VISIBLE
            return
        }

        setupConnectBtn.isEnabled = false
        setupConnectAnywayBtn.visibility = View.GONE
        setupSpinner.visibility = View.VISIBLE
        setupStatusText.setTextColor(Color.parseColor("#A5B5A5"))
        setupStatusText.text = "Testing $normalized…"
        setupStatusText.visibility = View.VISIBLE

        ioExecutor.execute {
            val result = proxy.probeServer(normalized, trustTls)
            runOnUiThread {
                setupSpinner.visibility = View.GONE
                setupConnectBtn.isEnabled = true
                if (result.ok) {
                    saveServerSettings(result.normalizedUrl, trustTls)
                    connectAndLoad(result.normalizedUrl, trustTls)
                } else {
                    setupStatusText.setTextColor(Color.parseColor("#F87171"))
                    setupStatusText.text = result.message
                    setupStatusText.visibility = View.VISIBLE
                    setupConnectAnywayBtn.visibility = View.VISIBLE
                }
            }
        }
    }

    private fun buildBrandBadge(): FrameLayout {
        val size = dp(64)
        return FrameLayout(this).apply {
            layoutParams = LinearLayout.LayoutParams(size, size).apply {
                gravity = Gravity.CENTER_HORIZONTAL
                bottomMargin = dp(18)
            }
            background = roundedBg("#2E7D32", radiusDp = 18)
            addView(
                ImageView(this@MainActivity).apply {
                    setImageResource(R.drawable.ic_launcher_foreground)
                    layoutParams = FrameLayout.LayoutParams(
                        FrameLayout.LayoutParams.MATCH_PARENT,
                        FrameLayout.LayoutParams.MATCH_PARENT,
                    )
                },
            )
        }
    }

    private fun buildSetupOverlay(): ScrollView {
        val scroll = ScrollView(this).apply {
            setBackgroundColor(Color.parseColor("#0E110E"))
            isFillViewport = true
            visibility = View.GONE
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
            )
        }

        val outer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(dp(24), dp(32), dp(24), dp(32))
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
            )
        }

        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = roundedBg("#161B16", "#273327", radiusDp = 20)
            setPadding(dp(22), dp(26), dp(22), dp(24))
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            )
        }

        val title = TextView(this).apply {
            text = "Connect to Nomkin"
            textSize = 22f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(Color.parseColor("#F2F5F2"))
            gravity = Gravity.CENTER
        }

        val subtitle = TextView(this).apply {
            text = "One-time setup: enter the address of your self-hosted Nomkin server."
            textSize = 14f
            setTextColor(Color.parseColor("#9DB09D"))
            gravity = Gravity.CENTER
            setPadding(0, dp(6), 0, dp(22))
        }

        val label = TextView(this).apply {
            text = "SERVER URL OR IP:PORT"
            textSize = 11f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(Color.parseColor("#9DB09D"))
            setPadding(dp(2), 0, 0, dp(6))
        }

        setupInput = EditText(this).apply {
            hint = "https://nomkin.example.com  or  http://192.168.1.50:3000"
            setHintTextColor(Color.parseColor("#617061"))
            setTextColor(Color.parseColor("#F2F5F2"))
            textSize = 15f
            setSingleLine(true)
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            imeOptions = EditorInfo.IME_ACTION_GO
            background = roundedBg("#0E110E", "#314231", radiusDp = 12)
            setPadding(dp(14), dp(13), dp(14), dp(13))
            setOnEditorActionListener { _, actionId, _ ->
                if (actionId == EditorInfo.IME_ACTION_GO || actionId == EditorInfo.IME_ACTION_DONE) {
                    runProbeAndConnect()
                    true
                } else {
                    false
                }
            }
        }

        val hintNote = TextView(this).apply {
            text = "Accepts domain, IP, or IP:port (for example: nomkin.example.com, http://192.168.1.50:3000, or a Tailscale IP)."
            textSize = 12f
            setTextColor(Color.parseColor("#7E917E"))
            setPadding(dp(2), dp(8), dp(2), dp(12))
        }

        setupTrustTlsCheck = CheckBox(this).apply {
            text = "Trust local homelab HTTPS certificates (.home.lab & LAN IPs)"
            textSize = 13f
            setTextColor(Color.parseColor("#C7D4C7"))
            buttonTintList = ColorStateList.valueOf(Color.parseColor("#4CAF50"))
            isChecked = true
            setPadding(dp(4), dp(4), 0, dp(12))
        }

        setupSpinner = ProgressBar(this).apply {
            visibility = View.GONE
            indeterminateTintList = ColorStateList.valueOf(Color.parseColor("#4CAF50"))
            layoutParams = LinearLayout.LayoutParams(dp(28), dp(28)).apply {
                gravity = Gravity.CENTER_HORIZONTAL
                bottomMargin = dp(8)
            }
        }

        setupStatusText = TextView(this).apply {
            textSize = 13f
            setTextColor(Color.parseColor("#A5B5A5"))
            setPadding(dp(4), dp(4), dp(4), dp(12))
            visibility = View.GONE
        }

        setupConnectBtn = Button(this).apply {
            text = "Test & Connect"
            isAllCaps = false
            textSize = 15f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(Color.WHITE)
            background = roundedBg("#2E7D32", radiusDp = 12)
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                dp(48),
            )
            setOnClickListener { runProbeAndConnect() }
        }

        setupConnectAnywayBtn = Button(this).apply {
            text = "Save & Connect Anyway"
            isAllCaps = false
            textSize = 13f
            setTextColor(Color.parseColor("#D6E2D6"))
            background = roundedBg("#222B22", "#354535", radiusDp = 12)
            visibility = View.GONE
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                dp(44),
            ).apply { topMargin = dp(10) }
            setOnClickListener {
                val normalized = LocalLoopbackProxy.normalizeBaseUrl(setupInput.text.toString())
                if (normalized.isNotEmpty()) {
                    val trustTls = setupTrustTlsCheck.isChecked
                    saveServerSettings(normalized, trustTls)
                    connectAndLoad(normalized, trustTls)
                }
            }
        }

        setupCancelBtn = Button(this).apply {
            text = "Back to App"
            isAllCaps = false
            textSize = 13f
            setTextColor(Color.parseColor("#9DB09D"))
            background = roundedBg("#161B16", "#273327", radiusDp = 12)
            visibility = View.GONE
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                dp(44),
            ).apply { topMargin = dp(10) }
            setOnClickListener {
                setupOverlay.visibility = View.GONE
                webView.visibility = View.VISIBLE
            }
        }

        setupRecentContainer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(0, dp(16), 0, 0)
            visibility = View.GONE
        }

        val checkUpdateBtn = Button(this).apply {
            text = "Check for App Update  ·  v${BuildConfig.VERSION_NAME} (build ${BuildConfig.VERSION_CODE})"
            isAllCaps = false
            textSize = 12f
            setTextColor(Color.parseColor("#9DB09D"))
            background = roundedBg("#111711", "#253125", radiusDp = 10)
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                dp(40),
            ).apply { topMargin = dp(14) }
            setOnClickListener {
                val url = LocalLoopbackProxy.normalizeBaseUrl(setupInput.text.toString()).ifEmpty { getServerUrl() }
                if (url.isEmpty()) {
                    Toast.makeText(this@MainActivity, "Enter your server URL first.", Toast.LENGTH_SHORT).show()
                } else {
                    checkForAppUpdate(silent = false, overrideServerUrl = url, overrideTrustTls = setupTrustTlsCheck.isChecked)
                }
            }
        }

        card.addView(buildBrandBadge())
        card.addView(title)
        card.addView(subtitle)
        card.addView(label)
        card.addView(setupInput)
        card.addView(hintNote)
        card.addView(setupTrustTlsCheck)
        card.addView(setupSpinner)
        card.addView(setupStatusText)
        card.addView(setupConnectBtn)
        card.addView(setupConnectAnywayBtn)
        card.addView(setupCancelBtn)
        card.addView(setupRecentContainer)
        card.addView(checkUpdateBtn)

        outer.addView(card)
        scroll.addView(outer)
        return scroll
    }

    private fun refreshRecentServerChips() {
        setupRecentContainer.removeAllViews()
        val recent = getRecentServers()
        if (recent.isEmpty()) {
            setupRecentContainer.visibility = View.GONE
            return
        }
        setupRecentContainer.visibility = View.VISIBLE
        setupRecentContainer.addView(
            TextView(this).apply {
                text = "PREVIOUS SERVERS"
                textSize = 11f
                setTypeface(typeface, Typeface.BOLD)
                setTextColor(Color.parseColor("#7E917E"))
                setPadding(dp(2), 0, 0, dp(8))
            },
        )
        for (url in recent) {
            setupRecentContainer.addView(
                Button(this).apply {
                    text = url
                    isAllCaps = false
                    textSize = 13f
                    gravity = Gravity.START or Gravity.CENTER_VERTICAL
                    setTextColor(Color.parseColor("#D6E2D6"))
                    background = roundedBg("#0E110E", "#273327", radiusDp = 10)
                    setPadding(dp(12), dp(8), dp(12), dp(8))
                    layoutParams = LinearLayout.LayoutParams(
                        LinearLayout.LayoutParams.MATCH_PARENT,
                        LinearLayout.LayoutParams.WRAP_CONTENT,
                    ).apply { bottomMargin = dp(6) }
                    setOnClickListener {
                        setupInput.setText(url)
                        setupInput.setSelection(url.length)
                        runProbeAndConnect()
                    }
                },
            )
        }
    }

    private fun buildLoadingOverlay(): LinearLayout {
        val container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(dp(28), dp(28), dp(28), dp(28))
            setBackgroundColor(Color.parseColor("#0E110E"))
            visibility = View.GONE
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
            )
        }

        val spinner = ProgressBar(this).apply {
            indeterminateTintList = ColorStateList.valueOf(Color.parseColor("#4CAF50"))
            layoutParams = LinearLayout.LayoutParams(dp(34), dp(34)).apply {
                bottomMargin = dp(14)
            }
        }

        loadingDetailText = TextView(this).apply {
            text = "Connecting…"
            textSize = 15f
            setTextColor(Color.parseColor("#D6E2D6"))
            gravity = Gravity.CENTER
            setPadding(0, 0, 0, dp(22))
        }

        val changeBtn = Button(this).apply {
            text = "Change Server"
            isAllCaps = false
            textSize = 13f
            setTextColor(Color.parseColor("#C7D4C7"))
            background = roundedBg("#1B231B", "#2F3E2F", radiusDp = 10)
            setPadding(dp(18), dp(10), dp(18), dp(10))
            setOnClickListener {
                webView.stopLoading()
                showSetupOverlay(allowCancel = false)
            }
        }

        container.addView(buildBrandBadge())
        container.addView(spinner)
        container.addView(loadingDetailText)
        container.addView(changeBtn)
        return container
    }

    private fun buildErrorOverlay(): LinearLayout {
        val container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(dp(28), dp(28), dp(28), dp(28))
            setBackgroundColor(Color.parseColor("#0E110E"))
            visibility = View.GONE
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
            )
        }

        val title = TextView(this).apply {
            text = "Can't Reach Nomkin Server"
            textSize = 20f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(Color.parseColor("#F2F5F2"))
            gravity = Gravity.CENTER
        }

        errorDetailView = TextView(this).apply {
            textSize = 14f
            setTextColor(Color.parseColor("#A5B5A5"))
            gravity = Gravity.CENTER
            setPadding(0, dp(12), 0, dp(24))
        }

        val retryBtn = Button(this).apply {
            text = "Retry Connection"
            isAllCaps = false
            textSize = 15f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(Color.WHITE)
            background = roundedBg("#2E7D32", radiusDp = 12)
            layoutParams = LinearLayout.LayoutParams(dp(220), dp(46))
            setOnClickListener {
                val saved = getServerUrl()
                if (saved.isBlank()) showSetupOverlay(allowCancel = false)
                else connectAndLoad(saved, getTrustHomelabTls())
            }
        }

        val changeBtn = Button(this).apply {
            text = "Change Server URL"
            isAllCaps = false
            textSize = 14f
            setTextColor(Color.parseColor("#F2F5F2"))
            background = roundedBg("#1E261E", "#314231", radiusDp = 12)
            layoutParams = LinearLayout.LayoutParams(dp(220), dp(44)).apply {
                topMargin = dp(12)
            }
            setOnClickListener { showSetupOverlay(allowCancel = false) }
        }

        container.addView(buildBrandBadge())
        container.addView(title)
        container.addView(errorDetailView)
        container.addView(retryBtn)
        container.addView(changeBtn)
        return container
    }

    private fun buildUpdateBanner(): LinearLayout {
        val banner = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = roundedBg("#132618", "#2E7D32", radiusDp = 16)
            elevation = dp(10).toFloat()
            setPadding(dp(16), dp(14), dp(16), dp(14))
            visibility = View.GONE
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.TOP,
            ).apply {
                setMargins(dp(12), dp(12), dp(12), 0)
            }
        }

        updateTitleText = TextView(this).apply {
            text = "New version ready"
            textSize = 15f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(Color.parseColor("#F2F7F2"))
        }

        updateSubtitleText = TextView(this).apply {
            text = ""
            textSize = 12f
            setTextColor(Color.parseColor("#B4CEB8"))
            setPadding(0, dp(3), 0, dp(10))
        }

        updateProgressBar = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 100
            progress = 0
            progressTintList = ColorStateList.valueOf(Color.parseColor("#4CAF50"))
            progressBackgroundTintList = ColorStateList.valueOf(Color.parseColor("#243A28"))
            visibility = View.GONE
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                dp(6),
            ).apply { bottomMargin = dp(10) }
        }

        val btnRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.END
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            )
        }

        updateLaterBtn = Button(this).apply {
            text = "Later"
            isAllCaps = false
            textSize = 13f
            setTextColor(Color.parseColor("#B4CEB8"))
            background = roundedBg("#182E1E", "#2C4833", radiusDp = 10)
            setPadding(dp(14), dp(6), dp(14), dp(6))
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                dp(36),
            ).apply { marginEnd = dp(8) }
            setOnClickListener {
                dismissedUpdateCode = availableUpdate?.versionCode ?: -1
                updateBanner.visibility = View.GONE
            }
        }

        updateActionBtn = Button(this).apply {
            text = "Update Now"
            isAllCaps = false
            textSize = 13f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(Color.WHITE)
            background = roundedBg("#2E7D32", radiusDp = 10)
            setPadding(dp(16), dp(6), dp(16), dp(6))
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                dp(36),
            )
            setOnClickListener {
                val upd = availableUpdate ?: return@setOnClickListener
                if (downloadingUpdate) return@setOnClickListener
                val key = "${upd.versionCode}:${upd.sha256}"
                val readyApk = downloadedUpdateApk
                if (downloadedUpdateKey == key && readyApk != null && readyApk.exists()) {
                    installDownloadedApk(readyApk)
                } else {
                    startUpdateDownload(upd)
                }
            }
        }

        btnRow.addView(updateLaterBtn)
        btnRow.addView(updateActionBtn)

        banner.addView(updateTitleText)
        banner.addView(updateSubtitleText)
        banner.addView(updateProgressBar)
        banner.addView(btnRow)
        return banner
    }

    private fun checkForAppUpdate(
        silent: Boolean,
        overrideServerUrl: String? = null,
        overrideTrustTls: Boolean? = null,
    ) {
        val serverUrl = overrideServerUrl ?: getServerUrl()
        val trustTls = overrideTrustTls ?: getTrustHomelabTls()
        if (serverUrl.isBlank()) {
            if (!silent) {
                Toast.makeText(this, "Connect to a server first.", Toast.LENGTH_SHORT).show()
            }
            return
        }

        if (!silent) {
            Toast.makeText(this, "Checking for updates…", Toast.LENGTH_SHORT).show()
        }

        updateExecutor.execute {
            val result = AppUpdater.checkForUpdate(proxy, serverUrl, trustTls)
            runOnUiThread {
                val upd = result.update
                if (result.ok && upd != null) {
                    if (silent && upd.versionCode == dismissedUpdateCode) return@runOnUiThread
                    availableUpdate = upd
                    showUpdateBannerFor(upd)
                } else if (!silent) {
                    Toast.makeText(this, result.message, Toast.LENGTH_LONG).show()
                }
            }
        }
    }

    private fun showUpdateBannerFor(update: AppUpdateInfo) {
        val sizeMb = if (update.sizeBytes > 0) {
            String.format(Locale.US, " · %.1f MB", update.sizeBytes / (1024.0 * 1024.0))
        } else {
            ""
        }
        updateTitleText.text = "Nomkin v${update.versionName} ready$sizeMb"
        updateSubtitleText.text = update.notes.ifEmpty {
            "Tap Update Now to download and install over Wi-Fi."
        }
        updateProgressBar.visibility = View.GONE
        updateProgressBar.progress = 0
        val key = "${update.versionCode}:${update.sha256}"
        val alreadyReady = downloadedUpdateKey == key && downloadedUpdateApk?.exists() == true
        updateActionBtn.text = if (alreadyReady) "Install" else "Update Now"
        updateActionBtn.isEnabled = true
        updateLaterBtn.isEnabled = true
        updateBanner.visibility = View.VISIBLE
        updateBanner.bringToFront()
    }

    private fun startUpdateDownload(update: AppUpdateInfo) {
        val serverUrl = getServerUrl().ifEmpty { LocalLoopbackProxy.normalizeBaseUrl(setupInput.text.toString()) }
        val trustTls = getTrustHomelabTls()
        if (serverUrl.isBlank()) return

        downloadingUpdate = true
        updateActionBtn.isEnabled = false
        updateActionBtn.text = "Downloading…"
        updateLaterBtn.isEnabled = false
        updateProgressBar.isIndeterminate = true
        updateProgressBar.visibility = View.VISIBLE
        updateSubtitleText.text = "Downloading v${update.versionName} from $serverUrl…"

        updateExecutor.execute {
            val res = AppUpdater.downloadAndVerifyApk(
                proxy = proxy,
                rawServerUrl = serverUrl,
                allowHomelabTls = trustTls,
                update = update,
                cacheDir = cacheDir,
            ) { pct, downloaded, total ->
                runOnUiThread {
                    if (pct >= 0) {
                        updateProgressBar.isIndeterminate = false
                        updateProgressBar.progress = pct
                        val dlMb = downloaded / (1024.0 * 1024.0)
                        val totMb = total / (1024.0 * 1024.0)
                        updateSubtitleText.text = String.format(
                            Locale.US,
                            "Downloading v%s… %d%% (%.1f / %.1f MB)",
                            update.versionName,
                            pct,
                            dlMb,
                            totMb,
                        )
                    }
                }
            }

            runOnUiThread {
                downloadingUpdate = false
                updateLaterBtn.isEnabled = true
                if (res.ok && res.file != null) {
                    downloadedUpdateApk = res.file
                    downloadedUpdateKey = "${update.versionCode}:${update.sha256}"
                    updateProgressBar.isIndeterminate = false
                    updateProgressBar.progress = 100
                    updateActionBtn.isEnabled = true
                    updateActionBtn.text = "Install"
                    updateSubtitleText.text = "Verified SHA-256 — opening Android installer…"
                    installDownloadedApk(res.file)
                } else {
                    downloadedUpdateApk = null
                    downloadedUpdateKey = null
                    updateProgressBar.visibility = View.GONE
                    updateActionBtn.isEnabled = true
                    updateActionBtn.text = "Retry"
                    updateSubtitleText.text = res.message
                }
            }
        }
    }

    private fun installDownloadedApk(apkFile: File) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !packageManager.canRequestPackageInstalls()) {
            pendingInstallApk = apkFile
            AlertDialog.Builder(this)
                .setTitle("Allow Nomkin Updates")
                .setMessage(
                    "One-time Android setting: toggle on 'Allow from this source' for Nomkin, then tap Back and the update will install automatically.",
                )
                .setPositiveButton("Open Setting") { _, _ ->
                    val settingsIntent = Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:$packageName"),
                    )
                    unknownSourcesLauncher.launch(settingsIntent)
                }
                .setNegativeButton("Cancel", null)
                .show()
            return
        }
        launchSystemInstaller(apkFile)
    }

    private fun launchSystemInstaller(apkFile: File) {
        try {
            val intent = AppUpdater.buildInstallIntent(this, apkFile)
            startActivity(intent)
        } catch (e: Exception) {
            Toast.makeText(
                this,
                "Could not launch Android installer: ${e.message ?: e.javaClass.simpleName}",
                Toast.LENGTH_LONG,
            ).show()
        }
    }

    private fun hasPermission(permission: String): Boolean =
        ContextCompat.checkSelfPermission(this, permission) == PackageManager.PERMISSION_GRANTED

    private fun createCaptureFile(): File {
        val dir = File(cacheDir, "captures").apply { mkdirs() }
        val ts = SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(Date())
        return File(dir, "meal_$ts.jpg")
    }

    private fun getServerUrl(): String {
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        return prefs.getString(KEY_SERVER_URL, "")?.trim().orEmpty()
    }

    private fun getTrustHomelabTls(): Boolean {
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        return prefs.getBoolean(KEY_TRUST_HOMELAB_TLS, false)
    }

    private fun getRecentServers(): List<String> {
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val raw = prefs.getString(KEY_RECENT_SERVERS, "").orEmpty()
        return raw.split('\n').map { it.trim() }.filter { it.isNotEmpty() }.distinct().take(4)
    }

    private fun saveServerSettings(url: String, trustHomelabTls: Boolean) {
        val nextRecent = (listOf(url) + getRecentServers()).distinct().take(4)
        getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_SERVER_URL, url)
            .putBoolean(KEY_TRUST_HOMELAB_TLS, trustHomelabTls)
            .putString(KEY_RECENT_SERVERS, nextRecent.joinToString("\n"))
            .apply()
    }

    private inner class AndroidBridge {
        @JavascriptInterface
        fun openServerSettings() {
            showSetupOverlay(allowCancel = true)
        }

        @JavascriptInterface
        fun getServerUrl(): String = this@MainActivity.getServerUrl()

        @JavascriptInterface
        fun isNativeApp(): Boolean = true

        @JavascriptInterface
        fun getAppVersion(): String = "${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})"

        @JavascriptInterface
        fun checkForUpdate() {
            runOnUiThread { checkForAppUpdate(silent = false) }
        }
    }

    companion object {
        private const val PREFS_NAME = "meal_plan_mobile"
        private const val KEY_SERVER_URL = "server_url"
        private const val KEY_TRUST_HOMELAB_TLS = "trust_homelab_tls"
        private const val KEY_RECENT_SERVERS = "recent_servers"
    }
}

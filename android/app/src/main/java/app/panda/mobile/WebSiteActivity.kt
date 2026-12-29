package app.panda.mobile

import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.res.ColorStateList
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Message
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.ScriptHandler
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.util.Locale

/**
 * Minimal in-app browser for video platform web pages.
 * The built-in (or user-edited) userscript is injected as soon as each page starts loading.
 */
class WebSiteActivity : Activity() {
    private lateinit var rootLayout: FrameLayout
    private lateinit var titleView: TextView
    private lateinit var deviceButton: TextView
    private lateinit var toolbar: LinearLayout
    private lateinit var webContainer: FrameLayout
    private lateinit var errorView: LinearLayout
    private lateinit var progressBar: ProgressBar
    private lateinit var webView: WebView
    private lateinit var store: UserscriptStore

    private var siteTitle: String = ""
    private var homeUrl: String = ""
    private var scriptHandledByDocumentStart = false
    private var deviceMode: DeviceMode = DeviceMode.PHONE
    private var deviceScript: ScriptHandler? = null
    private var deviceHandledByDocumentStart = false
    private var customView: View? = null
    private var customViewCallback: WebChromeClient.CustomViewCallback? = null
    private var orientationBeforeFullscreen: Int? = null
    private var backInvokedCallback: Any? = null
    private var fileChooserCallback: ValueCallback<Array<Uri>>? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        store = UserscriptStore(this)
        deviceMode = DeviceEmulator.load(this)
        if (isPhone()) requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_PORTRAIT

        val rawUrl = intent.getStringExtra(EXTRA_URL)?.trim().orEmpty()
        if (!LocalProxyServer.isHttpUrl(rawUrl)) {
            finish()
            return
        }
        homeUrl = rawUrl
        siteTitle = intent.getStringExtra(EXTRA_TITLE)?.trim().orEmpty()

        configureWindow()
        buildLayout()
        buildWebView()
        registerBackCallback()
        // Honour the saved device profile even on the first load (a tablet/desktop profile opens the desktop host).
        webView.loadUrl(DeviceEmulator.adaptUrl(homeUrl, deviceMode))
    }

    override fun onPause() {
        super.onPause()
        if (::webView.isInitialized) webView.onPause()
    }

    override fun onResume() {
        super.onResume()
        if (::webView.isInitialized) webView.onResume()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus && customView != null) hideSystemBars()
    }

    override fun onConfigurationChanged(newConfig: android.content.res.Configuration) {
        super.onConfigurationChanged(newConfig)
        if (customView != null) hideSystemBars()
    }

    override fun onDestroy() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            (backInvokedCallback as? OnBackInvokedCallback)?.let {
                onBackInvokedDispatcher.unregisterOnBackInvokedCallback(it)
            }
            backInvokedCallback = null
        }
        if (::webView.isInitialized) {
            webView.stopLoading()
            webView.destroy()
        }
        super.onDestroy()
    }

    @Deprecated("Deprecated in Java")
    @Suppress("DEPRECATION")
    override fun onBackPressed() {
        handleBackNavigation()
    }

    @Deprecated("Deprecated in Java")
    @Suppress("DEPRECATION")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode == FILE_CHOOSER_REQUEST) {
            val callback = fileChooserCallback
            fileChooserCallback = null
            val clip = data?.clipData
            val uris: Array<Uri>? = when {
                resultCode != RESULT_OK || data == null -> null
                clip != null && clip.itemCount > 0 -> Array(clip.itemCount) { clip.getItemAt(it).uri }
                data.data != null -> arrayOf(data.data!!)
                else -> null
            }
            callback?.onReceiveValue(uris)
            return
        }
        super.onActivityResult(requestCode, resultCode, data)
    }

    private fun handleBackNavigation() {
        if (isFinishing || isDestroyed) return
        if (customView != null) {
            hideCustomView()
            return
        }
        if (::webView.isInitialized && webView.canGoBack()) {
            webView.goBack()
            return
        }
        finish()
    }

    private fun registerBackCallback() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val callback = OnBackInvokedCallback { handleBackNavigation() }
            backInvokedCallback = callback
            onBackInvokedDispatcher.registerOnBackInvokedCallback(
                OnBackInvokedDispatcher.PRIORITY_DEFAULT,
                callback,
            )
        }
    }

    private fun isPhone(): Boolean = resources.configuration.smallestScreenWidthDp < 600

    @Suppress("DEPRECATION")
    private fun configureWindow() {
        window.statusBarColor = COLOR_BAR
        window.navigationBarColor = COLOR_BG
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        controller.isAppearanceLightStatusBars = false
        controller.isAppearanceLightNavigationBars = false
    }

    private fun dp(value: Int): Int =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value.toFloat(), resources.displayMetrics).toInt()

    private fun buildLayout() {
        rootLayout = FrameLayout(this).apply { setBackgroundColor(COLOR_BG) }
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(COLOR_BG)
        }
        toolbar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(COLOR_BAR)
            setPadding(dp(4), 0, dp(4), 0)
        }
        val backButton = toolbarButton(R.drawable.ic_site_back, "返回") { handleBackNavigation() }
        titleView = TextView(this).apply {
            setTextColor(COLOR_TEXT)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
            text = siteTitle.ifEmpty { "网页" }
        }
        val refreshButton = toolbarButton(R.drawable.ic_site_refresh, "刷新") {
            errorView.visibility = View.GONE
            if (::webView.isInitialized) {
                if (webView.url.isNullOrBlank()) webView.loadUrl(homeUrl) else webView.reload()
            }
        }
        deviceButton = TextView(this).apply {
            setTextColor(COLOR_TEXT)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            maxLines = 1
            gravity = Gravity.CENTER
            setPadding(dp(10), dp(6), dp(10), dp(6))
            background = GradientDrawable().apply {
                cornerRadius = dp(14).toFloat()
                setColor(COLOR_CHIP)
            }
            text = deviceButtonLabel()
            contentDescription = "切换模拟设备"
            setOnClickListener { showDeviceDialog() }
        }
        toolbar.addView(backButton, LinearLayout.LayoutParams(dp(44), dp(44)))
        toolbar.addView(titleView, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
            marginStart = dp(2)
            marginEnd = dp(4)
        })
        toolbar.addView(deviceButton, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(32)).apply {
            marginEnd = dp(2)
        })
        toolbar.addView(refreshButton, LinearLayout.LayoutParams(dp(44), dp(44)))

        webContainer = FrameLayout(this).apply { setBackgroundColor(COLOR_BG) }

        errorView = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setBackgroundColor(COLOR_BG)
            visibility = View.GONE
            setPadding(dp(28), dp(28), dp(28), dp(28))
        }
        errorView.addView(TextView(this).apply {
            setTextColor(COLOR_TEXT)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
            text = "网页加载失败"
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        errorView.addView(TextView(this).apply {
            setTextColor(COLOR_TEXT_3)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            gravity = Gravity.CENTER
            setPadding(0, dp(8), 0, dp(18))
            text = "请检查网络连接后重试"
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        errorView.addView(TextView(this).apply {
            setTextColor(COLOR_ACCENT_TEXT)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            gravity = Gravity.CENTER
            setPadding(dp(26), dp(10), dp(26), dp(10))
            background = GradientDrawable().apply {
                cornerRadius = dp(22).toFloat()
                setColor(COLOR_ACCENT)
            }
            text = "重试"
            setOnClickListener {
                errorView.visibility = View.GONE
                if (webView.url.isNullOrBlank()) webView.loadUrl(homeUrl) else webView.reload()
            }
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))

        progressBar = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 100
            progressTintList = ColorStateList.valueOf(COLOR_ACCENT)
            progressBackgroundTintList = ColorStateList.valueOf(Color.TRANSPARENT)
            visibility = View.GONE
        }

        val baseToolbarHeight = dp(52)
        val baseToolbarPadding = dp(4)
        val toolbarLayoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, baseToolbarHeight)
        column.addView(toolbar, toolbarLayoutParams)
        column.addView(webContainer, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        rootLayout.addView(column, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))

        ViewCompat.setOnApplyWindowInsetsListener(rootLayout) { _, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            toolbarLayoutParams.height = baseToolbarHeight + bars.top
            toolbar.setPadding(baseToolbarPadding, bars.top, baseToolbarPadding, 0)
            webContainer.setPadding(0, 0, 0, bars.bottom)
            insets
        }
        setContentView(rootLayout)
    }

    private fun toolbarButton(iconRes: Int, label: String, onClick: () -> Unit): ImageButton =
        ImageButton(this).apply {
            setBackgroundColor(Color.TRANSPARENT)
            setImageResource(iconRes)
            imageTintList = ColorStateList.valueOf(COLOR_TEXT)
            contentDescription = label
            setPadding(dp(11), dp(11), dp(11), dp(11))
            scaleType = android.widget.ImageView.ScaleType.FIT_CENTER
            setOnClickListener { onClick() }
        }

    @SuppressLint("SetJavaScriptEnabled")
    private fun buildWebView() {
        val view = WebView(this)
        webView = view
        view.setBackgroundColor(COLOR_BG)
        view.overScrollMode = View.OVER_SCROLL_NEVER
        view.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            javaScriptCanOpenWindowsAutomatically = true
            setSupportMultipleWindows(true)
            useWideViewPort = true
            loadWithOverviewMode = true
            builtInZoomControls = false
            displayZoomControls = false
            textZoom = 100
            setGeolocationEnabled(false)
            allowFileAccess = false
            allowContentAccess = false
            setSupportZoom(true)
        }
        CookieManager.getInstance().let { cookies ->
            cookies.setAcceptCookie(true)
            cookies.setAcceptThirdPartyCookies(view, true)
        }
        applyDeviceMode()
        scriptHandledByDocumentStart = UserscriptInjector.install(view, store)
        // Site pages often link to APKs or media files; there is no in-browser download manager,
        // so tell the user instead of silently ignoring the tap.
        view.setDownloadListener { _, _, _, mimetype, _ ->
            val message = if (mimetype?.contains("video", ignoreCase = true) == true) {
                "网页内暂不支持直接下载视频，请返回播放页使用「下载」"
            } else {
                "网页内暂不支持下载文件"
            }
            Toast.makeText(this, message, Toast.LENGTH_SHORT).show()
        }
        view.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val uri = request?.url ?: return false
                if (request.isForMainFrame) return handleMainFrameUrl(uri)
                return false
            }

            override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                progressBar.visibility = View.VISIBLE
                errorView.visibility = View.GONE
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                progressBar.visibility = View.GONE
                if (view == null) return
                if (!deviceHandledByDocumentStart) DeviceEmulator.injectNow(view, deviceMode)
                if (!scriptHandledByDocumentStart) UserscriptInjector.injectNow(view, store)
            }

            override fun onReceivedError(view: WebView?, request: WebResourceRequest?, error: WebResourceError?) {
                if (request?.isForMainFrame == true) {
                    progressBar.visibility = View.GONE
                    errorView.visibility = View.VISIBLE
                }
            }
        }
        view.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView?, newProgress: Int) {
                progressBar.progress = newProgress
                progressBar.visibility = if (newProgress in 1..99) View.VISIBLE else View.GONE
            }

            override fun onReceivedTitle(view: WebView?, title: String?) {
                if (!title.isNullOrBlank() && title != "about:blank") {
                    this@WebSiteActivity.titleView.text = title
                }
            }

            override fun onCreateWindow(view: WebView?, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message?): Boolean {
                // Popups / target=_blank links stay in this WebView so the script keeps running.
                val transport = resultMsg?.obj as? WebView.WebViewTransport ?: return false
                transport.webView = view ?: return false
                resultMsg.sendToTarget()
                return true
            }

            override fun onShowCustomView(view: View?, callback: CustomViewCallback?) {
                if (view == null) return
                showCustomView(view, callback)
            }

            override fun onHideCustomView() {
                hideCustomView()
            }

            override fun onShowFileChooser(view: WebView?, filePathCallback: ValueCallback<Array<Uri>>?, fileChooserParams: FileChooserParams?): Boolean {
                val activity = this@WebSiteActivity
                activity.fileChooserCallback?.onReceiveValue(null)
                activity.fileChooserCallback = filePathCallback
                return try {
                    val accept = fileChooserParams?.acceptTypes?.firstOrNull { it.isNotBlank() }
                    val intent = Intent(Intent.ACTION_GET_CONTENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = if (accept.isNullOrBlank() || accept.contains('*')) "*/*" else accept
                        if (fileChooserParams?.mode == FileChooserParams.MODE_OPEN_MULTIPLE) putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                    }
                    activity.startActivityForResult(Intent.createChooser(intent, "选择文件"), FILE_CHOOSER_REQUEST)
                    true
                } catch (_: Exception) {
                    activity.fileChooserCallback?.onReceiveValue(null)
                    activity.fileChooserCallback = null
                    false
                }
            }
        }
        webContainer.addView(view, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        webContainer.addView(progressBar, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(3), Gravity.TOP))
        webContainer.addView(errorView, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    }

    private fun deviceButtonLabel(): String = "${deviceMode.label} ▾"

    private fun showDeviceDialog() {
        val modes = DeviceMode.values()
        val labels = modes.map { mode -> when (mode) {
            DeviceMode.PHONE -> "手机（移动版页面）"
            DeviceMode.TABLET -> "平板（1024px 视口）"
            DeviceMode.DESKTOP -> "电脑（1280px 桌面版页面）"
        } }.toTypedArray()
        AlertDialog.Builder(this)
            .setTitle("模拟设备")
            .setSingleChoiceItems(labels, deviceMode.ordinal) { dialog, which ->
                dialog.dismiss()
                val picked = modes[which]
                if (picked != deviceMode) switchDeviceMode(picked)
            }
            .setNegativeButton("取消", null)
            .show()
    }

    private fun switchDeviceMode(mode: DeviceMode) {
        deviceMode = mode
        DeviceEmulator.save(this, mode)
        applyDeviceMode()
        Toast.makeText(this, "已切换为${mode.label}视图", Toast.LENGTH_SHORT).show()
        if (!::webView.isInitialized) return
        val current = webView.url
        if (!current.isNullOrBlank() && LocalProxyServer.isHttpUrl(current)) webView.loadUrl(DeviceEmulator.adaptUrl(current, mode)) else webView.reload()
    }

    /** Applies User-Agent, zoom behaviour and the document-start viewport override for the current profile. */
    private fun applyDeviceMode() {
        if (!::webView.isInitialized) return
        val mode = deviceMode
        webView.settings.apply {
            userAgentString = mode.ua
            useWideViewPort = true
            loadWithOverviewMode = true
            setSupportZoom(true)
            builtInZoomControls = !mode.isMobile
            displayZoomControls = false
        }
        runCatching { deviceScript?.remove() }
        deviceScript = null
        deviceHandledByDocumentStart = false
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return
        runCatching {
            deviceScript = WebViewCompat.addDocumentStartJavaScript(webView, DeviceEmulator.buildScript(mode), java.util.Collections.singleton("*"))
            deviceHandledByDocumentStart = deviceScript != null
        }
        if (::deviceButton.isInitialized) deviceButton.text = deviceButtonLabel()
    }

    private fun handleMainFrameUrl(uri: Uri): Boolean {
        val scheme = uri.scheme?.lowercase(Locale.US) ?: ""
        if (scheme == "http" || scheme == "https") {
            val host = uri.host?.lowercase(Locale.US) ?: ""
            if (host == "127.0.0.1" || host == "localhost") return true
            return false
        }
        if (scheme == "about" || scheme == "javascript" || scheme == "blob" || scheme == "data") return false
        // App deep links (openapp.jdmobile://, tbopen://, intent:// ...) are ignored inside the site browser.
        return true
    }

    private fun showCustomView(view: View, callback: WebChromeClient.CustomViewCallback?) {
        customView?.let { rootLayout.removeView(it) }
        customView = view
        customViewCallback = callback
        rootLayout.addView(
            view,
            FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT),
        )
        updateFullscreenMode()
    }

    private fun hideCustomView() {
        val view = customView ?: return
        val callback = customViewCallback
        customView = null
        customViewCallback = null
        rootLayout.removeView(view)
        updateFullscreenMode()
        callback?.onCustomViewHidden()
    }

    private fun updateFullscreenMode() {
        val enabled = customView != null
        val previousOrientation = orientationBeforeFullscreen
        if (enabled == (previousOrientation != null)) {
            if (enabled) hideSystemBars()
            return
        }
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        if (enabled) {
            orientationBeforeFullscreen = requestedOrientation
            requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE
            hideSystemBars(controller)
            window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        } else if (previousOrientation != null) {
            orientationBeforeFullscreen = null
            requestedOrientation = previousOrientation
            controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            controller.show(WindowInsetsCompat.Type.systemBars())
            window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
    }

    private fun hideSystemBars(controller: WindowInsetsControllerCompat = WindowInsetsControllerCompat(window, window.decorView)) {
        controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        controller.hide(WindowInsetsCompat.Type.systemBars())
    }

    companion object {
        const val EXTRA_URL = "url"
        const val EXTRA_TITLE = "title"
        private const val FILE_CHOOSER_REQUEST = 4101
        private val COLOR_BG = Color.parseColor("#07090D")
        private val COLOR_BAR = Color.parseColor("#0D1016")
        private val COLOR_CHIP = Color.parseColor("#1B222C")
        private val COLOR_TEXT = Color.parseColor("#F2F4F8")
        private val COLOR_TEXT_3 = Color.parseColor("#8A93A2")
        private val COLOR_ACCENT = Color.parseColor("#6EE7B0")
        private val COLOR_ACCENT_TEXT = Color.parseColor("#06130D")
    }
}
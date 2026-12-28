package app.panda.mobile

import android.content.Context
import android.net.Uri
import android.webkit.WebView
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.util.Collections
import java.util.Locale

/** Device profiles the in-app site browser can emulate. */
enum class DeviceMode(val key: String, val label: String, val layoutWidth: Int, val ua: String) {
    PHONE(
        "phone",
        "手机",
        0,
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36",
    ),
    TABLET(
        "tablet",
        "平板",
        1024,
        "Mozilla/5.0 (Linux; Android 14; Pixel Tablet) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
    ),
    DESKTOP(
        "desktop",
        "电脑",
        1280,
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
    );

    val isMobile: Boolean get() = layoutWidth == 0

    companion object {
        fun fromKey(key: String?): DeviceMode = values().firstOrNull { it.key == key } ?: PHONE
    }
}

/**
 * Emulates phone / tablet / desktop browsing inside the in-app website browser.
 *
 * Native WebSettings switches the User-Agent, while a document-start script rewrites the
 * viewport meta (so responsive sites render at a tablet/desktop layout width and zoom out to fit)
 * and aligns navigator.platform / maxTouchPoints with the chosen profile.
 */
object DeviceEmulator {
    private const val PREFS = "panda_website"
    private const val KEY_DEVICE = "device_mode"

    fun load(context: Context): DeviceMode =
        DeviceMode.fromKey(context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_DEVICE, null))

    fun save(context: Context, mode: DeviceMode) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY_DEVICE, mode.key).apply()
    }

    /** Registers the document-start script. Returns false when the WebView needs the onPageFinished fallback. */
    fun install(webView: WebView, mode: DeviceMode): Boolean {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return false
        return runCatching {
            WebViewCompat.addDocumentStartJavaScript(webView, buildScript(mode), Collections.singleton("*"))
            true
        }.getOrDefault(false)
    }

    fun injectNow(webView: WebView, mode: DeviceMode) {
        runCatching { webView.evaluateJavascript(buildScript(mode), null) }
    }

    /** Desktop hosts that have a dedicated mobile site, used when switching back to the phone profile. */
    private val MOBILE_HOSTS = mapOf(
        "iqiyi.com" to "m.iqiyi.com",
        "www.iqiyi.com" to "m.iqiyi.com",
        "v.qq.com" to "m.v.qq.com",
        "www.v.qq.com" to "m.v.qq.com",
        "youku.com" to "m.youku.com",
        "www.youku.com" to "m.youku.com",
        "mgtv.com" to "m.mgtv.com",
        "www.mgtv.com" to "m.mgtv.com",
        "bilibili.com" to "m.bilibili.com",
        "www.bilibili.com" to "m.bilibili.com",
        "pptv.com" to "m.pptv.com",
        "www.pptv.com" to "m.pptv.com",
    )

    /**
     * Picks a host that matches the chosen profile: tablet/desktop leave a mobile "m." site for its
     * desktop counterpart, and phone returns known desktop hosts to their mobile site. Query and
     * fragment survive the switch so a video page stays open.
     */
    fun adaptUrl(raw: String, mode: DeviceMode): String = runCatching {
        val uri = Uri.parse(raw)
        val scheme = uri.scheme?.lowercase(Locale.US) ?: return raw
        if (scheme != "http" && scheme != "https") return raw
        val host = uri.host?.lowercase(Locale.US) ?: return raw
        val target = if (mode.isMobile) {
            MOBILE_HOSTS[host]
        } else if (host.startsWith("m.") && host.length > 2) {
            host.removePrefix("m.")
        } else {
            null
        }
        if (target == null || target == host) {
            raw
        } else {
            Uri.Builder()
                .scheme(scheme)
                .encodedAuthority(if (uri.port != -1) "$target:${uri.port}" else target)
                .encodedPath(uri.encodedPath?.takeIf { it.isNotEmpty() } ?: "/")
                .encodedQuery(uri.encodedQuery)
                .encodedFragment(uri.encodedFragment)
                .build()
                .toString()
        }
    }.getOrDefault(raw)

    fun buildScript(mode: DeviceMode): String {
        val width = if (mode.isMobile) "0" else mode.layoutWidth.toString()
        val mobile = if (mode.isMobile) "true" else "false"
        val platform = when (mode) {
            DeviceMode.PHONE, DeviceMode.TABLET -> "Linux armv8l"
            DeviceMode.DESKTOP -> "Win32"
        }
        val touch = if (mode.isMobile) "5" else "0"
        val ua = mode.ua.replace("\\", "\\\\").replace("'", "\\'")
        return """
(function(){
  if (window.top !== window.self) return;
  var cfg = { key: '${mode.key}', width: $width, mobile: $mobile, ua: '$ua', platform: '$platform', touch: $touch };
  try {
    Object.defineProperty(navigator, 'userAgent', { get: function(){ return cfg.ua; }, configurable: true });
    Object.defineProperty(navigator, 'appVersion', { get: function(){ return cfg.ua.replace(/^Mozilla\//, ''); }, configurable: true });
    Object.defineProperty(navigator, 'platform', { get: function(){ return cfg.platform; }, configurable: true });
    Object.defineProperty(navigator, 'maxTouchPoints', { get: function(){ return cfg.touch; }, configurable: true });
  } catch (e) {}
  var content = cfg.mobile ? 'width=device-width, initial-scale=1, minimum-scale=1, maximum-scale=3, user-scalable=yes' : ('width=' + cfg.width);
  function apply(){
    try {
      var root = document.documentElement;
      var head = document.head || root;
      if (!head) return;
      var metas = document.querySelectorAll('meta[name="viewport" i]');
      if (!metas.length) {
        var meta = document.createElement('meta');
        meta.setAttribute('name', 'viewport');
        meta.setAttribute('content', content);
        head.appendChild(meta);
      } else {
        // Blink gives the last viewport meta in document order precedence, so rewrite every one of them.
        for (var i = 0; i < metas.length; i++) {
          if (metas[i].getAttribute('content') !== content) metas[i].setAttribute('content', content);
        }
      }
      if (root && root.getAttribute('data-panda-device') !== cfg.key) root.setAttribute('data-panda-device', cfg.key);
    } catch (e) {}
  }
  apply();
  var headWatch = null;
  function watchHead(){
    try {
      var head = document.head;
      if (!head) return;
      if (headWatch) headWatch.disconnect();
      headWatch = new MutationObserver(apply);
      headWatch.observe(head, { childList: true, subtree: true, attributes: true, attributeFilter: ['content', 'name'] });
      apply();
    } catch (e) {}
  }
  watchHead();
  try {
    var rootWatch = new MutationObserver(function(){ if (document.head) { watchHead(); try { rootWatch.disconnect(); } catch (e) {} } });
    if (document.documentElement) rootWatch.observe(document.documentElement, { childList: true });
    document.addEventListener('DOMContentLoaded', function(){ watchHead(); apply(); });
    window.addEventListener('load', apply);
  } catch (e) {}
})();
""".trimIndent()
    }
}
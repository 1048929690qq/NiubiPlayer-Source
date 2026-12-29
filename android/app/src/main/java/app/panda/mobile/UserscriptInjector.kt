package app.panda.mobile

import android.webkit.WebView
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.util.Collections

/**
 * Runs the built-in (or user-edited) userscript inside a platform website WebView.
 *
 * The APK bundles jQuery 3.7.1 so the script's `@require ... jquery` line works offline.
 * The GM_* trampoline keeps storage per site in localStorage, which matches how the
 * script keys its own state by host.
 */
object UserscriptInjector {
    private val JQUERY_REQUIRE = Regex("""(?im)^\s*//\s*@require\s+\S*jquery""")
    private val META_BLOCK = Regex("""(?s)//\s*==UserScript==(.*?)//\s*==/UserScript==""")
    private val INCLUDE_LINE = Regex("""(?im)^\s*//\s*@(?:include|match)\s+(\S+)\s*$""")

    /**
     * Hosts named by the script's `@include` / `@match` rules: exact hosts (`m.v.qq.com`) and
     * subdomain wildcards (`*.iqiyi.com`). An empty list means "no host restriction" (run everywhere),
     * which keeps edited scripts without metadata working.
     */
    internal fun includeHosts(userScript: String): List<String> {
        val header = META_BLOCK.find(userScript)?.groupValues?.getOrNull(1) ?: userScript.take(2048)
        val hosts = linkedSetOf<String>()
        for (match in INCLUDE_LINE.findAll(header)) {
            val afterScheme = match.groupValues[1].substringAfter("://", "")
            val authority = afterScheme.substringBefore('/').substringBefore('?').substringBefore('#')
            val host = authority.substringBefore(':').trim().lowercase()
            if (host.isEmpty()) continue
            if (host == "*") return emptyList()
            hosts.add(host)
        }
        return hosts.toList()
    }

    /** JavaScript expression that is true when the current page host is covered by [hosts]. */
    internal fun hostGuardExpression(hosts: List<String>): String {
        if (hosts.isEmpty()) return ""
        val exact = hosts.filter { !it.startsWith("*.") }
        val suffix = hosts.filter { it.startsWith("*.") }.map { it.removePrefix("*.") }
        fun list(items: List<String>) = items.joinToString(",") { "\"${it.replace("\"", "")}\"" }
        return "(function(h){var e=[${list(exact)}],s=[${list(suffix)}];" +
            "for(var i=0;i<e.length;i++){if(h===e[i])return true;}" +
            "for(var j=0;j<s.length;j++){if(h===s[j]||(h.length>s[j].length&&h.slice(-s[j].length-1)==='.'+s[j]))return true;}" +
            "return false;})(String(window.location.hostname||'').toLowerCase())"
    }

    private const val GM_SHIM = """
(function(){
  var prefix = 'panda_gm:';
  function storage(){ try { return window.localStorage; } catch (e) { return null; } }
  function readRaw(key){ var s = storage(); if (!s) return null; try { return s.getItem(prefix + key); } catch (e) { return null; } }
  window.GM_getValue = function(key, defaultValue){
    var raw = readRaw(String(key));
    if (raw === null || raw === undefined) return defaultValue;
    try { return JSON.parse(raw); } catch (e) { return raw; }
  };
  window.GM_setValue = function(key, value){
    try { var s = storage(); if (s) s.setItem(prefix + String(key), JSON.stringify(value)); } catch (e) {}
  };
  window.GM_deleteValue = function(key){ try { var s = storage(); if (s) s.removeItem(prefix + String(key)); } catch (e) {} };
  window.GM_addStyle = function(css){
    var style = document.createElement('style');
    style.textContent = String(css == null ? '' : css);
    (document.head || document.documentElement).appendChild(style);
    return style;
  };
  window.GM_openInTab = function(url){
    try { window.location.href = String(url); } catch (e) {}
    return { closed: false, close: function(){}, onclose: null };
  };
  window.GM_log = function(){ try { console.log.apply(console, arguments); } catch (e) {} };
  window.unsafeWindow = window;
  window.GM_info = { scriptHandler: 'PandaSiteBrowser', version: '1.0' };
})();
"""

    /**
     * Installs the document-start hook. Returns true when the page is handled by the
     * document-start path (also true when the script is disabled); false means the caller
     * should fall back to [injectNow] after page load.
     */
    fun install(webView: WebView, store: UserscriptStore): Boolean {
        val script = buildScript(store)
        if (script.isEmpty()) return true
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return false
        return runCatching {
            WebViewCompat.addDocumentStartJavaScript(webView, script, Collections.singleton("*"))
            true
        }.getOrDefault(false)
    }

    /** Fallback for WebViews without document-start injection support. */
    fun injectNow(webView: WebView, store: UserscriptStore) {
        val script = buildScript(store)
        if (script.isEmpty()) return
        runCatching { webView.evaluateJavascript(script, null) }
    }

    /** Builds the self-contained IIFE injected into the top-level document. */
    fun buildScript(store: UserscriptStore): String {
        if (!store.enabled()) return ""
        val userScript = store.current()
        if (userScript.isBlank()) return ""
        return buildScript(userScript, store.builtinJquery())
    }

    /** Testable core of [buildScript]: wraps [userScript] with the GM shim, jQuery and host guard. */
    internal fun buildScript(userScript: String, jquery: String): String {
        if (userScript.isBlank()) return ""
        val builder = StringBuilder(userScript.length + jquery.length + 4096)
        builder.append("(function(){")
        builder.append("if(window.top!==window.self||window.__pandaUserscriptInjected)return;")
        builder.append("window.__pandaUserscriptInjected=true;")
        val guard = hostGuardExpression(includeHosts(userScript))
        if (guard.isNotEmpty()) {
            // Only run the script on the sites its @include/@match rules list (e.g. video platforms,
            // not the VIP parse pages or unrelated sites the WebView happens to open).
            builder.append("if(!").append(guard).append(")return;")
        }
        builder.append("try{").append(GM_SHIM).append("}catch(e){console.error('[牛逼播放器] GM 初始化失败',e);}")
        if (JQUERY_REQUIRE.containsMatchIn(userScript) && jquery.isNotEmpty()) {
            // Shadow module/exports/define so UMD bundles always attach window.jQuery.
            builder.append("try{if(typeof window.jQuery!=='function'){(function(){var module,exports,define;\n")
            builder.append(jquery)
            builder.append("\n})();}}catch(e){console.error('[牛逼播放器] jQuery 加载失败',e);}")
        }
        builder.append("try{\n")
        builder.append(userScript)
        builder.append("\nwindow.__pandaUserscriptDone=true;")
        builder.append("}catch(e){console.error('[牛逼播放器] 脚本运行出错',e&&e.stack||e);window.__pandaUserscriptError=String(e&&e.stack||e);}")
        builder.append("})();")
        return builder.toString()
    }
}
package app.panda.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class UserscriptInjectorTest {
    private fun builtin(): String {
        val candidates = listOf(
            "src/main/assets/userscript/panda-vip.user.js",
            "app/src/main/assets/userscript/panda-vip.user.js",
            "android/app/src/main/assets/userscript/panda-vip.user.js",
        )
        val file = candidates.map(::File).firstOrNull { it.isFile }
            ?: error("找不到内置脚本资源：${candidates.joinToString()}")
        return file.readText(Charsets.UTF_8)
    }

    private fun covers(hosts: List<String>, host: String): Boolean = hosts.any {
        it == host || (it.startsWith("*.") && host.endsWith("." + it.removePrefix("*.")))
    }

    @Test
    fun builtinIncludeRulesCoverVideoSitesAndSkipParseHosts() {
        val hosts = UserscriptInjector.includeHosts(builtin())
        assertTrue(hosts.isNotEmpty())
        assertFalse("通配全部站点会让过滤失效", hosts.contains("*"))
        listOf(
            "m.iqiyi.com", "m.v.qq.com", "m.youku.com", "m.mgtv.com", "m.bilibili.com",
            "tv.sohu.com", "m.pptv.com", "www.le.com", "www.acfun.cn", "www.1905.com",
        ).forEach { assertTrue("应注入 $it", covers(hosts, it)) }
        listOf("aibox.eu.org", "jx.lxyy.club", "example.com").forEach {
            assertFalse("不应注入 $it", covers(hosts, it))
        }
    }

    @Test
    fun buildScriptAddsHostGuardShimAndDoneFlag() {
        val script = UserscriptInjector.buildScript(
            "// ==UserScript==\n// @include *://*.example.com/*\n// ==/UserScript==\nconsole.log('hi')",
            "/* jquery */",
        )
        assertTrue(script.contains("if(!(function(h){"))
        assertTrue(script.contains("s=[\"example.com\"]"))
        assertTrue(script.contains("window.GM_getValue"))
        assertTrue(script.contains("window.__pandaUserscriptDone=true"))
        assertTrue(script.contains("console.log('hi')"))
    }

    @Test
    fun scriptsWithoutIncludeRulesRunEverywhere() {
        assertEquals(emptyList<String>(), UserscriptInjector.includeHosts("console.log('plain')"))
        val script = UserscriptInjector.buildScript("console.log('plain')", "")
        assertFalse(script.contains("if(!(function(h){"))
        // @require jquery missing: jQuery bundle must not be inlined.
        assertFalse(script.contains("window.jQuery"))
    }

    @Test
    fun includeParsingHandlesExactHostsAndSubdomainWildcards() {
        val rule = "// ==UserScript==\n// @include *://v.qq.com/x/cover/*\n// @match *://*.iqiyi.com/v_*\n// ==/UserScript==\n"
        val hosts = UserscriptInjector.includeHosts(rule)
        assertEquals(listOf("v.qq.com", "*.iqiyi.com"), hosts)
        assertTrue(covers(hosts, "v.qq.com"))
        assertTrue(covers(hosts, "m.iqiyi.com"))
        assertFalse(covers(hosts, "m.v.qq.com"))
        assertFalse(covers(hosts, "notiqiyi.com"))
    }

    @Test
    fun builtinScriptEncodesPageUrlAndWatchesInSiteNavigation() {
        val script = builtin()
        assertTrue(script.contains("encodeURIComponent(window.location.href)"))
        assertTrue(script.contains("watchNavigation()"))
        assertTrue(script.contains("observePlayerContainer(container)"))
        assertTrue(script.contains("handlePlayerReplaced()"))
        assertTrue(script.contains("@version           3.5.0"))
    }

    @Test
    fun jqueryIsInlinedOnlyWhenRequired() {
        val withJquery = UserscriptInjector.buildScript(
            "// ==UserScript==\n// @require https://cdn.example.com/jquery.min.js\n// ==/UserScript==\nconsole.log('x')",
            "/*FAKE_JQUERY_BODY*/",
        )
        assertTrue(withJquery.contains("/*FAKE_JQUERY_BODY*/"))
        assertTrue(withJquery.contains("var module,exports,define;"))
    }
}
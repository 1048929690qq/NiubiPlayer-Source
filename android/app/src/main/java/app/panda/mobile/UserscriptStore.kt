package app.panda.mobile

import android.content.Context
import java.io.File
import java.nio.charset.StandardCharsets

data class UserscriptSnapshot(val text: String, val custom: Boolean, val enabled: Boolean)

/**
 * Built-in userscript storage. The APK ships the default script in assets/userscript/;
 * user edits live in a private plain-text file so they survive app restarts.
 */
class UserscriptStore(context: Context) {
    private val appContext = context.applicationContext
    private val customFile = File(File(appContext.filesDir, "panda-storage"), "userscript.user.js")
    private val prefs = appContext.getSharedPreferences("panda_userscript", Context.MODE_PRIVATE)

    fun builtin(): String = readAsset(BUILTIN_ASSET).orEmpty()

    fun builtinJquery(): String = readAsset(JQUERY_ASSET).orEmpty()

    fun custom(): String? = try {
        if (customFile.isFile) customFile.readText(StandardCharsets.UTF_8).takeIf { it.isNotBlank() } else null
    } catch (_: Exception) {
        null
    }

    fun current(): String = custom() ?: builtin()

    fun isCustom(): Boolean = custom() != null

    fun enabled(): Boolean = prefs.getBoolean(KEY_ENABLED, true)

    fun setEnabled(value: Boolean) {
        prefs.edit().putBoolean(KEY_ENABLED, value).apply()
    }

    fun snapshot(): UserscriptSnapshot = UserscriptSnapshot(current(), isCustom(), enabled())

    /** Saves user edits atomically; returns false when the text is empty or over the size limit. */
    fun save(text: String): Boolean {
        if (text.isBlank()) return false
        if (text.toByteArray(StandardCharsets.UTF_8).size > MAX_BYTES) return false
        return try {
            val dir = customFile.parentFile
            if (dir != null && !dir.isDirectory && !dir.mkdirs()) return false
            val tmp = File.createTempFile("userscript-", ".tmp", dir)
            try {
                tmp.writeText(text, StandardCharsets.UTF_8)
                if (!tmp.renameTo(customFile)) {
                    customFile.delete()
                    if (!tmp.renameTo(customFile)) return false
                }
                true
            } finally {
                tmp.delete()
            }
        } catch (_: Exception) {
            false
        }
    }

    fun reset(): Boolean = try {
        !customFile.exists() || customFile.delete()
    } catch (_: Exception) {
        false
    }

    private fun readAsset(path: String): String? = try {
        appContext.assets.open(path).use { it.readBytes().toString(StandardCharsets.UTF_8) }
    } catch (_: Exception) {
        null
    }

    companion object {
        const val MAX_BYTES = 2 * 1024 * 1024
        private const val KEY_ENABLED = "enabled"
        private const val BUILTIN_ASSET = "userscript/panda-vip.user.js"
        private const val JQUERY_ASSET = "userscript/jquery.min.js"
    }
}
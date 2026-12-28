package app.panda.mobile

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import com.google.gson.Gson
import com.google.gson.JsonObject
import okhttp3.Call
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.security.MessageDigest
import java.util.Locale
import java.util.concurrent.TimeUnit

/**
 * Android in-app updater.
 *
 * Download: POST /__panda/update/download {name, version, url, size, sha256}
 *   - HTTPS only, app-private filesDir/updates, HTTP Range resume, retry, SHA-256 + size verification.
 * Status: GET /__panda/update/status -> {status, name, version, transferred, total, error}
 * Install: POST /__panda/update/install -> {status: launched | permission | error}
 * Cancel: POST /__panda/update/cancel (keeps the partial file so the next attempt resumes)
 * Clear: POST /__panda/update/clear
 */
class AppUpdater(private val context: Context) {
    private data class Pending(
        val name: String = "",
        val version: String = "",
        val sha256: String = "",
        val url: String = "",
        val size: Long = 0L,
    )

    private val gson = Gson()
    private val lock = Any()
    private val dir = File(context.filesDir, "updates").apply { mkdirs() }
    private val pendingFile = File(dir, "pending.json")

    /** idle | downloading | ready | error */
    private var status: String = "idle"
    private var name: String = ""
    private var version: String = ""
    private var sha256: String = ""
    private var url: String = ""
    private var expectedSize: Long = 0L
    private var total: Long = 0L
    private var transferred: Long = 0L
    private var error: String? = null
    private var generation: Long = 0L
    private var call: Call? = null

    private val client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .followRedirects(true)
        .followSslRedirects(true)
        .build()

    init {
        restoreLocked()
    }

    /** Recovers a verified package or a partial download from a previous app session. */
    private fun restoreLocked() {
        runCatching {
            if (!pendingFile.isFile) return@runCatching
            val pending = gson.fromJson(pendingFile.readText(), Pending::class.java) ?: return@runCatching
            if (pending.name.isEmpty()) return@runCatching
            val apk = File(dir, pending.name)
            val part = File(dir, pending.name + ".part")
            name = pending.name
            version = pending.version
            sha256 = pending.sha256
            url = pending.url
            expectedSize = pending.size
            when {
                apk.isFile && apk.length() > 0L && (pending.size <= 0L || apk.length() == pending.size) -> {
                    status = "ready"
                    total = apk.length()
                    transferred = total
                }
                part.isFile && part.length() > 0L -> {
                    status = "idle"
                    transferred = part.length()
                    total = pending.size
                }
            }
        }
    }

    fun status(): JsonObject = synchronized(lock) { statusJsonLocked() }

    fun download(json: JsonObject): JsonObject {
        val rawName = json.optString("name").trim()
        val rawUrl = json.optString("url").trim()
        val rawSha = json.optString("sha256").trim().lowercase(Locale.US).removePrefix("sha256:")
        val wantedSize = json.optLong("size", 0L).coerceAtLeast(0L)
        val wantedVersion = json.optString("version").trim()

        val safeName = sanitizeApkName(rawName)
            ?: return errorJson("安装包名称无效")
        if (!Regex("^[0-9a-f]{64}$").matches(rawSha)) return errorJson("缺少安装包校验值")
        val parsed = rawUrl.toHttpUrlOrNull() ?: return errorJson("更新地址无效")
        if (!parsed.scheme.equals("https", ignoreCase = true)) return errorJson("更新地址必须使用 HTTPS")

        synchronized(lock) {
            if (status == "downloading") return statusJsonLocked()
            val dest = File(dir, safeName)
            if (status == "ready" && name == safeName && sha256 == rawSha && dest.isFile && dest.length() > 0L) {
                return statusJsonLocked()
            }
            if (name != safeName || sha256 != rawSha) {
                // Different target: discard anything left from the previous package.
                dir.listFiles()?.forEach { it.deleteRecursively() }
            }
            val part = File(dir, "$safeName.part")
            if (wantedSize > 0L && part.isFile && part.length() >= wantedSize) part.delete()
            if (dest.isFile) dest.delete()

            name = safeName
            version = wantedVersion
            sha256 = rawSha
            url = parsed.toString()
            expectedSize = wantedSize
            total = if (wantedSize > 0L) wantedSize else if (part.isFile) part.length() else 0L
            transferred = if (part.isFile) part.length() else 0L
            error = null
            status = "downloading"
            val gen = ++generation
            writePendingLocked()
            Thread({ worker(gen, safeName, parsed.toString(), rawSha, wantedSize) }, "panda-updater").apply {
                isDaemon = true
                start()
            }
            return statusJsonLocked()
        }
    }

    fun cancel(): JsonObject = synchronized(lock) {
        if (status == "downloading") {
            generation++
            call?.cancel()
            call = null
            status = if (File(dir, "$name.part").isFile) "idle" else "idle"
            error = null
            // Keep transferred/total so the UI can show the paused partial size; next download resumes.
        }
        statusJsonLocked()
    }

    fun clear(): JsonObject = synchronized(lock) {
        if (status == "downloading") {
            generation++
            call?.cancel()
            call = null
        }
        status = "idle"
        name = ""
        version = ""
        sha256 = ""
        url = ""
        expectedSize = 0L
        total = 0L
        transferred = 0L
        error = null
        runCatching { dir.listFiles()?.forEach { it.deleteRecursively() } }
        statusJsonLocked()
    }

    fun install(): JsonObject = synchronized(lock) {
        if (status != "ready" || name.isEmpty()) return resultJson("error", "安装包尚未就绪")
        val file = File(dir, name)
        if (!file.isFile || file.length() == 0L) return resultJson("error", "安装包不存在")
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !context.packageManager.canRequestPackageInstalls()) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                runCatching {
                    val intent = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}"))
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    context.startActivity(intent)
                }
            }
            return resultJson("permission")
        }
        return try {
            val uri = FileProvider.getUriForFile(context, "${context.packageName}.updates", file)
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            resultJson("launched")
        } catch (e: Exception) {
            resultJson("error", e.message ?: "无法启动系统安装程序")
        }
    }

    private fun worker(gen: Long, target: String, sourceUrl: String, expectedSha: String, expectedBytes: Long) {
        val part = File(dir, "$target.part")
        val dest = File(dir, target)
        var attempt = 0
        while (true) {
            if (!isCurrent(gen)) return
            val existing = if (part.isFile) part.length() else 0L
            val builder = Request.Builder()
                .url(sourceUrl)
                .header("User-Agent", "NiuBiPlayer-Updater/1.0")
                .header("Accept", "application/octet-stream")
            if (existing > 0L) builder.header("Range", "bytes=$existing-")
            val requestCall = client.newCall(builder.build())
            synchronized(lock) {
                if (generation != gen || status != "downloading") return
                call = requestCall
            }
            try {
                requestCall.execute().use { response ->
                    if (!isCurrent(gen)) return
                    if (response.code == 416 && existing > 0L) {
                        // Partial file already covers the resource; verify below.
                    } else {
                        if (!response.isSuccessful) throw IOException("HTTP ${response.code}")
                        val append = existing > 0L && response.code == 206
                        if (existing > 0L && !append) part.delete()
                        val body = response.body ?: throw IOException("下载响应为空")
                        val length = body.contentLength()
                        var written = if (append) part.length() else 0L
                        val expectedTotal = when {
                            length > 0L -> written + length
                            expectedBytes > 0L -> expectedBytes
                            else -> 0L
                        }
                        synchronized(lock) {
                            if (generation == gen) {
                                total = expectedTotal
                                transferred = written
                            }
                        }
                        FileOutputStream(part, append).use { out ->
                            body.byteStream().use { input ->
                                val buffer = ByteArray(64 * 1024)
                                while (true) {
                                    if (!isCurrent(gen)) return
                                    val n = input.read(buffer)
                                    if (n <= 0) break
                                    out.write(buffer, 0, n)
                                    written += n
                                    synchronized(lock) {
                                        if (generation == gen) transferred = written
                                    }
                                }
                            }
                        }
                        val expectedAfterWrite = if (append) existing + length else length
                        if (length > 0L && written < expectedAfterWrite) throw IOException("下载中断")
                    }
                }
                if (!isCurrent(gen)) return
                val downloaded = part.length()
                if (downloaded <= 0L) throw IOException("安装包为空")
                if (expectedBytes > 0L && downloaded != expectedBytes) throw IOException("安装包大小不一致")
                val digest = sha256(part)
                if (!digest.equals(expectedSha, ignoreCase = true)) {
                    part.delete()
                    throw IOException("安装包校验失败")
                }
                if (dest.exists()) dest.delete()
                if (!part.renameTo(dest)) {
                    part.copyTo(dest, overwrite = true)
                    part.delete()
                }
                synchronized(lock) {
                    if (generation != gen) return
                    status = "ready"
                    transferred = dest.length()
                    total = dest.length()
                    error = null
                    writePendingLocked()
                }
                return
            } catch (e: Exception) {
                if (!isCurrent(gen)) return
                attempt++
                val message = e.message ?: "网络错误"
                val clientError = message.startsWith("HTTP 4") && message != "HTTP 408" && message != "HTTP 429"
                if (attempt >= 3 || clientError) {
                    synchronized(lock) {
                        if (generation == gen) {
                            status = "error"
                            error = message
                        }
                    }
                    return
                }
                try {
                    Thread.sleep(800L * attempt)
                } catch (_: InterruptedException) {
                    return
                }
            }
        }
    }

    private fun isCurrent(gen: Long): Boolean = synchronized(lock) { generation == gen && status == "downloading" }

    private fun sanitizeApkName(raw: String): String? {
        if (raw.isEmpty() || raw.length > 96) return null
        val base = raw.substringAfterLast('/').substringAfterLast('\\')
        if (!base.endsWith(".apk", ignoreCase = true)) return null
        if (!base.all { it.isLetterOrDigit() || it == '.' || it == '-' || it == '_' }) return null
        if (base.startsWith(".")) return null
        return base
    }

    private fun sha256(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val n = input.read(buffer)
                if (n <= 0) break
                digest.update(buffer, 0, n)
            }
        }
        return digest.digest().joinToString("") { String.format(Locale.US, "%02x", it) }
    }

    private fun writePendingLocked() {
        runCatching {
            dir.mkdirs()
            pendingFile.writeText(gson.toJson(Pending(name = name, version = version, sha256 = sha256, url = url, size = expectedSize)))
        }
    }

    private fun statusJsonLocked(): JsonObject = JsonObject().apply {
        addProperty("status", status)
        if (name.isNotEmpty()) addProperty("name", name)
        if (version.isNotEmpty()) addProperty("version", version)
        addProperty("transferred", transferred)
        addProperty("total", total)
        if (status == "error" && error != null) addProperty("error", error)
    }

    private fun errorJson(message: String): JsonObject = resultJson("error", message)

    private fun resultJson(statusValue: String, message: String? = null): JsonObject = JsonObject().apply {
        addProperty("status", statusValue)
        if (message != null) addProperty("error", message)
    }

    private fun JsonObject.optString(key: String): String = runCatching {
        get(key)?.takeIf { !it.isJsonNull && it.isJsonPrimitive }?.asString.orEmpty()
    }.getOrDefault("")

    private fun JsonObject.optLong(key: String, fallback: Long): Long = runCatching {
        get(key)?.takeIf { !it.isJsonNull && it.isJsonPrimitive }?.asLong ?: fallback
    }.getOrDefault(fallback)
}
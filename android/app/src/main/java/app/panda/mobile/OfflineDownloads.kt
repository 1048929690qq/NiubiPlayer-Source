package app.panda.mobile

import com.google.gson.Gson
import com.google.gson.JsonArray
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.google.gson.reflect.TypeToken
import okhttp3.Call
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.util.Locale
import java.util.UUID
import java.util.concurrent.TimeUnit

/** One remote resource (HLS segment, key, init map or a single mp4) that belongs to an offline download. */
data class PlanItem(
    var file: String = "",
    var url: String = "",
    var headers: Map<String, String> = emptyMap(),
    var range: String? = null,
)

/** The fully parsed download manifest stored next to the task files as plan.json. */
data class DownloadPlan(
    var kind: String = "file",
    var entry: String = "",
    var items: List<PlanItem> = emptyList(),
)

/** Metadata and live progress of one offline download task. */
data class DownloadTaskInfo(
    var id: String = "",
    var workId: String = "",
    var title: String = "",
    var episode: Int = 1,
    var episodeTitle: String? = null,
    var poster: String? = null,
    var quality: String? = null,
    var format: String = "hls",
    var sourceKey: String? = null,
    var duration: Double? = null,
    var url: String = "",
    /** queued | downloading | paused | completed | failed */
    var status: String = "queued",
    var done: Int = 0,
    var total: Int = 0,
    var bytes: Long = 0L,
    var totalBytes: Long = 0L,
    var error: String? = null,
    var createdAt: Long = 0L,
    var completedAt: Long? = null,
    var entry: String? = null,
)

object DownloadHub {
    private val managers = HashMap<String, DownloadManager>()

    fun get(root: File): DownloadManager = synchronized(managers) {
        val key = root.absolutePath
        managers.getOrPut(key) { DownloadManager(root) }
    }
}

/**
 * Downloads a playback that is currently playing in the app into app-private storage.
 *
 * The player hands us the loopback playback URL (a local proxy playlist or a proxied mp4).
 * [DownloadPlanner] snapshots the playlists and decodes every proxied segment URL back into
 * its origin URL + headers, so the task survives app restarts and plays back later from
 * /__panda/offline/ without any network access.
 */
class DownloadManager(private val root: File) {
    private val gson = Gson()
    private val lock = Any()
    private val indexFile = File(root, "index.json")
    private val tasks = LinkedHashMap<String, DownloadTaskInfo>()
    private val runners = HashSet<String>()
    private val activeCalls = HashMap<String, Call>()
    private val persistedAt = HashMap<String, Long>()

    private val client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .writeTimeout(15, TimeUnit.SECONDS)
        .followRedirects(true)
        .followSslRedirects(true)
        .retryOnConnectionFailure(true)
        .build()

    init {
        root.mkdirs()
        runCatching {
            if (indexFile.isFile) {
                val type = object : TypeToken<List<DownloadTaskInfo>>() {}.type
                val stored: List<DownloadTaskInfo>? = gson.fromJson(indexFile.readText(), type)
                stored?.forEach { task ->
                    if (task.id.isEmpty()) return@forEach
                    if (task.status == "downloading" || task.status == "queued") task.status = "paused"
                    tasks[task.id] = task
                }
            }
        }
    }

    fun snapshot(origin: String, token: String): JsonObject = synchronized(lock) {
        val array = JsonArray()
        tasks.values.sortedByDescending { it.createdAt }.forEach { array.add(taskJsonLocked(it, origin, token)) }
        JsonObject().apply { add("tasks", array) }
    }

    /** Builds the download plan from the local playback URL and starts downloading. Returns task JSON + existed. */
    fun add(input: JsonObject, origin: String, token: String, playlist: (String) -> String?): Pair<JsonObject, Boolean> {
        val workId = input.string("workId").trim()
        val title = input.string("title").trim()
        val url = input.string("url").trim()
        val episode = input.long("episode")?.toInt() ?: 1
        if (workId.isEmpty() || title.isEmpty() || url.isEmpty() || episode < 1) throw IOException("下载参数不完整")
        val originUrl = origin.toHttpUrlOrNull() ?: throw IOException("播放地址无效")
        val playbackUrl = url.toHttpUrlOrNull() ?: throw IOException("播放地址无效")
        if (playbackUrl.host != originUrl.host || playbackUrl.port != originUrl.port) throw IOException("播放地址无效")

        synchronized(lock) {
            val existing = tasks.values.firstOrNull { it.workId == workId && it.episode == episode && it.status != "failed" }
            if (existing != null) return taskJsonLocked(existing, origin, token) to true
            tasks.values.filter { it.workId == workId && it.episode == episode }.forEach { stale ->
                tasks.remove(stale.id)
                File(root, stale.id).deleteRecursively()
            }
            val id = UUID.randomUUID().toString().replace("-", "")
            val dir = File(root, id).apply { mkdirs() }
            val plan = DownloadPlanner.build(url, originUrl, token, playlist, dir)
            File(dir, "plan.json").writeText(gson.toJson(plan))
            val task = DownloadTaskInfo(
                id = id,
                workId = workId,
                title = title.take(200),
                episode = episode,
                episodeTitle = input.string("episodeTitle").trim().take(200).ifEmpty { null },
                poster = input.string("poster").trim().take(2048).ifEmpty { null },
                quality = input.string("quality").trim().take(16).ifEmpty { null },
                format = input.string("format").trim().ifEmpty { if (plan.kind == "hls") "hls" else "mp4" },
                sourceKey = input.string("sourceKey").trim().take(200).ifEmpty { null },
                duration = input.double("duration"),
                url = url,
                status = "queued",
                done = 0,
                total = plan.items.size,
                bytes = 0L,
                totalBytes = 0L,
                createdAt = System.currentTimeMillis(),
                entry = plan.entry,
            )
            tasks[id] = task
            persistLocked()
            startRunnerLocked(id)
            return taskJsonLocked(task, origin, token) to false
        }
    }

    fun action(id: String, action: String, origin: String, token: String): JsonObject {
        synchronized(lock) {
            val task = tasks[id]
            if (task != null) {
                when (action) {
                    "pause" -> if (task.status == "downloading" || task.status == "queued") {
                        task.status = "paused"
                        persistLocked()
                        activeCalls.remove(id)?.cancel()
                    }
                    "resume", "retry" -> if (task.status == "paused" || task.status == "failed") {
                        task.status = "downloading"
                        task.error = null
                        persistLocked()
                        startRunnerLocked(id)
                    }
                    "delete", "cancel" -> {
                        tasks.remove(id)
                        activeCalls.remove(id)?.cancel()
                        deleteAsync(File(root, id))
                        persistLocked()
                    }
                }
            }
        }
        return snapshot(origin, token)
    }

    private fun deleteAsync(dir: File) {
        Thread {
            repeat(6) {
                if (!dir.exists() || dir.deleteRecursively()) return@Thread
                try { Thread.sleep(150) } catch (_: InterruptedException) { return@Thread }
            }
        }.apply { isDaemon = true; start() }
    }

    private fun taskJsonLocked(task: DownloadTaskInfo, origin: String, token: String): JsonObject {
        val json = gson.toJsonTree(task).asJsonObject
        if (task.status == "completed" && !task.entry.isNullOrEmpty()) {
            json.addProperty("playUrl", "$origin/__panda/offline/$token/${task.id}/${task.entry}")
        }
        return json
    }

    private fun JsonObject.string(key: String): String = runCatching {
        get(key)?.takeIf { !it.isJsonNull && it.isJsonPrimitive }?.asString.orEmpty()
    }.getOrDefault("")

    private fun JsonObject.long(key: String): Long? = runCatching {
        get(key)?.takeIf { !it.isJsonNull && it.isJsonPrimitive }?.asLong
    }.getOrNull()

    private fun JsonObject.double(key: String): Double? = runCatching {
        get(key)?.takeIf { !it.isJsonNull && it.isJsonPrimitive }?.asDouble
    }.getOrNull()

    private fun persistLocked() {
        runCatching {
            root.mkdirs()
            val tmp = File(root, "index.json.tmp")
            tmp.writeText(gson.toJson(tasks.values.toList()))
            if (indexFile.exists()) indexFile.delete()
            if (!tmp.renameTo(indexFile)) {
                tmp.copyTo(indexFile, overwrite = true)
                tmp.delete()
            }
        }
    }

    private fun startRunnerLocked(id: String) {
        if (!runners.add(id)) {
            // A runner is still unwinding after a pause; resume it once it exits.
            val task = tasks[id] ?: return
            if (task.status == "downloading") return
            return
        }
        val task = tasks[id] ?: run { runners.remove(id); return }
        task.status = "downloading"
        persistLocked()
        Thread({ runTask(id) }, "panda-download-$id").apply {
            isDaemon = true
            start()
        }
    }

    private fun isActive(task: DownloadTaskInfo): Boolean = synchronized(lock) {
        tasks[task.id] === task && task.status == "downloading"
    }

    private fun fail(task: DownloadTaskInfo, message: String) {
        synchronized(lock) {
            if (tasks[task.id] !== task || task.status != "downloading") return
            task.status = "failed"
            task.error = message
            persistLocked()
        }
    }

    private fun throttledPersist(task: DownloadTaskInfo, force: Boolean = false) {
        val now = System.currentTimeMillis()
        val last = persistedAt[task.id] ?: 0L
        if (!force && now - last < 1200L) return
        persistedAt[task.id] = now
        synchronized(lock) { if (tasks[task.id] === task) persistLocked() }
    }

    private fun runTask(id: String) {
        val task = synchronized(lock) { tasks[id] }
        try {
            if (task == null) return
            val dir = File(root, id)
            val plan = try {
                gson.fromJson(File(dir, "plan.json").readText(), DownloadPlan::class.java)
            } catch (_: Exception) {
                fail(task, "下载信息已损坏，请删除后重新下载")
                return
            }
            if (plan.kind == "file") {
                val item = plan.items.firstOrNull() ?: run { fail(task, "下载内容为空"); return }
                val dest = File(dir, item.file)
                if (downloadSingleFile(task, item, dest)) {
                    synchronized(lock) {
                        if (tasks[id] !== task) return
                        task.done = 1
                        task.total = 1
                        task.bytes = dest.length()
                        task.totalBytes = dest.length()
                        task.status = "completed"
                        task.completedAt = System.currentTimeMillis()
                        persistLocked()
                    }
                }
                return
            }

            // HLS: every plan item is one segment / key / init file.
            var done = plan.items.count { item -> File(dir, item.file).let { it.isFile && it.length() > 0 } }
            synchronized(lock) {
                task.total = plan.items.size
                task.done = done
                task.bytes = plan.items.sumOf { item -> File(dir, item.file).let { if (it.isFile) it.length() else 0L } }
                task.totalBytes = 0L
            }
            for (item in plan.items) {
                if (!isActive(task)) return
                val dest = File(dir, item.file)
                if (dest.isFile && dest.length() > 0) continue
                if (!downloadSegment(task, item, dest)) return
                done++
                synchronized(lock) {
                    if (tasks[id] !== task) return
                    task.done = done
                    task.bytes += dest.length()
                    persistLocked()
                }
            }
            synchronized(lock) {
                if (tasks[id] !== task) return
                task.done = plan.items.size
                task.total = plan.items.size
                task.status = "completed"
                task.completedAt = System.currentTimeMillis()
                persistLocked()
            }
        } finally {
            var resume = false
            synchronized(lock) {
                runners.remove(id)
                val current = tasks[id]
                if (current != null && current.status == "downloading") resume = true
            }
            if (resume) startRunnerLocked(id)
        }
    }

    private fun downloadSegment(task: DownloadTaskInfo, item: PlanItem, dest: File): Boolean {
        val part = File(dest.parentFile, dest.name + ".part")
        var attempt = 0
        while (attempt < 3) {
            if (!isActive(task)) return false
            val call = buildCall(task, item, null)
            synchronized(lock) {
                if (!isActive(task)) return false
                activeCalls[task.id] = call
            }
            try {
                call.execute().use { response ->
                    if (!response.isSuccessful) throw IOException("HTTP ${response.code}")
                    val body = response.body ?: throw IOException("服务器无响应内容")
                    FileOutputStream(part).use { out ->
                        body.byteStream().use { input ->
                            val buffer = ByteArray(32 * 1024)
                            while (true) {
                                val n = input.read(buffer)
                                if (n <= 0) break
                                out.write(buffer, 0, n)
                            }
                        }
                    }
                }
                if (!part.isFile || part.length() == 0L) throw IOException("下载内容为空")
                if (dest.exists()) dest.delete()
                if (!part.renameTo(dest)) {
                    part.copyTo(dest, overwrite = true)
                    part.delete()
                }
                return true
            } catch (e: Exception) {
                part.delete()
                if (!isActive(task)) return false
                attempt++
                if (attempt >= 3) {
                    fail(task, "分片下载失败（${e.message ?: "网络错误"}）")
                    return false
                }
                try { Thread.sleep(500L * attempt) } catch (_: InterruptedException) { return false }
            } finally {
                synchronized(lock) { if (activeCalls[task.id] === call) activeCalls.remove(task.id) }
            }
        }
        return false
    }

    /** Streams a single mp4 into video.mp4.part, resuming with HTTP Range when possible. */
    private fun downloadSingleFile(task: DownloadTaskInfo, item: PlanItem, dest: File): Boolean {
        val part = File(dest.parentFile, dest.name + ".part")
        var attempt = 0
        while (attempt < 3) {
            if (!isActive(task)) return false
            val existing = if (part.isFile) part.length() else 0L
            val call = buildCall(task, item, if (existing > 0) "bytes=$existing-" else null)
            synchronized(lock) {
                if (!isActive(task)) return false
                activeCalls[task.id] = call
            }
            try {
                call.execute().use { response ->
                    if (response.code == 416 && existing > 0) {
                        // The partial file already holds the whole resource.
                        return finalizeFile(task, part, dest)
                    }
                    if (!response.isSuccessful) throw IOException("HTTP ${response.code}")
                    val append = existing > 0 && response.code == 206
                    if (existing > 0 && !append) part.delete()
                    val body = response.body ?: throw IOException("服务器无响应内容")
                    val contentLength = body.contentLength()
                    var written = if (append) part.length() else 0L
                    val total = if (contentLength > 0) written + contentLength else 0L
                    synchronized(lock) {
                        if (tasks[task.id] === task) {
                            task.total = 1
                            task.done = 0
                            task.totalBytes = total
                            task.bytes = written
                        }
                    }
                    FileOutputStream(part, append).use { out ->
                        body.byteStream().use { input ->
                            val buffer = ByteArray(64 * 1024)
                            while (true) {
                                if (!isActive(task)) return false
                                val n = input.read(buffer)
                                if (n <= 0) break
                                out.write(buffer, 0, n)
                                written += n
                                synchronized(lock) {
                                    if (tasks[task.id] === task) {
                                        task.bytes = written
                                        if (task.totalBytes > 0) task.done = if (written >= task.totalBytes) 1 else 0
                                    }
                                }
                                throttledPersist(task)
                            }
                        }
                    }
                    if (contentLength > 0 && written < (if (append) existing + contentLength else contentLength)) throw IOException("下载中断")
                    return finalizeFile(task, part, dest)
                }
            } catch (e: Exception) {
                if (!isActive(task)) return false
                attempt++
                if (attempt >= 3) {
                    fail(task, "视频下载失败（${e.message ?: "网络错误"}）")
                    return false
                }
                try { Thread.sleep(800L * attempt) } catch (_: InterruptedException) { return false }
            } finally {
                synchronized(lock) { if (activeCalls[task.id] === call) activeCalls.remove(task.id) }
            }
        }
        return false
    }

    private fun finalizeFile(task: DownloadTaskInfo, part: File, dest: File): Boolean {
        if (!part.isFile || part.length() == 0L) {
            fail(task, "下载内容为空")
            return false
        }
        if (dest.exists()) dest.delete()
        if (!part.renameTo(dest)) {
            part.copyTo(dest, overwrite = true)
            part.delete()
        }
        synchronized(lock) {
            if (tasks[task.id] !== task) return true
            task.totalBytes = dest.length()
            task.bytes = dest.length()
        }
        return true
    }

    private fun buildCall(task: DownloadTaskInfo, item: PlanItem, range: String?): Call {
        val builder = Request.Builder().url(item.url)
        var hasAgent = false
        for ((key, value) in item.headers) {
            if (key.equals("user-agent", ignoreCase = true)) hasAgent = true
            builder.header(key, value)
        }
        if (!hasAgent) builder.header("User-Agent", DownloadPlanner.DEFAULT_UA)
        if (range != null) builder.header("Range", range)
        else item.range?.let { builder.header("Range", it) }
        return client.newCall(builder.build())
    }
}

/** Resolves the loopback proxy playback URL into a concrete list of remote resources. */
object DownloadPlanner {
    const val DEFAULT_UA = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36"
    private val URI_ATTR = Regex("URI=\"([^\"]*)\"")

    private class Accumulator {
        val items = mutableListOf<PlanItem>()
        val playlistByLocal = LinkedHashMap<String, String>()
        val localByPlaylist = LinkedHashMap<String, String>()
    }

    fun build(playbackUrl: String, origin: HttpUrl, token: String, playlist: (String) -> String?, dir: File): DownloadPlan {
        val url = playbackUrl.toHttpUrlOrNull() ?: throw IOException("播放地址无效")
        val path = url.encodedPath
        if (path.startsWith("/__panda/playlist/")) {
            val acc = Accumulator()
            val entry = snapshotPlaylist(url, origin, token, playlist, acc, 0)
            acc.playlistByLocal.forEach { (name, text) -> File(dir, name).writeText(text) }
            if (acc.items.isEmpty()) throw IOException("播放列表为空")
            return DownloadPlan(kind = "hls", entry = entry, items = acc.items)
        }
        if (path.startsWith("/__panda/seg/")) {
            val spec = proxySpec(url, origin) ?: throw IOException("无法解析播放地址")
            return DownloadPlan(kind = "file", entry = "video.mp4", items = listOf(PlanItem(file = "video.mp4", url = spec.first, headers = spec.second)))
        }
        throw IOException("暂不支持下载该来源")
    }

    private fun snapshotPlaylist(
        localUrl: HttpUrl,
        origin: HttpUrl,
        token: String,
        playlist: (String) -> String?,
        acc: Accumulator,
        depth: Int,
    ): String {
        if (depth > 3) throw IOException("播放列表层级过深")
        val prefix = "/__panda/playlist/$token/"
        val path = localUrl.encodedPath
        if (!path.startsWith(prefix)) throw IOException("播放列表已失效，请重新播放后再下载")
        val id = path.removePrefix(prefix).removeSuffix(".m3u8")
        acc.localByPlaylist[id]?.let { return it }
        val text = playlist(id) ?: throw IOException("播放列表已失效，请重新播放后再下载")
        val localName = "p${acc.playlistByLocal.size}.m3u8"
        acc.localByPlaylist[id] = localName
        acc.playlistByLocal[localName] = ""

        val out = StringBuilder()
        val lines = text.split("\n")
        var pendingRange: LongArray? = null
        val rangeCursor = HashMap<String, Long>()
        for (rawLine in lines) {
            val line = rawLine.trimEnd('\r').trim()
            if (line.isEmpty()) continue
            if (line.startsWith("#")) {
                when {
                    line.startsWith("#EXT-X-BYTERANGE:") -> {
                        val spec = line.substringAfter("#EXT-X-BYTERANGE:").trim()
                        val length = spec.substringBefore('@').toLongOrNull() ?: 0L
                        val offset = spec.substringAfter('@', "").toLongOrNull()
                        if (length > 0) pendingRange = longArrayOf(length, offset ?: -1L) else pendingRange = null
                    }
                    line.startsWith("#EXT-X-KEY:") || line.startsWith("#EXT-X-SESSION-KEY:") -> {
                        out.append(replaceUri(line) { uri -> materialize(uri, origin, token, playlist, acc, "k", ".key", false, depth) }).append('\n')
                    }
                    line.startsWith("#EXT-X-MAP:") -> {
                        out.append(replaceUri(line) { uri -> materialize(uri, origin, token, playlist, acc, "i", ".mp4", false, depth) }).append('\n')
                    }
                    line.startsWith("#EXT-X-MEDIA:") || line.startsWith("#EXT-X-I-FRAME-STREAM-INF:") -> {
                        out.append(replaceUri(line) { uri -> materialize(uri, origin, token, playlist, acc, "p", ".m3u8", true, depth) }).append('\n')
                    }
                    else -> out.append(line).append('\n')
                }
                continue
            }
            val resolved = resolveLocal(line, origin) ?: throw IOException("播放列表包含无法下载的地址")
            if (resolved.encodedPath.startsWith("/__panda/playlist/")) {
                val nested = snapshotPlaylist(resolved, origin, token, playlist, acc, depth + 1)
                out.append(nested).append('\n')
                pendingRange = null
                continue
            }
            val spec = proxySpec(resolved, origin) ?: throw IOException("播放列表包含无法下载的地址")
            val itemName = "s${acc.items.size + 1}.ts"
            var rangeHeader: String? = null
            pendingRange?.let { range ->
                val length = range[0]
                val offset = range[1]
                val start = if (offset >= 0) offset else (rangeCursor[spec.first] ?: 0L)
                rangeCursor[spec.first] = start + length
                rangeHeader = "bytes=$start-${start + length - 1}"
            }
            pendingRange = null
            acc.items.add(PlanItem(file = itemName, url = spec.first, headers = spec.second, range = rangeHeader))
            out.append(itemName).append('\n')
        }
        acc.playlistByLocal[localName] = out.toString()
        return localName
    }

    private fun replaceUri(line: String, transform: (String) -> String): String =
        URI_ATTR.replace(line) { match ->
            val uri = match.groupValues[1]
            val replaced = if (uri.startsWith("data:", ignoreCase = true)) uri else transform(uri)
            "URI=\"$replaced\""
        }

    private fun materialize(
        rawUri: String,
        origin: HttpUrl,
        token: String,
        playlist: (String) -> String?,
        acc: Accumulator,
        prefix: String,
        ext: String,
        allowPlaylist: Boolean,
        depth: Int,
    ): String {
        if (rawUri.startsWith("data:", ignoreCase = true)) return rawUri
        val resolved = resolveLocal(rawUri, origin) ?: throw IOException("播放列表包含无法下载的地址")
        if (resolved.encodedPath.startsWith("/__panda/playlist/")) {
            if (!allowPlaylist) throw IOException("暂不支持加密播放列表下载")
            return snapshotPlaylist(resolved, origin, token, playlist, acc, depth + 1)
        }
        val spec = proxySpec(resolved, origin) ?: throw IOException("播放列表包含无法下载的地址")
        val name = "$prefix${acc.items.size + 1}$ext"
        acc.items.add(PlanItem(file = name, url = spec.first, headers = spec.second))
        return name
    }

    private fun resolveLocal(raw: String, origin: HttpUrl): HttpUrl? {
        if (raw.startsWith("http://", ignoreCase = true) || raw.startsWith("https://", ignoreCase = true)) {
            val parsed = raw.toHttpUrlOrNull() ?: return null
            return if (parsed.host == origin.host && parsed.port == origin.port) parsed else null
        }
        if (raw.startsWith("/")) return origin.resolve(raw)
        return null
    }

    /** Decodes /__panda/seg/... back into the upstream URL and the headers the proxy would send. */
    private fun proxySpec(url: HttpUrl, origin: HttpUrl): Pair<String, Map<String, String>>? {
        if (url.host != origin.host || url.port != origin.port) return null
        if (!url.encodedPath.startsWith("/__panda/seg/")) return null
        val target = url.queryParameter("u")?.let(LocalProxyServer::decodeBase64Url) ?: return null
        if (!LocalProxyServer.isHttpUrl(target)) return null
        val headers = LinkedHashMap<String, String>()
        headers["User-Agent"] = DEFAULT_UA
        url.queryParameter("r")?.let(LocalProxyServer::decodeBase64Url)?.takeIf { it.isNotEmpty() && it.all { ch -> ch in ' '..'~' } && it.length <= 2048 }?.let {
            headers["Referer"] = it
        }
        if (url.queryParameter("public") == "1") {
            url.queryParameter("a")?.let(LocalProxyServer::decodeBase64Url)?.takeIf(::validHeaderValue)?.let { headers["User-Agent"] = it }
            url.queryParameter("accept")?.let(LocalProxyServer::decodeBase64Url)?.takeIf(::validHeaderValue)?.let { headers["Accept"] = it }
        }
        url.queryParameter("h")?.let(LocalProxyServer::decodeBase64Url)?.let { encoded ->
            runCatching { JsonParser.parseString(encoded).asJsonObject }.getOrNull()
        }?.entrySet()?.take(64)?.forEach { (key, value) ->
            val text = value.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString.orEmpty()
            if (LocalProxyServer.isPlaybackHeader(key, text)) headers[key] = text
        }
        return target to headers
    }

    private fun validHeaderValue(value: String): Boolean = value.length in 1..1024 && value.all { it in ' '..'~' }
}
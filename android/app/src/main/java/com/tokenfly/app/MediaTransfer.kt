package com.tokenfly.app

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Base64
import android.util.LruCache
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.sync.withPermit
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.OutputStream
import java.security.MessageDigest
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec

private fun ByteArray.hex() = joinToString("") { "%02x".format(it) }
private fun hash(key: String) = MessageDigest.getInstance("SHA-256").digest(key.toByteArray()).hex()

private suspend fun TokenFlyClient.sendChunkWithRetry(
    baseArgs: JSONObject,
    offset: Int,
    dataBase64: String,
): JSONObject {
    val params = JSONObject(baseArgs.toString()).put("offset", offset).put("dataBase64", dataBase64)
    return try {
        media("workspace.upload.chunk", params)
    } catch (error: TimeoutCancellationException) {
        if (!isTransportHealthy()) throw error
        delay(250L)
        // Daemon deduplicates identical (offset, sha256) chunks across transport hiccups.
        media("workspace.upload.chunk", params)
    }
}

internal suspend fun TokenFlyClient.uploadMedia(
    sessionId: String, operationId: String, attachments: List<PendingAttachment>, progress: (Int) -> Unit,
): JSONArray = withContext(Dispatchers.IO) {
    val result = JSONArray()
    val total = attachments.sumOf { it.sizeBytes.toLong() }
    var sent = 0L
    progress(0)
    for (file in attachments) {
        val plan = media("workspace.upload.open", JSONObject().put("sessionId", sessionId)
            .put("resumeKey", hash(operationId + ":" + file.id))
            .put("name", file.name).put("mimeType", file.mimeType).put("size", file.sizeBytes))
        val uploadId = plan.getString("uploadId")
        val resumed = plan.getInt("received")
        check(resumed in 0..file.sizeBytes)
        fun args() = JSONObject().put("sessionId", sessionId).put("uploadId", uploadId)
        try {
            val chunk = ByteArray(plan.getInt("chunkBytes").coerceIn(1, 512 * 1024))
            val digest = MessageDigest.getInstance("SHA-256")
            file.open().use { input ->
                var offset = 0
                while (offset < file.sizeBytes) {
                    ensureActive()
                    progress((sent * 100 / total).toInt())
                    val end = if (offset < resumed) resumed else file.sizeBytes
                    val n = input.read(chunk, 0, minOf(end - offset, chunk.size))
                    check(n > 0)
                    digest.update(chunk, 0, n)
                    // Hash the same local prefix again. Only send bytes missing from the Host.
                    if (offset < resumed) {
                        sent += n
                        offset += n
                        continue
                    }
                    val data = Base64.encodeToString(chunk, 0, n, Base64.NO_WRAP)
                    val ack = sendChunkWithRetry(args(), offset, data)
                    offset += n
                    sent += n
                    check(ack.getInt("received") == offset)
                    if (offset < file.sizeBytes) delay(15L)
                }
                check(input.read() == -1)
            }
            progress(minOf(99, (sent * 100 / total).toInt()))
            val stored = media("workspace.upload.commit", args().put("sha256", digest.digest().hex()))
            check(stored.getString("id") == uploadId && stored.getInt("size") == file.sizeBytes)
            result.put(JSONObject().put("uploadId", uploadId))
        } catch (e: Exception) {
            // A transport failure leaves the stage resumable. Cancel or rejection removes it.
            if (e is ApiException || (e is CancellationException && e !is TimeoutCancellationException)) withContext(NonCancellable) {
                runCatching { withTimeout(2500) { media("workspace.upload.abort", args()) } }
            }
            throw e
        }
    }
    progress(100)
    result
}

internal data class MediaContext(
    val model: TokenFlyViewModel, val device: String?, val connection: ConnectionStatus,
    val workspace: String, val sessionId: String? = null,
) {
    fun client(): TokenFlyClient {
        check(model.state.value.activeDeviceId == device)
        return checkNotNull(model.mediaClient())
    }

    fun args(path: String, file: TimelineAttachment?) = JSONObject().put("workspace", workspace)
        .put("sessionId", sessionId).put("path", path).put("attachmentId", file?.id)

    suspend fun download(path: String, file: TimelineAttachment?, sink: OutputStream, max: Int, progress: (Int) -> Unit) {
        val client = client()
        val info = client.media("workspace.fileStat", args(path, file))
        val size = info.getLong("size")
        require(size in 0..max.toLong())
        val version = info.getString("version")
        val digest = MessageDigest.getInstance("SHA-256")
        var offset = 0L
        while (offset < size) {
            currentCoroutineContext().ensureActive()
            check(client === client())
            val direct = client.transportMode.first() in setOf(TransportMode.Local, TransportMode.LanDirect, TransportMode.WebRtcLan, TransportMode.WebRtcP2p)
            val length = minOf(size - offset, if (direct) 512L * 1024 else 256L * 1024)
            val part = client.media("workspace.readBytes", args(path, file)
                .put("offset", offset).put("length", length).put("version", version))
            check(part.getLong("offset") == offset && part.getString("version") == version)
            val bytes = Base64.decode(part.getString("dataBase64"), Base64.NO_WRAP)
            check(bytes.size.toLong() == length)
            digest.update(bytes)
            sink.write(bytes)
            offset += length
            progress((offset * 100 / size).toInt())
        }
        if (file != null) check(file.sha256 == digest.digest().hex())
    }
}

internal fun decodeImage(bytes: ByteArray, limit: Int): Bitmap {
    val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
    require(options.outWidth > 0 && options.outHeight > 0 && options.outWidth.toLong() * options.outHeight <= 40_000_000)
    while (maxOf(options.outWidth, options.outHeight) / options.inSampleSize.coerceAtLeast(1) > limit) {
        options.inSampleSize = options.inSampleSize.coerceAtLeast(1) * 2
    }
    options.inJustDecodeBounds = false
    return checkNotNull(BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options))
}

/** Version-checked, device-scoped previews. Never cache original downloads. */
internal class MediaCache(context: Context, private val store: SessionCacheStore) {
    private val root = File(context.cacheDir, "tf-media")
    private val memory = object : LruCache<String, Bitmap>(32 * 1024 * 1024) {
        override fun sizeOf(key: String, value: Bitmap) = value.allocationByteCount
    }
    private val permits = Semaphore(2)
    private val locks = Array(16) { Mutex() }
    private var generation = 0L

    @Synchronized fun clear(device: String?) {
        generation++
        memory.evictAll()
        (if (device == null) root else File(root, hash(device))).deleteRecursively()
    }

    suspend fun load(context: MediaContext, path: String, file: TimelineAttachment?, edge: Int): Bitmap = withContext(Dispatchers.IO) {
        val device = hash(context.device ?: "local")
        val key = hash(JSONArray(listOf(device, context.workspace, context.sessionId, file?.sha256, path, edge)).toString())
        val directory = File(root, device)
        val entry = File(directory, key)
        val epoch = synchronized(this@MediaCache) { generation }
        locks[key.hashCode() and 15].withLock {
            permits.withPermit {
                val online = context.connection == ConnectionStatus.Online
                val args = context.args(path, file).put("edge", edge)
                val version = file?.sha256 ?: if (online) context.client().media("workspace.fileStat", args).getString("version") else null
                val memoryKey = key + version
                memory.get(memoryKey)?.let { return@withPermit it }
                val cached = runCatching {
                    val wrapped = entry.readBytes()
                    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                    cipher.init(Cipher.DECRYPT_MODE, store.getOrCreateKey(), GCMParameterSpec(128, wrapped, 0, 12))
                    cipher.updateAAD(key.toByteArray())
                    val plain = cipher.doFinal(wrapped, 12, wrapped.size - 12)
                    check(version == null || plain.decodeToString(0, 64) == version)
                    entry.setLastModified(System.currentTimeMillis())
                    decodeImage(plain.copyOfRange(64, plain.size), edge)
                }.getOrNull()
                val bitmap = cached ?: run {
                    check(online && version != null && version.length == 64)
                    if (file == null) args.put("version", version)
                    val data = context.client().media("workspace.thumbnail", args)
                    val bytes = Base64.decode(data.getString("dataBase64"), Base64.NO_WRAP)
                    val decoded = decodeImage(bytes, edge)
                    ignoreErrors {
                        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                        cipher.init(Cipher.ENCRYPT_MODE, store.getOrCreateKey())
                        cipher.updateAAD(key.toByteArray())
                        val wrapped = cipher.iv + cipher.doFinal(version.toByteArray() + bytes)
                        synchronized(this@MediaCache) {
                            if (generation == epoch) {
                                directory.mkdirs()
                                entry.writeBytes(wrapped)
                                var bytesLeft = 100L * 1024 * 1024
                                directory.listFiles()?.sortedByDescending { it.lastModified() }?.forEach {
                                    bytesLeft -= it.length()
                                    if (bytesLeft < 0) it.delete()
                                }
                            }
                        }
                    }
                    decoded
                }
                synchronized(this@MediaCache) { if (generation == epoch) memory.put(memoryKey, bitmap) }
                bitmap
            }
        }
    }
}

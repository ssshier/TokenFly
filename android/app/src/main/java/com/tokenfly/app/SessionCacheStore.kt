package com.tokenfly.app

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.KeyStore
import java.security.MessageDigest
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal const val SESSION_RETENTION_DAYS = 30
internal const val SESSION_RETENTION_MS = SESSION_RETENTION_DAYS.toLong() * 24L * 60L * 60L * 1000L

internal data class CachedSessionScope(
    val lastTombstoneCursor: Long = 0L,
    val sessions: List<Session> = emptyList(),
)

/**
 * Encrypted local projection cache for TokenFly sessions.
 * Keeps cached summaries & synced timeline pages separated from local drafts/anchors,
 * wrapped by an AndroidKeyStore key in noBackupFilesDir, and enforces 30-day retention.
 */
internal class SessionCacheStore(
    private val directory: File,
    private val keyAlias: String = DEFAULT_KEY_ALIAS,
    private val now: () -> Long = { System.currentTimeMillis() },
) {
    constructor(context: Context) : this(File(context.noBackupFilesDir, "session_cache"))

    fun load(scope: String): CachedSessionScope {
        val file = scopeFile(scope)
        if (!file.exists()) return CachedSessionScope()
        return runCatching {
            val wrapped = file.readBytes()
            if (wrapped.size < 13) return CachedSessionScope()
            val iv = wrapped.copyOfRange(0, 12)
            val ct = wrapped.copyOfRange(12, wrapped.size)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply {
                init(Cipher.DECRYPT_MODE, getOrCreateKey(), GCMParameterSpec(128, iv))
                updateAAD("tokenfly-cache-v1:$scope".toByteArray(Charsets.UTF_8))
            }
            val root = JSONObject(cipher.doFinal(ct).toString(Charsets.UTF_8))
            val arr = root.optJSONArray("sessions")
            val cutoff = now() - SESSION_RETENTION_MS
            val sessions = if (arr == null) emptyList() else List(arr.length()) { index ->
                SessionJsonParser.parseSession(arr.getJSONObject(index))
            }.filter { keepWithinRetention(it, cutoff) }
            CachedSessionScope(
                lastTombstoneCursor = root.optLong("lastTombstoneCursor", 0L),
                sessions = sessions,
            )
        }.getOrDefault(CachedSessionScope())
    }

    fun save(scope: String, data: CachedSessionScope) {
        val cutoff = now() - SESSION_RETENTION_MS
        val retained = data.sessions
            .filter { keepWithinRetention(it, cutoff) }
            .sortedWith(compareByDescending<Session> { it.updatedAt }.thenBy { it.id })
            .take(100)
        val root = JSONObject()
            .put("lastTombstoneCursor", data.lastTombstoneCursor)
            .put("sessions", JSONArray().apply { retained.forEach { put(serializeSession(it)) } })
        val plaintext = root.toString().toByteArray(Charsets.UTF_8)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply {
            init(Cipher.ENCRYPT_MODE, getOrCreateKey())
            updateAAD("tokenfly-cache-v1:$scope".toByteArray(Charsets.UTF_8))
        }
        val iv = cipher.iv
        val ct = cipher.doFinal(plaintext)
        val out = ByteArray(iv.size + ct.size)
        System.arraycopy(iv, 0, out, 0, iv.size)
        System.arraycopy(ct, 0, out, iv.size, ct.size)
        if (!directory.exists()) directory.mkdirs()
        val tmp = File(directory, "${scopeFile(scope).name}.tmp")
        tmp.writeBytes(out)
        if (!tmp.renameTo(scopeFile(scope))) {
            scopeFile(scope).writeBytes(out)
            tmp.delete()
        }
    }

    fun clear(scope: String) {
        scopeFile(scope).delete()
    }

    fun clearAll() {
        directory.listFiles()?.forEach { file ->
            ignoreErrors { file.delete() }
        }
    }

    private fun scopeFile(scope: String): File {
        val digest = MessageDigest.getInstance("SHA-256").digest(scope.toByteArray(Charsets.UTF_8))
        val name = digest.joinToString("") { "%02x".format(it) }.take(32)
        return File(directory, "$name.enc")
    }

    @Synchronized
    internal fun getOrCreateKey(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getKey(keyAlias, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(
                keyAlias,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        )
        return generator.generateKey()
    }

    companion object {
        private const val DEFAULT_KEY_ALIAS = "tokenfly.sessioncache.wrap.v1"

        internal fun keepWithinRetention(session: Session, cutoffMs: Long): Boolean {
            val activeOrPending = session.approvals.isNotEmpty() ||
                session.status !in setOf("idle", "failed")
            if (activeOrPending) return true
            if (session.updatedAt <= 0L) return true
            return session.updatedAt >= cutoffMs
        }

        internal fun mergeDeltaTimeline(existing: List<TimelineItem>, delta: List<TimelineItem>): List<TimelineItem> {
            if (delta.isEmpty()) return existing
            val result = existing.toMutableList()
            val indexById = HashMap<String, Int>(result.size)
            result.forEachIndexed { idx, item -> indexById[item.id] = idx }
            for (item in delta) {
                val existingIdx = indexById[item.id]
                if (existingIdx != null) {
                    result[existingIdx] = item
                } else {
                    indexById[item.id] = result.size
                    result.add(item)
                }
            }
            return result
        }

        internal fun prependHistoryPage(existing: List<TimelineItem>, older: List<TimelineItem>): List<TimelineItem> {
            if (older.isEmpty()) return existing
            val seen = existing.mapTo(HashSet(existing.size)) { it.id }
            val uniqueOlder = older.filter { it.id !in seen }
            return uniqueOlder + existing
        }

        private fun serializeSession(session: Session): JSONObject = JSONObject()
            .put("id", session.id)
            .put("agent", session.agent)
            .put("title", session.title)
            .put("workspace", session.workspace)
            .put("status", session.status)
            .put("revision", session.revision)
            .put("updatedAt", session.updatedAt)
            .put("projectionEpoch", session.projectionEpoch)
            .apply { session.nativeSessionId?.let { put("nativeSessionId", it) } }
            .put("hasMoreOlder", session.hasMoreOlder)
            .put("oldestSequence", session.oldestSequence)
            .put("historyTruncated", session.historyTruncated)
            .put("canAttemptResume", session.canAttemptResume)
            .put("permissionMode", session.permissionMode)
            .apply { session.error?.let { put("error", it) } }
            .put("timeline", JSONArray().apply {
                session.timeline.takeLast(200).forEach { item ->
                    put(
                        JSONObject()
                            .put("id", item.id)
                            .put("sequence", item.sequence)
                            .put("kind", item.kind)
                            .put("text", item.text)
                            .put("attachments", JSONArray().apply {
                                item.attachments.forEach { file ->
                                    put(JSONObject().put("id", file.id).put("name", file.name)
                                        .put("mimeType", file.mimeType).put("size", file.size).put("sha256", file.sha256))
                                }
                            })
                            .apply {
                                item.code?.let { put("code", it) }
                                if (item.params.isNotEmpty()) {
                                    put("params", JSONObject().apply {
                                        item.params.forEach { (k, v) -> put(k, v) }
                                    })
                                }
                            }
                    )
                }
            })
            .put("configOptions", JSONArray().apply {
                session.configOptions.forEach { opt ->
                    put(
                        JSONObject()
                            .put("id", opt.id)
                            .put("name", opt.name)
                            .apply { opt.description?.let { put("description", it) } }
                            .apply { opt.category?.let { put("category", it) } }
                            .put("currentValue", opt.currentValue)
                            .put("options", JSONArray().apply {
                                opt.options.forEach { choice ->
                                    put(
                                        JSONObject()
                                            .put("value", choice.value)
                                            .put("name", choice.name)
                                            .apply { choice.description?.let { put("description", it) } }
                                    )
                                }
                            })
                    )
                }
            })
    }
}

package com.tokenfly.app

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import androidx.core.content.FileProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.util.UUID

internal object AttachmentHelper {
    private const val MAX_UPLOAD_BYTES = 20 * 1024 * 1024

    fun createCameraCaptureUri(context: Context): Uri {
        val dir = File(context.cacheDir, "camera").apply { mkdirs() }
        val file = File(dir, "photo_${System.currentTimeMillis()}.jpg")
        return FileProvider.getUriForFile(context, "${BuildConfig.APPLICATION_ID}.fileprovider", file)
    }

    suspend fun readAttachmentFromUri(
        context: Context,
        uri: Uri,
        fallbackName: String? = null,
    ): PendingAttachment = withContext(Dispatchers.IO) {
        val resolver = context.contentResolver
        val displayName = queryDisplayName(context, uri)
            ?: fallbackName
            ?: uri.lastPathSegment?.substringAfterLast('/')?.takeIf { it.isNotBlank() }
            ?: "attachment"
        val mimeType = resolver.getType(uri)?.takeIf { it.isNotBlank() }
            ?: guessMimeType(displayName)
        val open = { checkNotNull(resolver.openInputStream(uri)) }
        val declared = resolver.query(uri, arrayOf(OpenableColumns.SIZE), null, null, null)?.use {
            if (it.moveToFirst() && !it.isNull(0)) it.getLong(0) else null
        }
        val size = declared?.takeIf { it > 0 } ?: open().use { stream ->
            val buffer = ByteArray(64 * 1024)
            var total = 0L
            while (total <= MAX_UPLOAD_BYTES) {
                val count = stream.read(buffer)
                if (count <= 0) break
                total += count
            }
            total
        }
        require(size in 1..MAX_UPLOAD_BYTES.toLong()) { tr(R.string.ui_the_selected_file_is_too_large_more_th_702bd8) }
        PendingAttachment(UUID.randomUUID().toString(), displayName, mimeType, size.toInt(), open)
    }

    private fun queryDisplayName(context: Context, uri: Uri): String? = runCatching {
        context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
            val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
            if (idx >= 0 && cursor.moveToFirst()) cursor.getString(idx) else null
        }
    }.getOrNull()

    private fun guessMimeType(name: String): String {
        val ext = name.substringAfterLast('.', "").lowercase()
        return when (ext) {
            "jpg", "jpeg" -> "image/jpeg"
            "png" -> "image/png"
            "webp" -> "image/webp"
            "gif" -> "image/gif"
            "pdf" -> "application/pdf"
            "txt", "md", "log", "json", "kt", "ts", "tsx", "js", "py", "yaml", "yml" -> "text/plain"
            else -> "application/octet-stream"
        }
    }
}

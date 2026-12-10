package com.tokenfly.app

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.provider.OpenableColumns
import android.util.Base64
import androidx.core.content.FileProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.UUID

internal object AttachmentHelper {
    const val MAX_UPLOAD_BYTES = 2 * 1024 * 1024
    private const val MAX_RAW_READ_BYTES = 12 * 1024 * 1024
    private const val MAX_IMAGE_EDGE = 1600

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
        val rawBytes = resolver.openInputStream(uri)?.use { stream ->
            val buffer = ByteArrayOutputStream()
            val chunk = ByteArray(16 * 1024)
            var total = 0
            while (true) {
                val read = stream.read(chunk)
                if (read <= 0) break
                total += read
                if (total > MAX_RAW_READ_BYTES) {
                    throw IllegalArgumentException("所选文件过大（超过 12 MiB），请选择较小文件")
                }
                buffer.write(chunk, 0, read)
            }
            buffer.toByteArray()
        } ?: throw IllegalStateException("无法读取所选文件内容")

        val isImage = mimeType.startsWith("image/")
        val (finalBytes, finalMime, finalName) = if (isImage) {
            compressImageIfNeeded(rawBytes, mimeType, displayName)
        } else {
            if (rawBytes.size > MAX_UPLOAD_BYTES) {
                throw IllegalArgumentException("文件超过 2 MiB 上限，请选择 2 MiB 以内的文件")
            }
            Triple(rawBytes, mimeType, displayName)
        }

        PendingAttachment(
            id = UUID.randomUUID().toString(),
            name = finalName,
            mimeType = finalMime,
            sizeBytes = finalBytes.size,
            dataBase64 = Base64.encodeToString(finalBytes, Base64.NO_WRAP),
        )
    }

    private fun compressImageIfNeeded(
        rawBytes: ByteArray,
        mimeType: String,
        name: String,
    ): Triple<ByteArray, String, String> {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(rawBytes, 0, rawBytes.size, bounds)
        val maxEdge = maxOf(bounds.outWidth, bounds.outHeight)
        if (rawBytes.size <= MAX_UPLOAD_BYTES && (maxEdge <= MAX_IMAGE_EDGE || maxEdge <= 0)) {
            return Triple(rawBytes, mimeType, name)
        }
        var sampleSize = 1
        while (maxEdge > 0 && (maxEdge / sampleSize) > MAX_IMAGE_EDGE * 2) {
            sampleSize *= 2
        }
        val decodeOpts = BitmapFactory.Options().apply { inSampleSize = sampleSize }
        val decoded = BitmapFactory.decodeByteArray(rawBytes, 0, rawBytes.size, decodeOpts)
            ?: throw IllegalArgumentException("无法解析图片文件")
        val scaled = if (maxOf(decoded.width, decoded.height) > MAX_IMAGE_EDGE) {
            val scale = MAX_IMAGE_EDGE.toFloat() / maxOf(decoded.width, decoded.height).toFloat()
            Bitmap.createScaledBitmap(
                decoded,
                (decoded.width * scale).toInt().coerceAtLeast(1),
                (decoded.height * scale).toInt().coerceAtLeast(1),
                true,
            )
        } else {
            decoded
        }
        val jpegName = name.replace(Regex("\\.[A-Za-z0-9]+$"), "") + ".jpg"
        for (quality in listOf(86, 72, 56, 40)) {
            val out = ByteArrayOutputStream()
            scaled.compress(Bitmap.CompressFormat.JPEG, quality, out)
            val bytes = out.toByteArray()
            if (bytes.size <= MAX_UPLOAD_BYTES) {
                if (scaled !== decoded) scaled.recycle()
                decoded.recycle()
                return Triple(bytes, "image/jpeg", jpegName)
            }
        }
        if (scaled !== decoded) scaled.recycle()
        decoded.recycle()
        throw IllegalArgumentException("图片压缩后仍超过 2 MiB 上限")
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

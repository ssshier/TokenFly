package com.tokenfly.app

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.provider.DocumentsContract
import android.os.ParcelFileDescriptor
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.*
import java.io.ByteArrayOutputStream
import java.io.File

internal fun isImagePath(path: String) = path.substringAfterLast('.').lowercase() in setOf("png", "jpg", "jpeg", "gif", "webp")
internal fun isDocumentPath(path: String) = path.substringAfterLast('.').lowercase() in
    setOf("pdf", "zip", "gz", "tar", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "mp4", "mp3", "bin", "apk")

@Composable
internal fun PendingPhoto(file: PendingAttachment) {
    val bitmap by produceState<Bitmap?>(null, file.id) {
        value = withContext(Dispatchers.IO) {
            runCatching {
                val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                file.open().use { BitmapFactory.decodeStream(it, null, bounds) }
                bounds.inSampleSize = (maxOf(bounds.outWidth, bounds.outHeight) / 96).coerceAtLeast(1)
                bounds.inJustDecodeBounds = false
                file.open().use { BitmapFactory.decodeStream(it, null, bounds) }
            }.getOrNull()
        }
    }
    bitmap?.let { Image(it.asImageBitmap(), file.name, Modifier.size(36.dp).clip(RoundedCornerShape(6.dp)), contentScale = ContentScale.Crop) }
        ?: PhotoGlyph(LocalTokenFlyColors.current.inkSoft, Modifier.size(16.dp))
}

// Keep fenced and inline code literal. Only render local raster references.
private val markdownMedia = Regex("""(?ms)^`{3,}.*?^(?:`{3,}).*?$|^~{3,}.*?^~{3,}.*?$|`[^`\n]+`|!?\[([^\]\n]*)\]\(([^)\n]+)\)""")

@Composable
internal fun MediaMarkdown(media: MediaContext, rawText: String, modifier: Modifier, onOpenCodePreview: (String, String) -> Unit) {
    val matches = remember(rawText) {
        markdownMedia.findAll(rawText.take(65536)).mapNotNull {
            val target = it.groups[2]?.value?.trim()?.removeSurrounding("<", ">") ?: return@mapNotNull null
            val path = Uri.decode(target)
            if (path.contains("://") || path.startsWith("//") || !isImagePath(path)) null else it.range to path
        }.take(16).toList()
    }
    var offset = 0
    for ((range, path) in matches) {
        val text = rawText.substring(offset, range.first)
        if (text.isNotBlank()) SafeMarkdownText(text, modifier, onOpenCodePreview)
        key(range.first, path) { MediaTile(media, path) }
        offset = range.last + 1
    }
    val tail = rawText.substring(offset)
    if (tail.isNotBlank()) SafeMarkdownText(tail, modifier, onOpenCodePreview)
}

@Composable
internal fun MediaTile(media: MediaContext, initialPath: String, file: TimelineAttachment? = null, inspector: Boolean = false, gallery: List<String> = emptyList()) {
    var expanded by remember(initialPath, media.sessionId, media.workspace) { mutableStateOf(false) }
    var currentPath by remember(initialPath, expanded) { mutableStateOf(initialPath) }
    val path = if (expanded) currentPath else initialPath
    key(media.device, media.workspace, media.sessionId, file?.id, path) {
        val colors = LocalTokenFlyColors.current
        val context = LocalContext.current
        val name = file?.name ?: path.substringAfterLast('/')
        val image = file?.mimeType?.startsWith("image/") ?: isImagePath(path)
        var attempt by remember { mutableIntStateOf(0) }
        var failure by remember { mutableStateOf(false) }
        var saveFailed by remember { mutableStateOf(false) }
        var bitmap by remember { mutableStateOf<Bitmap?>(null) }
        var progress by remember { mutableIntStateOf(0) }
        var job by remember { mutableStateOf<Job?>(null) }
        val scope = rememberCoroutineScope()
        val save = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument(file?.mimeType ?: "application/octet-stream")) { uri ->
            if (uri != null) {
                progress = 0
                saveFailed = false
                job = scope.launch {
                    try {
                        withContext(Dispatchers.IO) {
                            checkNotNull(context.contentResolver.openOutputStream(uri, "wt")).use { stream ->
                                media.download(path, file, stream, 100 * 1024 * 1024) { progress = it }
                            }
                        }
                    } catch (e: Exception) {
                        // CreateDocument returns a newly created document. Remove an incomplete
                        // download so it cannot be confused with the verified original.
                        withContext(Dispatchers.IO + NonCancellable) {
                            runCatching { DocumentsContract.deleteDocument(context.contentResolver, uri) }
                        }
                        saveFailed = true
                        if (e is CancellationException) throw e
                    } finally { job = null }
                }
            }
        }
        val edge = if (expanded || inspector) 1600 else 480
        LaunchedEffect(media, attempt, edge) {
            if (!image) return@LaunchedEffect
            failure = false
            try {
                bitmap = media.model.mediaCache.load(media, path, file, edge)
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                failure = true
            }
        }
        val actions: @Composable () -> Unit = {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(if (saveFailed) tr(R.string.media_failed) else name, Modifier.weight(1f), color = colors.muted, maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (failure) TextButton(onClick = { attempt++ }) {
                    Text(tr(if (media.connection == ConnectionStatus.Online) R.string.media_retry else R.string.media_offline))
                }
                TextButton(onClick = { if (job != null) job?.cancel() else save.launch(name) }) {
                    Text(if (job != null) "$progress% ×" else tr(R.string.media_save))
                }
            }
        }
        Column(Modifier.widthIn(max = if (inspector) 720.dp else 312.dp).fillMaxWidth().padding(horizontal = if (inspector) 16.dp else 0.dp)) {
            if (image) {
                Box(Modifier.fillMaxWidth().height(if (inspector) 340.dp else 176.dp).clip(RoundedCornerShape(14.dp))
                    .background(colors.subtle).clickable { if (failure && bitmap == null) attempt++ else expanded = true },
                    contentAlignment = Alignment.Center) {
                    val thumb = bitmap
                    if (thumb != null) Image(thumb.asImageBitmap(), name, Modifier.fillMaxSize())
                    else if (failure) Icon(AppIcons.Image, name, tint = colors.muted)
                    else CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 2.dp)
                }
            } else if (name.endsWith(".pdf", true)) {
                TextButton(onClick = { expanded = true }) { Text(tr(R.string.media_pdf)) }
            }
            actions()
        }
        if (expanded) {
            Dialog(onDismissRequest = { expanded = false }, properties = DialogProperties(usePlatformDefaultWidth = false)) {
                Column(Modifier.fillMaxSize().background(colors.canvas).systemBarsPadding().padding(12.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        IconButton(onClick = { expanded = false }) { Icon(AppIcons.Close, tr(R.string.media_close), tint = colors.ink) }
                        Box(Modifier.weight(1f)) { actions() }
                    }
                    if (image) {
                        var original by remember { mutableStateOf<Bitmap?>(null) }
                        var requested by remember { mutableStateOf(false) }
                        var loading by remember { mutableStateOf(false) }
                        LaunchedEffect(requested) {
                            if (requested) {
                                loading = true
                                try {
                                    original = withContext(Dispatchers.IO) {
                                        val out = ByteArrayOutputStream()
                                        media.download(path, file, out, 20 * 1024 * 1024) {}
                                        decodeImage(out.toByteArray(), 4096)
                                    }
                                } catch (e: Exception) {
                                    if (e is CancellationException) throw e
                                    saveFailed = true
                                    requested = false
                                } finally { loading = false }
                            }
                        }
                        Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                            (original ?: bitmap)?.let { displayed ->
                                ZoomImage(displayed, name, gallery.size > 1) { delta ->
                                    val index = gallery.indexOf(path)
                                    if (job == null && index >= 0) gallery.getOrNull(index + delta)?.let { currentPath = it }
                                }
                            } ?: if (!failure) CircularProgressIndicator() else Text(tr(R.string.media_failed), color = colors.ink)
                        }
                        if (original == null) TextButton(onClick = { requested = true }, enabled = !loading) {
                            Text(if (loading) "…" else tr(R.string.media_original))
                        }
                    } else PdfPreview(media, path, file)
                }
            }
        }
    }
}

@Composable
private fun ZoomImage(bitmap: Bitmap, name: String, swipe: Boolean = false, navigate: (Int) -> Unit = {}) {
    var scale by remember { mutableFloatStateOf(1f) }
    var offset by remember { mutableStateOf(Offset.Zero) }
    val move by rememberUpdatedState(navigate)
    Image(bitmap.asImageBitmap(), name, Modifier.fillMaxSize().clip(RoundedCornerShape(4.dp))
        .pointerInput(Unit) {
            detectTapGestures(onDoubleTap = { scale = if (scale > 1f) 1f else 2.5f; offset = Offset.Zero })
        }.pointerInput(swipe) {
            awaitEachGesture {
                awaitFirstDown(requireUnconsumed = false)
                var distance = 0f
                var single = scale == 1f
                do {
                    val event = awaitPointerEvent()
                    if (event.changes.size > 1) single = false
                    val pan = event.calculatePan()
                    if (single) distance += pan.x
                    scale = (scale * event.calculateZoom()).coerceIn(1f, 8f)
                    val dx = size.width * (scale - 1) / 2
                    val dy = size.height * (scale - 1) / 2
                    offset = Offset((offset.x + pan.x).coerceIn(-dx, dx), (offset.y + pan.y).coerceIn(-dy, dy))
                } while (event.changes.any { it.pressed })
                if (swipe && single && kotlin.math.abs(distance) > size.width / 5) move(if (distance < 0f) 1 else -1)
            }
        }.graphicsLayer { scaleX = scale; scaleY = scale; translationX = offset.x; translationY = offset.y })
}

@Composable
private fun PdfPreview(media: MediaContext, path: String, file: TimelineAttachment?) {
    val context = LocalContext.current
    var page by remember { mutableIntStateOf(0) }
    var count by remember { mutableIntStateOf(0) }
    var bitmap by remember { mutableStateOf<Bitmap?>(null) }
    var failed by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        withContext(Dispatchers.IO) {
            val tmp = File.createTempFile("preview", ".pdf", context.cacheDir)
            try {
                tmp.outputStream().use { media.download(path, file, it, 16 * 1024 * 1024) {} }
                ParcelFileDescriptor.open(tmp, ParcelFileDescriptor.MODE_READ_ONLY).use { fd ->
                    tmp.delete()
                    PdfRenderer(fd).use { renderer ->
                        count = renderer.pageCount
                        snapshotFlow { page }.collect { index ->
                            renderer.openPage(index).use { p ->
                                val factor = 1800f / maxOf(p.width, p.height)
                                val b = Bitmap.createBitmap((p.width * factor).toInt().coerceAtLeast(1),
                                    (p.height * factor).toInt().coerceAtLeast(1), Bitmap.Config.ARGB_8888)
                                b.eraseColor(android.graphics.Color.WHITE)
                                p.render(b, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                                bitmap = b
                            }
                        }
                    }
                }
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                failed = true
            } finally { tmp.delete() }
        }
    }
    if (failed) Text(tr(R.string.media_failed), color = LocalTokenFlyColors.current.ink)
    else if (bitmap == null) CircularProgressIndicator()
    else Column {
        Box(Modifier.weight(1f)) { key(page) { ZoomImage(bitmap!!, path) } }
        Row(verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = { page-- }, enabled = page > 0) { Text("‹") }
            Text("${page + 1} / $count", color = LocalTokenFlyColors.current.ink)
            TextButton(onClick = { page++ }, enabled = page + 1 < count) { Text("›") }
        }
    }
}

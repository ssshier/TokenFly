package com.tokenfly.app

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.util.Size
import android.view.MotionEvent
import androidx.annotation.OptIn
import androidx.camera.core.Camera
import androidx.camera.core.CameraSelector
import androidx.camera.core.ExperimentalGetImage
import androidx.camera.core.FocusMeteringAction
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.core.resolutionselector.AspectRatioStrategy
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.runtime.LaunchedEffect
import com.google.android.gms.tasks.Tasks
import com.google.mlkit.vision.barcode.BarcodeScannerOptions
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.common.InputImage
import java.util.concurrent.TimeUnit
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.NotFoundException
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.RGBLuminanceSource
import com.google.zxing.common.GlobalHistogramBinarizer
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import java.util.EnumMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.max
import kotlin.math.min

/**
 * Pure-Java ZXing QR decoder (zero Google Play Services dependency).
 * Supports both dark-on-light and inverted (white-on-black) terminal QR codes.
 */
internal object QrCodeDecoder {
    private val decodeHints: Map<DecodeHintType, Any> = EnumMap<DecodeHintType, Any>(DecodeHintType::class.java).apply {
        put(DecodeHintType.POSSIBLE_FORMATS, listOf(BarcodeFormat.QR_CODE))
        put(DecodeHintType.TRY_HARDER, true)
        put(DecodeHintType.CHARACTER_SET, "UTF-8")
    }

    fun decodeFromYuvImage(image: ImageProxy): String? {
        val plane = image.planes.firstOrNull() ?: return null
        val width = image.width
        val height = image.height
        if (width <= 0 || height <= 0) return null

        val yBytes = extractLumaPlane(plane.buffer, width, height, plane.rowStride, plane.pixelStride)
        val source = PlanarYUVLuminanceSource(yBytes, width, height, 0, 0, width, height, false)
        return decodeSource(source)
    }

    fun decodeFromBitmap(bitmap: Bitmap): String? {
        val scaled = downscaleIfNeeded(bitmap, maxDimension = 1440)
        val argbBitmap = if (scaled.config == Bitmap.Config.ARGB_8888) {
            scaled
        } else {
            scaled.copy(Bitmap.Config.ARGB_8888, false)
        } ?: return null
        return try {
            val width = argbBitmap.width
            val height = argbBitmap.height
            val pixels = IntArray(width * height)
            argbBitmap.getPixels(pixels, 0, width, 0, 0, width, height)
            val source = RGBLuminanceSource(width, height, pixels)
            decodeSource(source)
        } finally {
            if (argbBitmap !== scaled) argbBitmap.recycle()
            if (scaled !== bitmap) scaled.recycle()
        }
    }

    fun decodeFromUri(context: Context, uri: Uri): String? {
        val scanner = runCatching {
            val options = BarcodeScannerOptions.Builder()
                .setBarcodeFormats(Barcode.FORMAT_QR_CODE)
                .build()
            BarcodeScanning.getClient(options)
        }.getOrNull()

        try {
            if (scanner != null) {
                runCatching {
                    val fileImage = InputImage.fromFilePath(context, uri)
                    Tasks.await(scanner.process(fileImage), 6, TimeUnit.SECONDS)
                        .firstOrNull { !it.rawValue.isNullOrBlank() }
                        ?.rawValue
                }.getOrNull()?.let { return it }
            }

            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            context.contentResolver.openInputStream(uri)?.use { stream ->
                BitmapFactory.decodeStream(stream, null, bounds)
            }
            val sampleSize = computeSampleSize(bounds.outWidth, bounds.outHeight, maxDim = 2560)
            val decodeOpts = BitmapFactory.Options().apply {
                inSampleSize = sampleSize
                inPreferredConfig = Bitmap.Config.ARGB_8888
            }
            val bitmap = context.contentResolver.openInputStream(uri)?.use { stream ->
                BitmapFactory.decodeStream(stream, null, decodeOpts)
            } ?: return null
            return try {
                if (scanner != null) {
                    decodeBitmapWithMlKit(scanner, bitmap)?.let { return it }
                    for (fraction in floatArrayOf(0.68f, 0.46f)) {
                        val minDim = min(bitmap.width, bitmap.height)
                        val cropSize = (minDim * fraction).toInt()
                        if (cropSize >= 180) {
                            val left = (bitmap.width - cropSize) / 2
                            val top = (bitmap.height - cropSize) / 2
                            val cropped = Bitmap.createBitmap(bitmap, left, top, cropSize, cropSize)
                            try {
                                decodeBitmapWithMlKit(scanner, cropped)?.let { return it }
                            } finally {
                                cropped.recycle()
                            }
                        }
                    }
                }
                decodeFromBitmap(bitmap)
            } finally {
                bitmap.recycle()
            }
        } finally {
            ignoreErrors { scanner?.close() }
        }
    }

    private fun decodeBitmapWithMlKit(
        scanner: com.google.mlkit.vision.barcode.BarcodeScanner,
        bitmap: Bitmap,
    ): String? = runCatching {
        val image = InputImage.fromBitmap(bitmap, 0)
        Tasks.await(scanner.process(image), 6, TimeUnit.SECONDS)
            .firstOrNull { !it.rawValue.isNullOrBlank() }
            ?.rawValue
    }.getOrNull()

    private fun decodeSource(source: com.google.zxing.LuminanceSource): String? {
        decodeSinglePolarity(source)?.let { return it }
        decodeSinglePolarity(source.invert())?.let { return it }
        val minDim = min(source.width, source.height)
        val cropSize = (minDim * 0.72f).toInt()
        if (cropSize >= 120 && source.isCropSupported) {
            val left = (source.width - cropSize) / 2
            val top = (source.height - cropSize) / 2
            val cropped = source.crop(left, top, cropSize, cropSize)
            decodeSinglePolarity(cropped)?.let { return it }
            decodeSinglePolarity(cropped.invert())?.let { return it }
        }
        return null
    }

    private fun decodeSinglePolarity(source: com.google.zxing.LuminanceSource): String? {
        val reader = QRCodeReader()
        val hybrid = BinaryBitmap(HybridBinarizer(source))
        try {
            return reader.decode(hybrid, decodeHints).text
        } catch (_: NotFoundException) {
            // Fallback to GlobalHistogramBinarizer for low-contrast terminal photos.
        } catch (_: Exception) {
            return null
        } finally {
            reader.reset()
        }
        val global = BinaryBitmap(GlobalHistogramBinarizer(source))
        return try {
            reader.decode(global, decodeHints).text
        } catch (_: Exception) {
            null
        } finally {
            reader.reset()
        }
    }

    private fun extractLumaPlane(
        buffer: java.nio.ByteBuffer,
        width: Int,
        height: Int,
        rowStride: Int,
        pixelStride: Int,
    ): ByteArray {
        val copy = buffer.duplicate()
        copy.rewind()
        if (rowStride == width && pixelStride == 1 && copy.remaining() >= width * height) {
            val out = ByteArray(width * height)
            copy.get(out)
            return out
        }
        val out = ByteArray(width * height)
        val rowBuffer = ByteArray(rowStride)
        for (row in 0 until height) {
            val rowStart = row * rowStride
            if (rowStart >= copy.limit()) break
            copy.position(rowStart)
            val toRead = min(rowStride, copy.remaining())
            copy.get(rowBuffer, 0, toRead)
            val destOffset = row * width
            if (pixelStride == 1) {
                System.arraycopy(rowBuffer, 0, out, destOffset, min(width, toRead))
            } else {
                for (col in 0 until width) {
                    val idx = col * pixelStride
                    if (idx < toRead) out[destOffset + col] = rowBuffer[idx]
                }
            }
        }
        return out
    }

    private fun computeSampleSize(width: Int, height: Int, maxDim: Int): Int {
        if (width <= 0 || height <= 0) return 1
        var sample = 1
        var w = width
        var h = height
        while (max(w, h) > maxDim * 2) {
            sample *= 2
            w /= 2
            h /= 2
        }
        return sample
    }

    private fun downscaleIfNeeded(bitmap: Bitmap, maxDimension: Int): Bitmap {
        val largest = max(bitmap.width, bitmap.height)
        if (largest <= maxDimension || largest <= 0) return bitmap
        val ratio = maxDimension.toFloat() / largest.toFloat()
        val targetW = max(1, (bitmap.width * ratio).toInt())
        val targetH = max(1, (bitmap.height * ratio).toInt())
        return Bitmap.createScaledBitmap(bitmap, targetW, targetH, true)
    }
}

/**
 * Live CameraX preview + QR analyzer composable with corner reticle overlay.
 */
@OptIn(ExperimentalGetImage::class)
@Composable
internal fun QrCameraPreview(
    torchEnabled: Boolean,
    scanningActive: Boolean,
    onQrDetected: (String) -> Unit,
    onCameraError: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val latestOnDetected by rememberUpdatedState(onQrDetected)
    val latestOnError by rememberUpdatedState(onCameraError)
    val latestActive by rememberUpdatedState(scanningActive)

    var boundCamera by remember { mutableStateOf<Camera?>(null) }
    val previewView = remember {
        PreviewView(context).apply {
            scaleType = PreviewView.ScaleType.FILL_CENTER
            implementationMode = PreviewView.ImplementationMode.COMPATIBLE
        }
    }

    fun triggerCenterFocus(camera: Camera?) {
        val cam = camera ?: return
        if (previewView.width <= 0 || previewView.height <= 0) return
        ignoreErrors {
            val point = previewView.meteringPointFactory.createPoint(previewView.width / 2f, previewView.height / 2f)
            val action = FocusMeteringAction.Builder(point, FocusMeteringAction.FLAG_AF or FocusMeteringAction.FLAG_AE)
                .setAutoCancelDuration(3, TimeUnit.SECONDS)
                .build()
            cam.cameraControl.startFocusAndMetering(action)
        }
    }

    LaunchedEffect(boundCamera) {
        val cam = boundCamera ?: return@LaunchedEffect
        previewView.post { triggerCenterFocus(cam) }
    }

    DisposableEffect(previewView, boundCamera) {
        previewView.setOnTouchListener { _, event ->
            if (event.action == MotionEvent.ACTION_UP) {
                ignoreErrors {
                    val point = previewView.meteringPointFactory.createPoint(event.x, event.y)
                    val action = FocusMeteringAction.Builder(point, FocusMeteringAction.FLAG_AF or FocusMeteringAction.FLAG_AE)
                        .setAutoCancelDuration(3, TimeUnit.SECONDS)
                        .build()
                    boundCamera?.cameraControl?.startFocusAndMetering(action)
                }
            }
            true
        }
        onDispose { previewView.setOnTouchListener(null) }
    }

    DisposableEffect(torchEnabled, boundCamera) {
        ignoreErrors {
            if (boundCamera?.cameraInfo?.hasFlashUnit() == true) {
                boundCamera?.cameraControl?.enableTorch(torchEnabled)
            }
        }
        onDispose {}
    }

    DisposableEffect(lifecycleOwner) {
        val executor = Executors.newSingleThreadExecutor()
        val disposed = AtomicBoolean(false)
        val cameraProviderFuture = ProcessCameraProvider.getInstance(context)
        var boundProvider: ProcessCameraProvider? = null
        val mlkitScanner = runCatching {
            val options = BarcodeScannerOptions.Builder()
                .setBarcodeFormats(Barcode.FORMAT_QR_CODE)
                .build()
            BarcodeScanning.getClient(options)
        }.getOrNull()
        var lastRejectedText = ""
        var lastRejectedAt = 0L
        var lastZxingFallbackAt = 0L

        fun releaseBoundCamera() {
            ignoreErrors { boundCamera?.cameraControl?.enableTorch(false) }
            ignoreErrors {
                val provider = boundProvider ?: if (cameraProviderFuture.isDone) cameraProviderFuture.get() else null
                provider?.unbindAll()
            }
            boundProvider = null
            boundCamera = null
        }

        val lifecycleObserver = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_STOP) {
                releaseBoundCamera()
            }
        }
        lifecycleOwner.lifecycle.addObserver(lifecycleObserver)

        fun emitCandidate(decoded: String) {
            val now = System.currentTimeMillis()
            if (decoded == lastRejectedText && now - lastRejectedAt < 1500L) return
            lastRejectedText = decoded
            lastRejectedAt = now
            ContextCompat.getMainExecutor(context).execute {
                if (!disposed.get() && latestActive) {
                    latestOnDetected(decoded)
                }
            }
        }

        cameraProviderFuture.addListener({
            if (disposed.get() || !lifecycleOwner.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) {
                return@addListener
            }
            try {
                val cameraProvider = cameraProviderFuture.get()
                val resolutionSelector = ResolutionSelector.Builder()
                    .setAspectRatioStrategy(AspectRatioStrategy.RATIO_4_3_FALLBACK_AUTO_STRATEGY)
                    .setResolutionStrategy(ResolutionStrategy(Size(1280, 960), ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER))
                    .build()
                val preview = Preview.Builder()
                    .setResolutionSelector(resolutionSelector)
                    .build()
                    .apply { setSurfaceProvider(previewView.surfaceProvider) }
                val analysis = ImageAnalysis.Builder()
                    .setResolutionSelector(resolutionSelector)
                    .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                    .build()

                analysis.setAnalyzer(executor) { image ->
                    if (!latestActive || disposed.get()) {
                        image.close()
                        return@setAnalyzer
                    }
                    val mediaImage = image.image
                    if (mlkitScanner != null && mediaImage != null) {
                        val input = InputImage.fromMediaImage(mediaImage, image.imageInfo.rotationDegrees)
                        mlkitScanner.process(input)
                            .addOnCompleteListener(executor) { task ->
                                try {
                                    val raw = if (task.isSuccessful) {
                                        task.result?.firstOrNull { !it.rawValue.isNullOrBlank() }?.rawValue
                                    } else {
                                        null
                                    }
                                    if (raw != null) {
                                        emitCandidate(raw)
                                    } else {
                                        val now = System.currentTimeMillis()
                                        if (now - lastZxingFallbackAt >= 250L) {
                                            lastZxingFallbackAt = now
                                            runCatching { QrCodeDecoder.decodeFromYuvImage(image) }
                                                .getOrNull()
                                                ?.let(::emitCandidate)
                                        }
                                    }
                                } finally {
                                    image.close()
                                }
                            }
                    } else {
                        try {
                            QrCodeDecoder.decodeFromYuvImage(image)?.let(::emitCandidate)
                        } finally {
                            image.close()
                        }
                    }
                }

                val selector = when {
                    cameraProvider.hasCamera(CameraSelector.DEFAULT_BACK_CAMERA) -> CameraSelector.DEFAULT_BACK_CAMERA
                    cameraProvider.hasCamera(CameraSelector.DEFAULT_FRONT_CAMERA) -> CameraSelector.DEFAULT_FRONT_CAMERA
                    else -> {
                        latestOnError(tr(R.string.ui_the_current_device_does_not_detect_an_5c50e1))
                        return@addListener
                    }
                }

                cameraProvider.unbindAll()
                val camera = cameraProvider.bindToLifecycle(lifecycleOwner, selector, preview, analysis)
                boundProvider = cameraProvider
                boundCamera = camera
                if (camera.cameraInfo.hasFlashUnit()) {
                    camera.cameraControl.enableTorch(torchEnabled)
                }
            } catch (error: Exception) {
                latestOnError(error.message ?: tr(R.string.ui_unable_to_start_camera_scanning_please_9ab7ef))
            }
        }, ContextCompat.getMainExecutor(context))

        onDispose {
            disposed.set(true)
            lifecycleOwner.lifecycle.removeObserver(lifecycleObserver)
            releaseBoundCamera()
            ignoreErrors { mlkitScanner?.close() }
            executor.shutdown()
        }
    }

    Box(modifier = modifier) {
        AndroidView(factory = { previewView }, modifier = Modifier.fillMaxSize())
        QrReticleOverlay(modifier = Modifier.fillMaxSize())
    }
}

@Composable
internal fun QrReticleOverlay(modifier: Modifier = Modifier) {
    val accent = LocalTokenFlyColors.current.statusAccentText
    Canvas(modifier = modifier) {
        val frameSize = min(size.width, size.height) * 0.62f
        val left = (size.width - frameSize) / 2f
        val top = (size.height - frameSize) / 2f
        val right = left + frameSize
        val bottom = top + frameSize
        val corner = frameSize * 0.16f
        val stroke = 3.dp.toPx()

        drawLine(accent, Offset(left, top), Offset(left + corner, top), strokeWidth = stroke, cap = StrokeCap.Round)
        drawLine(accent, Offset(left, top), Offset(left, top + corner), strokeWidth = stroke, cap = StrokeCap.Round)

        drawLine(accent, Offset(right - corner, top), Offset(right, top), strokeWidth = stroke, cap = StrokeCap.Round)
        drawLine(accent, Offset(right, top), Offset(right, top + corner), strokeWidth = stroke, cap = StrokeCap.Round)

        drawLine(accent, Offset(left, bottom - corner), Offset(left, bottom), strokeWidth = stroke, cap = StrokeCap.Round)
        drawLine(accent, Offset(left, bottom), Offset(left + corner, bottom), strokeWidth = stroke, cap = StrokeCap.Round)

        drawLine(accent, Offset(right - corner, bottom), Offset(right, bottom), strokeWidth = stroke, cap = StrokeCap.Round)
        drawLine(accent, Offset(right, bottom - corner), Offset(right, bottom), strokeWidth = stroke, cap = StrokeCap.Round)

        val scanLineY = top + frameSize * 0.5f
        drawLine(
            color = accent.copy(alpha = 0.45f),
            start = Offset(left + 8.dp.toPx(), scanLineY),
            end = Offset(right - 8.dp.toPx(), scanLineY),
            strokeWidth = 1.5.dp.toPx(),
        )
    }
}

package com.tokenfly.app

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.core.content.FileProvider
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.security.MessageDigest
import java.util.Locale
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import org.json.JSONObject

internal enum class AppUpdateStatus {
    Idle,
    Checking,
    Available,
    Downloading,
    Downloaded,
    UpToDate,
    Error,
}

internal data class AppUpdateState(
    val status: AppUpdateStatus = AppUpdateStatus.Idle,
    val currentVersion: String = BuildConfig.VERSION_NAME,
    val latestVersion: String? = null,
    val releaseUrl: String? = null,
    val releaseNotes: String? = null,
    val apkName: String? = null,
    val apkDownloadUrl: String? = null,
    val checksumsUrl: String? = null,
    val downloadProgress: Float = 0f,
    val downloadedApkPath: String? = null,
    val error: String? = null,
)

internal object AppUpdater {
    private const val REPO_OWNER = "ssshier"
    private const val REPO_NAME = "TokenFly"
    private const val RELEASES_API_URL = "https://api.github.com/repos/$REPO_OWNER/$REPO_NAME/releases/latest"
    private const val ALLOWED_RELEASE_PREFIX = "https://github.com/$REPO_OWNER/$REPO_NAME/releases"
    private const val MAX_REDIRECTS = 5
    private const val MAX_JSON_BYTES = 1024 * 1024L
    private const val MAX_CHECKSUM_BYTES = 256 * 1024L
    private const val MAX_APK_BYTES = 256L * 1024L * 1024L

    private val ALLOWED_DOWNLOAD_HOSTS = setOf(
        "github.com",
        "objects.githubusercontent.com",
        "release-assets.githubusercontent.com",
        "github-releases.githubusercontent.com",
    )

    private val httpClient: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .followRedirects(false)
            .followSslRedirects(false)
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(60, TimeUnit.SECONDS)
            .build()
    }

    suspend fun checkForUpdates(currentVersion: String = BuildConfig.VERSION_NAME): AppUpdateState =
        withContext(Dispatchers.IO) {
            try {
                val request = Request.Builder()
                    .url(RELEASES_API_URL)
                    .header("Accept", "application/vnd.github+json")
                    .header("X-GitHub-Api-Version", "2022-11-28")
                    .header("User-Agent", "TokenFly-Android/$currentVersion")
                    .build()
                httpClient.newCall(request).execute().use { response ->
                    if (response.code == 404) {
                        return@withContext AppUpdateState(
                            status = AppUpdateStatus.UpToDate,
                            currentVersion = currentVersion,
                            latestVersion = currentVersion,
                        )
                    }
                    if (!response.isSuccessful) {
                        throw IOException("GitHub API HTTP ${response.code}")
                    }
                    val bodyText = readLimitedString(response, MAX_JSON_BYTES)
                    val json = JSONObject(bodyText)
                    val rawTag = json.optString("tag_name", "").trim()
                    if (rawTag.isEmpty()) {
                        throw IOException("Missing tag_name in release payload")
                    }
                    val latestVersion = normalizeVersion(rawTag)
                    val htmlUrl = json.optString("html_url", "").trim().takeIf {
                        it.startsWith(ALLOWED_RELEASE_PREFIX)
                    } ?: "$ALLOWED_RELEASE_PREFIX/latest"
                    val notes = json.optString("body", "").trim().takeIf { it.isNotEmpty() }

                    val assets = json.optJSONArray("assets")
                    var apkName: String? = null
                    var apkUrl: String? = null
                    var checksumsUrl: String? = null

                    if (assets != null) {
                        val apkCandidates = mutableListOf<Pair<String, String>>()
                        for (i in 0 until assets.length()) {
                            val asset = assets.optJSONObject(i) ?: continue
                            val name = asset.optString("name", "").trim()
                            val url = asset.optString("browser_download_url", "").trim()
                            if (name.isEmpty() || !isAllowedDownloadUrl(url)) continue
                            if (name.equals("SHA256SUMS.txt", ignoreCase = true)) {
                                checksumsUrl = url
                            } else if (name.lowercase(Locale.US).endsWith(".apk")) {
                                apkCandidates.add(name to url)
                            }
                        }
                        val chosen = apkCandidates.firstOrNull { (name, _) ->
                            val lower = name.lowercase(Locale.US)
                            lower.contains("android") && lower.contains("release")
                        } ?: apkCandidates.firstOrNull()
                        if (chosen != null) {
                            apkName = chosen.first
                            apkUrl = chosen.second
                        }
                    }

                    val hasUpdate = compareSemver(latestVersion, currentVersion) > 0
                    AppUpdateState(
                        status = if (hasUpdate) AppUpdateStatus.Available else AppUpdateStatus.UpToDate,
                        currentVersion = currentVersion,
                        latestVersion = latestVersion,
                        releaseUrl = htmlUrl,
                        releaseNotes = notes,
                        apkName = apkName,
                        apkDownloadUrl = apkUrl,
                        checksumsUrl = checksumsUrl,
                    )
                }
            } catch (error: Exception) {
                AppUpdateState(
                    status = AppUpdateStatus.Error,
                    currentVersion = currentVersion,
                    error = error.message ?: "Update check failed",
                )
            }
        }

    suspend fun downloadUpdate(
        context: Context,
        state: AppUpdateState,
        onProgress: (Float) -> Unit,
    ): File = withContext(Dispatchers.IO) {
        val downloadUrl = state.apkDownloadUrl?.takeIf { isAllowedDownloadUrl(it) }
            ?: throw IOException("No valid APK download URL found")
        val assetName = state.apkName?.takeIf { it.isNotBlank() }
            ?: throw IOException("Missing APK asset name")
        val checksumUrl = state.checksumsUrl?.takeIf { isAllowedDownloadUrl(it) }
            ?: throw IOException("Missing SHA256SUMS.txt for release verification")

        val expectedSha256 = executeWithValidatedRedirects(checksumUrl).use { resp ->
            if (!resp.isSuccessful) throw IOException("Failed to fetch SHA256SUMS.txt (HTTP ${resp.code})")
            parseExpectedSha256(readLimitedString(resp, MAX_CHECKSUM_BYTES), assetName)
        } ?: throw IOException("SHA-256 entry missing for $assetName in SHA256SUMS.txt")

        val updatesDir = File(context.cacheDir, "updates").apply { mkdirs() }
        val safeFileName = sanitizeFileName(assetName)
        val finalFile = File(updatesDir, safeFileName)
        val tempFile = File(updatesDir, "$safeFileName.part")

        updatesDir.listFiles()?.forEach { existing ->
            if (existing != finalFile) {
                existing.delete()
            }
        }

        try {
            executeWithValidatedRedirects(downloadUrl).use { response ->
                if (!response.isSuccessful) {
                    throw IOException("APK download failed (HTTP ${response.code})")
                }
                val body = response.body ?: throw IOException("Empty APK response body")
                val totalBytes = body.contentLength()
                if (totalBytes > MAX_APK_BYTES) {
                    throw IOException("APK exceeds maximum allowed size")
                }

                val digest = MessageDigest.getInstance("SHA-256")
                var downloaded = 0L
                var lastReported = -1f

                body.byteStream().use { input ->
                    FileOutputStream(tempFile).use { output ->
                        val buffer = ByteArray(16 * 1024)
                        while (true) {
                            val read = input.read(buffer)
                            if (read <= 0) break
                            downloaded += read
                            if (downloaded > MAX_APK_BYTES) {
                                throw IOException("APK exceeds maximum allowed size")
                            }
                            output.write(buffer, 0, read)
                            digest.update(buffer, 0, read)
                            if (totalBytes > 0) {
                                val progress = (downloaded.toFloat() / totalBytes.toFloat()).coerceIn(0f, 1f)
                                if (progress - lastReported >= 0.02f || progress >= 1f) {
                                    lastReported = progress
                                    withContext(Dispatchers.Main) { onProgress(progress) }
                                }
                            }
                        }
                        output.flush()
                    }
                }

                val actualSha256 = digest.digest().joinToString("") { "%02x".format(it) }
                if (!actualSha256.equals(expectedSha256, ignoreCase = true)) {
                    throw IOException("SHA-256 verification failed for $assetName")
                }
            }

            if (finalFile.exists() && !finalFile.delete()) {
                throw IOException("Failed to replace previous downloaded APK")
            }
            if (!tempFile.renameTo(finalFile)) {
                throw IOException("Failed to finalize downloaded APK")
            }
            withContext(Dispatchers.Main) { onProgress(1f) }
            finalFile
        } catch (error: Exception) {
            tempFile.delete()
            throw error
        }
    }

    fun canRequestPackageInstalls(context: Context): Boolean =
        context.packageManager.canRequestPackageInstalls()

    fun createUnknownSourcesSettingsIntent(context: Context): Intent =
        Intent(
            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
            Uri.parse("package:${context.packageName}"),
        ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

    fun launchApkInstaller(context: Context, apkFile: File) {
        val apkUri = FileProvider.getUriForFile(
            context,
            "${context.packageName}.fileprovider",
            apkFile,
        )
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(apkUri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
    }

    private fun executeWithValidatedRedirects(initialUrl: String): Response {
        var currentUrl = initialUrl
        for (hop in 0..MAX_REDIRECTS) {
            if (!isAllowedDownloadUrl(currentUrl)) {
                throw IOException("Blocked untrusted download URL")
            }
            val request = Request.Builder()
                .url(currentUrl)
                .header("User-Agent", "TokenFly-Android/${BuildConfig.VERSION_NAME}")
                .build()
            val response = httpClient.newCall(request).execute()
            if (response.code in setOf(301, 302, 303, 307, 308)) {
                val location = response.header("Location")
                response.close()
                if (location.isNullOrBlank()) {
                    throw IOException("Redirect response missing Location header")
                }
                val base = currentUrl.toHttpUrlOrNull() ?: throw IOException("Invalid base URL")
                val next = base.resolve(location)?.toString() ?: throw IOException("Invalid redirect URL")
                currentUrl = next
                continue
            }
            return response
        }
        throw IOException("Too many redirects while downloading update")
    }

    private fun readLimitedString(response: Response, maxBytes: Long): String {
        val body = response.body ?: throw IOException("Empty response body")
        val contentLength = body.contentLength()
        if (contentLength > maxBytes) {
            throw IOException("Response exceeds maximum allowed size")
        }
        val bytes = body.bytes()
        if (bytes.size > maxBytes) {
            throw IOException("Response exceeds maximum allowed size")
        }
        return bytes.toString(Charsets.UTF_8)
    }

    internal fun isAllowedDownloadUrl(rawUrl: String): Boolean {
        val url = rawUrl.toHttpUrlOrNull() ?: return false
        if (url.scheme != "https") return false
        val host = url.host.lowercase(Locale.US)
        if (host !in ALLOWED_DOWNLOAD_HOSTS) return false
        if (host == "github.com") {
            return url.encodedPath.startsWith("/$REPO_OWNER/$REPO_NAME/releases/")
        }
        return true
    }

    internal fun parseExpectedSha256(checksumsText: String, fileName: String): String? {
        for (rawLine in checksumsText.lineSequence()) {
            val line = rawLine.trim()
            if (line.isEmpty()) continue
            val parts = line.split(Regex("\\s+"), limit = 2)
            if (parts.size != 2) continue
            val hash = parts[0].trim()
            val name = parts[1].trim().removePrefix("*").substringAfterLast('/')
            if (hash.matches(Regex("^[0-9a-fA-F]{64}$")) && name == fileName) {
                return hash.lowercase(Locale.US)
            }
        }
        return null
    }

    private fun sanitizeFileName(rawName: String): String {
        val cleaned = rawName.substringAfterLast('/').substringAfterLast('\\')
            .replace(Regex("[^A-Za-z0-9._-]"), "_")
        return if (cleaned.lowercase(Locale.US).endsWith(".apk")) cleaned else "$cleaned.apk"
    }

    private fun normalizeVersion(raw: String): String =
        raw.trim().removePrefix("v").removePrefix("V")

    internal fun compareSemver(leftRaw: String, rightRaw: String): Int {
        val left = parseSemver(leftRaw)
        val right = parseSemver(rightRaw)
        for (i in 0 until 3) {
            val diff = left.core[i].compareTo(right.core[i])
            if (diff != 0) return diff
        }
        if (left.prerelease.isEmpty() && right.prerelease.isEmpty()) return 0
        if (left.prerelease.isEmpty()) return 1
        if (right.prerelease.isEmpty()) return -1
        val count = maxOf(left.prerelease.size, right.prerelease.size)
        for (i in 0 until count) {
            val a = left.prerelease.getOrNull(i) ?: return -1
            val b = right.prerelease.getOrNull(i) ?: return 1
            if (a == b) continue
            val aNum = a.toLongOrNull()
            val bNum = b.toLongOrNull()
            if (aNum != null && bNum != null) return aNum.compareTo(bNum)
            if (aNum != null) return -1
            if (bNum != null) return 1
            return a.compareTo(b)
        }
        return 0
    }

    private data class ParsedSemver(val core: List<Int>, val prerelease: List<String>)

    private fun parseSemver(raw: String): ParsedSemver {
        val normalized = normalizeVersion(raw).substringBefore('+')
        val mainPart = normalized.substringBefore('-')
        val prePart = normalized.substringAfter('-', "")
        val nums = mainPart.split('.').map { it.toIntOrNull() ?: 0 }
        val core = listOf(
            nums.getOrElse(0) { 0 },
            nums.getOrElse(1) { 0 },
            nums.getOrElse(2) { 0 },
        )
        val prerelease = if (prePart.isEmpty()) emptyList() else prePart.split('.')
        return ParsedSemver(core, prerelease)
    }
}

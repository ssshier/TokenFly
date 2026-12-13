package com.tokenfly.app

import android.app.Application
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

/** Uses tests/fixtures/android-demo.ts on the emulator's host. */
class MediaRenderingTest {
    @get:Rule val compose = createComposeRule()

    @Test fun galleryNavigatesOnlyWhenNotZoomed() {
        val app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Application
        val model = TokenFlyViewModel(app)
        try {
            compose.runOnIdle { model.connect(DevEndpoint.Emulator, 8787, "f".repeat(64)) }
            compose.waitUntil(8000) { model.state.value.connection == ConnectionStatus.Online }
            val scope = MediaContext(model, null, ConnectionStatus.Online, model.state.value.workspace)
            compose.setContent {
                TokenFlyTheme(ThemeMode.Light) {
                    MediaTile(scope, "sample.png", inspector = true, gallery = listOf("sample.png", "second.png"))
                }
            }
            compose.waitUntil(8000) { compose.onAllNodesWithContentDescription("sample.png").fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithContentDescription("sample.png").performClick()
            val full = compose.onNode(hasContentDescription("sample.png") and hasAnyAncestor(isDialog()))
            full.performTouchInput { doubleClick() }
            compose.waitForIdle()
            full.performTouchInput { swipeLeft() }
            full.assertIsDisplayed()
            full.performTouchInput { doubleClick() }
            compose.waitForIdle()
            full.performTouchInput { swipeLeft() }
            compose.waitUntil(8000) { compose.onAllNodesWithContentDescription("second.png").fetchSemanticsNodes().isNotEmpty() }
        } finally { compose.runOnIdle { model.disconnect() } }
    }

    @Test fun markdownPreviewZoomAndEncryptedOfflineCache() {
        val application = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Application
        val model = TokenFlyViewModel(application)
        try {
            compose.runOnIdle { model.connect(DevEndpoint.Emulator, 8787, "f".repeat(64)) }
            compose.waitUntil(8000) { model.state.value.connection == ConnectionStatus.Online }
            val scope = MediaContext(model, null, ConnectionStatus.Online, model.state.value.workspace)
            compose.setContent {
                TokenFlyTheme(ThemeMode.Light) {
                    MediaMarkdown(scope, "![sample](sample.png)", Modifier) { _, _ -> }
                }
            }
            compose.waitUntil(8000) { compose.onAllNodesWithContentDescription("sample.png").fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithContentDescription("sample.png").assertIsDisplayed().performClick()
            compose.onNodeWithText(tr(R.string.media_original)).assertIsDisplayed()
            compose.onNodeWithContentDescription(tr(R.string.media_close)).performClick()
            val other = MediaCache(application, SessionCacheStore(application))
            val cached = runBlocking { other.load(scope.copy(connection = ConnectionStatus.Reconnecting), "sample.png", null, 480) }
            assertEquals(480, cached.width)
        } finally { compose.runOnIdle { model.disconnect() } }
    }
}

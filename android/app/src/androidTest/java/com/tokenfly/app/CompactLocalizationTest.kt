package com.tokenfly.app

import android.app.Application
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.text.TextLayoutResult
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** Run with each supported app locale on a narrow screen and a larger system font. */
@RunWith(AndroidJUnit4::class)
class CompactLocalizationTest {
    @get:Rule val composeRule = createComposeRule()

    private fun app() = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Application

    private fun assertInside(inner: Rect, outer: Rect) {
        assertTrue("Content exceeds its container: $inner, $outer", inner.left >= outer.left - 1 && inner.top >= outer.top - 1 && inner.right <= outer.right + 1 && inner.bottom <= outer.bottom + 1)
    }

    private fun assertTextFits(label: String, containerTag: String) =
        assertTextFits(label, composeRule.onNodeWithTag(containerTag).fetchSemanticsNode().boundsInRoot)

    private fun assertTextFits(label: String, container: Rect) {
        val text = composeRule.onNodeWithText(label, useUnmergedTree = true).fetchSemanticsNode()
        val layouts = mutableListOf<TextLayoutResult>()
        assertTrue("Missing text layout for $label", text.config[SemanticsActions.GetTextLayoutResult].action?.invoke(layouts) == true)
        assertTrue("Missing text layout for $label", layouts.isNotEmpty())
        layouts.forEach { layout ->
            val visibleLines = 0 until layout.lineCount
            val clipped = layout.didOverflowHeight ||
                layout.getLineEnd(layout.lineCount - 1) < label.length ||
                visibleLines.any { layout.isLineEllipsized(it) || layout.getLineLeft(it) < -1f || layout.getLineRight(it) > layout.size.width + 1f }
            assertFalse("Text is clipped: $label (size=${layout.size}, left=${layout.getLineLeft(0)}, right=${layout.getLineRight(0)}, end=${layout.getLineEnd(layout.lineCount - 1)}, length=${label.length}, lines=${layout.lineCount}, heightOverflow=${layout.didOverflowHeight}, ellipsized=${layout.isLineEllipsized(0)})", clipped)
        }
        assertInside(text.boundsInRoot, container)
    }

    @Test fun pairingControlsFitAndDevelopmentOptionsRemainAccessible() {
        val model = TokenFlyViewModel(app())
        var state by mutableStateOf(AppState())
        composeRule.setContent { TokenFlyTheme { ConnectScreen(state, model) } }

        composeRule.onNodeWithTag("pick_qr_image_button").performScrollTo().assertIsDisplayed()
        assertTextFits(tr(R.string.ui_select_a_qr_code_picture_from_the_albu_934e87), "pick_qr_image_button")
        composeRule.onNodeWithTag("connect_relay_domain_input").assertDoesNotExist()

        composeRule.runOnIdle { state = AppState(error = "Registration required", pairingRegistrationRequired = true) }
        composeRule.onNodeWithTag("pairing_registration_token").performScrollTo().assertIsDisplayed()
        assertTextFits(tr(R.string.ui_relay_registration_token_64_bit_hex_op_638358), "pairing_registration_token")
        composeRule.onNodeWithText(tr(R.string.pairing_registration_token_hint)).assertIsDisplayed()

        composeRule.runOnIdle { state = AppState() }
        composeRule.onNodeWithTag("development_connection_button").performScrollTo().performClick()
        composeRule.onNodeWithTag("development_connection_screen").assertIsDisplayed()
        assertTextFits(tr(R.string.ui_android_emulator_218e2e), "development_connection_screen")
        assertTextFits(tr(R.string.ui_usb_debugging_connection_ac4e49), "development_connection_screen")
    }

    @Test fun headerAndSearchStayWithinTheirAvailableSpace() {
        val model = TokenFlyViewModel(app())
        val state = AppState(connection = ConnectionStatus.Online, connectedDeviceName = "Mac.local", workspace = "/tmp/demo")
        composeRule.setContent {
            TokenFlyTheme { SessionListScreen(state, model) }
        }
        composeRule.onNodeWithTag("agent_filter_button").assertIsDisplayed()
        assertTextFits(tr(R.string.ui_all_agents_faac9c), "agent_filter_button")
        val agent = composeRule.onNodeWithTag("agent_filter_button").fetchSemanticsNode().boundsInRoot
        val archived = composeRule.onNode(
            hasText(tr(R.string.ui_archived_82395d)) and hasAnyAncestor(hasTestTag("session_list")),
        ).fetchSemanticsNode().boundsInRoot
        val device = composeRule.onNodeWithContentDescription("Mac.local, " + tr(R.string.pairing_details))
            .assertIsDisplayed().fetchSemanticsNode().boundsInRoot
        val menu = composeRule.onNodeWithContentDescription(tr(R.string.ui_open_navigation_38e4f2)).fetchSemanticsNode().boundsInRoot
        val search = composeRule.onNodeWithContentDescription(tr(R.string.ui_search_session_feb955)).fetchSemanticsNode().boundsInRoot
        assertTrue("Header controls overlap", menu.right <= device.left && device.right <= search.left)
        assertTrue("Device must stay centered", kotlin.math.abs(device.center.x - (menu.center.x + search.center.x) / 2) <= 1f)
        assertTrue("Agent filter must follow Archived", device.bottom <= agent.top && archived.right <= agent.left)
        assertTrue("Filters must share a row", kotlin.math.abs(archived.center.y - agent.center.y) <= 1f)
        composeRule.onNodeWithContentDescription(tr(R.string.ui_search_session_feb955)).performClick()
        composeRule.onNodeWithTag("session_search_input").assertIsDisplayed()
        val placeholder = composeRule.onNodeWithText(tr(R.string.ui_search_session_title_table_of_contents_8bdcd1), useUnmergedTree = true).fetchSemanticsNode()
        val layouts = mutableListOf<TextLayoutResult>()
        assertTrue(placeholder.config[SemanticsActions.GetTextLayoutResult].action?.invoke(layouts) == true)
        assertTrue("Search hint must stay on one line", layouts.single().lineCount == 1)
    }

    @Test fun dialogActionsWrapWithoutOverlapping() {
        val primary = "Confirm and continue"
        val secondary = "Choose another option"
        composeRule.setContent {
            TokenFlyTheme {
                TokenFlySheetDialog(onDismissRequest = {}, title = "Options", primaryLabel = primary, onPrimaryClick = {}, secondaryLabel = secondary, onSecondaryClick = {}) {}
            }
        }
        val a = composeRule.onNodeWithText(primary).assertIsDisplayed().fetchSemanticsNode().boundsInRoot
        val b = composeRule.onNodeWithText(secondary).assertIsDisplayed().fetchSemanticsNode().boundsInRoot
        assertTextFits(primary, a)
        assertTextFits(secondary, b)
        assertTrue("Dialog actions overlap", a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top)
    }
}

package com.tokenfly.app

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.runtime.SideEffect
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.vectorResource
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class LucideIconsTest {
    @get:Rule val composeRule = createComposeRule()

    @Test fun generatedVectorsRenderAndDirectionalIconsMirror() {
        val icons = R.drawable::class.java.fields
            .filter { it.name.startsWith("lucide_") }
            .sortedBy { it.name }
            .map { it.name to it.getInt(null) }
        assertTrue("No Lucide resources found", icons.isNotEmpty())
        var mirrored = false
        composeRule.setContent {
            val back = AppIcons.Back
            val next = AppIcons.ChevronRight
            val send = AppIcons.Send
            SideEffect { mirrored = back.autoMirror && next.autoMirror && send.autoMirror }
            Column {
                icons.chunked(8).forEach { row ->
                    Row {
                        row.forEach { (name, id) ->
                            Icon(
                                imageVector = ImageVector.vectorResource(id),
                                contentDescription = null,
                                tint = Color.Black,
                                modifier = Modifier.size(32.dp).background(Color.White).testTag(name),
                            )
                        }
                    }
                }
            }
        }
        composeRule.runOnIdle { assertTrue("Directional icons should mirror in RTL", mirrored) }
        icons.forEach { (name, _) ->
            val pixels = composeRule.onNodeWithTag(name).captureToImage().toPixelMap()
            assertTrue("$name did not draw any visible strokes", (0 until pixels.width).any { x ->
                (0 until pixels.height).any { y -> pixels[x, y].red < 0.8f }
            })
        }
    }
}

package com.tokenfly.app

import android.content.res.Configuration
import android.content.res.Resources
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.Locale

@RunWith(AndroidJUnit4::class)
class LocalizationTest {
    private fun resourcesFor(tag: String): Resources {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val configuration = Configuration(context.resources.configuration).apply {
            setLocale(Locale.forLanguageTag(tag))
        }
        return context.createConfigurationContext(configuration).resources
    }

    @Test fun fourLanguagesProvideLocalizedSettingsAndPermissionLabels() {
        val languages = listOf(
            Triple("en", "Language", "Read only"),
            Triple("zh-CN", "语言", "只读"),
            Triple("ja", "言語", "読み取り専用"),
            Triple("ko", "언어", "읽기 전용"),
        )
        languages.forEach { (tag, language, readOnly) ->
            val resources = resourcesFor(tag)
            assertEquals(language, resources.getString(R.string.language_title))
            assertEquals(readOnly, resources.getString(R.string.ui_read_only_3b5ec3))
            assertTrue(resources.getString(R.string.ui_enter_pair_in_the_computer_daemon_term_46e1d4).contains("pair"))
            assertTrue(resources.getString(R.string.ui_after_confirming_that_the_mobile_phone_77982b).contains("confirm"))
        }
    }

    @Test fun relativeTimesUseLocaleSpecificPluralRules() {
        val english = resourcesFor("en")
        assertEquals("1 minute ago", english.getQuantityString(R.plurals.minutes_ago, 1, 1))
        assertEquals("2 minutes ago", english.getQuantityString(R.plurals.minutes_ago, 2, 2))
        assertEquals("1分钟前", resourcesFor("zh-CN").getQuantityString(R.plurals.minutes_ago, 1, 1))
        assertEquals("2分前", resourcesFor("ja").getQuantityString(R.plurals.minutes_ago, 2, 2))
        assertEquals("2분 전", resourcesFor("ko").getQuantityString(R.plurals.minutes_ago, 2, 2))
    }

    @Test fun turnDurationsUseTheAppLanguage() {
        for ((tag, expected) in mapOf(
            "en" to "Worked for 2m 22s", "zh-CN" to "已工作 2 分 22 秒",
            "ja" to "作業時間 2分 22秒", "ko" to "작업 시간 2분 22초",
        )) {
            val res = resourcesFor(tag)
            val duration = res.getString(R.string.turn_minute, 2L) + " " + res.getString(R.string.turn_second, 22L)
            assertEquals(expected, res.getString(R.string.turn_duration, duration))
        }
    }
}

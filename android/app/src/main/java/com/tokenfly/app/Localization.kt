package com.tokenfly.app

import android.app.Application
import androidx.annotation.StringRes
import androidx.annotation.PluralsRes
import androidx.appcompat.app.AppCompatDelegate
import androidx.core.content.ContextCompat
import androidx.core.os.LocaleListCompat

class TokenFlyApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        AppStrings.initialize(this)
    }
}

/** Resolves resources with the selected app locale, including on Android 12 and older. */
internal object AppStrings {
    private lateinit var app: Application

    fun initialize(application: Application) { app = application }

    fun text(@StringRes id: Int, vararg args: Any): String {
        val context = ContextCompat.getContextForLanguage(app)
        return if (args.isEmpty()) context.getString(id) else context.getString(id, *args)
    }

    fun quantity(@PluralsRes id: Int, count: Int, vararg args: Any): String =
        ContextCompat.getContextForLanguage(app).resources.getQuantityString(id, count, *args)
}

internal fun tr(@StringRes id: Int, vararg args: Any): String = AppStrings.text(id, *args)
internal fun plural(@PluralsRes id: Int, count: Int, vararg args: Any): String = AppStrings.quantity(id, count, *args)

internal object AppLanguage {
    val selectedTag: String
        get() = AppCompatDelegate.getApplicationLocales()[0]?.language.orEmpty()

    fun select(tag: String) {
        AppCompatDelegate.setApplicationLocales(LocaleListCompat.forLanguageTags(tag))
    }
}

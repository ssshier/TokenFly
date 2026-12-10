package com.tokenfly.app

import android.content.Intent
import android.os.Bundle
import androidx.appcompat.app.AppCompatActivity
import androidx.activity.compose.setContent
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.runtime.getValue

class MainActivity : AppCompatActivity() {
    private val model by lazy { ViewModelProvider(this)[TokenFlyViewModel::class.java] }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.statusBarColor = android.graphics.Color.rgb(12, 13, 15)
        window.navigationBarColor = android.graphics.Color.rgb(12, 13, 15)
        handlePairingIntent(intent)
        setContent {
            val state by model.state.collectAsStateWithLifecycle()
            TokenFlyApp(state, model)
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handlePairingIntent(intent)
    }

    private fun handlePairingIntent(intent: Intent?) {
        if (intent?.action == Intent.ACTION_VIEW) {
            model.receivePairingUri(intent.dataString)
        }
    }

    override fun onStart() { super.onStart(); model.onForeground() }
    override fun onStop() { model.onBackground(); super.onStop() }
}

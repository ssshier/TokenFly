package com.tokenfly.app

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.activity.SystemBarStyle
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.core.content.ContextCompat
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.compose.collectAsStateWithLifecycle

class MainActivity : AppCompatActivity() {
    private val model by lazy { ViewModelProvider(this)[TokenFlyViewModel::class.java] }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val darkBar = android.graphics.Color.rgb(12, 13, 15)
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(darkBar),
            navigationBarStyle = SystemBarStyle.dark(darkBar),
        )
        handleIncomingIntent(intent)
        setContent {
            val state by model.state.collectAsStateWithLifecycle()
            val notifPermissionLauncher = rememberLauncherForActivityResult(
                ActivityResultContracts.RequestPermission(),
            ) { /* User choice respected; SessionNotifier checks permission before posting. */ }
            LaunchedEffect(state.shouldRequestNotificationPermission) {
                if (state.shouldRequestNotificationPermission) {
                    model.consumeNotificationPermissionRequest()
                    if (Build.VERSION.SDK_INT >= 33 &&
                        ContextCompat.checkSelfPermission(
                            this@MainActivity,
                            Manifest.permission.POST_NOTIFICATIONS,
                        ) != PackageManager.PERMISSION_GRANTED
                    ) {
                        notifPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                    }
                }
            }
            TokenFlyApp(state, model)
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIncomingIntent(intent)
    }

    private fun handleIncomingIntent(intent: Intent?) {
        if (intent?.action == Intent.ACTION_VIEW) {
            model.receivePairingUri(intent.dataString)
        }
        val sessionId = intent?.getStringExtra(SessionNotifier.EXTRA_SESSION_ID)
        if (!sessionId.isNullOrBlank()) {
            intent.removeExtra(SessionNotifier.EXTRA_SESSION_ID)
            model.openSessionFromNotification(sessionId)
        }
    }

    override fun onStart() { super.onStart(); model.onForeground() }
    override fun onStop() { model.onBackground(); super.onStop() }
}

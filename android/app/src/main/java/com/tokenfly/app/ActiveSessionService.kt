package com.tokenfly.app

import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.content.ContextCompat

/**
 * Minimal on-demand foreground service that keeps the existing daemon connection alive
 * only while the app is in the background AND at least one session is actively running
 * or waiting for approval. Stops itself immediately on return to foreground or completion.
 */
class ActiveSessionService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val activeCount = intent?.getIntExtra(EXTRA_ACTIVE_COUNT, 1) ?: 1
        val approvalCount = intent?.getIntExtra(EXTRA_APPROVAL_COUNT, 0) ?: 0
        if (activeCount <= 0) {
            running = false
            stopSelf()
            return START_NOT_STICKY
        }
        val notification = SessionNotifier.buildActiveForegroundNotification(this, activeCount, approvalCount)
        val started = runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(
                    SessionNotifier.ACTIVE_NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
                )
            } else {
                startForeground(SessionNotifier.ACTIVE_NOTIFICATION_ID, notification)
            }
        }.isSuccess
        if (!started) {
            running = false
            stopSelf()
            return START_NOT_STICKY
        }
        running = true
        return START_NOT_STICKY
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        running = false
        stopSelf()
    }

    override fun onDestroy() {
        running = false
        super.onDestroy()
    }

    companion object {
        private const val EXTRA_ACTIVE_COUNT = "active_count"
        private const val EXTRA_APPROVAL_COUNT = "approval_count"

        @Volatile
        private var running = false
        @Volatile
        private var lastActiveCount = -1
        @Volatile
        private var lastApprovalCount = -1

        fun sync(context: Context, active: Boolean, activeCount: Int, approvalCount: Int) {
            val appContext = context.applicationContext
            if (!active || activeCount <= 0) {
                if (running) {
                    running = false
                    lastActiveCount = -1
                    lastApprovalCount = -1
                    ignoreErrors { appContext.stopService(Intent(appContext, ActiveSessionService::class.java)) }
                }
                return
            }
            if (running && lastActiveCount == activeCount && lastApprovalCount == approvalCount) {
                return
            }
            val intent = Intent(appContext, ActiveSessionService::class.java).apply {
                putExtra(EXTRA_ACTIVE_COUNT, activeCount)
                putExtra(EXTRA_APPROVAL_COUNT, approvalCount)
            }
            val launched = runCatching {
                ContextCompat.startForegroundService(appContext, intent)
            }.isSuccess
            if (launched) {
                running = true
                lastActiveCount = activeCount
                lastApprovalCount = approvalCount
            }
        }
    }
}

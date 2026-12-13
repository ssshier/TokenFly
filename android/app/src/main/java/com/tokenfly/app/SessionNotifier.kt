package com.tokenfly.app

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat

internal object SessionNotifier {
    const val EXTRA_SESSION_ID = "com.tokenfly.app.extra.SESSION_ID"

    private const val CHANNEL_APPROVAL = "tokenfly_approval"
    private const val CHANNEL_STATUS = "tokenfly_status"
    private const val CHANNEL_ACTIVE = "tokenfly_active"

    const val ACTIVE_NOTIFICATION_ID = 1001
    private const val APPROVAL_ID_BASE = 20_000
    private const val STATUS_ID_BASE = 40_000

    fun ensureChannels(context: Context) {
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        val approvalChannel = NotificationChannel(
            CHANNEL_APPROVAL,
            context.getString(R.string.notif_channel_approval),
            NotificationManager.IMPORTANCE_HIGH,
        )
        val statusChannel = NotificationChannel(
            CHANNEL_STATUS,
            context.getString(R.string.notif_channel_status),
            NotificationManager.IMPORTANCE_DEFAULT,
        )
        val activeChannel = NotificationChannel(
            CHANNEL_ACTIVE,
            context.getString(R.string.notif_channel_active),
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            setShowBadge(false)
            setSound(null, null)
            enableVibration(false)
        }
        manager.createNotificationChannel(approvalChannel)
        manager.createNotificationChannel(statusChannel)
        manager.createNotificationChannel(activeChannel)
    }

    fun canPostNotifications(context: Context): Boolean {
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            return false
        }
        return runCatching { NotificationManagerCompat.from(context).areNotificationsEnabled() }.getOrDefault(true)
    }

    fun notifyApproval(context: Context, session: Session) {
        if (!canPostNotifications(context)) return
        ensureChannels(context)
        val label = sessionDisplayName(session)
        val detail = session.approvals.lastOrNull()?.details
            ?.let(::sanitizeRenderText)
            ?.lineSequence()
            ?.firstOrNull { it.isNotBlank() }
            ?.take(120)
            ?.ifBlank { null }
            ?: context.getString(R.string.notif_approval_body, label)
        val notification = NotificationCompat.Builder(context, CHANNEL_APPROVAL)
            .setSmallIcon(R.drawable.ic_launcher_monochrome)
            .setContentTitle(context.getString(R.string.notif_approval_title, agentLabel(session.agent)))
            .setContentText(detail)
            .setStyle(NotificationCompat.BigTextStyle().bigText(detail))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setAutoCancel(true)
            .setContentIntent(sessionPendingIntent(context, session.id, approvalId(session.id)))
            .build()
        post(context, approvalId(session.id), notification)
    }

    fun notifyCompleted(context: Context, session: Session) {
        if (!canPostNotifications(context)) return
        ensureChannels(context)
        val label = sessionDisplayName(session)
        val notification = NotificationCompat.Builder(context, CHANNEL_STATUS)
            .setSmallIcon(R.drawable.ic_launcher_monochrome)
            .setContentTitle(context.getString(R.string.notif_completed_title, agentLabel(session.agent)))
            .setContentText(context.getString(R.string.notif_completed_body, label))
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .setAutoCancel(true)
            .setContentIntent(sessionPendingIntent(context, session.id, statusId(session.id)))
            .build()
        post(context, statusId(session.id), notification)
    }

    fun notifyFailed(context: Context, session: Session) {
        if (!canPostNotifications(context)) return
        ensureChannels(context)
        val label = sessionDisplayName(session)
        val body = session.error
            ?.let(::sanitizeRenderText)
            ?.lineSequence()
            ?.firstOrNull { it.isNotBlank() }
            ?.take(120)
            ?.ifBlank { null }
            ?: context.getString(R.string.notif_failed_body, label)
        val notification = NotificationCompat.Builder(context, CHANNEL_STATUS)
            .setSmallIcon(R.drawable.ic_launcher_monochrome)
            .setContentTitle(context.getString(R.string.notif_failed_title, agentLabel(session.agent)))
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setCategory(NotificationCompat.CATEGORY_ERROR)
            .setAutoCancel(true)
            .setContentIntent(sessionPendingIntent(context, session.id, statusId(session.id)))
            .build()
        post(context, statusId(session.id), notification)
    }

    fun buildActiveForegroundNotification(
        context: Context,
        activeCount: Int,
        approvalCount: Int,
    ): Notification {
        ensureChannels(context)
        val count = activeCount.coerceAtLeast(1)
        val body = if (approvalCount > 0) {
            context.getString(R.string.notif_active_body_approval, approvalCount)
        } else {
            context.getString(R.string.notif_active_body_running)
        }
        val openAppIntent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pendingIntent = PendingIntent.getActivity(
            context,
            ACTIVE_NOTIFICATION_ID,
            openAppIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return NotificationCompat.Builder(context, CHANNEL_ACTIVE)
            .setSmallIcon(R.drawable.ic_launcher_monochrome)
            .setContentTitle(context.getString(R.string.notif_active_title, count))
            .setContentText(body)
            .setOngoing(true)
            .setSilent(true)
            .setOnlyAlertOnce(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setContentIntent(pendingIntent)
            .build()
    }

    fun cancelSession(context: Context, sessionId: String) {
        val manager = NotificationManagerCompat.from(context)
        ignoreErrors {
            manager.cancel(approvalId(sessionId))
            manager.cancel(statusId(sessionId))
        }
    }

    private fun post(context: Context, id: Int, notification: Notification) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        try {
            NotificationManagerCompat.from(context).notify(id, notification)
        } catch (_: SecurityException) {
            // Permission revoked concurrently.
        } catch (_: Throwable) {
            // Ignore notification delivery errors on restricted ROMs.
        }
    }

    private fun sessionPendingIntent(context: Context, sessionId: String, requestCode: Int): PendingIntent {
        val intent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(EXTRA_SESSION_ID, sessionId)
        }
        return PendingIntent.getActivity(
            context,
            requestCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    private fun sessionDisplayName(session: Session): String =
        session.title.trim().ifEmpty { agentLabel(session.agent) }.take(48)

    private fun approvalId(sessionId: String): Int = APPROVAL_ID_BASE + (sessionId.hashCode() and 0x3FFF)
    private fun statusId(sessionId: String): Int = STATUS_ID_BASE + (sessionId.hashCode() and 0x3FFF)
}

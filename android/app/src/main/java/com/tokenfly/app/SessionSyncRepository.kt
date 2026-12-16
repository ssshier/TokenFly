package com.tokenfly.app

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext

internal data class SessionListSyncResult(
    val sessions: List<Session>,
    val tombstoneIds: Set<String>,
    val nextTombstoneCursor: Long,
    val retentionDays: Int,
    val loadedSessionId: String?,
)

internal class SessionSyncRepository(
    private val sessionCache: SessionCacheStore,
) {
    fun loadScope(remote: Boolean, deviceId: String?): CachedSessionScope {
        val scopeKey = SessionPinStore.scope(remote, deviceId)
        return runCatching { sessionCache.load(scopeKey) }.getOrDefault(CachedSessionScope())
    }

    suspend fun saveScope(
        remote: Boolean,
        deviceId: String?,
        lastTombstoneCursor: Long,
        sessions: List<Session>,
    ) {
        val scopeKey = SessionPinStore.scope(remote, deviceId)
        val persistedSessions = sessions.map { session ->
            if (session.timeline.none { it.id.startsWith(PENDING_USER_PREFIX) }) session
            else session.copy(timeline = session.timeline.filterNot { it.id.startsWith(PENDING_USER_PREFIX) })
        }
        val snapshot = CachedSessionScope(
            lastTombstoneCursor = lastTombstoneCursor,
            sessions = persistedSessions,
        )
        withContext(Dispatchers.IO) {
            runCatching { sessionCache.save(scopeKey, snapshot) }
        }
    }

    suspend fun syncSingleSession(
        client: TokenFlyClient,
        cached: Session,
        pageSize: Int = 50,
    ): Session {
        val maxTimelineSeq = cached.timeline
            .asSequence()
            .filterNot { it.id.startsWith(PENDING_USER_PREFIX) }
            .maxOfOrNull { it.sequence }
            ?: 0L
        val afterRevision = if (maxTimelineSeq > 0L) minOf(cached.revision, maxTimelineSeq) else null
        val resp = client.syncSession(
            id = cached.id,
            knownEpoch = cached.projectionEpoch,
            afterRevision = afterRevision,
            pageSize = pageSize,
        )
        return mergeSyncResponse(cached, resp)
    }

    suspend fun syncSessionList(
        client: TokenFlyClient,
        existingSessions: List<Session>,
        selectedId: String?,
        loadedSessionId: String?,
        lastTombstoneCursor: Long,
        pageSize: Int = 50,
    ): SessionListSyncResult = coroutineScope {
        val existingById = existingSessions.associateBy { it.id }
        val cached = existingById[selectedId]
        val shouldSpeculate = selectedId != null && cached != null && loadedSessionId != selectedId
        val listDeferred = async { client.sessionsWithTombstones(lastTombstoneCursor) }
        val selectedDeferred = if (shouldSpeculate && selectedId != null && cached != null) {
            async { runCatching { syncSingleSession(client, cached, pageSize) }.getOrNull() }
        } else null

        val syncList = listDeferred.await()
        val tombIds = syncList.tombstones.mapTo(HashSet()) { it.first }
        val nextTombCursor = syncList.tombstones.maxOfOrNull { it.second } ?: lastTombstoneCursor
        val cutoff = System.currentTimeMillis() - syncList.retentionDays.toLong() * 24L * 60L * 60L * 1000L

        val summary = syncList.sessions.firstOrNull { it.id == selectedId }

        var syncedSelected: Session? = null
        if (selectedId != null && summary != null && selectedId !in tombIds) {
            if (loadedSessionId == selectedId && cached?.revision == summary.revision) {
                selectedDeferred?.cancel()
                syncedSelected = cached
            } else {
                val speculative = selectedDeferred?.await()
                if (speculative != null && speculative.revision >= summary.revision) {
                    syncedSelected = speculative
                } else {
                    val maxTimelineSeq = cached?.timeline
                        ?.asSequence()
                        ?.filterNot { it.id.startsWith(PENDING_USER_PREFIX) }
                        ?.maxOfOrNull { it.sequence }
                        ?: 0L
                    val afterRevision = if (cached != null && maxTimelineSeq > 0L) {
                        minOf(cached.revision, maxTimelineSeq)
                    } else {
                        null
                    }
                    val resp = client.syncSession(
                        id = selectedId,
                        knownEpoch = cached?.projectionEpoch,
                        afterRevision = afterRevision,
                        pageSize = pageSize,
                    )
                    syncedSelected = mergeSyncResponse(cached, resp)
                }
            }
        } else {
            selectedDeferred?.cancel()
        }

        val updatedList = syncList.sessions
            .filter { it.id !in tombIds && SessionCacheStore.keepWithinRetention(it, cutoff) }
            .map { item ->
                if (item.id == selectedId && syncedSelected != null) {
                    syncedSelected
                } else {
                    val prev = existingById[item.id]
                    if (prev != null && prev.projectionEpoch == item.projectionEpoch) {
                        val prevTimeline = if (item.revision > prev.revision) {
                            prev.timeline.filterNot { it.id.startsWith(PENDING_USER_PREFIX) }
                        } else {
                            prev.timeline
                        }
                        item.copy(
                            timeline = prevTimeline,
                            approvals = if (prev.revision == item.revision) prev.approvals else item.approvals,
                            configOptions = if (item.configOptions.isNotEmpty()) item.configOptions else prev.configOptions,
                            hasMoreOlder = prev.hasMoreOlder,
                            oldestSequence = prev.oldestSequence,
                        )
                    } else {
                        item
                    }
                }
            }

        SessionListSyncResult(
            sessions = updatedList,
            tombstoneIds = tombIds,
            nextTombstoneCursor = nextTombCursor,
            retentionDays = syncList.retentionDays,
            loadedSessionId = syncedSelected?.id,
        )
    }

    suspend fun loadOlderHistoryPage(
        client: TokenFlyClient,
        session: Session,
        limit: Int = 50,
    ): HistoryPageResponse = client.historyPage(
        id = session.id,
        projectionEpoch = session.projectionEpoch,
        beforeSequence = session.oldestSequence,
        limit = limit,
    )

    private fun mergeSyncResponse(cached: Session?, resp: SessionSyncResponse): Session {
        return if (resp.mode == "delta" && cached != null && cached.projectionEpoch == resp.projectionEpoch) {
            val shouldDropPending = resp.session.revision > cached.revision || resp.items.any { it.kind == "user" }
            val baseTimeline = if (shouldDropPending) {
                cached.timeline.filterNot { it.id.startsWith(PENDING_USER_PREFIX) }
            } else {
                cached.timeline
            }
            resp.session.copy(
                timeline = SessionCacheStore.mergeDeltaTimeline(baseTimeline, resp.items),
                hasMoreOlder = cached.hasMoreOlder,
                oldestSequence = if (cached.oldestSequence > 0L) cached.oldestSequence else resp.oldestSequence,
            )
        } else {
            resp.session.copy(
                timeline = resp.items,
                hasMoreOlder = resp.hasMoreOlder,
                oldestSequence = resp.oldestSequence,
            )
        }
    }

    companion object {
        const val PENDING_USER_PREFIX = "pending-user:"
    }
}

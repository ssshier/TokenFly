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
        limit: Int = HISTORY_PAGE_VISIBLE_LIMIT,
        shouldContinue: () -> Boolean = { true },
        onPage: (HistoryPageResponse) -> Unit = {},
    ): HistoryPageResponse {
        val targetVisible = limit.coerceAtLeast(1)
        val chunks = mutableListOf<List<TimelineItem>>()
        val seenIds = HashSet<String>()
        var cursor = session.oldestSequence
        var oldestSequence = 0L
        var hasMoreOlder = true
        var visibleCount = 0
        var totalBytes = 0
        var pagesFetched = 0

        while (hasMoreOlder && cursor > 0L && shouldContinue()) {
            val remainingVisible = (targetVisible - visibleCount).coerceAtLeast(1)
            val page = client.historyPage(
                id = session.id,
                projectionEpoch = session.projectionEpoch,
                beforeSequence = cursor,
                limit = remainingVisible,
            )
            pagesFetched += 1
            if (page.projectionEpoch != session.projectionEpoch || !shouldContinue()) {
                return HistoryPageResponse(
                    projectionEpoch = page.projectionEpoch,
                    items = chunks.asReversed().flatten(),
                    hasMoreOlder = hasMoreOlder,
                    oldestSequence = oldestSequence,
                )
            }

            val uniqueItems = ArrayList<TimelineItem>(page.items.size)
            for (item in page.items) {
                if (seenIds.add(item.id)) {
                    uniqueItems.add(item)
                    totalBytes += item.text.toByteArray(Charsets.UTF_8).size + 128
                    if (isVisibleHistoryItem(item)) visibleCount += 1
                }
            }

            val rawNextCursor = if (page.oldestSequence > 0L) page.oldestSequence else (uniqueItems.firstOrNull()?.sequence ?: 0L)
            val advanced = rawNextCursor in 1L until cursor

            if (uniqueItems.isNotEmpty() && advanced) {
                chunks.add(uniqueItems)
                oldestSequence = rawNextCursor
                cursor = rawNextCursor
                hasMoreOlder = page.hasMoreOlder
                onPage(
                    HistoryPageResponse(
                        projectionEpoch = session.projectionEpoch,
                        items = uniqueItems,
                        hasMoreOlder = hasMoreOlder,
                        oldestSequence = oldestSequence,
                    ),
                )
            } else if (uniqueItems.isNotEmpty()) {
                chunks.add(uniqueItems)
                if (oldestSequence == 0L && rawNextCursor > 0L) oldestSequence = rawNextCursor
                hasMoreOlder = false
                onPage(
                    HistoryPageResponse(
                        projectionEpoch = session.projectionEpoch,
                        items = uniqueItems,
                        hasMoreOlder = false,
                        oldestSequence = oldestSequence,
                    ),
                )
                break
            } else if (advanced && page.hasMoreOlder) {
                cursor = rawNextCursor
                hasMoreOlder = true
            } else {
                hasMoreOlder = false
                break
            }

            if (!hasMoreOlder || visibleCount >= targetVisible) break
            val pageCap = if (visibleCount == 0) MAX_HISTORY_TOOL_ONLY_PAGES else MAX_HISTORY_CONTINUATION_PAGES
            val byteCap = if (visibleCount == 0) MAX_HISTORY_TOOL_ONLY_BYTES else MAX_HISTORY_CONTINUATION_BYTES
            if (pagesFetched >= pageCap || totalBytes >= byteCap) break
        }

        return HistoryPageResponse(
            projectionEpoch = session.projectionEpoch,
            items = chunks.asReversed().flatten(),
            hasMoreOlder = hasMoreOlder,
            oldestSequence = oldestSequence,
        )
    }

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
        const val HISTORY_PAGE_VISIBLE_LIMIT = 5
        private const val MAX_HISTORY_CONTINUATION_PAGES = 8
        private const val MAX_HISTORY_TOOL_ONLY_PAGES = 40
        private const val MAX_HISTORY_CONTINUATION_BYTES = 2 * 1024 * 1024
        private const val MAX_HISTORY_TOOL_ONLY_BYTES = 16 * 1024 * 1024

        internal fun isVisibleHistoryItem(item: TimelineItem): Boolean =
            item.kind != "tool" && item.kind != "thought" && item.code != "turn.end"
    }
}

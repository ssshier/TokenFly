package com.tokenfly.app

import android.Manifest
import android.content.pm.PackageManager
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.collectIsDraggedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay

private var lastMeasuredBottomDockHeightPx = 0

@Composable
internal fun SessionScreen(state: AppState, session: Session, model: TokenFlyViewModel) {
    val colors = LocalTokenFlyColors.current
    BackHandler(enabled = state.selectedId == session.id) { model.select(null) }

    var confirmForceStop by remember(session.id) { mutableStateOf(false) }
    var confirmClose by remember(session.id) { mutableStateOf(false) }
    var confirmDelete by remember(session.id) { mutableStateOf(false) }
    var previewCode by remember(session.id) { mutableStateOf<Pair<String, String>?>(null) }
    var editingConfig by remember(session.id) { mutableStateOf<SessionConfigOption?>(null) }

    val expandedSet = state.expandedItems[session.id].orEmpty()
    val timelineEntries = remember(session.timeline, expandedSet) { groupTimelineItems(session.timeline, expandedSet) }
    val savedAnchor = state.readingAnchors[session.id]
    val listState = rememberLazyListState(
        initialFirstVisibleItemIndex = savedAnchor?.first ?: if (timelineEntries.isNotEmpty()) timelineEntries.size + 1 else 0,
        initialFirstVisibleItemScrollOffset = savedAnchor?.second ?: 0,
    )
    val isAtBottom by remember(listState) {
        derivedStateOf {
            val total = listState.layoutInfo.totalItemsCount
            total == 0 || !listState.canScrollForward
        }
    }
    val userDragging by listState.interactionSource.collectIsDraggedAsState()
    var bottomDockHeightPx by remember(session.id) { mutableIntStateOf(lastMeasuredBottomDockHeightPx) }
    var seenCount by remember(session.id) { mutableIntStateOf(session.timeline.size) }
    var followTail by remember(session.id) { mutableStateOf(savedAnchor == null) }
    var scrollingToTail by remember(session.id) { mutableStateOf(false) }
    val isSyncingSession = state.syncingSessionId == session.id
    val isSyncingEmpty = isSyncingSession && session.timeline.isEmpty()
    val isSyncingRefresh = isSyncingSession && session.timeline.isNotEmpty()
    var showSyncPlaceholder by remember(session.id) { mutableStateOf(false) }
    var showRefreshPill by remember(session.id) { mutableStateOf(false) }
    var contentRevealReady by remember(session.id) { mutableStateOf(session.timeline.isNotEmpty()) }
    val contentAlpha by animateFloatAsState(
        targetValue = if (contentRevealReady) 1f else 0f,
        animationSpec = tween(durationMillis = 260, easing = FastOutSlowInEasing),
        label = "session_content_alpha",
    )
    val contentOffsetY by animateDpAsState(
        targetValue = if (contentRevealReady) 0.dp else 14.dp,
        animationSpec = tween(durationMillis = 280, easing = FastOutSlowInEasing),
        label = "session_content_offset",
    )

    LaunchedEffect(session.id, isSyncingEmpty) {
        if (isSyncingEmpty) {
            delay(60L)
            showSyncPlaceholder = true
        } else {
            showSyncPlaceholder = false
        }
    }

    LaunchedEffect(session.id, isSyncingRefresh) {
        if (isSyncingRefresh) {
            delay(260L)
            showRefreshPill = true
        } else {
            showRefreshPill = false
        }
    }

    LaunchedEffect(session.id, timelineEntries.isEmpty(), isSyncingEmpty) {
        if (!contentRevealReady && timelineEntries.isNotEmpty()) {
            if (followTail && !userDragging) {
                seenCount = session.timeline.size
                scrollingToTail = true
                try {
                    repeat(3) {
                        withFrameNanos { }
                        val count = listState.layoutInfo.totalItemsCount
                        if (count > 0 && listState.canScrollForward) {
                            listState.scrollToItem(count - 1)
                        }
                    }
                } finally {
                    scrollingToTail = false
                }
            }
            contentRevealReady = true
        }
    }

    DisposableEffect(session.id) {
        onDispose {
            if (followTail || isAtBottom) {
                model.clearReadingAnchor(session.id)
            } else {
                model.saveReadingAnchor(
                    session.id,
                    listState.firstVisibleItemIndex,
                    listState.firstVisibleItemScrollOffset,
                )
            }
        }
    }

    LaunchedEffect(session.id, listState) {
        snapshotFlow { listState.isScrollInProgress }.collect { scrolling ->
            if (scrolling && !scrollingToTail) followTail = false
        }
    }

    LaunchedEffect(
        session.id,
        session.timeline.size,
        timelineEntries.size,
        session.timeline.lastOrNull()?.text?.length,
        contentRevealReady,
        followTail,
        userDragging,
        bottomDockHeightPx,
    ) {
        if (contentRevealReady && followTail && !userDragging && timelineEntries.isNotEmpty()) {
            seenCount = session.timeline.size
            snapshotFlow {
                Triple(
                    listState.layoutInfo.totalItemsCount,
                    listState.canScrollForward,
                    listState.isScrollInProgress,
                )
            }.collect { (count, canScrollForward, scrolling) ->
                if (count > 0 && canScrollForward && !scrolling) {
                    scrollingToTail = true
                    try {
                        listState.scrollToItem(count - 1)
                    } finally {
                        scrollingToTail = false
                    }
                }
            }
        }
    }
    LaunchedEffect(isAtBottom, userDragging, listState.isScrollInProgress) {
        if (isAtBottom && !listState.isScrollInProgress && listState.layoutInfo.totalItemsCount > 0) {
            followTail = true
            seenCount = session.timeline.size
        } else if (userDragging) {
            followTail = false
        }
    }

    val unreadCount = (session.timeline.size - seenCount).coerceAtLeast(0)
    val draft = state.drafts[session.id].orEmpty()
    val attachments = state.attachments[session.id].orEmpty()
    val isOnline = state.connection == ConnectionStatus.Online
    val isActiveTurn = session.status in setOf("dispatching", "running", "waiting_approval", "cancelling")

    val context = LocalContext.current
    var pendingCameraUri by remember(session.id) { mutableStateOf<Uri?>(null) }
    val takePictureLauncher = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { saved ->
        if (saved) {
            pendingCameraUri?.let { model.attachFromUri(session.id, it, "camera_photo.jpg") }
        }
        pendingCameraUri = null
    }
    fun startCameraCapture() {
        runCatching { AttachmentHelper.createCameraCaptureUri(context) }
            .onSuccess { uri ->
                pendingCameraUri = uri
                takePictureLauncher.launch(uri)
            }
            .onFailure { model.reportError(it.message ?: tr(R.string.ui_unable_to_create_photo_file_a8b747)) }
    }
    val cameraPermissionLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) startCameraCapture()
        else model.reportError(tr(R.string.ui_camera_permission_is_required_to_take_ddbea4))
    }
    val pickPhotoLauncher = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri != null) model.attachFromUri(session.id, uri)
    }
    val pickFileLauncher = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) model.attachFromUri(session.id, uri)
    }
    val launchCamera: () -> Unit = {
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            startCameraCapture()
        } else {
            cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
        }
    }

    val density = LocalDensity.current
    val imeBottom = WindowInsets.ime.getBottom(density)
    val screenHeight = LocalConfiguration.current.screenHeightDp.dp
    val keyboard = LocalSoftwareKeyboardController.current
    val approvalScroll = rememberScrollState()
    val topPadDp = if (session.configOptions.isEmpty()) 76.dp else 114.dp
    val bottomPadDp = with(density) { bottomDockHeightPx.toDp() }.coerceAtLeast(84.dp) + 8.dp
    BoxWithConstraints(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().imePadding()) {
        // Older Android versions can resize the window without exposing IME insets.
        val keyboardVisible = imeBottom > 0 || maxHeight < screenHeight * 0.72f
        val approvalMaxHeight = maxHeight * 0.38f
        Box(Modifier.fillMaxSize()) {
            LazyColumn(
                state = listState,
                modifier = Modifier
                    .fillMaxSize()
                    .graphicsLayer {
                        alpha = contentAlpha
                        translationY = contentOffsetY.toPx()
                    }
                    .testTag("timeline_list"),
                contentPadding = PaddingValues(top = topPadDp, bottom = bottomPadDp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                item(key = "header-spacer") {
                    Column(Modifier.fillMaxWidth()) {
                        if (session.hasMoreOlder) {
                            TextButton(
                                onClick = { model.loadOlderHistory(session.id) },
                                enabled = !state.loadingOlderHistory && isOnline,
                                modifier = Modifier.align(Alignment.CenterHorizontally),
                            ) {
                                Text(
                                    text = if (state.loadingOlderHistory) tr(R.string.ui_loading_older_messages_0206ef) else tr(R.string.ui_load_older_messages_5bf3f2),
                                    color = colors.statusAccentText,
                                    fontSize = 12.sp,
                                )
                            }
                        }
                        if (session.historyTruncated) {
                            Text(
                                text = tr(R.string.ui_older_messages_have_been_removed_from_6c887b),
                                color = colors.muted,
                                fontSize = 12.sp,
                                modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                            )
                        } else if (!session.hasMoreOlder) {
                            Spacer(Modifier.height(6.dp))
                        }
                    }
                }
                itemsIndexed(timelineEntries, key = { _, entry -> entry.key }) { index, entry ->
                    val isLiveTail = isOnline && isActiveTurn && index == timelineEntries.lastIndex
                    when (entry) {
                        is TimelineEntry.Turn -> TurnSummary(entry, entry.key in expandedSet) {
                            model.toggleExpandedItem(session.id, entry.key)
                        }
                        is TimelineEntry.Single -> TimelineRow(
                            media = MediaContext(model, state.activeDeviceId, state.connection, session.workspace, session.id),
                            item = entry.item,
                            expanded = entry.item.id in expandedSet,
                            isLiveActive = isLiveTail,
                            onToggleExpand = { model.toggleExpandedItem(session.id, entry.item.id) },
                            onOpenCodePreview = { lang, code -> previewCode = lang to code },
                        )
                        is TimelineEntry.IntermediateGroup -> IntermediateGroupRow(
                            group = entry,
                            groupExpanded = entry.key in expandedSet,
                            expandedItemIds = expandedSet,
                            isLiveActive = isLiveTail,
                            onToggleGroup = { model.toggleExpandedItem(session.id, entry.key) },
                            onToggleItem = { itemId -> model.toggleExpandedItem(session.id, itemId) },
                        )
                    }
                }
                if (isOnline && isActiveTurn && timelineEntries.isNotEmpty()) {
                    item(key = "turn-activity") {
                        val label = turnActivity(session)
                        Row(
                            Modifier.padding(horizontal = 16.dp).testTag("turn_activity"),
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            if (session.status != "waiting_approval") {
                                RunningStatusGlyph(color = colors.muted, contentDescription = label, size = 12.dp)
                            }
                            Text(label, color = colors.muted, fontSize = 13.sp)
                        }
                    }
                }
                item(key = "footer-spacer") { Spacer(Modifier.height(10.dp)) }
            }

            AnimatedVisibility(
                visible = showSyncPlaceholder,
                enter = fadeIn(animationSpec = tween(durationMillis = 200)),
                exit = fadeOut(animationSpec = tween(durationMillis = 180)),
                modifier = Modifier.fillMaxSize(),
            ) {
                SessionSyncPlaceholder(topPadding = topPadDp, bottomPadding = bottomPadDp)
            }

            AnimatedVisibility(
                visible = !isSyncingEmpty && session.timeline.isEmpty(),
                enter = fadeIn(animationSpec = tween(durationMillis = 220)),
                exit = fadeOut(animationSpec = tween(durationMillis = 150)),
                modifier = Modifier.fillMaxSize(),
            ) {
                Box(
                    Modifier
                        .fillMaxSize()
                        .padding(top = topPadDp, bottom = bottomPadDp),
                    contentAlignment = Alignment.Center,
                ) {
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        Text(tr(R.string.ui_ready_start_anytime_22a30e), color = colors.ink, fontSize = 20.sp, fontWeight = FontWeight.SemiBold)
                        Text(tr(R.string.ui_describe_your_mission_to_7c89d9, agentLabel(session.agent)), color = colors.muted, fontSize = 14.sp, modifier = Modifier.padding(top = 6.dp))
                    }
                }
            }

            SessionFloatingHeader(
                session = session,
                deviceName = currentDeviceName(state),
                connection = state.connection,
                onReconnectNow = { model.reconnectNow() },
                isOnline = isOnline,
                busy = state.busy,
                onBack = { model.select(null) },
                onWorkspace = { model.openWorkspace(session.workspace) },
                onClose = { confirmClose = true },
                onDelete = { confirmDelete = true },
                onEditConfig = { editingConfig = it },
                modifier = Modifier.align(Alignment.TopCenter),
            )

            AnimatedVisibility(
                visible = showRefreshPill,
                enter = fadeIn(animationSpec = tween(durationMillis = 180)) +
                    slideInVertically(animationSpec = tween(durationMillis = 200)) { -it / 2 },
                exit = fadeOut(animationSpec = tween(durationMillis = 160)) +
                    slideOutVertically(animationSpec = tween(durationMillis = 160)) { -it / 2 },
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .padding(top = topPadDp + 4.dp),
            ) {
                val syncingLabel = tr(R.string.ui_one_click_synchronization_in_progress_17698b)
                Row(
                    modifier = Modifier
                        .floatingSurface(CircleShape)
                        .padding(horizontal = 12.dp, vertical = 6.dp)
                        .testTag("session_sync_pill"),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    RunningStatusGlyph(color = colors.muted, contentDescription = syncingLabel, size = 12.dp)
                    Text(
                        text = syncingLabel,
                        color = colors.muted,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
                        maxLines = 1,
                    )
                }
            }

            Column(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth()
                    .background(Brush.verticalGradient(listOf(colors.canvas.copy(alpha = 0.0f), colors.canvas.copy(alpha = 0.90f)))),
            ) {
                if (!followTail && !isAtBottom && session.timeline.isNotEmpty()) {
                    Row(
                        modifier = Modifier
                            .align(Alignment.CenterHorizontally)
                            .padding(bottom = 8.dp)
                            .floatingSurface(RoundedCornerShape(20.dp))
                            .clickable {
                                followTail = true
                                seenCount = session.timeline.size
                            }
                            .padding(horizontal = 14.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Icon(AppIcons.ChevronDown, contentDescription = tr(R.string.ui_back_to_bottom_2fdb6c), tint = colors.ink, modifier = Modifier.size(16.dp))
                        Text(
                            text = if (unreadCount > 0) tr(R.string.ui_there_are_new_messages_e78ad7, unreadCount) else tr(R.string.ui_back_to_bottom_2fdb6c),
                            color = colors.ink,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium,
                        )
                    }
                }

                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .onSizeChanged {
                            bottomDockHeightPx = it.height
                            if (it.height > 0) lastMeasuredBottomDockHeightPx = it.height
                        },
                ) {
                    if (session.approvals.isNotEmpty()) {
                        if (keyboardVisible) {
                            TextButton(onClick = { keyboard?.hide() }, modifier = Modifier.padding(horizontal = 12.dp)) {
                                Text(tr(R.string.ui_authorization_pending_confirmation_hid_8c6482, session.approvals.size), color = colors.statusWarning, fontSize = 12.sp)
                            }
                        } else {
                            Column(Modifier.heightIn(max = approvalMaxHeight).verticalScroll(approvalScroll).testTag("approval_list")) {
                                session.approvals.forEach { approval ->
                                    ApprovalCard(
                                        approval = approval,
                                        enabled = !state.busy && isOnline && session.permissionMode != "read_only",
                                        isOnline = isOnline,
                                        onAnswer = { option -> model.approve(session.id, approval.id, option) },
                                    )
                                }
                            }
                            if (approvalScroll.maxValue > 0) {
                                Text(tr(R.string.ui_swipe_to_view_the_complete_authorized_30e1f4), color = colors.muted, fontSize = 11.sp, modifier = Modifier.padding(horizontal = 16.dp))
                            }
                        }
                    }

                    session.error?.let { ErrorBanner(it, modifier = Modifier.padding(horizontal = 14.dp, vertical = 4.dp)) }
                    if (session.canAttemptResume && session.status == "failed") {
                        TextButton(
                            onClick = { model.resume(session.id) },
                            enabled = !state.busy && isOnline,
                            modifier = Modifier.padding(horizontal = 12.dp),
                        ) {
                            Text(tr(R.string.ui_attempt_to_resume_session_by_acp_capab_29b8d4), color = colors.statusAccentText)
                        }
                    }
                    state.error?.let { ErrorBanner(it, modifier = Modifier.padding(horizontal = 14.dp, vertical = 4.dp), onDismiss = { model.dismissError() }) }
                    if (state.sendUncertain) {
                        Text(
                            text = tr(R.string.ui_the_sending_result_is_pending_confirma_4cd939),
                            color = colors.statusWarning,
                            fontSize = 12.sp,
                            modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
                        )
                    }
                    if (session.status == "cancelling") {
                        TextButton(
                            onClick = { confirmForceStop = true },
                            enabled = !state.busy && isOnline,
                            modifier = Modifier.padding(horizontal = 12.dp),
                        ) {
                            Text(tr(R.string.ui_agent_not_responding_force_end_of_proc_ae2b6f), color = colors.errorText)
                        }
                    }
                    if (session.permissionMode == "read_only") {
                        Text(
                            text = tr(R.string.ui_read_only_permissions_view_only_disabl_3dd950),
                            color = colors.statusAccentText,
                            fontSize = 11.sp,
                            modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
                        )
                    } else if (!isOnline) {
                        Text(
                            text = tr(R.string.ui_currently_offline_you_can_continue_edi_2a6574),
                            color = colors.statusWarning,
                            fontSize = 11.sp,
                            modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
                        )
                    }

                    state.uploadPercent?.let { percent ->
                        TextButton(onClick = model::cancelUpload) { Text(tr(R.string.media_upload, percent)) }
                    }
                    FloatingComposer(
                        session = session,
                        draft = draft,
                        isOnline = isOnline,
                        busy = state.busy,
                        onDraftChange = { model.updateDraft(session.id, it) },
                        onSend = { followTail = true; model.send(session.id) },
                        onCancel = { model.cancel(session.id) },
                        onWorkspace = { model.openWorkspace(session.workspace) },
                        onEditConfig = { editingConfig = it },
                        onSelectPermission = { mode -> model.setPermissionMode(session.id, mode) },
                        attachments = attachments,
                        onTakePhoto = launchCamera,
                        onPickPhoto = { pickPhotoLauncher.launch("image/*") },
                        onPickFile = { pickFileLauncher.launch(arrayOf("*/*")) },
                        onRemoveAttachment = { id -> model.removeAttachment(session.id, id) },
                    )
                }
            }
        }
    }

    previewCode?.let { (lang, code) ->
        CodePreviewDialog(language = lang, code = code, onDismiss = { previewCode = null })
    }

    editingConfig?.let { option ->
        ConfigOptionPickerDialog(
            option = option,
            selectedValue = option.currentValue,
            onSelect = { value ->
                editingConfig = null
                model.setSessionConfig(session.id, option.id, value)
            },
            onDismiss = { editingConfig = null },
        )
    }

    if (confirmForceStop) {
        TokenFlySheetDialog(
            onDismissRequest = { confirmForceStop = false },
            title = tr(R.string.ui_end_agent_process_915730),
            primaryLabel = tr(R.string.ui_end_agent_bb8ca6),
            primaryEnabled = !state.busy && isOnline && session.status == "cancelling",
            primaryDestructive = true,
            onPrimaryClick = { confirmForceStop = false; model.forceStop(session.id) },
            secondaryLabel = tr(R.string.ui_keep_waiting_68d85f),
            onSecondaryClick = { confirmForceStop = false },
        ) {
            Text(
                tr(R.string.ui_task_results_may_not_be_confirmed_and_f2c25a),
                color = colors.inkSoft,
                fontSize = 14.sp,
                lineHeight = 20.sp,
            )
        }
    }

    if (confirmClose) {
        TokenFlySheetDialog(
            onDismissRequest = { confirmClose = false },
            title = tr(R.string.ui_close_idle_session_889141),
            primaryLabel = tr(R.string.ui_close_session_965df3),
            primaryEnabled = !state.busy && isOnline && session.status == "idle",
            primaryDestructive = true,
            onPrimaryClick = { confirmClose = false; model.closeSession(session.id) },
            secondaryLabel = tr(R.string.ui_cancel_2cd0f3),
            onSecondaryClick = { confirmClose = false },
        ) {
            Text(
                tr(R.string.ui_the_agent_process_will_be_ended_and_th_2283c6),
                color = colors.inkSoft,
                fontSize = 14.sp,
                lineHeight = 20.sp,
            )
        }
    }

    if (confirmDelete) {
        TokenFlySheetDialog(
            onDismissRequest = { confirmDelete = false },
            title = tr(R.string.ui_remove_from_conversation_list_3f6ca3),
            primaryLabel = tr(R.string.ui_remove_6135d4),
            primaryEnabled = !state.busy && isOnline && !isActiveTurn,
            primaryDestructive = true,
            onPrimaryClick = { confirmDelete = false; model.deleteSession(session.id) },
            secondaryLabel = tr(R.string.ui_cancel_2cd0f3),
            onSecondaryClick = { confirmDelete = false },
        ) {
            Text(
                tr(R.string.ui_the_session_records_on_the_current_wor_1ded99),
                color = colors.inkSoft,
                fontSize = 14.sp,
                lineHeight = 20.sp,
            )
        }
    }
}

@Composable
private fun SessionSyncPlaceholder(topPadding: Dp, bottomPadding: Dp) {
    val colors = LocalTokenFlyColors.current
    val syncingLabel = tr(R.string.ui_one_click_synchronization_in_progress_17698b)
    val transition = rememberInfiniteTransition(label = "session_sync_placeholder")
    val pulse by transition.animateFloat(
        initialValue = 0.45f,
        targetValue = 0.95f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 1100, easing = FastOutSlowInEasing),
            repeatMode = RepeatMode.Reverse,
        ),
        label = "session_sync_pulse",
    )
    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(start = 16.dp, end = 16.dp, top = topPadding, bottom = bottomPadding + 16.dp)
            .testTag("session_sync_placeholder"),
        verticalArrangement = Arrangement.Bottom,
    ) {
        Column(
            modifier = Modifier.fillMaxWidth(0.78f),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Box(
                Modifier
                    .fillMaxWidth(0.92f)
                    .height(14.dp)
                    .clip(RoundedCornerShape(7.dp))
                    .background(colors.subtle.copy(alpha = pulse)),
            )
            Box(
                Modifier
                    .fillMaxWidth(0.68f)
                    .height(14.dp)
                    .clip(RoundedCornerShape(7.dp))
                    .background(colors.activitySurface.copy(alpha = pulse)),
            )
        }
        Spacer(Modifier.height(18.dp))
        Box(
            modifier = Modifier.fillMaxWidth(),
            contentAlignment = Alignment.CenterEnd,
        ) {
            Box(
                Modifier
                    .fillMaxWidth(0.56f)
                    .height(40.dp)
                    .clip(RoundedCornerShape(18.dp))
                    .background(colors.subtle.copy(alpha = pulse)),
            )
        }
        Spacer(Modifier.height(18.dp))
        Column(
            modifier = Modifier.fillMaxWidth(0.84f),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Box(
                Modifier
                    .fillMaxWidth()
                    .height(14.dp)
                    .clip(RoundedCornerShape(7.dp))
                    .background(colors.subtle.copy(alpha = pulse)),
            )
            Box(
                Modifier
                    .fillMaxWidth(0.82f)
                    .height(14.dp)
                    .clip(RoundedCornerShape(7.dp))
                    .background(colors.activitySurface.copy(alpha = pulse)),
            )
            Box(
                Modifier
                    .fillMaxWidth(0.46f)
                    .height(14.dp)
                    .clip(RoundedCornerShape(7.dp))
                    .background(colors.activitySurface.copy(alpha = pulse)),
            )
        }
        Spacer(Modifier.height(22.dp))
        Row(
            modifier = Modifier.align(Alignment.CenterHorizontally),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(7.dp),
        ) {
            RunningStatusGlyph(color = colors.muted, contentDescription = syncingLabel, size = 13.dp)
            Text(
                text = syncingLabel,
                color = colors.muted,
                fontSize = 12.sp,
                fontWeight = FontWeight.Medium,
            )
        }
    }
}

@Composable
private fun SessionFloatingHeader(
    session: Session,
    deviceName: String,
    connection: ConnectionStatus,
    onReconnectNow: () -> Unit,
    isOnline: Boolean,
    busy: Boolean,
    onBack: () -> Unit,
    onWorkspace: () -> Unit,
    onClose: () -> Unit,
    onDelete: () -> Unit,
    onEditConfig: (SessionConfigOption) -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = LocalTokenFlyColors.current
    var showMenu by remember(session.id) { mutableStateOf(false) }
    val canEditConfig = isOnline && session.status == "idle" && !busy

    Column(
        modifier = modifier
            .fillMaxWidth()
            .background(Brush.verticalGradient(listOf(colors.canvas.copy(alpha = .98f), colors.canvas.copy(alpha = .92f), Color.Transparent)))
            .padding(bottom = 8.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            BackIconButton(tr(R.string.ui_return_572cf4), onBack)
            ContextHeaderTitle(session.title, session.workspace, deviceName, connection, modifier = Modifier.weight(1f), onClick = onReconnectNow)
            Row(modifier = Modifier.floatingSurface(CircleShape), verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClick = onWorkspace, enabled = isOnline, modifier = Modifier.size(48.dp).semantics { contentDescription = tr(R.string.ui_file_39932f) }) {
                    WorkspaceGlyph(if (isOnline) colors.ink else colors.faint)
                }
                Box {
                    IconButton(onClick = { showMenu = true }, modifier = Modifier.size(48.dp)) {
                        Icon(AppIcons.More, contentDescription = tr(R.string.ui_session_options_e25c1b), tint = colors.ink)
                    }
                    TokenFlyPopupMenu(
                        expanded = showMenu,
                        onDismissRequest = { showMenu = false },
                        modifier = Modifier.widthIn(min = 210.dp),
                    ) {
                        TokenFlyPopupRow(
                            title = tr(R.string.ui_browse_workspace_a360c9),
                            enabled = isOnline,
                            leading = { FolderGlyph(if (isOnline) colors.ink else colors.faint, Modifier.size(19.dp)) },
                            onClick = { showMenu = false; onWorkspace() },
                        )
                        if (session.status == "idle") {
                            TokenFlyPopupRow(
                                title = tr(R.string.ui_close_session_965df3),
                                enabled = isOnline && !busy,
                                onClick = { showMenu = false; onClose() },
                            )
                        }
                        if (session.status in setOf("idle", "failed", "unknown") && session.approvals.isEmpty()) {
                            TokenFlyPopupRow(
                                title = tr(R.string.ui_remove_from_list_e29e4f),
                                titleColor = colors.errorText,
                                enabled = isOnline && !busy,
                                onClick = { showMenu = false; onDelete() },
                            )
                        }
                    }
                }
            }
        }
        if (session.configOptions.isNotEmpty()) {
            Row(
                modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 14.dp, vertical = 2.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                session.configOptions.forEach { option ->
                    Row(
                        modifier = Modifier.floatingSurface(CircleShape).clickable(enabled = canEditConfig) { onEditConfig(option) }.padding(horizontal = 12.dp, vertical = 6.dp),
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(configCategoryLabel(option), color = colors.muted, fontSize = 11.sp)
                        Text(selectedChoiceName(option), color = if (canEditConfig) colors.statusAccentText else colors.inkSoft, fontSize = 11.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
        }
    }
}

internal sealed interface TimelineEntry {
    val key: String
    data class Single(val item: TimelineItem) : TimelineEntry {
        override val key: String get() = item.id
    }
    data class IntermediateGroup(override val key: String, val items: List<TimelineItem>) : TimelineEntry
    data class Turn(override val key: String, val durationMs: Long, val hasSteps: Boolean) : TimelineEntry
}

private fun isIntermediateKind(kind: String): Boolean = kind == "thought" || kind == "tool"

internal fun groupTimelineItems(timeline: List<TimelineItem>, expanded: Set<String>): List<TimelineEntry> {
    val entries = mutableListOf<TimelineEntry>()
    var i = 0
    fun appendUntil(end: Int) {
        while (i < end) {
            val start = i++
            val first = timeline[start]
            if (isIntermediateKind(first.kind)) {
                while (i < end && isIntermediateKind(timeline[i].kind)) i++
            }
            entries += if (i == start + 1) TimelineEntry.Single(first)
                else TimelineEntry.IntermediateGroup("intermediate:${first.id}", timeline.subList(start, i))
        }
    }
    timeline.forEachIndexed { index, end ->
        if (end.code != "turn.end") return@forEachIndexed
        val duration = end.params["durationMs"]?.toLongOrNull() ?: return@forEachIndexed
        val prompt = end.params["promptSequence"]?.toLongOrNull() ?: return@forEachIndexed
        val answer = end.params["answerSequence"]?.toLongOrNull() ?: return@forEachIndexed
        if (duration < 0 || prompt <= 0 || answer <= prompt || answer > end.sequence) return@forEachIndexed
        var start = index
        while (start > i && timeline[start - 1].sequence > prompt && timeline[start - 1].kind != "user") start--
        appendUntil(start)
        while (i < index && timeline[i].sequence < answer) i++
        entries += TimelineEntry.Turn(end.id, duration, i > start)
        if (end.id in expanded) {
            for (step in start until i) entries += TimelineEntry.Single(timeline[step])
        }
        appendUntil(index)
        i++ // The elapsed label replaces the completion notice.
    }
    appendUntil(timeline.size)
    return entries
}

internal fun turnActivity(session: Session): String {
    if (session.status != "running") return statusLabel(session.status)
    val last = session.timeline.lastOrNull()
    return when {
        last?.kind == "thought" -> tr(R.string.turn_thinking)
        last?.kind == "tool" && last.params["status"] !in setOf("completed", "failed", "cancelled") -> tr(R.string.turn_tool)
        else -> tr(R.string.turn_working)
    }
}

internal fun turnLabel(durationMs: Long): String {
    if (durationMs < 1000) return tr(R.string.turn_under_second)
    val seconds = durationMs / 1000
    val duration = buildList {
        if (seconds >= 3600) add(tr(R.string.turn_hour, seconds / 3600))
        if (seconds >= 60) add(tr(R.string.turn_minute, seconds / 60 % 60))
        add(tr(R.string.turn_second, seconds % 60))
    }
    return tr(R.string.turn_duration, duration.joinToString(" "))
}

@Composable
private fun TurnSummary(turn: TimelineEntry.Turn, expanded: Boolean, toggle: () -> Unit) {
    val colors = LocalTokenFlyColors.current
    Row(
        Modifier.padding(horizontal = 16.dp).testTag("turn_summary")
            .then(if (turn.hasSteps) Modifier.clickable(onClick = toggle) else Modifier)
            .padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Text(turnLabel(turn.durationMs), color = colors.muted, fontSize = 13.sp)
        if (turn.hasSteps) Icon(
            imageVector = if (expanded) AppIcons.ChevronDown else AppIcons.ChevronRight,
            contentDescription = if (expanded) tr(R.string.ui_close_afd4b7) else tr(R.string.ui_expand_00bd39),
            tint = colors.muted, modifier = Modifier.size(14.dp),
        )
    }
}

@Composable
private fun IntermediateGroupRow(
    group: TimelineEntry.IntermediateGroup,
    groupExpanded: Boolean,
    expandedItemIds: Set<String>,
    isLiveActive: Boolean = false,
    onToggleGroup: () -> Unit,
    onToggleItem: (String) -> Unit,
) {
    val colors = LocalTokenFlyColors.current
    val thoughtCount = remember(group.items) { group.items.count { it.kind == "thought" } }
    val toolCount = remember(group.items) { group.items.count { it.kind == "tool" } }
    val thoughtLabel = tr(R.string.ui_reasoning_process_649f36)
    val toolLabel = tr(R.string.ui_tool_call_a8ca3c)
    val headerLabel = buildString {
        if (thoughtCount > 0) append("$thoughtLabel $thoughtCount")
        if (thoughtCount > 0 && toolCount > 0) append(" · ")
        if (toolCount > 0) append("$toolLabel $toolCount")
    }
    val latestSummary = remember(group.items) {
        group.items.lastOrNull()?.let { last ->
            sanitizeRenderText(last.text).lineSequence().firstOrNull { it.isNotBlank() }?.take(80)
        }.orEmpty()
    }
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp)
            .clip(RoundedCornerShape(12.dp))
            .background(colors.activitySurface)
            .border(1.dp, colors.border, RoundedCornerShape(12.dp)),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clickable(onClick = onToggleGroup)
                .padding(horizontal = 12.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(
                modifier = Modifier.weight(1f),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(headerLabel, color = colors.statusAccentText, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
                if (!groupExpanded && latestSummary.isNotEmpty()) {
                    Text(
                        text = latestSummary,
                        color = colors.muted,
                        fontSize = 12.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                }
            }
            Icon(
                imageVector = if (groupExpanded) AppIcons.ChevronUp else AppIcons.ChevronDown,
                contentDescription = if (groupExpanded) tr(R.string.ui_close_afd4b7) else tr(R.string.ui_expand_00bd39),
                tint = colors.muted,
                modifier = Modifier.size(18.dp),
            )
        }
        if (groupExpanded) {
            Column(
                modifier = Modifier.fillMaxWidth().padding(start = 6.dp, end = 6.dp, bottom = 8.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                group.items.forEachIndexed { idx, item ->
                    IntermediateStepCard(
                        item = item,
                        expanded = item.id in expandedItemIds,
                        isLiveActive = isLiveActive && idx == group.items.lastIndex,
                        onToggleExpand = { onToggleItem(item.id) },
                        horizontalPadding = 6.dp,
                    )
                }
            }
        }
    }
}

@Composable
private fun IntermediateStepCard(
    item: TimelineItem,
    expanded: Boolean,
    isLiveActive: Boolean = false,
    onToggleExpand: () -> Unit,
    horizontalPadding: androidx.compose.ui.unit.Dp = 16.dp,
) {
    val colors = LocalTokenFlyColors.current
    val label = if (item.kind == "thought") tr(R.string.ui_reasoning_process_649f36) else tr(R.string.ui_tool_call_a8ca3c)
    val clean = remember(item.text) { sanitizeRenderText(item.text) }
    val summary = remember(clean) {
        clean.lineSequence().firstOrNull { it.isNotBlank() }?.take(80) ?: label
    }
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = horizontalPadding)
            .clip(RoundedCornerShape(12.dp))
            .background(if (expanded) colors.activitySurface else colors.activitySurface.copy(alpha = 0.55f))
            .border(1.dp, if (expanded) colors.border else colors.border.copy(alpha = 0.6f), RoundedCornerShape(12.dp))
            .clickable(onClick = onToggleExpand)
            .padding(horizontal = 12.dp, vertical = 9.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(label, color = colors.statusAccentText, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
                if (!expanded) {
                    Text(
                        text = summary,
                        color = colors.muted,
                        fontSize = 12.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                }
            }
            Icon(
                imageVector = if (expanded) AppIcons.ChevronUp else AppIcons.ChevronDown,
                contentDescription = if (expanded) tr(R.string.ui_close_afd4b7) else tr(R.string.ui_expand_00bd39),
                tint = colors.muted,
                modifier = Modifier.size(18.dp),
            )
        }
        if (expanded) {
            Spacer(Modifier.height(8.dp))
            SelectionContainer {
                Text(
                    text = clean,
                    color = colors.inkSoft,
                    fontSize = 12.sp,
                    fontFamily = if (item.kind == "tool") FontFamily.Monospace else FontFamily.SansSerif,
                    lineHeight = 19.sp,
                )
            }
        }
    }
}

private fun formatNoticeText(item: TimelineItem): String {
    val fallbackTool = tr(R.string.ui_tool_call_a8ca3c)
    val text = when (item.code) {
        "turn.end" -> tr(R.string.notice_turn_end)
        "turn.cancelled" -> tr(R.string.notice_turn_cancelled)
        "turn.max_tokens" -> tr(R.string.notice_turn_max_tokens)
        "turn.max_turn_requests" -> tr(R.string.notice_turn_max_turn_requests)
        "turn.refusal" -> tr(R.string.notice_turn_refusal)
        "turn.error" -> tr(R.string.notice_turn_error)
        "permission.mode_changed" -> {
            val mode = item.params["mode"]?.takeIf { it.isNotBlank() }
            if (mode != null) tr(R.string.notice_permission_mode_changed, permissionLabel(mode))
            else item.text
        }
        "permission.blocked_read_only" -> tr(R.string.notice_permission_blocked_read_only, item.params["tool"]?.ifBlank { fallbackTool } ?: fallbackTool)
        "permission.auto_approved" -> tr(R.string.notice_permission_auto_approved, item.params["tool"]?.ifBlank { fallbackTool } ?: fallbackTool)
        "permission.full_access_allowed" -> tr(R.string.notice_permission_full_access_allowed, item.params["tool"]?.ifBlank { fallbackTool } ?: fallbackTool)
        else -> item.text
    }
    return sanitizeRenderText(text)
}

@Composable
private fun TimelineRow(
    media: MediaContext,
    item: TimelineItem,
    expanded: Boolean,
    isLiveActive: Boolean = false,
    onToggleExpand: () -> Unit,
    onOpenCodePreview: (String, String) -> Unit,
) {
    val colors = LocalTokenFlyColors.current
    val body = if (item.attachments.isEmpty()) item.text else item.text.substringBeforeLast("[附件: ").trimEnd()
    if (item.attachments.isNotEmpty()) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp), horizontalAlignment = if (item.kind == "user") Alignment.End else Alignment.Start) {
            item.attachments.forEach { MediaTile(media, it.name, it) }
        }
        if (body.isBlank()) return
    }
    when (item.kind) {
        "user" -> {
            BoxWithConstraints(Modifier.fillMaxWidth().padding(horizontal = 16.dp)) {
                val maxBubbleWidth = maxWidth * .86f
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    SelectionContainer {
                        Text(
                            text = sanitizeRenderText(body),
                            color = colors.userBubbleText,
                            fontSize = 15.sp,
                            lineHeight = 23.sp,
                            modifier = Modifier
                                .widthIn(max = maxBubbleWidth)
                                .clip(RoundedCornerShape(24.dp))
                                .background(colors.userBubble)
                                .padding(horizontal = 16.dp, vertical = 11.dp),
                        )
                    }
                }
            }
        }
        "thought", "tool" -> {
            IntermediateStepCard(
                item = item,
                expanded = expanded,
                isLiveActive = isLiveActive,
                onToggleExpand = onToggleExpand,
            )
        }
        "notice" -> {
            Box(Modifier.fillMaxWidth().padding(horizontal = 16.dp), contentAlignment = Alignment.Center) {
                Text(
                    text = formatNoticeText(item),
                    color = colors.statusNeutralText,
                    fontSize = 11.sp,
                    modifier = Modifier
                        .clip(RoundedCornerShape(10.dp))
                        .background(colors.statusNeutralSurface)
                        .padding(horizontal = 10.dp, vertical = 5.dp),
                )
            }
        }
        else -> {
            val copyText = rememberCopyText()
            var copied by remember(item.id) { mutableStateOf(false) }
            LaunchedEffect(copied) {
                if (copied) {
                    delay(1_500L)
                    copied = false
                }
            }
            Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp)) {
                MediaMarkdown(
                    media = media, rawText = body,
                    modifier = Modifier.fillMaxWidth(),
                    onOpenCodePreview = onOpenCodePreview,
                )
                if (!isLiveActive && item.text.isNotBlank()) {
                    Row(
                        modifier = Modifier
                            .padding(top = 4.dp)
                            .clip(RoundedCornerShape(8.dp))
                            .clickable {
                                copyText(sanitizeRenderText(body))
                                copied = true
                            }
                            .padding(horizontal = 6.dp, vertical = 4.dp)
                            .semantics { contentDescription = tr(R.string.ui_copy_reply) },
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Icon(
                            imageVector = if (copied) AppIcons.Check else AppIcons.Copy,
                            contentDescription = null,
                            tint = if (copied) colors.statusRunning else colors.muted,
                            modifier = Modifier.size(14.dp),
                        )
                        Text(
                            text = if (copied) tr(R.string.ui_copied) else tr(R.string.ui_copy_63d90d),
                            color = if (copied) colors.statusRunning else colors.muted,
                            fontSize = 11.sp,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun ApprovalCard(
    approval: Approval,
    enabled: Boolean,
    isOnline: Boolean,
    onAnswer: (String) -> Unit,
) {
    val colors = LocalTokenFlyColors.current
    var selected by remember(approval.id) { mutableStateOf<ApprovalOption?>(null) }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 4.dp)
            .clip(RoundedCornerShape(16.dp))
            .background(colors.raisedSurface)
            .border(1.dp, colors.statusWarning, RoundedCornerShape(16.dp))
            .padding(14.dp),
    ) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            Text(tr(R.string.ui_requires_your_authorization_confirmati_61c675), color = colors.ink, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
            if (!isOnline) {
                Icon(AppIcons.Warning, contentDescription = tr(R.string.ui_offline_disabled_171bb5), tint = colors.statusWarning, modifier = Modifier.size(18.dp))
            }
        }
        SelectionContainer {
            Text(
                text = sanitizeRenderText(approval.details),
                color = colors.inkSoft,
                fontFamily = FontFamily.Monospace,
                fontSize = 11.sp,
                lineHeight = 17.sp,
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(max = 160.dp)
                    .verticalScroll(rememberScrollState())
                    .padding(vertical = 8.dp),
            )
        }
        approval.options.forEach { option ->
            val label = option.name + if (option.kind == "allow_always") tr(R.string.ui_scope_is_managed_by_agent_5b57ce) else ""
            TextButton(
                onClick = { if (option.kind.startsWith("allow")) selected = option else onAnswer(option.id) },
                enabled = enabled,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(
                    text = label,
                    color = if (!enabled) colors.faint else if (option.kind.startsWith("allow")) colors.statusAccentText else colors.errorText,
                )
            }
        }
    }

    selected?.let { option ->
        TokenFlySheetDialog(
            onDismissRequest = { selected = null },
            title = tr(R.string.ui_are_you_sure_you_want_to_allow_this_op_debe3d),
            primaryLabel = tr(R.string.ui_confirm_permission_318a4e),
            primaryEnabled = enabled,
            onPrimaryClick = { selected = null; onAnswer(option.id) },
            secondaryLabel = tr(R.string.ui_cancel_2cd0f3),
            onSecondaryClick = { selected = null },
        ) {
            Text(
                text = if (option.kind == "allow_always") {
                    tr(R.string.ui_the_effective_range_of_always_allow_is_2ecc7a)
                } else {
                    tr(R.string.ui_allow_this_request_once_review_the_dir_8d86f4)
                },
                color = colors.inkSoft,
                fontSize = 14.sp,
                lineHeight = 20.sp,
            )
        }
    }
}

package com.tokenfly.app

import android.Manifest
import android.content.pm.PackageManager
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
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
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material.icons.filled.MoreVert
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
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Brush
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
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch

@Composable
internal fun SessionScreen(state: AppState, session: Session, model: TokenFlyViewModel) {
    val colors = LocalTokenFlyColors.current
    val scope = rememberCoroutineScope()
    BackHandler { model.select(null) }

    var confirmForceStop by remember(session.id) { mutableStateOf(false) }
    var confirmClose by remember(session.id) { mutableStateOf(false) }
    var confirmDelete by remember(session.id) { mutableStateOf(false) }
    var previewCode by remember(session.id) { mutableStateOf<Pair<String, String>?>(null) }
    var editingConfig by remember(session.id) { mutableStateOf<SessionConfigOption?>(null) }

    val savedAnchor = state.readingAnchors[session.id]
    val listState = rememberLazyListState(
        initialFirstVisibleItemIndex = savedAnchor?.first ?: 0,
        initialFirstVisibleItemScrollOffset = savedAnchor?.second ?: 0,
    )
    DisposableEffect(session.id) {
        onDispose {
            model.saveReadingAnchor(
                session.id,
                listState.firstVisibleItemIndex,
                listState.firstVisibleItemScrollOffset,
            )
        }
    }

    val isAtBottom by remember(listState) {
        derivedStateOf {
            val total = listState.layoutInfo.totalItemsCount
            total == 0 || !listState.canScrollForward
        }
    }
    val userDragging by listState.interactionSource.collectIsDraggedAsState()
    var seenCount by remember(session.id) { mutableIntStateOf(session.timeline.size) }
    var initialAligned by remember(session.id) { mutableStateOf(savedAnchor != null) }
    var followTail by remember(session.id) { mutableStateOf(savedAnchor == null) }

    LaunchedEffect(session.id, session.timeline.size) {
        if (!initialAligned && session.timeline.isNotEmpty()) {
            initialAligned = true
            listState.scrollToItem(session.timeline.size + 1)
            seenCount = session.timeline.size
        }
    }
    LaunchedEffect(session.timeline.size, session.timeline.lastOrNull()?.text?.length, followTail) {
        if (followTail && session.timeline.isNotEmpty()) {
            listState.scrollToItem(session.timeline.size + 1)
            seenCount = session.timeline.size
        }
    }
    LaunchedEffect(isAtBottom, userDragging) {
        if (isAtBottom && listState.layoutInfo.totalItemsCount > 0) {
            followTail = true
            seenCount = session.timeline.size
        } else if (userDragging) {
            followTail = false
        }
    }

    val unreadCount = (session.timeline.size - seenCount).coerceAtLeast(0)
    val draft = state.drafts[session.id].orEmpty()
    val attachments = state.attachments[session.id].orEmpty()
    val expandedSet = state.expandedItems[session.id].orEmpty()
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
            .onFailure { model.reportError(it.message ?: "无法创建拍照文件") }
    }
    val cameraPermissionLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) startCameraCapture()
        else model.reportError("需要相机权限才能拍照上传")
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
    var bottomDockHeightPx by remember(session.id) { mutableIntStateOf(0) }
    val bottomPadDp = with(density) { bottomDockHeightPx.toDp() }.coerceAtLeast(84.dp) + 8.dp
    BoxWithConstraints(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().imePadding()) {
        // Older Android versions can resize the window without exposing IME insets.
        val keyboardVisible = imeBottom > 0 || maxHeight < screenHeight * 0.72f
        val approvalMaxHeight = maxHeight * 0.38f
        Box(Modifier.fillMaxSize()) {
            LazyColumn(
                state = listState,
                modifier = Modifier.fillMaxSize().testTag("timeline_list"),
                contentPadding = PaddingValues(top = if (session.configOptions.isEmpty()) 76.dp else 114.dp, bottom = bottomPadDp),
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
                                    text = if (state.loadingOlderHistory) "正在加载更早消息…" else "加载更早消息",
                                    color = colors.statusAccentText,
                                    fontSize = 12.sp,
                                )
                            }
                        }
                        if (session.historyTruncated) {
                            Text(
                                text = "较早消息已从缓存边界移除，避免内存占用过高",
                                color = colors.muted,
                                fontSize = 12.sp,
                                modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                            )
                        } else if (!session.hasMoreOlder) {
                            Spacer(Modifier.height(6.dp))
                        }
                    }
                }
                items(session.timeline, key = { it.id }) { item ->
                    TimelineRow(
                        item = item,
                        expanded = item.id in expandedSet,
                        onToggleExpand = { model.toggleExpandedItem(session.id, item.id) },
                        onOpenCodePreview = { lang, code -> previewCode = lang to code },
                    )
                }
                item(key = "footer-spacer") { Spacer(Modifier.height(10.dp)) }
            }

            if (session.timeline.isEmpty()) {
                Box(
                    Modifier
                        .fillMaxSize()
                        .padding(top = if (session.configOptions.isEmpty()) 76.dp else 114.dp, bottom = bottomPadDp),
                    contentAlignment = Alignment.Center,
                ) {
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        Text("准备好了，随时开始", color = colors.ink, fontSize = 20.sp, fontWeight = FontWeight.SemiBold)
                        Text("向 ${agentLabel(session.agent)} 描述你的任务", color = colors.muted, fontSize = 14.sp, modifier = Modifier.padding(top = 6.dp))
                    }
                }
            }

            SessionFloatingHeader(
                session = session,
                isOnline = isOnline,
                busy = state.busy,
                onBack = { model.select(null) },
                onWorkspace = { model.openWorkspace(session.workspace) },
                onClose = { confirmClose = true },
                onDelete = { confirmDelete = true },
                onEditConfig = { editingConfig = it },
                modifier = Modifier.align(Alignment.TopCenter),
            )

            Column(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth()
                    .background(Brush.verticalGradient(listOf(colors.canvas.copy(alpha = 0.0f), colors.canvas.copy(alpha = 0.90f)))),
            ) {
                if (!isAtBottom && session.timeline.isNotEmpty()) {
                    Row(
                        modifier = Modifier
                            .align(Alignment.CenterHorizontally)
                            .padding(bottom = 8.dp)
                            .floatingSurface(RoundedCornerShape(20.dp))
                            .clickable {
                                followTail = true
                                scope.launch {
                                    listState.animateScrollToItem(session.timeline.size + 1)
                                    seenCount = session.timeline.size
                                }
                            }
                            .padding(horizontal = 14.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Icon(Icons.Default.KeyboardArrowDown, contentDescription = "回到底部", tint = colors.ink, modifier = Modifier.size(16.dp))
                        Text(
                            text = if (unreadCount > 0) "有 $unreadCount 条新消息" else "回到底部",
                            color = colors.ink,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium,
                        )
                    }
                }

                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .onSizeChanged { bottomDockHeightPx = it.height },
                ) {
                    if (session.approvals.isNotEmpty()) {
                        if (keyboardVisible) {
                            TextButton(onClick = { keyboard?.hide() }, modifier = Modifier.padding(horizontal = 12.dp)) {
                                Text("${session.approvals.size} 项授权待确认 · 收起键盘查看", color = colors.statusWarning, fontSize = 12.sp)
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
                                Text("滑动查看完整授权内容和操作", color = colors.muted, fontSize = 11.sp, modifier = Modifier.padding(horizontal = 16.dp))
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
                            Text("尝试按 ACP 能力恢复会话", color = colors.statusAccentText)
                        }
                    }
                    state.error?.let { ErrorBanner(it, modifier = Modifier.padding(horizontal = 14.dp, vertical = 4.dp), onDismiss = { model.dismissError() }) }
                    if (state.sendUncertain) {
                        Text(
                            text = "发送结果待确认。请先检查会话输出；再次发送将复用同一操作编号以避免重复创建。",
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
                            Text("Agent 没有响应？强制结束进程", color = colors.errorText)
                        }
                    }
                    if (session.permissionMode == "read_only") {
                        Text(
                            text = "只读权限 · 仅查看（禁止发送执行与批准操作，点击左下角图标可切换）",
                            color = colors.statusAccentText,
                            fontSize = 11.sp,
                            modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
                        )
                    } else if (isActiveTurn) {
                        Text(
                            text = "Agent 正在运行中，当前输入会作为草稿保留",
                            color = colors.muted,
                            fontSize = 11.sp,
                            modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
                        )
                    } else if (!isOnline) {
                        Text(
                            text = "当前离线，可继续编辑草稿；连接恢复后再发送",
                            color = colors.statusWarning,
                            fontSize = 11.sp,
                            modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
                        )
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
            title = "结束 Agent 进程？",
            primaryLabel = "结束 Agent",
            primaryEnabled = !state.busy && isOnline && session.status == "cancelling",
            primaryDestructive = true,
            onPrimaryClick = { confirmForceStop = false; model.forceStop(session.id) },
            secondaryLabel = "继续等待",
            onSecondaryClick = { confirmForceStop = false },
        ) {
            Text(
                "任务结果可能无法确认，已启动的命令或子进程也可能继续运行。请回到工作设备检查。",
                color = colors.inkSoft,
                fontSize = 14.sp,
                lineHeight = 20.sp,
            )
        }
    }

    if (confirmClose) {
        TokenFlySheetDialog(
            onDismissRequest = { confirmClose = false },
            title = "关闭空闲会话？",
            primaryLabel = "关闭会话",
            primaryEnabled = !state.busy && isOnline && session.status == "idle",
            primaryDestructive = true,
            onPrimaryClick = { confirmClose = false; model.closeSession(session.id) },
            secondaryLabel = "返回",
            onSecondaryClick = { confirmClose = false },
        ) {
            Text(
                "将结束 Agent 进程并保留当前消息。若 Agent 不支持恢复，只能查看历史记录；文件不会自动回滚。",
                color = colors.inkSoft,
                fontSize = 14.sp,
                lineHeight = 20.sp,
            )
        }
    }

    if (confirmDelete) {
        TokenFlySheetDialog(
            onDismissRequest = { confirmDelete = false },
            title = "从会话列表移除？",
            primaryLabel = "移除",
            primaryEnabled = !state.busy && isOnline && !isActiveTurn,
            primaryDestructive = true,
            onPrimaryClick = { confirmDelete = false; model.deleteSession(session.id) },
            secondaryLabel = "取消",
            onSecondaryClick = { confirmDelete = false },
        ) {
            Text(
                "将移除当前工作设备上的会话记录并在多端同步清理，不会删除你的工作区代码。",
                color = colors.inkSoft,
                fontSize = 14.sp,
                lineHeight = 20.sp,
            )
        }
    }
}

@Composable
private fun SessionFloatingHeader(
    session: Session,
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
    val statusSummary = if (isOnline) sessionStatusLabel(session) else "设备未在线 · 状态未更新"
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
            FloatingIconButton(Icons.AutoMirrored.Filled.ArrowBack, "返回", onBack)
            Column(
                modifier = Modifier.weight(1f).height(48.dp).floatingSurface(CircleShape).padding(horizontal = 14.dp),
                verticalArrangement = Arrangement.Center,
            ) {
                Text(session.title, color = colors.ink, fontWeight = FontWeight.SemiBold, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text("${agentLabel(session.agent)} · $statusSummary${if (session.permissionMode != "default") " · ${permissionLabel(session.permissionMode)}" else ""}", color = if (isOnline) colors.muted else colors.statusWarning, fontSize = 10.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            Row(modifier = Modifier.floatingSurface(CircleShape), verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClick = onWorkspace, enabled = isOnline, modifier = Modifier.size(48.dp).semantics { contentDescription = "文件" }) {
                    WorkspaceGlyph(if (isOnline) colors.ink else colors.faint)
                }
                Box {
                    IconButton(onClick = { showMenu = true }, modifier = Modifier.size(48.dp)) {
                        Icon(Icons.Default.MoreVert, contentDescription = "会话选项", tint = colors.ink)
                    }
                    TokenFlyPopupMenu(
                        expanded = showMenu,
                        onDismissRequest = { showMenu = false },
                        modifier = Modifier.widthIn(min = 210.dp),
                    ) {
                        TokenFlyPopupRow(
                            title = "浏览工作区",
                            enabled = isOnline,
                            leading = { FolderGlyph(if (isOnline) colors.ink else colors.faint, Modifier.size(19.dp)) },
                            onClick = { showMenu = false; onWorkspace() },
                        )
                        if (session.status == "idle") {
                            TokenFlyPopupRow(
                                title = "关闭会话",
                                enabled = isOnline && !busy,
                                onClick = { showMenu = false; onClose() },
                            )
                        }
                        if (session.status in setOf("idle", "failed", "unknown") && session.approvals.isEmpty()) {
                            TokenFlyPopupRow(
                                title = "从列表移除",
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

@Composable
private fun TimelineRow(
    item: TimelineItem,
    expanded: Boolean,
    onToggleExpand: () -> Unit,
    onOpenCodePreview: (String, String) -> Unit,
) {
    val colors = LocalTokenFlyColors.current
    when (item.kind) {
        "user" -> {
            BoxWithConstraints(Modifier.fillMaxWidth().padding(horizontal = 16.dp)) {
                val maxBubbleWidth = maxWidth * .86f
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    SelectionContainer {
                        Text(
                            text = sanitizeRenderText(item.text),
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
            val label = if (item.kind == "thought") "推理过程" else "工具调用"
            val clean = remember(item.text) { sanitizeRenderText(item.text) }
            val summary = remember(clean) {
                clean.lineSequence().firstOrNull { it.isNotBlank() }?.take(80) ?: label
            }
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(if (expanded) colors.activitySurface else Color.Transparent)
                    .border(1.dp, if (expanded) colors.border else Color.Transparent, RoundedCornerShape(12.dp))
                    .clickable(onClick = onToggleExpand)
                    .padding(horizontal = 12.dp, vertical = 10.dp),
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
                        imageVector = if (expanded) Icons.Default.KeyboardArrowUp else Icons.Default.KeyboardArrowDown,
                        contentDescription = if (expanded) "收起" else "展开",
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
        "notice" -> {
            Box(Modifier.fillMaxWidth().padding(horizontal = 16.dp), contentAlignment = Alignment.Center) {
                Text(
                    text = sanitizeRenderText(item.text),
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
            SafeMarkdownText(
                rawText = item.text,
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                onOpenCodePreview = onOpenCodePreview,
            )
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
            Text("需要你的授权确认", color = colors.ink, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
            if (!isOnline) {
                Text("离线已禁用", color = colors.statusWarning, fontSize = 11.sp)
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
            val label = option.name + if (option.kind == "allow_always") "（范围由 Agent 管理）" else ""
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
            title = "确认允许此操作？",
            primaryLabel = "确认允许",
            primaryEnabled = enabled,
            onPrimaryClick = { selected = null; onAnswer(option.id) },
            secondaryLabel = "返回",
            onSecondaryClick = { selected = null },
        ) {
            Text(
                text = if (option.kind == "allow_always") {
                    "「始终允许」的生效范围由 Agent 自身管理，TokenFly 不会默认勾选。请先核对上方的目录与操作详情。"
                } else {
                    "仅针对当前请求授予一次权限；请先核对上方的目录与操作详情。"
                },
                color = colors.inkSoft,
                fontSize = 14.sp,
                lineHeight = 20.sp,
            )
        }
    }
}

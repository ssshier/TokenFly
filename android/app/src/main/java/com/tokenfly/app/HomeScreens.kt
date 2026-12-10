package com.tokenfly.app

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.Menu
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberDrawerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch

private enum class HomeTab(val label: String) {
    Active("最近"),
    Archived("已归档"),
    Devices("设备"),
}

private enum class SessionFilter(val label: String) {
    All("全部"),
    Active("运行中"),
    Attention("异常"),
}

private data class NewSessionSeed(
    val agent: String? = null,
    val workspace: String? = null,
)

@Composable
internal fun SessionListScreen(state: AppState, model: TokenFlyViewModel) {
    val colors = LocalTokenFlyColors.current
    var activeTab by remember { mutableStateOf(HomeTab.Active) }
    var filter by remember { mutableStateOf(SessionFilter.All) }
    var selectedAgentFilter by remember { mutableStateOf<String?>(null) }
    var showAgentMenu by remember { mutableStateOf(false) }
    var searchVisible by remember { mutableStateOf(false) }
    var searchQuery by remember { mutableStateOf("") }
    var newSessionSeed by remember { mutableStateOf<NewSessionSeed?>(null) }
    var showNativeSync by remember { mutableStateOf(false) }
    var showDeviceSwitcher by remember { mutableStateOf(false) }
    var renamingDeviceId by remember { mutableStateOf<String?>(null) }
    val collapsedGroups = remember { mutableStateMapOf<String, Boolean>() }
    val drawer = rememberDrawerState(DrawerValue.Closed)
    val scope = rememberCoroutineScope()

    val pendingApprovalsCount = remember(state.sessions) {
        state.sessions.count { it.status == "waiting_approval" || it.approvals.isNotEmpty() }
    }
    val visibleSessions = remember(state.sessions, state.archivedIds, activeTab, filter, selectedAgentFilter, searchQuery) {
        val base = when (activeTab) {
            HomeTab.Active -> state.sessions.filterNot { it.id in state.archivedIds }
            HomeTab.Archived -> state.sessions.filter { it.id in state.archivedIds }
            HomeTab.Devices -> emptyList()
        }
        val statusFiltered = when (filter) {
            SessionFilter.All -> base
            SessionFilter.Active -> base.filter {
                it.status in setOf("starting", "dispatching", "running", "waiting_approval", "cancelling") || it.approvals.isNotEmpty()
            }
            SessionFilter.Attention -> base.filter { it.status in setOf("unknown", "failed") || it.error != null }
        }
        val agentFiltered = if (selectedAgentFilter == null) statusFiltered else statusFiltered.filter { it.agent == selectedAgentFilter }
        val q = searchQuery.trim()
        if (q.isEmpty()) {
            agentFiltered
        } else {
            agentFiltered.filter {
                it.title.contains(q, ignoreCase = true) ||
                    it.workspace.contains(q, ignoreCase = true) ||
                    agentLabel(it.agent).contains(q, ignoreCase = true)
            }
        }
    }
    val groupedSessions = remember(visibleSessions, state.pinnedSessionIds, state.sessionGroupBy) {
        groupSessions(visibleSessions, state.pinnedSessionIds, state.sessionGroupBy)
    }

    ModalNavigationDrawer(
        drawerState = drawer,
        drawerContent = {
            ModalDrawerSheet(modifier = Modifier.width(300.dp), drawerContainerColor = colors.canvas) {
                Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().padding(horizontal = 18.dp)) {
                    Text("TokenFly", color = colors.ink, fontSize = 22.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 20.dp, bottom = 12.dp))
                    if (state.pinnedDevices.isNotEmpty()) {
                        Row(
                            Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 4.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text("工作设备 (${state.pinnedDevices.size})", color = colors.muted, fontSize = 12.sp)
                            Text(
                                text = "+ 添加",
                                color = colors.statusAccentText,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Medium,
                                modifier = Modifier.clickable { scope.launch { drawer.close(); model.startAddDevice() } },
                            )
                        }
                        state.pinnedDevices.take(5).forEach { device ->
                            val isCurrent = state.isRemote && state.activeDeviceId == device.deviceId
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(12.dp))
                                    .background(if (isCurrent) colors.subtle else colors.canvas)
                                    .clickable {
                                        scope.launch { drawer.close() }
                                        model.switchDevice(device)
                                    }
                                    .padding(horizontal = 14.dp, vertical = 9.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = deviceDisplayName(device.deviceId, state.deviceAliases),
                                    color = if (isCurrent) colors.ink else colors.inkSoft,
                                    fontSize = 13.sp,
                                    fontWeight = if (isCurrent) FontWeight.SemiBold else FontWeight.Normal,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f),
                                )
                                Text(
                                    text = if (isCurrent) "当前" else "切换",
                                    color = if (isCurrent) colors.statusAccentText else colors.muted,
                                    fontSize = 11.sp,
                                )
                            }
                        }
                        Spacer(Modifier.height(10.dp))
                    }
                    HomeTab.entries.forEach { tab ->
                        Row(
                            modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp))
                                .background(if (activeTab == tab) colors.subtle else colors.canvas)
                                .clickable { activeTab = tab; filter = SessionFilter.All; scope.launch { drawer.close() } }
                                .padding(horizontal = 14.dp, vertical = 14.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(tab.label, color = colors.ink, fontSize = 16.sp, fontWeight = if (activeTab == tab) FontWeight.SemiBold else FontWeight.Normal)
                        }
                    }
                    Spacer(Modifier.height(6.dp))
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(16.dp))
                            .clickable(enabled = state.connection == ConnectionStatus.Online) {
                                scope.launch { drawer.close() }
                                model.openWorkspace()
                            }
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        WorkspaceGlyph(if (state.connection == ConnectionStatus.Online) colors.ink else colors.faint)
                        Text(
                            text = "工作区",
                            color = if (state.connection == ConnectionStatus.Online) colors.ink else colors.faint,
                            fontSize = 15.sp,
                        )
                    }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(16.dp))
                            .clickable {
                                scope.launch { drawer.close() }
                                model.openSettings()
                            }
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Icon(Icons.Default.Settings, contentDescription = null, tint = colors.ink, modifier = Modifier.size(20.dp))
                        Text("设置", color = colors.ink, fontSize = 15.sp)
                    }
                    Spacer(Modifier.height(14.dp))
                    Text("最近会话", color = colors.muted, fontSize = 12.sp, modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp))
                    LazyColumn(Modifier.weight(1f)) {
                        items(state.sessions.filterNot { it.id in state.archivedIds }.sortedByDescending { it.id in state.pinnedSessionIds }.take(20), key = { it.id }) { session ->
                            Text(
                                text = session.title,
                                color = colors.inkSoft,
                                fontSize = 14.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).clickable {
                                    model.select(session.id)
                                    scope.launch { drawer.close() }
                                }.padding(horizontal = 14.dp, vertical = 13.dp),
                            )
                        }
                    }
                    NewSessionButton(enabled = !state.busy && state.connection == ConnectionStatus.Online) {
                        scope.launch { drawer.close(); newSessionSeed = NewSessionSeed(agent = selectedAgentFilter) }
                    }
                    Spacer(Modifier.height(14.dp))
                }
            }
        },
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(colors.canvas)
                .statusBarsPadding()
                .navigationBarsPadding(),
        ) {
            if (activeTab == HomeTab.Devices) {
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(horizontal = 18.dp),
                ) {
                    DevicesPanel(
                        state = state,
                        model = model,
                        onRename = { renamingDeviceId = it },
                        onBackToSessions = { activeTab = HomeTab.Active },
                        modifier = Modifier.fillMaxSize(),
                    )
                }
            } else {
                LazyColumn(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(horizontal = 16.dp)
                        .testTag("session_list"),
                    contentPadding = PaddingValues(top = 66.dp, bottom = 84.dp),
                ) {
                    item(key = "env_strip") {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .horizontalScroll(rememberScrollState())
                                .padding(vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            StripSegmentText(
                                label = "全部",
                                selected = activeTab == HomeTab.Active && filter == SessionFilter.All,
                                onClick = { activeTab = HomeTab.Active; filter = SessionFilter.All },
                            )
                            if (pendingApprovalsCount > 0 || filter == SessionFilter.Active) {
                                StripSegmentText(
                                    label = if (pendingApprovalsCount > 0) "运行 ($pendingApprovalsCount)" else "运行中",
                                    selected = activeTab == HomeTab.Active && filter == SessionFilter.Active,
                                    onClick = { activeTab = HomeTab.Active; filter = if (filter == SessionFilter.Active) SessionFilter.All else SessionFilter.Active },
                                )
                            }
                            StripSegmentText(
                                label = "已归档",
                                selected = activeTab == HomeTab.Archived,
                                onClick = { activeTab = if (activeTab == HomeTab.Archived) HomeTab.Active else HomeTab.Archived },
                            )
                            DeviceEnvPill(
                                state = state,
                                onClick = { showDeviceSwitcher = true },
                            )
                            ConnectionBadge(state.connection, state.isRemote, state.transportMode)
                        }
                    }

                    if (searchVisible) {
                        item(key = "search_bar") {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(bottom = 8.dp)
                                    .height(42.dp)
                                    .clip(CircleShape)
                                    .background(colors.raisedSurface)
                                    .border(1.dp, colors.border, CircleShape)
                                    .padding(horizontal = 14.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Icon(Icons.Default.Search, contentDescription = null, tint = colors.muted, modifier = Modifier.size(18.dp))
                                Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                                    if (searchQuery.isEmpty()) {
                                        Text("搜索会话标题、目录或 Agent…", color = colors.muted, fontSize = 14.sp)
                                    }
                                    BasicTextField(
                                        value = searchQuery,
                                        onValueChange = { searchQuery = it },
                                        singleLine = true,
                                        textStyle = TextStyle(color = colors.ink, fontSize = 14.sp),
                                        cursorBrush = SolidColor(colors.ink),
                                        modifier = Modifier.fillMaxWidth().testTag("session_search_input"),
                                    )
                                }
                                IconButton(
                                    onClick = {
                                        if (searchQuery.isNotEmpty()) searchQuery = "" else searchVisible = false
                                    },
                                    modifier = Modifier.size(26.dp),
                                ) {
                                    Icon(Icons.Default.Close, contentDescription = "关闭搜索", tint = colors.muted, modifier = Modifier.size(16.dp))
                                }
                            }
                        }
                    }

                    item(key = "section_header") {
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(top = 6.dp, bottom = 6.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = if (activeTab == HomeTab.Archived) "已归档" else "项目",
                                color = colors.ink,
                                fontSize = 15.sp,
                                fontWeight = FontWeight.Medium,
                            )
                            Row(
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                val nextGroupBy = if (state.sessionGroupBy == SessionGroupBy.AgentWorkspace) {
                                    SessionGroupBy.WorkspaceAgent
                                } else {
                                    SessionGroupBy.AgentWorkspace
                                }
                                Text(
                                    text = state.sessionGroupBy.label,
                                    color = colors.statusAccentText,
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight.Medium,
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(8.dp))
                                        .clickable { model.setSessionGroupBy(nextGroupBy) }
                                        .padding(horizontal = 6.dp, vertical = 3.dp),
                                )
                                Text(
                                    text = "同步近${state.retentionDays}天会话",
                                    color = colors.muted,
                                    fontSize = 12.sp,
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(8.dp))
                                        .clickable(enabled = state.connection == ConnectionStatus.Online) {
                                            showNativeSync = true
                                            model.discoverNativeSessions(refresh = false)
                                        }
                                        .padding(horizontal = 4.dp, vertical = 3.dp),
                                )
                            }
                        }
                    }

                    if (pendingApprovalsCount > 0 && activeTab == HomeTab.Active) {
                        item(key = "pending_banner") {
                            Text("$pendingApprovalsCount 个会话等待确认", color = colors.statusWarning, fontSize = 12.sp, modifier = Modifier.padding(bottom = 4.dp))
                        }
                    }

                    if (visibleSessions.isEmpty()) {
                        item(key = "empty_state") {
                            Box(Modifier.fillMaxWidth().padding(vertical = 80.dp), contentAlignment = Alignment.Center) {
                                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                    Text(
                                        text = when {
                                            searchQuery.isNotBlank() -> "未找到匹配的会话"
                                            activeTab == HomeTab.Archived -> "没有已归档会话"
                                            else -> "准备好了，随时开始"
                                        },
                                        color = colors.ink,
                                        fontSize = 18.sp,
                                        fontWeight = FontWeight.SemiBold,
                                    )
                                    Text(
                                        text = when {
                                            searchQuery.isNotBlank() -> "试试更换关键词或清除 Agent 筛选"
                                            activeTab == HomeTab.Archived -> "归档的会话会保存在这里"
                                            else -> "使用下方输入框发起任务，或点击「同步近${state.retentionDays}天会话」"
                                        },
                                        color = colors.muted,
                                        fontSize = 13.sp,
                                        modifier = Modifier.padding(top = 6.dp),
                                    )
                                }
                            }
                        }
                    } else {
                        groupedSessions.forEach { group ->
                            val collapsed = collapsedGroups[group.key] == true
                            item(key = "group:${group.key}") {
                                SessionGroupHeader(
                                    group = group,
                                    collapsed = collapsed,
                                    canCreate = !state.busy && state.connection == ConnectionStatus.Online,
                                    onToggle = { collapsedGroups[group.key] = !collapsed },
                                    onQuickNew = if (group.workspacePath != null || group.agent != null) {
                                        {
                                            newSessionSeed = NewSessionSeed(
                                                agent = group.agent ?: selectedAgentFilter,
                                                workspace = group.workspacePath,
                                            )
                                        }
                                    } else {
                                        null
                                    },
                                )
                            }
                            if (!collapsed) {
                                if (group.sessions.isNotEmpty()) {
                                    items(group.sessions, key = { "session:${group.key}:${it.id}" }) { session ->
                                        SessionRow(
                                            session = session,
                                            connection = state.connection,
                                            archived = session.id in state.archivedIds,
                                            pinned = session.id in state.pinnedSessionIds,
                                            onClick = { model.select(session.id) },
                                            onToggleArchive = { model.toggleArchive(session.id) },
                                            onTogglePin = { model.toggleSessionPin(session.id) },
                                            modifier = Modifier.padding(start = 18.dp),
                                        )
                                    }
                                }
                                group.subgroups.forEach { sub ->
                                    val subCollapsed = collapsedGroups[sub.key] == true
                                    item(key = "sub:${sub.key}") {
                                        SessionSubgroupHeader(
                                            subgroup = sub,
                                            collapsed = subCollapsed,
                                            canCreate = !state.busy && state.connection == ConnectionStatus.Online,
                                            onToggle = { collapsedGroups[sub.key] = !subCollapsed },
                                            onQuickNew = {
                                                newSessionSeed = NewSessionSeed(
                                                    agent = sub.agent ?: group.agent ?: selectedAgentFilter,
                                                    workspace = sub.workspacePath ?: group.workspacePath,
                                                )
                                            },
                                        )
                                    }
                                    if (!subCollapsed) {
                                        items(sub.sessions, key = { "session:${sub.key}:${it.id}" }) { session ->
                                            SessionRow(
                                                session = session,
                                                connection = state.connection,
                                                archived = session.id in state.archivedIds,
                                                pinned = session.id in state.pinnedSessionIds,
                                                onClick = { model.select(session.id) },
                                                onToggleArchive = { model.toggleArchive(session.id) },
                                                onTogglePin = { model.toggleSessionPin(session.id) },
                                                modifier = Modifier.padding(start = 28.dp),
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // Soft floating top edge fade + Floating Header Chrome
            Box(
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .fillMaxWidth()
                    .background(Brush.verticalGradient(listOf(colors.canvas.copy(alpha = 0.90f), colors.canvas.copy(alpha = 0.0f))))
                    .padding(horizontal = 16.dp, vertical = 10.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    FloatingIconButton(Icons.Default.Menu, "打开导航", onClick = { scope.launch { drawer.open() } })

                    Box(contentAlignment = Alignment.Center) {
                        val currentAgentFilter = selectedAgentFilter
                        val agentDisplay = if (currentAgentFilter == null) "全部 Agent" else agentLabel(currentAgentFilter)
                        Row(
                            modifier = Modifier
                                .height(44.dp)
                                .floatingSurface(CircleShape)
                                .clickable { showAgentMenu = true }
                                .padding(horizontal = 16.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            Text(agentDisplay, color = colors.ink, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                            Icon(Icons.Default.KeyboardArrowDown, contentDescription = "筛选 Agent", tint = colors.muted, modifier = Modifier.size(18.dp))
                        }
                        TokenFlyPopupMenu(
                            expanded = showAgentMenu,
                            onDismissRequest = { showAgentMenu = false },
                            modifier = Modifier.widthIn(min = 210.dp),
                        ) {
                            TokenFlyPopupRow(
                                title = "全部 Agent",
                                trailing = if (selectedAgentFilter == null) {
                                    { Icon(Icons.Default.Check, contentDescription = null, tint = colors.ink, modifier = Modifier.size(18.dp)) }
                                } else null,
                                onClick = { selectedAgentFilter = null; showAgentMenu = false },
                            )
                            listOf("codex", "opencode", "pi").filter { it in state.availableAgents || state.sessions.any { s -> s.agent == it } }.forEach { agentId ->
                                TokenFlyPopupRow(
                                    title = agentLabel(agentId),
                                    trailing = if (selectedAgentFilter == agentId) {
                                        { Icon(Icons.Default.Check, contentDescription = null, tint = colors.ink, modifier = Modifier.size(18.dp)) }
                                    } else null,
                                    onClick = { selectedAgentFilter = agentId; showAgentMenu = false },
                                )
                            }
                        }
                    }

                    Row(
                        modifier = Modifier
                            .height(44.dp)
                            .floatingSurface(CircleShape)
                            .padding(horizontal = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        IconButton(
                            onClick = {
                                showNativeSync = true
                                model.discoverNativeSessions(refresh = false)
                            },
                            enabled = state.connection == ConnectionStatus.Online,
                            modifier = Modifier.size(40.dp),
                        ) {
                            WaveformSyncGlyph(if (state.connection == ConnectionStatus.Online) colors.ink else colors.faint)
                        }
                        IconButton(
                            onClick = { searchVisible = !searchVisible },
                            modifier = Modifier.size(40.dp),
                        ) {
                            Icon(
                                Icons.Default.Search,
                                contentDescription = "搜索会话",
                                tint = if (searchVisible) colors.statusAccentText else colors.ink,
                                modifier = Modifier.size(20.dp),
                            )
                        }
                    }
                }
            }

            if (activeTab != HomeTab.Devices && (state.error != null || state.busy)) {
                Column(
                    modifier = Modifier
                        .align(Alignment.TopCenter)
                        .fillMaxWidth()
                        .padding(start = 16.dp, end = 16.dp, top = 66.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    if (state.busy) {
                        Row(
                            modifier = Modifier
                                .floatingSurface(CircleShape)
                                .padding(horizontal = 14.dp, vertical = 7.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            CircularProgressIndicator(Modifier.size(14.dp), strokeWidth = 2.dp, color = colors.ink)
                            Text("正在处理请求…", color = colors.inkSoft, fontSize = 12.sp)
                        }
                    }
                    state.error?.let { err ->
                        ErrorBanner(err, onDismiss = { model.dismissError() })
                    }
                }
            }

            // Bottom Floating Composer Pill only (no 3-button bottom bar)
            val composerEnabled = !state.busy && state.connection == ConnectionStatus.Online
            Box(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth()
                    .background(Brush.verticalGradient(listOf(colors.canvas.copy(alpha = 0.0f), colors.canvas.copy(alpha = 0.90f))))
                    .padding(horizontal = 42.dp, vertical = 12.dp),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(50.dp)
                        .floatingSurface(CircleShape)
                        .clickable(enabled = composerEnabled) {
                            newSessionSeed = NewSessionSeed(agent = selectedAgentFilter)
                        }
                        .semantics { contentDescription = "新建会话" }
                        .padding(horizontal = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(
                        modifier = Modifier.size(36.dp).clip(CircleShape),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(Icons.Default.Add, contentDescription = null, tint = if (composerEnabled) colors.ink else colors.faint, modifier = Modifier.size(22.dp))
                    }
                    val targetName = selectedAgentFilter?.let { agentLabel(it) } ?: "Agent"
                    Text(
                        text = "向 $targetName 提问 / 新建任务…",
                        color = colors.muted,
                        fontSize = 15.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f).padding(horizontal = 6.dp),
                    )
                    Box(
                        modifier = Modifier
                            .size(36.dp)
                            .clip(CircleShape)
                            .background(if (composerEnabled) colors.subtle else colors.canvas),
                        contentAlignment = Alignment.Center,
                    ) {
                        ComposeBoxGlyph(if (composerEnabled) colors.ink else colors.faint)
                    }
                }
            }
        }
    }

    newSessionSeed?.let { seed ->
        NewSessionDialog(
            state = state,
            model = model,
            initialAgent = seed.agent,
            initialWorkspace = seed.workspace,
            onCreate = { agent, workspace, config, permissionMode, initialPrompt ->
                newSessionSeed = null
                model.create(agent, workspace, config, initialPrompt, permissionMode)
            },
            onDismiss = { newSessionSeed = null },
        )
    }

    if (showNativeSync) {
        NativeHistorySyncDialog(
            state = state,
            onRefresh = { model.discoverNativeSessions(refresh = true) },
            onBatchImport = { model.importAllNativeSessions() },
            onImportOrOpen = { candidate ->
                val existingId = candidate.importedSessionId
                if (existingId != null && state.sessions.any { it.id == existingId }) {
                    showNativeSync = false
                    model.select(existingId)
                } else {
                    model.importNativeSession(candidate) { showNativeSync = false }
                }
            },
            onDismiss = { showNativeSync = false },
        )
    }

    if (showDeviceSwitcher) {
        DeviceSwitcherDialog(
            state = state,
            onSwitch = { device ->
                showDeviceSwitcher = false
                model.switchDevice(device)
            },
            onAddDevice = {
                showDeviceSwitcher = false
                model.startAddDevice()
            },
            onRename = { id ->
                showDeviceSwitcher = false
                renamingDeviceId = id
            },
            onDismiss = { showDeviceSwitcher = false },
        )
    }

    renamingDeviceId?.let { targetId ->
        RenameDeviceDialog(
            initialName = state.deviceAliases[targetId].orEmpty(),
            deviceId = targetId,
            onSave = { name ->
                model.renameDevice(targetId, name)
                renamingDeviceId = null
            },
            onDismiss = { renamingDeviceId = null },
        )
    }
}

@Composable
private fun StripSegmentText(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
) {
    val colors = LocalTokenFlyColors.current
    Box(
        modifier = Modifier
            .clip(CircleShape)
            .clickable(onClick = onClick)
            .padding(horizontal = 4.dp, vertical = 6.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = label,
            color = if (selected) colors.ink else colors.muted,
            fontSize = 13.sp,
            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
        )
    }
}

@Composable
private fun DeviceEnvPill(
    state: AppState,
    onClick: () -> Unit,
) {
    val colors = LocalTokenFlyColors.current
    val dotColor = when (state.connection) {
        ConnectionStatus.Online -> colors.statusRunning
        ConnectionStatus.Reconnecting, ConnectionStatus.Connecting -> colors.statusWarning
        ConnectionStatus.Unpaired -> colors.faint
    }
    val label = if (state.isRemote) {
        "${deviceDisplayName(state.activeDeviceId, state.deviceAliases)} · 切换"
    } else {
        "本机 · 切换"
    }
    Row(
        modifier = Modifier
            .clip(CircleShape)
            .background(colors.subtle)
            .clickable(onClick = onClick)
            .padding(horizontal = 8.dp, vertical = 5.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Box(Modifier.size(6.dp).clip(CircleShape).background(dotColor))
        LaptopGlyph(colors.ink)
        Text(
            text = label,
            color = colors.ink,
            fontSize = 12.sp,
            fontWeight = FontWeight.Medium,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun NewSessionButton(enabled: Boolean, onClick: () -> Unit) {
    val colors = LocalTokenFlyColors.current
    Button(
        onClick = onClick,
        enabled = enabled,
        shape = CircleShape,
        modifier = Modifier.height(50.dp).semantics { contentDescription = "新建会话" },
        contentPadding = PaddingValues(horizontal = 20.dp),
        colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
        elevation = ButtonDefaults.buttonElevation(defaultElevation = 4.dp),
    ) {
        Icon(Icons.Default.Edit, contentDescription = null, modifier = Modifier.size(19.dp))
        Spacer(Modifier.width(8.dp))
        Text("新建", fontWeight = FontWeight.SemiBold)
    }
}

@Composable
private fun SessionRow(
    session: Session,
    connection: ConnectionStatus,
    archived: Boolean,
    pinned: Boolean,
    onClick: () -> Unit,
    onToggleArchive: () -> Unit,
    onTogglePin: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = LocalTokenFlyColors.current
    val stale = connection != ConnectionStatus.Online
    val isWarning = session.status in setOf("unknown", "failed") && !(session.status == "failed" && session.canAttemptResume && session.error.isNullOrBlank())
    val showActiveDot = when {
        stale -> false
        session.approvals.isNotEmpty() || session.status == "waiting_approval" -> true
        session.status in setOf("running", "dispatching", "starting") -> true
        else -> false
    }
    val dotColor = when {
        session.approvals.isNotEmpty() || session.status == "waiting_approval" -> colors.statusWarning
        else -> colors.statusAccent
    }

    Row(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 6.dp, vertical = 9.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = session.title,
            color = colors.inkSoft,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            fontWeight = FontWeight.Normal,
            fontSize = 15.sp,
            modifier = Modifier.weight(1f),
        )
        Spacer(Modifier.width(8.dp))
        if (isWarning || session.error != null) {
            WarningTriangleGlyph(colors.errorText)
            Spacer(Modifier.width(6.dp))
        } else if (showActiveDot) {
            Box(Modifier.size(7.dp).clip(CircleShape).background(dotColor))
            Spacer(Modifier.width(6.dp))
        } else if (stale && session.status in setOf("starting", "dispatching", "running", "waiting_approval", "cancelling")) {
            Text("未更新", color = colors.muted, fontSize = 11.sp)
            Spacer(Modifier.width(6.dp))
        }
        IconButton(
            onClick = onTogglePin,
            modifier = Modifier.size(32.dp).semantics { contentDescription = "${if (pinned) "取消置顶" else "置顶"} ${session.title}" },
        ) {
            PinGlyph(if (pinned) colors.statusAccentText else colors.faint, pinned)
        }
        Text(
            text = if (archived) "恢复" else "归档",
            color = colors.faint,
            fontSize = 11.sp,
            modifier = Modifier
                .clip(RoundedCornerShape(6.dp))
                .clickable(onClick = onToggleArchive)
                .padding(horizontal = 4.dp, vertical = 2.dp),
        )
    }
}

@Composable
private fun SessionGroupHeader(
    group: SessionGroup,
    collapsed: Boolean,
    canCreate: Boolean,
    onToggle: () -> Unit,
    onQuickNew: (() -> Unit)? = null,
) {
    val colors = LocalTokenFlyColors.current
    val isWorkspaceHeader = group.workspacePath != null
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .clickable(onClick = onToggle)
            .padding(start = 2.dp, end = 4.dp, top = 10.dp, bottom = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (isWorkspaceHeader) {
            FolderGlyph(colors.ink, Modifier.size(20.dp))
            Spacer(Modifier.width(12.dp))
        } else if (group.agent != null) {
            AgentAvatar(group.agent)
            Spacer(Modifier.width(10.dp))
        }
        Text(
            text = group.title,
            color = colors.ink,
            fontSize = if (isWorkspaceHeader) 16.sp else 15.sp,
            fontWeight = FontWeight.Medium,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        Spacer(Modifier.width(8.dp))
        Icon(
            imageVector = if (collapsed) Icons.AutoMirrored.Filled.KeyboardArrowRight else Icons.Default.KeyboardArrowDown,
            contentDescription = if (collapsed) "展开" else "收起",
            tint = colors.muted,
            modifier = Modifier.size(18.dp),
        )
        Spacer(Modifier.weight(1f))
        if (onQuickNew != null) {
            IconButton(
                onClick = onQuickNew,
                enabled = canCreate,
                modifier = Modifier.size(32.dp).semantics { contentDescription = "在 ${group.title} 新建会话" },
            ) {
                ComposeBoxGlyph(if (canCreate) colors.muted else colors.faint)
            }
        }
    }
}

@Composable
private fun SessionSubgroupHeader(
    subgroup: SessionSubgroup,
    collapsed: Boolean,
    canCreate: Boolean,
    onToggle: () -> Unit,
    onQuickNew: () -> Unit,
) {
    val colors = LocalTokenFlyColors.current
    val isWorkspace = subgroup.workspacePath != null
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .clickable(onClick = onToggle)
            .padding(start = 10.dp, end = 4.dp, top = 6.dp, bottom = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (isWorkspace) {
            FolderGlyph(colors.ink, Modifier.size(18.dp))
            Spacer(Modifier.width(10.dp))
        } else {
            Box(
                Modifier
                    .width(3.dp)
                    .height(14.dp)
                    .clip(CircleShape)
                    .background(colors.statusAccentText),
            )
            Spacer(Modifier.width(10.dp))
        }
        Text(
            text = "${subgroup.title} (${subgroup.sessions.size})",
            color = colors.ink,
            fontSize = 15.sp,
            fontWeight = FontWeight.Medium,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        Spacer(Modifier.width(6.dp))
        Icon(
            imageVector = if (collapsed) Icons.AutoMirrored.Filled.KeyboardArrowRight else Icons.Default.KeyboardArrowDown,
            contentDescription = if (collapsed) "展开" else "收起",
            tint = colors.muted,
            modifier = Modifier.size(16.dp),
        )
        Spacer(Modifier.weight(1f))
        if (isWorkspace) {
            IconButton(
                onClick = onQuickNew,
                enabled = canCreate,
                modifier = Modifier.size(30.dp).semantics { contentDescription = "在 ${subgroup.title} 新建会话" },
            ) {
                ComposeBoxGlyph(if (canCreate) colors.muted else colors.faint)
            }
        }
    }
}

@Composable
private fun PinGlyph(color: Color, filled: Boolean) {
    Canvas(Modifier.size(16.dp)) {
        val shape = Path().apply {
            moveTo(size.width * .32f, size.height * .16f)
            lineTo(size.width * .70f, size.height * .16f)
            lineTo(size.width * .65f, size.height * .47f)
            lineTo(size.width * .79f, size.height * .62f)
            lineTo(size.width * .21f, size.height * .62f)
            lineTo(size.width * .35f, size.height * .47f)
            close()
        }
        if (filled) drawPath(shape, color) else drawPath(shape, color, style = Stroke(width = 1.6.dp.toPx(), cap = StrokeCap.Round))
        drawLine(color, Offset(size.width * .5f, size.height * .62f), Offset(size.width * .5f, size.height * .9f), strokeWidth = 1.6.dp.toPx(), cap = StrokeCap.Round)
    }
}

@Composable
private fun LaptopGlyph(color: Color) {
    Canvas(Modifier.size(15.dp)) {
        val stroke = Stroke(width = 1.5.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
        drawRoundRect(
            color = color,
            topLeft = Offset(size.width * 0.16f, size.height * 0.22f),
            size = Size(size.width * 0.68f, size.height * 0.46f),
            cornerRadius = CornerRadius(1.5.dp.toPx()),
            style = stroke,
        )
        drawLine(color, Offset(size.width * 0.08f, size.height * 0.78f), Offset(size.width * 0.92f, size.height * 0.78f), strokeWidth = 1.6.dp.toPx(), cap = StrokeCap.Round)
    }
}

@Composable
private fun WaveformSyncGlyph(color: Color) {
    Canvas(Modifier.size(20.dp)) {
        val stroke = 1.8.dp.toPx()
        val bars = listOf(0.24f to 0.28f, 0.41f to 0.56f, 0.59f to 0.40f, 0.76f to 0.24f)
        bars.forEach { (x, frac) ->
            val halfH = size.height * frac / 2f
            drawLine(
                color = color,
                start = Offset(size.width * x, size.height * 0.5f - halfH),
                end = Offset(size.width * x, size.height * 0.5f + halfH),
                strokeWidth = stroke,
                cap = StrokeCap.Round,
            )
        }
    }
}

@Composable
private fun ComposeBoxGlyph(color: Color) {
    Canvas(Modifier.size(18.dp)) {
        val stroke = Stroke(width = 1.6.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
        val box = Path().apply {
            moveTo(size.width * 0.56f, size.height * 0.18f)
            lineTo(size.width * 0.22f, size.height * 0.18f)
            quadraticTo(size.width * 0.14f, size.height * 0.18f, size.width * 0.14f, size.height * 0.26f)
            lineTo(size.width * 0.14f, size.height * 0.78f)
            quadraticTo(size.width * 0.14f, size.height * 0.86f, size.width * 0.22f, size.height * 0.86f)
            lineTo(size.width * 0.74f, size.height * 0.86f)
            quadraticTo(size.width * 0.82f, size.height * 0.86f, size.width * 0.82f, size.height * 0.78f)
            lineTo(size.width * 0.82f, size.height * 0.44f)
        }
        drawPath(box, color, style = stroke)
        drawLine(color, Offset(size.width * 0.46f, size.height * 0.54f), Offset(size.width * 0.84f, size.height * 0.16f), strokeWidth = 1.7.dp.toPx(), cap = StrokeCap.Round)
    }
}

@Composable
private fun WarningTriangleGlyph(color: Color) {
    Canvas(Modifier.size(16.dp)) {
        val stroke = Stroke(width = 1.5.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
        val tri = Path().apply {
            moveTo(size.width * 0.50f, size.height * 0.14f)
            lineTo(size.width * 0.90f, size.height * 0.84f)
            lineTo(size.width * 0.10f, size.height * 0.84f)
            close()
        }
        drawPath(tri, color, style = stroke)
        drawLine(color, Offset(size.width * 0.50f, size.height * 0.42f), Offset(size.width * 0.50f, size.height * 0.62f), strokeWidth = 1.5.dp.toPx(), cap = StrokeCap.Round)
        drawCircle(color, radius = 0.9.dp.toPx(), center = Offset(size.width * 0.50f, size.height * 0.73f))
    }
}

@Composable
private fun DevicesPanel(
    state: AppState,
    model: TokenFlyViewModel,
    onRename: (String) -> Unit,
    onBackToSessions: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = LocalTokenFlyColors.current
    Column(modifier = modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Spacer(Modifier.height(68.dp))
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("设备", color = colors.ink, fontSize = 18.sp, fontWeight = FontWeight.SemiBold)
            Text(
                text = "返回会话",
                color = colors.statusAccentText,
                fontSize = 13.sp,
                fontWeight = FontWeight.Medium,
                modifier = Modifier.clickable(onClick = onBackToSessions),
            )
        }
        Text("当前连接", color = colors.muted, fontSize = 12.sp)
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(16.dp))
                .background(colors.raisedSurface)
                .border(1.dp, colors.border, RoundedCornerShape(16.dp))
                .padding(16.dp),
        ) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = if (state.isRemote) deviceDisplayName(state.activeDeviceId, state.deviceAliases) else "本机 Daemon",
                    color = colors.ink,
                    fontWeight = FontWeight.SemiBold,
                    fontSize = 16.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f).padding(end = 8.dp),
                )
                ConnectionBadge(state.connection, state.isRemote, state.transportMode)
            }
            Spacer(Modifier.height(10.dp))
            Text("工作区：${state.workspace.ifEmpty { "未获取" }}", color = colors.muted, fontSize = 12.sp)
            Text(
                text = when {
                    !state.isRemote -> "传输通道：本机回环 HTTP（仅调试）"
                    state.transportMode == TransportMode.WebRtcDirect -> "传输通道：WebRTC（LAN / P2P / TURN）+ Noise_XX"
                    state.transportMode == TransportMode.WebRtcConnecting -> "传输通道：加密中继 + Noise_XX（正在协商 WebRTC 直连）"
                    else -> "传输通道：认证中继 + Noise_XX_25519_ChaChaPoly_SHA256"
                },
                color = colors.muted,
                fontSize = 12.sp,
                modifier = Modifier.padding(top = 4.dp),
            )
            if (state.isRemote) {
                Text(
                    text = "跨网络连接可配置 STUN；TURN 需自托管 coturn。WebRTC 断开时，后续请求使用仍在线的加密中继。",
                    color = colors.faint,
                    fontSize = 11.sp,
                    modifier = Modifier.padding(top = 3.dp),
                )
            }
            Spacer(Modifier.height(10.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                TextButton(onClick = { model.openWorkspace() }, enabled = state.connection == ConnectionStatus.Online) {
                    Text("浏览工作区", color = colors.statusAccentText)
                }
                state.activeDeviceId?.let { activeId ->
                    TextButton(onClick = { onRename(activeId) }) {
                        Text("重命名", color = colors.inkSoft)
                    }
                }
                TextButton(onClick = { model.disconnect() }, enabled = !state.busy) {
                    Text("断开连接", color = colors.errorText)
                }
            }
        }

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("已配对 PC 列表 (${state.pinnedDevices.size})", color = colors.muted, fontSize = 12.sp)
            TextButton(onClick = { model.startAddDevice() }) {
                Text("+ 配对新 PC", color = colors.statusAccentText, fontSize = 12.sp, fontWeight = FontWeight.Medium)
            }
        }

        if (state.pinnedDevices.isEmpty()) {
            Text("尚未配对远程 PC；点击「+ 配对新 PC」通过扫码添加多台电脑。", color = colors.muted, fontSize = 12.sp)
        } else {
            state.pinnedDevices.forEach { device ->
                val isCurrent = state.isRemote && state.activeDeviceId == device.deviceId
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(14.dp))
                        .background(colors.raisedSurface)
                        .border(1.dp, if (isCurrent) colors.statusAccent else colors.border, RoundedCornerShape(14.dp))
                        .padding(14.dp),
                ) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(
                                text = deviceDisplayName(device.deviceId, state.deviceAliases),
                                color = colors.ink,
                                fontWeight = FontWeight.Medium,
                                fontSize = 14.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(
                                text = "${device.deviceId.take(12)} · ${device.relayUrl}",
                                color = colors.muted,
                                fontFamily = FontFamily.Monospace,
                                fontSize = 11.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        if (isCurrent) {
                            StatusPill("当前在线", colors.statusRunning, colors.statusAccentText)
                        }
                    }
                    Row(Modifier.fillMaxWidth().padding(top = 8.dp), horizontalArrangement = Arrangement.End) {
                        TextButton(onClick = { onRename(device.deviceId) }) {
                            Text("重命名", color = colors.muted, fontSize = 12.sp)
                        }
                        TextButton(onClick = { model.removeDevice(device.deviceId) }) {
                            Text("移除", color = colors.errorText, fontSize = 12.sp)
                        }
                        if (!isCurrent) {
                            Spacer(Modifier.width(4.dp))
                            Button(
                                onClick = { model.switchDevice(device) },
                                enabled = !state.busy,
                                shape = CircleShape,
                                contentPadding = PaddingValues(horizontal = 16.dp, vertical = 7.dp),
                                colors = ButtonDefaults.buttonColors(containerColor = colors.primaryAction, contentColor = colors.onPrimaryAction),
                            ) {
                                Text("切换连接", fontSize = 13.sp, fontWeight = FontWeight.Medium)
                            }
                        }
                    }
                }
            }
        }
        Spacer(Modifier.height(84.dp))
    }
}

@Composable
internal fun DeviceSwitcherDialog(
    state: AppState,
    onSwitch: (PinnedDevice) -> Unit,
    onAddDevice: () -> Unit,
    onRename: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = LocalTokenFlyColors.current
    TokenFlySheetDialog(
        onDismissRequest = onDismiss,
        title = "切换工作 PC",
        primaryLabel = "+ 配对新 PC",
        onPrimaryClick = onAddDevice,
        secondaryLabel = "取消",
        onSecondaryClick = onDismiss,
    ) {
        Column(Modifier.fillMaxWidth().heightIn(max = 360.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            if (state.pinnedDevices.isEmpty()) {
                Text("当前仅使用调试连接，可点击下方添加已配对 PC。", color = colors.muted, fontSize = 13.sp)
            } else {
                state.pinnedDevices.forEach { device ->
                    val isCurrent = state.isRemote && state.activeDeviceId == device.deviceId
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(16.dp))
                            .background(if (isCurrent) colors.subtle else colors.canvas)
                            .border(0.8.dp, if (isCurrent) colors.statusAccent else colors.border, RoundedCornerShape(16.dp))
                            .clickable { onSwitch(device) }
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text(deviceDisplayName(device.deviceId, state.deviceAliases), color = colors.ink, fontSize = 14.sp, fontWeight = FontWeight.Medium)
                            Text(device.relayUrl, color = colors.muted, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        TextButton(onClick = { onRename(device.deviceId) }) {
                            Text("改名", color = colors.muted, fontSize = 12.sp)
                        }
                        Text(
                            text = if (isCurrent) "当前" else "连接",
                            color = colors.statusAccentText,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }
            }
        }
    }
}

@Composable
internal fun RenameDeviceDialog(
    initialName: String,
    deviceId: String,
    onSave: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    var text by remember(deviceId) { mutableStateOf(initialName) }
    TokenFlySheetDialog(
        onDismissRequest = onDismiss,
        title = "重命名工作设备",
        primaryLabel = "保存",
        onPrimaryClick = { onSave(text) },
        secondaryLabel = "取消",
        onSecondaryClick = onDismiss,
    ) {
        OutlinedTextField(
            value = text,
            onValueChange = { text = it.take(48) },
            label = { Text("设备名称（例如 MacBook Pro / 公司 PC）") },
            singleLine = true,
            shape = RoundedCornerShape(14.dp),
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

@Composable
private fun NewSessionDialog(
    state: AppState,
    model: TokenFlyViewModel,
    initialAgent: String? = null,
    initialWorkspace: String? = null,
    onCreate: (agent: String, workspace: String?, config: Map<String, String>, permissionMode: String, initialPrompt: String?) -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = LocalTokenFlyColors.current
    val workspaces = remember(state.workspaces, state.workspace) {
        state.workspaces.ifEmpty { listOfNotNull(state.workspace.takeIf { it.isNotBlank() }) }
    }
    var selectedWorkspace by remember(initialWorkspace) {
        mutableStateOf(initialWorkspace?.takeIf { it.isNotBlank() } ?: workspaces.firstOrNull().orEmpty())
    }
    LaunchedEffect(workspaces) {
        if ((selectedWorkspace.isBlank() || (workspaces.isNotEmpty() && selectedWorkspace !in workspaces)) && workspaces.isNotEmpty()) {
            selectedWorkspace = workspaces.first()
        }
    }
    val availableAgents = remember(state.availableAgents) {
        listOf("opencode", "codex", "pi").filter { it in state.availableAgents }
    }
    var selectedAgent by remember(initialAgent) {
        mutableStateOf(initialAgent?.takeIf { it in availableAgents } ?: availableAgents.firstOrNull().orEmpty())
    }
    LaunchedEffect(availableAgents) {
        if ((selectedAgent.isBlank() || (availableAgents.isNotEmpty() && selectedAgent !in availableAgents)) && availableAgents.isNotEmpty()) {
            selectedAgent = availableAgents.first()
        }
    }
    var selectedPermission by remember { mutableStateOf("default") }
    var initialPrompt by remember { mutableStateOf("") }
    val configOverrides = remember(selectedAgent, selectedWorkspace) { mutableStateMapOf<String, String>() }
    var editingOption by remember { mutableStateOf<SessionConfigOption?>(null) }
    var pickingWorkspace by remember { mutableStateOf(false) }

    LaunchedEffect(selectedAgent, selectedWorkspace) {
        if (selectedWorkspace.isNotBlank()) {
            model.loadAgentOptions(selectedAgent, selectedWorkspace, refresh = false)
        }
    }

    TokenFlySheetDialog(
        onDismissRequest = onDismiss,
        title = "新建会话",
        primaryLabel = "创建会话",
        primaryEnabled = selectedAgent.isNotBlank() && !state.busy && state.connection == ConnectionStatus.Online,
        onPrimaryClick = {
            onCreate(
                selectedAgent,
                selectedWorkspace.ifBlank { null },
                configOverrides.toMap(),
                selectedPermission,
                initialPrompt.takeIf { it.isNotBlank() },
            )
        },
        secondaryLabel = "取消",
        onSecondaryClick = onDismiss,
    ) {
        Column(
            modifier = Modifier.fillMaxWidth().heightIn(max = 460.dp).verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text("工作目录", color = colors.muted, fontSize = 12.sp, fontWeight = FontWeight.Medium)
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(16.dp))
                        .background(colors.canvas)
                        .border(0.8.dp, colors.border, RoundedCornerShape(16.dp))
                        .clickable(enabled = state.connection == ConnectionStatus.Online) { pickingWorkspace = true }
                        .padding(horizontal = 14.dp, vertical = 11.dp),
                ) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            text = selectedWorkspace.substringAfterLast('/').ifEmpty { selectedWorkspace.ifEmpty { "默认工作区" } },
                            color = colors.ink,
                            fontWeight = FontWeight.Medium,
                            fontSize = 14.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                        Text(
                            text = if (workspaces.size > 1) "选择 / 切换 (${workspaces.size})" else "浏览 PC 目录",
                            color = colors.statusAccentText,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium,
                        )
                    }
                    Text(selectedWorkspace, color = colors.muted, fontSize = 11.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
                }
            }

            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text("Agent", color = colors.muted, fontSize = 12.sp, fontWeight = FontWeight.Medium)
                Row(modifier = Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    availableAgents.forEach { id ->
                        TokenFlyOptionPill(
                            label = agentLabel(id),
                            selected = selectedAgent == id,
                            onClick = { selectedAgent = id },
                        )
                    }
                }
            }

            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Text("模型与思考配置（ACP 实时读取）", color = colors.muted, fontSize = 12.sp, fontWeight = FontWeight.Medium)
                    if (!state.loadingNewSessionOptions) {
                        Text(
                            text = "刷新",
                            color = colors.statusAccentText,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium,
                            modifier = Modifier.clickable {
                                model.loadAgentOptions(selectedAgent, selectedWorkspace.ifBlank { null }, refresh = true)
                            },
                        )
                    }
                }

                if (state.loadingNewSessionOptions) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(16.dp))
                            .background(colors.canvas)
                            .padding(12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = colors.ink)
                        Text("正在读取可用模型与思考级别…", color = colors.muted, fontSize = 12.sp)
                    }
                } else if (state.newSessionOptionsError != null) {
                    Text(state.newSessionOptionsError, color = colors.errorText, fontSize = 11.sp)
                } else if (state.newSessionOptions.isEmpty()) {
                    Text("该 Agent 未返回可配置项，将使用工作设备默认配置。", color = colors.muted, fontSize = 11.sp)
                } else {
                    state.newSessionOptions.forEach { option ->
                        val current = configOverrides[option.id] ?: option.currentValue
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(16.dp))
                                .background(colors.canvas)
                                .border(0.8.dp, colors.border, RoundedCornerShape(16.dp))
                                .clickable { editingOption = option }
                                .padding(horizontal = 14.dp, vertical = 11.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(configCategoryLabel(option), color = colors.muted, fontSize = 12.sp)
                            Spacer(Modifier.width(12.dp))
                            Text(
                                text = selectedChoiceName(option, current),
                                color = colors.ink,
                                fontSize = 13.sp,
                                fontWeight = FontWeight.Medium,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f),
                            )
                            Text("选择", color = colors.statusAccentText, fontSize = 12.sp, fontWeight = FontWeight.Medium)
                        }
                    }
                }
            }

            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text("权限模式", color = colors.muted, fontSize = 12.sp, fontWeight = FontWeight.Medium)
                Row(modifier = Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    PERMISSION_PRESETS.forEach { preset ->
                        TokenFlyOptionPill(
                            label = preset.title,
                            selected = selectedPermission == preset.id,
                            onClick = { selectedPermission = preset.id },
                        )
                    }
                }
            }

            OutlinedTextField(
                value = initialPrompt,
                onValueChange = { initialPrompt = it },
                label = { Text("首条任务（可选）") },
                maxLines = 3,
                shape = RoundedCornerShape(16.dp),
                modifier = Modifier.fillMaxWidth(),
            )

            Text(
                text = if (selectedAgent == "pi") {
                    "Pi 使用工作设备权限；工具操作是否需要审批取决于 Pi 的配置和扩展。此模式不等同于 OS 沙箱。"
                } else {
                    "Agent 使用工作设备权限；审批覆盖范围取决于 Agent 的配置和能力。此模式不等同于 OS 沙箱。"
                },
                color = colors.faint,
                fontSize = 11.sp,
                lineHeight = 15.sp,
            )
        }
    }

    editingOption?.let { option ->
        ConfigOptionPickerDialog(
            option = option,
            selectedValue = configOverrides[option.id] ?: option.currentValue,
            onSelect = { value ->
                configOverrides[option.id] = value
                editingOption = null
            },
            onDismiss = { editingOption = null },
        )
    }

    if (pickingWorkspace) {
        PcDirectoryPickerDialog(
            model = model,
            initialPath = selectedWorkspace.ifBlank { null },
            title = "选择 PC 工作目录",
            confirmLabel = "设为工作目录",
            onSelected = { path ->
                selectedWorkspace = path
                pickingWorkspace = false
            },
            onDismiss = { pickingWorkspace = false },
        )
    }
}

@Composable
internal fun NativeHistorySyncDialog(
    state: AppState,
    onRefresh: () -> Unit,
    onBatchImport: () -> Unit,
    onImportOrOpen: (NativeSessionCandidate) -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = LocalTokenFlyColors.current
    val unimportedCount = remember(state.nativeSessions, state.sessions) {
        state.nativeSessions.count { c -> c.importedSessionId == null || state.sessions.none { it.id == c.importedSessionId } }
    }
    val busySync = state.loadingNativeSessions || state.batchImportingNative || state.importingNativeId != null
    TokenFlySheetDialog(
        onDismissRequest = onDismiss,
        title = "同步本机外部会话",
        subtitle = "仅展示近 ${state.retentionDays} 天内在已注册工作区活跃的外部会话，可一键同步或单条导入。",
        headerAction = {
            TextButton(onClick = onRefresh, enabled = !busySync) {
                Text("刷新", color = colors.statusAccentText, fontSize = 13.sp, fontWeight = FontWeight.Medium)
            }
        },
        secondaryLabel = "关闭",
        onSecondaryClick = onDismiss,
    ) {
        Column(Modifier.fillMaxWidth().heightIn(max = 400.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            if (!state.loadingNativeSessions && unimportedCount > 0) {
                Button(
                    onClick = onBatchImport,
                    enabled = !busySync,
                    modifier = Modifier.fillMaxWidth().height(44.dp),
                    shape = CircleShape,
                    colors = ButtonDefaults.buttonColors(containerColor = colors.primaryAction, contentColor = colors.onPrimaryAction),
                ) {
                    if (state.batchImportingNative) {
                        CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = colors.onPrimaryAction)
                        Spacer(Modifier.width(8.dp))
                        Text("正在一键同步…", fontSize = 14.sp, fontWeight = FontWeight.Medium)
                    } else {
                        Text("一键同步导入 ($unimportedCount 条)", fontSize = 14.sp, fontWeight = FontWeight.Medium)
                    }
                }
            }
            state.nativeBatchStatus?.let { status ->
                Text(status, color = colors.statusAccentText, fontSize = 12.sp, fontWeight = FontWeight.Medium)
            }
            state.nativeSyncError?.let { ErrorBanner(it) }
            if (state.loadingNativeSessions) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = colors.ink)
                    Text("正在探测已注册工作区中的近期会话…", color = colors.muted, fontSize = 13.sp)
                }
            } else if (state.nativeSessions.isEmpty()) {
                Text("近 ${state.retentionDays} 天内暂无可导入的外部会话。", color = colors.muted, fontSize = 13.sp, modifier = Modifier.padding(vertical = 12.dp))
            } else {
                state.nativeSessions.forEach { candidate ->
                    val importing = state.importingNativeId == candidate.agentSessionId
                    val imported = candidate.importedSessionId != null && state.sessions.any { it.id == candidate.importedSessionId }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(16.dp))
                            .background(colors.canvas)
                            .border(0.8.dp, colors.border, RoundedCornerShape(16.dp))
                            .clickable(enabled = !busySync) { onImportOrOpen(candidate) }
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        AgentAvatar(candidate.agent)
                        Spacer(Modifier.width(10.dp))
                        Column(Modifier.weight(1f)) {
                            Text(candidate.title, color = colors.ink, fontSize = 14.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            val rel = formatRelativeTimestamp(candidate.updatedAt)
                            Text(
                                "${agentLabel(candidate.agent)} · ${candidate.workspace.substringAfterLast('/')}${if (rel.isNotEmpty()) " · $rel" else ""}",
                                color = colors.muted,
                                fontSize = 11.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        Spacer(Modifier.width(8.dp))
                        if (importing) {
                            CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = colors.statusAccentText)
                        } else {
                            Text(
                                text = if (imported) "打开" else "导入",
                                color = if (imported) colors.muted else colors.statusAccentText,
                                fontSize = 13.sp,
                                fontWeight = FontWeight.Medium,
                            )
                        }
                    }
                }
            }
        }
    }
}

internal fun formatRelativeTimestamp(timestampMs: Long, nowMs: Long = System.currentTimeMillis()): String {
    if (timestampMs <= 0L) return ""
    val diff = (nowMs - timestampMs).coerceAtLeast(0L)
    val minute = 60_000L
    val hour = 60 * minute
    val day = 24 * hour
    return when {
        diff < minute -> "刚刚"
        diff < hour -> "${diff / minute}分钟前"
        diff < day -> "${diff / hour}小时前"
        else -> "${diff / day}天前"
    }
}

@Composable
internal fun AgentAvatar(agent: String) {
    val colors = LocalTokenFlyColors.current
    val badge = when (agent) { "codex" -> "CX"; "opencode" -> "OC"; "pi" -> "PI"; else -> "AG" }
    val tint = if (agent == "codex") colors.statusAccentText else colors.ink
    Box(
        modifier = Modifier
            .size(28.dp)
            .clip(CircleShape)
            .background(colors.subtle)
            .border(1.dp, colors.border, CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        Text(badge, color = tint, fontSize = 10.sp, fontWeight = FontWeight.Bold, fontFamily = FontFamily.Monospace)
    }
}

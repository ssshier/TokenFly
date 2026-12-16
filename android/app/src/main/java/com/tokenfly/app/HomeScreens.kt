package com.tokenfly.app

import androidx.activity.compose.BackHandler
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
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.Text
import androidx.compose.material3.rememberDrawerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch

private enum class HomeTab(private val labelProvider: () -> String) {
    Active({ tr(R.string.ui_recently_997a5e) }),
    Archived({ tr(R.string.ui_archived_82395d) }),
    Devices({ tr(R.string.ui_equipment_e15064) });
    val label get() = labelProvider()
}

private enum class SessionFilter(private val labelProvider: () -> String) {
    All({ tr(R.string.ui_all_5c55a6) }),
    Active({ tr(R.string.ui_running_1f0eb9) }),
    Attention({ tr(R.string.ui_abnormal_428fb8) });
    val label get() = labelProvider()
}

private data class NewSessionSeed(
    val agent: String? = null,
    val workspace: String? = null,
)

@Composable
internal fun SessionListScreen(state: AppState, model: TokenFlyViewModel) {
    val colors = LocalTokenFlyColors.current
    var activeTab by remember { mutableStateOf(HomeTab.Active) }
    var previousTab by remember { mutableStateOf(HomeTab.Active) }
    var filter by remember { mutableStateOf(SessionFilter.All) }
    var selectedAgentFilter by remember { mutableStateOf<String?>(null) }
    var showAgentMenu by remember { mutableStateOf(false) }
    var searchVisible by remember { mutableStateOf(false) }
    var searchQuery by remember { mutableStateOf("") }
    var newSessionSeed by remember { mutableStateOf<NewSessionSeed?>(null) }
    var showNativeSync by remember { mutableStateOf(false) }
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

    fun openDevices() {
        if (activeTab != HomeTab.Devices) previousTab = activeTab
        activeTab = HomeTab.Devices
    }

    BackHandler(enabled = activeTab == HomeTab.Devices) {
        activeTab = previousTab
    }

    ModalNavigationDrawer(
        drawerState = drawer,
        gesturesEnabled = activeTab != HomeTab.Devices,
        drawerContent = {
            ModalDrawerSheet(modifier = Modifier.width(300.dp), drawerContainerColor = if (colors.isDark) colors.raisedSurface else colors.canvas) {
                Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().padding(horizontal = 18.dp)) {
                    Text("TokenFly", color = colors.ink, fontSize = 22.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 20.dp, bottom = 12.dp))
                    if (state.pinnedDevices.isNotEmpty()) {
                        Row(
                            Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 4.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(tr(R.string.ui_work_equipment_5ee40d, state.pinnedDevices.size), color = colors.muted, fontSize = 12.sp)
                            Text(
                                text = tr(R.string.ui_add_42bb5c),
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
                                    .background(if (isCurrent) colors.subtle else Color.Transparent)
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
                                Icon(
                                    if (isCurrent) AppIcons.Check else AppIcons.ChevronRight,
                                    contentDescription = if (isCurrent) tr(R.string.ui_current_device_c68978) else tr(R.string.ui_switch_device_28465d),
                                    tint = if (isCurrent) colors.statusAccentText else colors.muted,
                                    modifier = Modifier.size(18.dp),
                                )
                            }
                        }
                        Spacer(Modifier.height(10.dp))
                    }
                    HomeTab.entries.forEach { tab ->
                        Row(
                            modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp))
                                .background(if (activeTab == tab) colors.subtle else Color.Transparent)
                                .clickable {
                                    if (tab == HomeTab.Devices) openDevices() else activeTab = tab
                                    filter = SessionFilter.All
                                    scope.launch { drawer.close() }
                                }
                                .padding(horizontal = 14.dp, vertical = 14.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            when (tab) {
                                HomeTab.Active -> HomeOutlineGlyph(colors.ink)
                                HomeTab.Archived -> ArchiveGlyph(colors.ink, restore = false, modifier = Modifier.size(22.dp))
                                HomeTab.Devices -> LaptopGlyph(colors.ink)
                            }
                            Spacer(Modifier.width(12.dp))
                            Text(tab.label, color = colors.ink, fontSize = 16.sp, fontWeight = if (activeTab == tab) FontWeight.SemiBold else FontWeight.Normal)
                        }
                    }
                    Spacer(Modifier.height(6.dp))
                    val canBrowseWorkspace = state.connection == ConnectionStatus.Online && state.hostCapabilities.supportsWorkspaceBrowse
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(16.dp))
                            .clickable(enabled = canBrowseWorkspace) {
                                scope.launch { drawer.close() }
                                model.openWorkspace()
                            }
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        WorkspaceGlyph(if (canBrowseWorkspace) colors.ink else colors.faint)
                        Text(
                            text = tr(R.string.ui_workspace_379798),
                            color = if (canBrowseWorkspace) colors.ink else colors.faint,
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
                        SettingsOutlineGlyph(colors.ink)
                        Text(tr(R.string.ui_settings_df3d58), color = colors.ink, fontSize = 15.sp)
                    }
                    Spacer(Modifier.height(14.dp))
                    Text(tr(R.string.ui_recent_conversations_807883), color = colors.muted, fontSize = 12.sp, modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp))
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
                        onBackToSessions = { activeTab = previousTab },
                        onAddDevice = { model.startAddDevice() },
                        onSync = { showNativeSync = true; model.discoverNativeSessions(refresh = false) },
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
                                label = tr(R.string.ui_all_5c55a6),
                                selected = activeTab == HomeTab.Active && filter == SessionFilter.All,
                                onClick = { activeTab = HomeTab.Active; filter = SessionFilter.All },
                            )
                            if (pendingApprovalsCount > 0 || filter == SessionFilter.Active) {
                                StripSegmentText(
                                    label = if (pendingApprovalsCount > 0) tr(R.string.ui_run_ec2da7, pendingApprovalsCount) else tr(R.string.ui_running_1f0eb9),
                                    selected = activeTab == HomeTab.Active && filter == SessionFilter.Active,
                                    onClick = { activeTab = HomeTab.Active; filter = if (filter == SessionFilter.Active) SessionFilter.All else SessionFilter.Active },
                                )
                            }
                            StripSegmentText(
                                label = tr(R.string.ui_archived_82395d),
                                selected = activeTab == HomeTab.Archived,
                                onClick = { activeTab = if (activeTab == HomeTab.Archived) HomeTab.Active else HomeTab.Archived },
                            )
                            DeviceEnvPill(
                                state = state,
                                onClick = { openDevices() },
                            )
                        }
                    }

                    if (searchVisible) {
                        item(key = "search_bar") {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(bottom = 8.dp)
                                    .heightIn(min = 42.dp)
                                    .clip(CircleShape)
                                    .background(colors.raisedSurface)
                                    .border(1.dp, colors.border, CircleShape)
                                    .padding(horizontal = 14.dp, vertical = 8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Icon(AppIcons.Search, contentDescription = null, tint = colors.muted, modifier = Modifier.size(18.dp))
                                Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                                    if (searchQuery.isEmpty()) {
                                        Text(tr(R.string.ui_search_session_title_table_of_contents_8bdcd1), color = colors.muted, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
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
                                    Icon(AppIcons.Close, contentDescription = tr(R.string.ui_close_search_ab008e), tint = colors.muted, modifier = Modifier.size(16.dp))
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
                                text = if (activeTab == HomeTab.Archived) tr(R.string.ui_archived_82395d) else tr(R.string.ui_project_79f326),
                                color = colors.ink,
                                fontSize = 15.sp,
                                fontWeight = FontWeight.Medium,
                            )
                            Row(
                                modifier = Modifier.padding(end = sessionActionEndPadding),
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                val nextGroupBy = if (state.sessionGroupBy == SessionGroupBy.AgentWorkspace) {
                                    SessionGroupBy.WorkspaceAgent
                                } else {
                                    SessionGroupBy.AgentWorkspace
                                }
                                IconButton(
                                    onClick = { model.setSessionGroupBy(nextGroupBy) },
                                    modifier = Modifier.size(sessionActionSize).testTag("session_group_toggle").semantics {
                                        contentDescription = tr(R.string.group_switch_description, state.sessionGroupBy.label)
                                        stateDescription = state.sessionGroupBy.label
                                    },
                                ) {
                                    Icon(
                                        if (state.sessionGroupBy == SessionGroupBy.AgentWorkspace) AppIcons.GroupByAgent else AppIcons.GroupByDirectory,
                                        contentDescription = null,
                                        tint = colors.statusAccentText,
                                        modifier = Modifier.size(20.dp),
                                    )
                                }
                            }
                        }
                    }

                    if (pendingApprovalsCount > 0 && activeTab == HomeTab.Active) {
                        item(key = "pending_banner") {
                            Text(plural(R.plurals.sessions_waiting_for_confirmation, pendingApprovalsCount, pendingApprovalsCount), color = colors.statusWarning, fontSize = 12.sp, modifier = Modifier.padding(bottom = 4.dp))
                        }
                    }

                    if (visibleSessions.isEmpty()) {
                        item(key = "empty_state") {
                            Box(Modifier.fillMaxWidth().padding(vertical = 80.dp), contentAlignment = Alignment.Center) {
                                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                    Text(
                                        text = when {
                                            searchQuery.isNotBlank() -> tr(R.string.ui_no_matching_session_found_e445aa)
                                            activeTab == HomeTab.Archived -> tr(R.string.ui_no_archived_conversations_764615)
                                            else -> tr(R.string.ui_ready_start_anytime_22a30e)
                                        },
                                        color = colors.ink,
                                        fontSize = 18.sp,
                                        fontWeight = FontWeight.SemiBold,
                                    )
                                    Text(
                                        text = when {
                                            searchQuery.isNotBlank() -> tr(R.string.ui_try_changing_keywords_or_clearing_agen_0885dc)
                                            activeTab == HomeTab.Archived -> tr(R.string.ui_archived_conversations_will_be_saved_h_639204)
                                            else -> tr(R.string.sessions_empty_hint)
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
                if (activeTab == HomeTab.Devices) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(16.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        BackIconButton(tr(R.string.ui_return_to_session_acd04a), onClick = { activeTab = previousTab })
                        Text(
                            text = tr(R.string.pairing_details),
                            color = colors.ink,
                            fontSize = 18.sp,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                } else {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        FloatingIconButton(AppIcons.Menu, tr(R.string.ui_open_navigation_38e4f2), onClick = { scope.launch { drawer.open() } })

                        Box(modifier = Modifier.weight(1f).padding(horizontal = 8.dp), contentAlignment = Alignment.Center) {
                            val currentAgentFilter = selectedAgentFilter
                            val agentDisplay = if (currentAgentFilter == null) tr(R.string.ui_all_agents_faac9c) else agentLabel(currentAgentFilter)
                            Row(
                                modifier = Modifier
                                    .heightIn(min = 44.dp)
                                    .floatingSurface(CircleShape)
                                    .clickable { showAgentMenu = true }
                                    .testTag("agent_filter_button")
                                    .padding(horizontal = 16.dp, vertical = 8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                if (currentAgentFilter != null) AgentIcon(currentAgentFilter)
                                Text(agentDisplay, color = colors.ink, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                                Icon(AppIcons.ChevronDown, contentDescription = tr(R.string.ui_filter_agent_9e557e), tint = colors.muted, modifier = Modifier.size(18.dp))
                            }
                            TokenFlyPopupMenu(
                                expanded = showAgentMenu,
                                onDismissRequest = { showAgentMenu = false },
                                modifier = Modifier.widthIn(min = 210.dp),
                            ) {
                                TokenFlyPopupRow(
                                    title = tr(R.string.ui_all_agents_faac9c),
                                    trailing = if (selectedAgentFilter == null) {
                                        { Icon(AppIcons.Check, contentDescription = null, tint = colors.ink, modifier = Modifier.size(18.dp)) }
                                    } else null,
                                    onClick = { selectedAgentFilter = null; showAgentMenu = false },
                                )
                                AGENT_IDS.filter { it in state.availableAgents || state.sessions.any { s -> s.agent == it } }.forEach { agentId ->
                                    TokenFlyPopupRow(
                                        title = agentLabel(agentId),
                                        leading = { AgentIcon(agentId) },
                                        trailing = if (selectedAgentFilter == agentId) {
                                            { Icon(AppIcons.Check, contentDescription = null, tint = colors.ink, modifier = Modifier.size(18.dp)) }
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
                            if (state.connection == ConnectionStatus.Reconnecting) {
                                IconButton(
                                    onClick = { model.reconnectNow() },
                                    modifier = Modifier.size(40.dp),
                                ) {
                                    RunningStatusGlyph(
                                        color = colors.inkSoft,
                                        contentDescription = tr(R.string.ui_reconnecting_e35d50),
                                        size = 18.dp,
                                    )
                                }
                            } else if (state.connection == ConnectionStatus.Connecting) {
                                Box(
                                    modifier = Modifier.size(40.dp),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    RunningStatusGlyph(
                                        color = colors.inkSoft,
                                        contentDescription = tr(R.string.ui_connecting_ee9ebe),
                                        size = 18.dp,
                                    )
                                }
                            }
                            IconButton(
                                onClick = { searchVisible = !searchVisible },
                                modifier = Modifier.size(40.dp),
                            ) {
                                Icon(
                                    AppIcons.Search,
                                    contentDescription = tr(R.string.ui_search_session_feb955),
                                    tint = if (searchVisible) colors.statusAccentText else colors.ink,
                                    modifier = Modifier.size(20.dp),
                                )
                            }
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
                            Text(tr(R.string.ui_processing_request_a19730), color = colors.inkSoft, fontSize = 12.sp)
                        }
                    }
                    state.error?.let { err ->
                        ErrorBanner(err, onDismiss = { model.dismissError() })
                    }
                }
            }

            // Bottom Floating Composer Pill only (no 3-button bottom bar)
            if (activeTab != HomeTab.Devices) {
                val composerEnabled = !state.busy && state.connection == ConnectionStatus.Online
                Box(
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .fillMaxWidth()
                        .background(Brush.verticalGradient(listOf(colors.canvas.copy(alpha = 0.0f), colors.canvas.copy(alpha = 0.90f))))
                        .padding(horizontal = 16.dp, vertical = 12.dp),
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(50.dp)
                            .floatingSurface(CircleShape)
                            .clickable(enabled = composerEnabled) {
                                newSessionSeed = NewSessionSeed(agent = selectedAgentFilter)
                            }
                            .semantics { contentDescription = tr(R.string.ui_new_session_58e21b) }
                            .padding(horizontal = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Box(
                            modifier = Modifier.size(36.dp).clip(CircleShape),
                            contentAlignment = Alignment.Center,
                        ) {
                            Icon(AppIcons.Add, contentDescription = null, tint = if (composerEnabled) colors.ink else colors.faint, modifier = Modifier.size(22.dp))
                        }
                        val targetName = selectedAgentFilter?.let { agentLabel(it) } ?: "Agent"
                        Text(
                            text = tr(R.string.ui_ask_a_question_create_a_new_task_e6e526, targetName),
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

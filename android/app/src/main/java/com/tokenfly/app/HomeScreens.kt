package com.tokenfly.app

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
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
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch

private val sessionActionSize = 40.dp
private val sessionActionEndPadding = 6.dp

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
                            text = tr(R.string.ui_workspace_379798),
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
    val label = if (state.isRemote) deviceDisplayName(state.activeDeviceId, state.deviceAliases) else tr(R.string.ui_local_machine_8a94c4)
    Row(
        modifier = Modifier
            .clip(CircleShape)
            .background(colors.subtle)
            .clickable(onClick = onClick)
            .semantics { contentDescription = "$label, ${tr(R.string.pairing_details)}" }
            .padding(horizontal = 8.dp, vertical = 5.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Box(Modifier.size(6.dp).clip(CircleShape).background(dotColor))
        LaptopGlyph(colors.ink, modifier = Modifier.size(18.dp))
        Text(
            text = label,
            color = colors.ink,
            fontSize = 12.sp,
            fontWeight = FontWeight.Medium,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        Icon(AppIcons.ChevronDown, contentDescription = null, tint = colors.muted, modifier = Modifier.size(16.dp))
    }
}

@Composable
private fun NewSessionButton(enabled: Boolean, onClick: () -> Unit) {
    val colors = LocalTokenFlyColors.current
    Button(
        onClick = onClick,
        enabled = enabled,
        shape = CircleShape,
        modifier = Modifier.size(50.dp).semantics { contentDescription = tr(R.string.ui_new_session_58e21b) },
        contentPadding = PaddingValues(0.dp),
        colors = ButtonDefaults.buttonColors(containerColor = colors.primaryAction, contentColor = colors.onPrimaryAction),
        elevation = ButtonDefaults.buttonElevation(defaultElevation = 4.dp),
    ) {
        Icon(AppIcons.Add, contentDescription = null, modifier = Modifier.size(22.dp))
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
        session.status in setOf("running", "dispatching", "starting", "cancelling") -> true
        else -> false
    }

    Row(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = sessionActionEndPadding, vertical = 9.dp),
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
        if (isWarning || session.error != null || showActiveDot ||
            (stale && session.status in setOf("starting", "dispatching", "running", "waiting_approval", "cancelling"))
        ) {
            SessionStatusIcon(session, isOnline = !stale)
            Spacer(Modifier.width(6.dp))
        }
        IconButton(
            onClick = onTogglePin,
            modifier = Modifier.size(32.dp).semantics { contentDescription = if (pinned) tr(R.string.ui_unpin_644542, session.title) else tr(R.string.ui_pin_2dae28, session.title) },
        ) {
            PinGlyph(if (pinned) colors.statusAccentText else colors.faint, pinned)
        }
        IconButton(
            onClick = onToggleArchive,
            modifier = Modifier.size(sessionActionSize).semantics { contentDescription = if (archived) tr(R.string.ui_restore_5dfea5, session.title) else tr(R.string.ui_archive_dd86ac, session.title) },
        ) {
            ArchiveGlyph(colors.faint, restore = archived)
        }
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
            .padding(start = 2.dp, end = sessionActionEndPadding, top = 10.dp, bottom = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (isWorkspaceHeader) {
            FolderGlyph(colors.ink, Modifier.size(20.dp))
            Spacer(Modifier.width(12.dp))
        } else if (group.agent != null) {
            AgentIcon(group.agent, Modifier.size(22.dp))
            Spacer(Modifier.width(10.dp))
        }
        Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically) {
            Text(
                text = group.title,
                color = colors.ink,
                fontSize = if (isWorkspaceHeader) 16.sp else 15.sp,
                fontWeight = FontWeight.Medium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false),
            )
            Spacer(Modifier.width(8.dp))
            Icon(
                imageVector = if (collapsed) AppIcons.ChevronRight else AppIcons.ChevronDown,
                contentDescription = if (collapsed) tr(R.string.ui_expand_00bd39) else tr(R.string.ui_close_afd4b7),
                tint = colors.muted,
                modifier = Modifier.size(18.dp),
            )
        }
        if (onQuickNew != null) {
            IconButton(
                onClick = onQuickNew,
                enabled = canCreate,
                modifier = Modifier.size(sessionActionSize).semantics { contentDescription = tr(R.string.ui_create_a_new_session_at_3a5880, group.title) },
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
            .padding(start = 10.dp, end = sessionActionEndPadding, top = 6.dp, bottom = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (isWorkspace) {
            FolderGlyph(colors.ink, Modifier.size(18.dp))
            Spacer(Modifier.width(10.dp))
        } else if (subgroup.agent != null) {
            AgentIcon(subgroup.agent)
            Spacer(Modifier.width(10.dp))
        }
        Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically) {
            Text(
                text = "${subgroup.title} (${subgroup.sessions.size})",
                color = colors.ink,
                fontSize = 15.sp,
                fontWeight = FontWeight.Medium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false),
            )
            Spacer(Modifier.width(6.dp))
            Icon(
                imageVector = if (collapsed) AppIcons.ChevronRight else AppIcons.ChevronDown,
                contentDescription = if (collapsed) tr(R.string.ui_expand_00bd39) else tr(R.string.ui_close_afd4b7),
                tint = colors.muted,
                modifier = Modifier.size(16.dp),
            )
        }
        if (isWorkspace) {
            IconButton(
                onClick = onQuickNew,
                enabled = canCreate,
                modifier = Modifier.size(sessionActionSize).semantics { contentDescription = tr(R.string.ui_create_a_new_session_at_3a5880, subgroup.title) },
            ) {
                ComposeBoxGlyph(if (canCreate) colors.muted else colors.faint)
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun DevicesPanel(
    state: AppState,
    model: TokenFlyViewModel,
    onRename: (String) -> Unit,
    onBackToSessions: () -> Unit,
    onAddDevice: () -> Unit,
    onSync: () -> Unit,
    embedded: Boolean = false,
    modifier: Modifier = Modifier,
) {
    val colors = LocalTokenFlyColors.current
    var pendingClearCacheDeviceId by remember { mutableStateOf<String?>(null) }
    var confirmClearAllData by remember { mutableStateOf(false) }
    Column(modifier = modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Spacer(Modifier.height(if (embedded) 8.dp else 68.dp))
        if (embedded) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(16.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                BackIconButton(tr(R.string.ui_return_572cf4), onBackToSessions)
                Text(tr(R.string.pairing_details), color = colors.ink, fontSize = 18.sp, fontWeight = FontWeight.SemiBold)
            }
        }
        if (state.localDeviceId.isNotBlank()) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("local_device_id_card")
                    .clip(RoundedCornerShape(14.dp))
                    .background(colors.raisedSurface)
                    .border(1.dp, colors.border, RoundedCornerShape(14.dp))
                    .padding(14.dp),
            ) {
                Text(tr(R.string.device_local_id_title), color = colors.muted, fontSize = 12.sp)
                Text(
                    text = state.localDeviceId,
                    color = colors.ink,
                    fontFamily = FontFamily.Monospace,
                    fontSize = 12.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(top = 4.dp),
                )
                Text(
                    text = tr(R.string.device_local_id_desc),
                    color = colors.faint,
                    fontSize = 11.sp,
                    modifier = Modifier.padding(top = 4.dp),
                )
            }
        }
        if (state.connection != ConnectionStatus.Unpaired) {
            Text(tr(R.string.ui_current_connection_e403ba), color = colors.muted, fontSize = 12.sp)
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(16.dp))
                    .background(colors.raisedSurface)
                    .border(1.dp, colors.border, RoundedCornerShape(16.dp))
                    .padding(16.dp),
            ) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        text = currentDeviceName(state),
                        color = colors.ink,
                        fontWeight = FontWeight.SemiBold,
                        fontSize = 16.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false).testTag("current_connection_name"),
                    )
                    ConnectionBadge(state.connection, Modifier.testTag("current_connection_status"))
                }
                if (state.isRemote && state.connection == ConnectionStatus.Online) {
                    Text(
                        connectionStatusLabel(state.connection, state.isRemote, state.transportMode),
                        color = colors.muted,
                        fontSize = 12.sp,
                        modifier = Modifier.padding(top = 6.dp),
                    )
                }
                Spacer(Modifier.height(10.dp))
                val workspaceName = state.workspace.ifEmpty { tr(R.string.ui_not_obtained_c9c37a) }
                Text(tr(R.string.ui_workspace_7f2fa3, workspaceName), color = colors.muted, fontSize = 12.sp)
                Text(
                    text = when {
                        !state.isRemote -> tr(R.string.ui_transport_channel_native_loopback_http_adf04a)
                        state.transportMode == TransportMode.WebRtcLan -> "WebRTC 直连 (LAN)"
                        state.transportMode == TransportMode.WebRtcP2p -> "WebRTC 直连 (P2P)"
                        state.transportMode == TransportMode.WebRtcTurn -> "WebRTC 转发 (TURN)"
                        state.transportMode == TransportMode.WebRtcConnecting -> tr(R.string.ui_transmission_channel_encrypted_relay_n_4ed141)
                        else -> tr(R.string.ui_transmission_channel_authentication_re_8f7452)
                    },
                    color = colors.muted,
                    fontSize = 12.sp,
                    modifier = Modifier.padding(top = 4.dp),
                )
                if (state.isRemote) {
                    Text(
                        text = tr(R.string.ui_configurable_stun_across_network_conne_3f615b),
                        color = colors.faint,
                        fontSize = 11.sp,
                        modifier = Modifier.padding(top = 3.dp),
                    )
                }
                Spacer(Modifier.height(10.dp))
                val actionColors = ButtonDefaults.textButtonColors(
                    containerColor = colors.subtle,
                    contentColor = colors.inkSoft,
                    disabledContainerColor = colors.subtle.copy(alpha = 0.5f),
                    disabledContentColor = colors.faint,
                )
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    TextButton(
                        onClick = { model.checkConnection() },
                        enabled = !state.checkingConnection && state.connection != ConnectionStatus.Connecting,
                        shape = CircleShape, colors = actionColors,
                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                    ) {
                        if (state.checkingConnection) CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = colors.faint)
                        else Icon(AppIcons.Refresh, contentDescription = null, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(6.dp))
                        Text(tr(if (state.checkingConnection) R.string.connection_checking else R.string.connection_check), fontSize = 12.sp)
                    }
                    TextButton(
                        onClick = { model.openWorkspace() }, enabled = state.connection == ConnectionStatus.Online,
                        shape = CircleShape, colors = actionColors,
                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                    ) {
                        Icon(AppIcons.Folder, contentDescription = null, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(6.dp))
                        Text(tr(R.string.ui_browse_workspace_a360c9), fontSize = 12.sp)
                    }
                    state.activeDeviceId?.let { activeId ->
                        TextButton(
                            onClick = { onRename(activeId) }, shape = CircleShape, colors = actionColors,
                            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                        ) {
                            Icon(AppIcons.Edit, contentDescription = null, modifier = Modifier.size(16.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(tr(R.string.ui_rename_device_bcc7f3), fontSize = 12.sp)
                        }
                    }
                    TextButton(
                        onClick = { model.disconnect() }, enabled = !state.busy, shape = CircleShape,
                        colors = ButtonDefaults.textButtonColors(containerColor = colors.errorSurface, contentColor = colors.errorText),
                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                    ) {
                        Text(tr(R.string.ui_disconnect_a33f38), fontSize = 12.sp)
                    }
                }
                if (!embedded) {
                    TextButton(onClick = onSync, enabled = state.connection == ConnectionStatus.Online) {
                        Text(tr(R.string.connection_import_sessions), color = if (state.connection == ConnectionStatus.Online) colors.statusAccentText else colors.faint)
                    }
                }
            }
        }

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(tr(R.string.ui_paired_pc_list_9eb1ca, state.pinnedDevices.size), color = colors.muted, fontSize = 12.sp)
            IconButton(onClick = onAddDevice) {
                Icon(AppIcons.Add, contentDescription = tr(R.string.ui_pair_a_new_pc_c057e2), tint = colors.statusAccentText)
            }
        }

        if (state.pinnedDevices.isEmpty()) {
            Text(tr(R.string.ui_the_remote_pc_has_not_been_paired_yet_19a75d), color = colors.muted, fontSize = 12.sp)
        } else {
            state.pinnedDevices.forEach { device ->
                val isCurrent = state.isRemote && state.activeDeviceId == device.deviceId
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("paired_device_${device.deviceId}")
                        .clip(RoundedCornerShape(14.dp))
                        .background(colors.raisedSurface)
                        .border(1.dp, if (isCurrent) colors.statusAccent else colors.border, RoundedCornerShape(14.dp))
                        .padding(14.dp),
                ) {
                    Column(Modifier.fillMaxWidth()) {
                        Row(
                            Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = deviceDisplayName(device.deviceId, state.deviceAliases),
                                color = colors.ink,
                                fontWeight = FontWeight.Medium,
                                fontSize = 14.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f, fill = false).testTag("paired_device_name_${device.deviceId}"),
                            )
                            if (isCurrent) {
                                ConnectionBadge(state.connection, Modifier.testTag("paired_connection_status_${device.deviceId}"))
                            }
                        }
                        Text(
                            text = "${tr(R.string.device_host_id_label, device.deviceId.take(12))} · ${device.relayUrl}",
                            color = colors.muted,
                            fontFamily = FontFamily.Monospace,
                            fontSize = 11.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    FlowRow(
                        modifier = Modifier.fillMaxWidth().padding(top = 8.dp),
                        horizontalArrangement = Arrangement.spacedBy(4.dp, Alignment.End),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        IconButton(onClick = { onRename(device.deviceId) }) {
                            Icon(AppIcons.Edit, contentDescription = tr(R.string.ui_rename_device_bcc7f3), tint = colors.muted, modifier = Modifier.size(19.dp))
                        }
                        TextButton(onClick = { pendingClearCacheDeviceId = device.deviceId }) {
                            Text(tr(R.string.device_clear_cache), color = colors.muted, fontSize = 12.sp)
                        }
                        TextButton(onClick = { model.removeDevice(device.deviceId) }) {
                            Text(tr(R.string.ui_remove_6135d4), color = colors.errorText, fontSize = 12.sp)
                        }
                        if (!isCurrent) {
                            Button(
                                onClick = { model.switchDevice(device) },
                                enabled = !state.busy,
                                shape = CircleShape,
                                contentPadding = PaddingValues(horizontal = 16.dp, vertical = 7.dp),
                                colors = ButtonDefaults.buttonColors(containerColor = colors.primaryAction, contentColor = colors.onPrimaryAction),
                            ) {
                                Text(tr(R.string.ui_switch_connection_4349e1), fontSize = 13.sp, fontWeight = FontWeight.Medium)
                            }
                        }
                    }
                }
            }
        }
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(top = 8.dp)
                .clip(RoundedCornerShape(14.dp))
                .background(colors.raisedSurface)
                .border(1.dp, colors.border, RoundedCornerShape(14.dp))
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = tr(R.string.device_clear_all_body),
                color = colors.muted,
                fontSize = 12.sp,
            )
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                TextButton(
                    onClick = { confirmClearAllData = true },
                    enabled = !state.busy,
                    shape = CircleShape,
                    colors = ButtonDefaults.textButtonColors(
                        containerColor = colors.errorSurface,
                        contentColor = colors.errorText,
                    ),
                    contentPadding = PaddingValues(horizontal = 14.dp, vertical = 6.dp),
                    modifier = Modifier.testTag("clear_all_local_data_button"),
                ) {
                    Text(tr(R.string.device_clear_all_data), fontSize = 12.sp, fontWeight = FontWeight.Medium)
                }
            }
        }
        Spacer(Modifier.height(24.dp))
    }
    pendingClearCacheDeviceId?.let { targetDeviceId ->
        TokenFlySheetDialog(
            onDismissRequest = { pendingClearCacheDeviceId = null },
            title = tr(R.string.device_clear_cache_title),
            primaryLabel = tr(R.string.device_clear_confirm),
            onPrimaryClick = {
                model.clearDeviceLocalData(targetDeviceId)
                pendingClearCacheDeviceId = null
            },
            secondaryLabel = tr(R.string.ui_cancel_2cd0f3),
            onSecondaryClick = { pendingClearCacheDeviceId = null },
        ) {
            Text(tr(R.string.device_clear_cache_body), color = colors.muted, fontSize = 13.sp)
        }
    }
    if (confirmClearAllData) {
        TokenFlySheetDialog(
            onDismissRequest = { confirmClearAllData = false },
            title = tr(R.string.device_clear_all_title),
            primaryLabel = tr(R.string.device_clear_confirm),
            onPrimaryClick = {
                model.clearAllLocalData()
                confirmClearAllData = false
            },
            secondaryLabel = tr(R.string.ui_cancel_2cd0f3),
            onSecondaryClick = { confirmClearAllData = false },
        ) {
            Text(tr(R.string.device_clear_all_body), color = colors.muted, fontSize = 13.sp)
        }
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
        title = tr(R.string.ui_switch_work_pc_31169e),
        primaryLabel = tr(R.string.ui_pair_a_new_pc_020d10),
        onPrimaryClick = onAddDevice,
        secondaryLabel = tr(R.string.ui_cancel_2cd0f3),
        onSecondaryClick = onDismiss,
    ) {
        Column(Modifier.fillMaxWidth().heightIn(max = 360.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            if (state.pinnedDevices.isEmpty()) {
                Text(tr(R.string.ui_currently_only_a_debug_connection_is_u_9067ac), color = colors.muted, fontSize = 13.sp)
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
                        IconButton(onClick = { onRename(device.deviceId) }) {
                            Icon(AppIcons.Edit, contentDescription = tr(R.string.ui_rename_device_bcc7f3), tint = colors.muted, modifier = Modifier.size(19.dp))
                        }
                        Icon(
                            if (isCurrent) AppIcons.Check else AppIcons.ChevronRight,
                            contentDescription = if (isCurrent) tr(R.string.ui_current_device_c68978) else tr(R.string.ui_connect_devices_7b4be6),
                            tint = colors.statusAccentText,
                            modifier = Modifier.size(20.dp),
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
        title = tr(R.string.ui_rename_work_device_aa5503),
        primaryLabel = tr(R.string.ui_save_a3030b),
        onPrimaryClick = { onSave(text) },
        secondaryLabel = tr(R.string.ui_cancel_2cd0f3),
        onSecondaryClick = onDismiss,
    ) {
        OutlinedTextField(
            value = text,
            onValueChange = { text = it.take(48) },
            label = { Text(tr(R.string.ui_device_name_e_g_macbook_pro_company_pc_c18012)) },
            placeholder = { Text(tr(R.string.device_name_hint)) },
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
        NEW_SESSION_AGENTS.filter { it in state.availableAgents }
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
        title = tr(R.string.ui_new_session_58e21b),
        primaryLabel = tr(R.string.ui_create_session_dc14e5),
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
        secondaryLabel = tr(R.string.ui_cancel_2cd0f3),
        onSecondaryClick = onDismiss,
    ) {
        Column(
            modifier = Modifier.fillMaxWidth().heightIn(max = 460.dp).verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(tr(R.string.ui_working_directory_3db7b0), color = colors.muted, fontSize = 12.sp, fontWeight = FontWeight.Medium)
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
                            text = selectedWorkspace.trimEnd('/', '\\').substringAfterLast('/').substringAfterLast('\\').ifEmpty { tr(R.string.ui_default_workspace_9775da) },
                            color = colors.ink,
                            fontWeight = FontWeight.Medium,
                            fontSize = 14.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                        Icon(AppIcons.ChevronRight, contentDescription = tr(R.string.ui_select_working_directory_18240a), tint = colors.statusAccentText, modifier = Modifier.size(20.dp))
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
                            leading = { tint -> AgentIcon(id, Modifier.size(16.dp), tint) },
                            selected = selectedAgent == id,
                            onClick = { selectedAgent = id },
                        )
                    }
                }
            }

            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Text(tr(R.string.ui_model_and_thinking_configuration_acp_r_a98f9e), color = colors.muted, fontSize = 12.sp, fontWeight = FontWeight.Medium, modifier = Modifier.weight(1f))
                    if (!state.loadingNewSessionOptions) {
                        IconButton(
                            onClick = {
                                model.loadAgentOptions(selectedAgent, selectedWorkspace.ifBlank { null }, refresh = true)
                            },
                            modifier = Modifier.size(40.dp),
                        ) {
                            Icon(AppIcons.Refresh, contentDescription = tr(R.string.ui_refresh_the_model_and_think_about_the_3958fa), tint = colors.statusAccentText, modifier = Modifier.size(20.dp))
                        }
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
                        Text(tr(R.string.ui_reading_available_models_and_thinking_5a75c3), color = colors.muted, fontSize = 12.sp)
                    }
                } else if (state.newSessionOptionsError != null) {
                    Text(state.newSessionOptionsError, color = colors.errorText, fontSize = 11.sp)
                } else if (state.newSessionOptions.isEmpty()) {
                    Text(tr(R.string.ui_the_agent_returns_no_configurable_item_8fede0), color = colors.muted, fontSize = 11.sp)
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
                            Icon(AppIcons.ChevronRight, contentDescription = null, tint = colors.statusAccentText, modifier = Modifier.size(20.dp))
                        }
                    }
                }
            }

            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(tr(R.string.ui_permission_mode_f4ad2b), color = colors.muted, fontSize = 12.sp, fontWeight = FontWeight.Medium)
                PermissionPresetDropdown(selectedPermission = selectedPermission, onSelect = { selectedPermission = it })
            }

            OutlinedTextField(
                value = initialPrompt,
                onValueChange = { initialPrompt = it },
                label = { Text(tr(R.string.ui_first_task_optional_392d70)) },
                maxLines = 3,
                shape = RoundedCornerShape(16.dp),
                modifier = Modifier.fillMaxWidth(),
            )

            Text(
                text = if (selectedAgent == "pi") {
                    tr(R.string.ui_pi_uses_the_work_device_s_permissions_7a814c)
                } else {
                    tr(R.string.ui_the_agent_uses_the_work_device_s_permi_ac46e7)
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
            title = tr(R.string.ui_select_pc_working_directory_84c3c4),
            confirmLabel = tr(R.string.ui_set_as_working_directory_07d100),
            onSelected = { path ->
                selectedWorkspace = path
                pickingWorkspace = false
            },
            onDismiss = { pickingWorkspace = false },
        )
    }
}

@Composable
internal fun PermissionPresetDropdown(selectedPermission: String, onSelect: (String) -> Unit) {
    val colors = LocalTokenFlyColors.current
    val selected = PERMISSION_PRESETS.firstOrNull { it.id == selectedPermission } ?: PERMISSION_PRESETS.first()
    var expanded by remember { mutableStateOf(false) }

    Box(Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(16.dp))
                .background(colors.canvas)
                .border(0.8.dp, colors.border, RoundedCornerShape(16.dp))
                .clickable(role = Role.Button) { expanded = true }
                .semantics { contentDescription = tr(R.string.ui_permission_mode_eb8939, selected.title) }
                .testTag("new_session_permission_selector")
                .padding(horizontal = 14.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            PermissionModeGlyph(selected.id, if (selected.isHighRisk) colors.statusWarning else colors.ink)
            Text(selected.title, color = colors.ink, fontSize = 13.sp, fontWeight = FontWeight.Medium, modifier = Modifier.weight(1f))
            Icon(AppIcons.ChevronDown, contentDescription = null, tint = colors.statusAccentText, modifier = Modifier.size(20.dp))
        }
        TokenFlyPopupMenu(
            expanded = expanded,
            onDismissRequest = { expanded = false },
            modifier = Modifier.widthIn(min = 260.dp, max = 340.dp),
        ) {
            PERMISSION_PRESETS.forEach { preset ->
                TokenFlyPopupRow(
                    title = preset.title,
                    subtitle = preset.subtitle,
                    leading = { PermissionModeGlyph(preset.id, if (preset.isHighRisk) colors.statusWarning else colors.ink) },
                    trailing = if (preset.id == selected.id) {
                        { Icon(AppIcons.Check, contentDescription = tr(R.string.ui_current_permissions_fb871c), tint = colors.ink, modifier = Modifier.size(18.dp)) }
                    } else null,
                    onClick = { expanded = false; onSelect(preset.id) },
                )
            }
        }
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
        title = tr(R.string.ui_synchronize_local_external_sessions_f56db2),
        subtitle = tr(R.string.ui_only_external_sessions_active_in_the_r_2d1b2d, state.retentionDays),
        headerAction = {
            IconButton(onClick = onRefresh, enabled = !busySync) {
                Icon(AppIcons.Refresh, contentDescription = tr(R.string.ui_refresh_local_session_68a74d), tint = if (busySync) colors.faint else colors.statusAccentText)
            }
        },
        secondaryLabel = tr(R.string.ui_close_3fd47e),
        onSecondaryClick = onDismiss,
    ) {
        Column(Modifier.fillMaxWidth().heightIn(max = 400.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            if (!state.loadingNativeSessions && unimportedCount > 0) {
                Button(
                    onClick = onBatchImport,
                    enabled = !busySync,
                    modifier = Modifier.fillMaxWidth().heightIn(min = 44.dp),
                    shape = CircleShape,
                    colors = ButtonDefaults.buttonColors(containerColor = colors.primaryAction, contentColor = colors.onPrimaryAction),
                ) {
                    if (state.batchImportingNative) {
                        CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = colors.onPrimaryAction)
                        Spacer(Modifier.width(8.dp))
                        Text(tr(R.string.ui_one_click_synchronization_in_progress_17698b), fontSize = 14.sp, fontWeight = FontWeight.Medium)
                    } else {
                        Text(tr(R.string.ui_one_click_synchronous_import_items_e0141b, unimportedCount), fontSize = 14.sp, fontWeight = FontWeight.Medium)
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
                    Text(tr(R.string.ui_detecting_recent_sessions_in_registere_9091b4), color = colors.muted, fontSize = 13.sp)
                }
            } else if (state.nativeSessions.isEmpty()) {
                Text(tr(R.string.ui_there_are_no_external_sessions_importe_183743, state.retentionDays), color = colors.muted, fontSize = 13.sp, modifier = Modifier.padding(vertical = 12.dp))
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
                        AgentIcon(candidate.agent, Modifier.size(22.dp))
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
                                text = if (imported) tr(R.string.ui_open_c77124) else tr(R.string.ui_import_576d81),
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
        diff < minute -> tr(R.string.ui_just_now_de6785)
        diff < hour -> plural(R.plurals.minutes_ago, (diff / minute).toInt(), diff / minute)
        diff < day -> plural(R.plurals.hours_ago, (diff / hour).toInt(), diff / hour)
        else -> plural(R.plurals.days_ago, (diff / day).coerceAtMost(Int.MAX_VALUE.toLong()).toInt(), diff / day)
    }
}

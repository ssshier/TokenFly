package com.tokenfly.app

import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.window.PopupProperties
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

internal data class PermissionPreset(
    val id: String,
    val title: String,
    val subtitle: String,
    val isHighRisk: Boolean = false,
)

internal val PERMISSION_PRESETS: List<PermissionPreset> get() = listOf(
    PermissionPreset("default", tr(R.string.ui_default_permissions_4dbfbb), tr(R.string.ui_controlled_by_the_work_device_and_agen_512fd5)),
    PermissionPreset("auto_approve", tr(R.string.ui_auto_approve_548570), tr(R.string.ui_automatically_approve_routine_workspac_974c39)),
    PermissionPreset("read_only", tr(R.string.ui_read_only_3b5ec3), tr(R.string.ui_do_not_modify_files_run_commands_or_su_44eda0)),
    PermissionPreset("full_access", tr(R.string.ui_full_access_3f8f3e), tr(R.string.ui_automatically_allow_all_tool_permissio_d6bf47), isHighRisk = true),
)

internal fun permissionLabel(mode: String): String =
    PERMISSION_PRESETS.firstOrNull { it.id == mode }?.title ?: tr(R.string.ui_default_permissions_4dbfbb)

@Composable
internal fun FloatingComposer(
    session: Session,
    draft: String,
    isOnline: Boolean,
    busy: Boolean,
    onDraftChange: (String) -> Unit,
    onSend: () -> Unit,
    onCancel: () -> Unit,
    onWorkspace: () -> Unit,
    onEditConfig: (SessionConfigOption) -> Unit,
    onSelectPermission: (String) -> Unit = {},
    attachments: List<PendingAttachment> = emptyList(),
    onTakePhoto: () -> Unit = {},
    onPickPhoto: () -> Unit = {},
    onPickFile: () -> Unit = {},
    onRemoveAttachment: (String) -> Unit = {},
) {
    val colors = LocalTokenFlyColors.current
    val focusManager = LocalFocusManager.current
    val imeOpen = WindowInsets.ime.getBottom(LocalDensity.current) > 0
    var focused by remember(session.id) { mutableStateOf(false) }
    var showActions by remember(session.id) { mutableStateOf(false) }
    var showPermissions by remember(session.id) { mutableStateOf(false) }
    var sawImeOpen by remember(session.id) { mutableStateOf(false) }
    LaunchedEffect(imeOpen, draft, attachments.size, showActions, showPermissions) {
        if (imeOpen) {
            sawImeOpen = true
        } else if (sawImeOpen) {
            sawImeOpen = false
            if (draft.isEmpty() && attachments.isEmpty() && !showActions && !showPermissions) {
                focusManager.clearFocus()
            }
        }
    }
    val expanded = focused || draft.isNotEmpty() || attachments.isNotEmpty() || showActions || showPermissions
    val active = session.status in setOf("dispatching", "running", "waiting_approval", "cancelling")
    val isReadOnly = session.permissionMode == "read_only"
    val canSend = !busy && (draft.isNotBlank() || attachments.isNotEmpty()) && session.status == "idle" && isOnline && !isReadOnly
    val canStop = !busy && session.status != "cancelling" && isOnline
    val canAttach = isOnline && !busy && !isReadOnly && attachments.size < 5
    val workspaceName = session.workspace.substringAfterLast('/').ifBlank { tr(R.string.ui_work_equipment_e90b96) }
    val canEditConfig = isOnline && session.status == "idle" && !busy
    val primaryConfig = remember(session.configOptions) {
        session.configOptions.firstOrNull { it.category == "model" } ?: session.configOptions.firstOrNull()
    }
    val modeConfig = remember(session.configOptions) {
        session.configOptions.firstOrNull { it.category == "mode" || it.id == "mode" }
    }

    @Composable
    fun ActionsButton() {
        Box(contentAlignment = Alignment.Center) {
            IconButton(
                onClick = {
                    showPermissions = false
                    showActions = !showActions
                },
                enabled = isOnline,
                modifier = Modifier.size(44.dp).testTag("composer_add_button"),
            ) {
                Icon(AppIcons.Add, contentDescription = tr(R.string.ui_more_actions_9f07d2), tint = if (isOnline) colors.ink else colors.faint, modifier = Modifier.size(24.dp))
            }
            TokenFlyPopupMenu(
                expanded = showActions,
                onDismissRequest = { showActions = false },
                properties = PopupProperties(focusable = false, dismissOnClickOutside = true),
                modifier = Modifier.widthIn(min = 264.dp, max = 324.dp),
            ) {
                TokenFlyPopupRow(
                    title = tr(R.string.ui_take_pictures_6e3a10),
                    enabled = canAttach,
                    leading = { CameraGlyph(if (canAttach) colors.ink else colors.faint) },
                    onClick = { showActions = false; onTakePhoto() },
                )
                TokenFlyPopupRow(
                    title = tr(R.string.ui_upload_photos_55c5a7),
                    enabled = canAttach,
                    leading = { PhotoGlyph(if (canAttach) colors.ink else colors.faint) },
                    onClick = { showActions = false; onPickPhoto() },
                )
                TokenFlyPopupRow(
                    title = tr(R.string.ui_upload_files_bb5caa),
                    subtitle = if (attachments.size >= 5) tr(R.string.ui_limit_of_5_attachments_reached_24a97f) else null,
                    enabled = canAttach,
                    leading = { FileGlyph(if (canAttach) colors.ink else colors.faint) },
                    onClick = { showActions = false; onPickFile() },
                )
                HorizontalDivider(thickness = 0.5.dp, color = colors.border, modifier = Modifier.padding(vertical = 4.dp))
                TokenFlyPopupRow(
                    title = tr(R.string.ui_browse_workspace_a360c9),
                    subtitle = tr(R.string.ui_file_tree_and_git_diff_4f7254, workspaceName),
                    enabled = isOnline,
                    leading = { FolderGlyph(if (isOnline) colors.ink else colors.faint, Modifier.size(20.dp)) },
                    onClick = { showActions = false; onWorkspace() },
                )
                modeConfig?.let { modeOpt ->
                    TokenFlyPopupRow(
                        title = tr(R.string.ui_working_mode_e4b76e),
                        subtitle = selectedChoiceName(modeOpt),
                        enabled = canEditConfig,
                        leading = { SlidersGlyph(if (canEditConfig) colors.ink else colors.faint) },
                        onClick = { showActions = false; onEditConfig(modeOpt) },
                    )
                }
                if (session.configOptions.isNotEmpty()) {
                    HorizontalDivider(thickness = 0.5.dp, color = colors.border, modifier = Modifier.padding(vertical = 4.dp))
                    Text(
                        text = tr(R.string.ui_models_and_configurations_3d1683),
                        color = colors.muted,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 6.dp),
                    )
                    session.configOptions.forEach { option ->
                        TokenFlyPopupRow(
                            title = configCategoryLabel(option),
                            subtitle = selectedChoiceName(option),
                            enabled = canEditConfig,
                            leading = { AtConfigGlyph(if (canEditConfig) colors.inkSoft else colors.faint) },
                            onClick = { showActions = false; onEditConfig(option) },
                        )
                    }
                }
            }
        }
    }

    @Composable
    fun PermissionPickerButton() {
        val currentMode = session.permissionMode
        val iconTint = when {
            !isOnline -> colors.faint
            currentMode == "full_access" -> colors.statusWarning
            currentMode == "auto_approve" || currentMode == "read_only" -> colors.statusAccentText
            else -> colors.muted
        }
        Box {
            IconButton(
                onClick = {
                    showActions = false
                    showPermissions = !showPermissions
                },
                enabled = isOnline && !busy,
                modifier = Modifier
                    .size(40.dp)
                    .semantics { contentDescription = tr(R.string.ui_permission_selection_081d49) }
                    .testTag("permission_picker_button"),
            ) {
                PermissionModeGlyph(currentMode, iconTint)
            }
            TokenFlyPopupMenu(
                expanded = showPermissions,
                onDismissRequest = { showPermissions = false },
                properties = PopupProperties(focusable = false, dismissOnClickOutside = true),
                modifier = Modifier.widthIn(min = 276.dp, max = 332.dp),
            ) {
                PERMISSION_PRESETS.forEach { preset ->
                    val selected = currentMode == preset.id
                    TokenFlyPopupRow(
                        title = preset.title,
                        subtitle = preset.subtitle,
                        leading = {
                            PermissionModeGlyph(
                                mode = preset.id,
                                color = if (preset.isHighRisk) colors.statusWarning else colors.ink,
                            )
                        },
                        trailing = if (selected) {
                            {
                                Icon(
                                    imageVector = AppIcons.Check,
                                    contentDescription = tr(R.string.ui_current_permissions_fb871c),
                                    tint = colors.ink,
                                    modifier = Modifier.size(18.dp),
                                )
                            }
                        } else {
                            null
                        },
                        onClick = {
                            showPermissions = false
                            onSelectPermission(preset.id)
                        },
                    )
                }
            }
        }
    }

    @Composable
    fun DraftField(modifier: Modifier = Modifier) {
        BasicTextField(
            value = draft,
            onValueChange = onDraftChange,
            modifier = modifier
                .heightIn(min = 46.dp, max = 140.dp)
                .onFocusChanged { focused = it.isFocused }
                .testTag("session_composer"),
            textStyle = TextStyle(
                color = colors.ink,
                fontSize = 15.sp,
                lineHeight = 22.sp,
                textAlign = if (!expanded) TextAlign.Center else TextAlign.Start,
            ),
            cursorBrush = SolidColor(colors.accent),
            maxLines = 5,
            decorationBox = { inner ->
                Box(Modifier.fillMaxWidth().heightIn(min = 46.dp), contentAlignment = if (expanded) Alignment.TopStart else Alignment.Center) {
                    if (draft.isEmpty()) {
                        Text(
                            text = if (isReadOnly) tr(R.string.ui_read_only_access_view_only_d15666) else tr(R.string.ui_working_on_4bce8b, workspaceName),
                            color = colors.muted,
                            fontSize = 15.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    inner()
                }
            },
        )
    }

    @Composable
    fun SubmitButton() {
        val enabled = if (active) canStop else canSend
        val label = if (active) tr(R.string.ui_stop_task_6687ac) else tr(R.string.ui_send_edecf0)
        IconButton(
            onClick = if (active) onCancel else onSend,
            enabled = enabled,
            modifier = Modifier.size(46.dp).semantics { contentDescription = label },
        ) {
            Box(
                modifier = Modifier.size(36.dp).clip(CircleShape).background(if (enabled) colors.accent else colors.subtle),
                contentAlignment = Alignment.Center,
            ) {
                if (active) StopGlyph(if (enabled) colors.onAccent else colors.faint)
                else SendGlyph(if (enabled) colors.onAccent else colors.faint)
            }
        }
    }

    val shape = RoundedCornerShape(if (expanded) 24.dp else 50.dp)
    val horizontalPad by animateDpAsState(targetValue = if (expanded) 14.dp else 44.dp, label = "composerHorizontalPad")
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = horizontalPad, vertical = 10.dp)
            .animateContentSize()
            .floatingSurface(shape),
    ) {
        if (attachments.isNotEmpty()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(start = 12.dp, end = 12.dp, top = 10.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                attachments.forEach { att ->
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(14.dp))
                            .background(colors.subtle)
                            .border(0.5.dp, colors.border, RoundedCornerShape(14.dp))
                            .padding(start = 10.dp, end = 6.dp, top = 6.dp, bottom = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        if (att.mimeType.startsWith("image/")) PhotoGlyph(colors.inkSoft, Modifier.size(16.dp))
                        else FileGlyph(colors.inkSoft, Modifier.size(16.dp))
                        Spacer(Modifier.width(6.dp))
                        Text(
                            text = "${att.name} (${formatAttachmentSize(att.sizeBytes)})",
                            color = colors.ink,
                            fontSize = 12.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.widthIn(max = 170.dp),
                        )
                        Spacer(Modifier.width(4.dp))
                        Icon(
                            imageVector = AppIcons.Close,
                            contentDescription = tr(R.string.ui_remove_c46b03, att.name),
                            tint = colors.muted,
                            modifier = Modifier
                                .size(18.dp)
                                .clip(CircleShape)
                                .clickable { onRemoveAttachment(att.id) }
                                .padding(2.dp),
                        )
                    }
                }
            }
        }
        // Keep the text field at one composition location while its layout changes;
        // otherwise switching between rows disposes the focused field and the IME closes.
        Layout(
            modifier = Modifier.fillMaxWidth(),
            content = {
                ActionsButton()
                Box(contentAlignment = Alignment.Center) {
                    if (expanded) PermissionPickerButton()
                }
                DraftField(Modifier.fillMaxWidth())
                Box(contentAlignment = Alignment.Center) {
                    primaryConfig?.takeIf { expanded }?.let { option ->
                        Text(
                            text = selectedChoiceName(option),
                            color = if (canEditConfig) colors.inkSoft else colors.muted,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.Medium,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier
                                .clip(CircleShape)
                                .clickable(enabled = canEditConfig) { onEditConfig(option) }
                                .padding(horizontal = 10.dp, vertical = 6.dp),
                        )
                    }
                }
                SubmitButton()
            },
        ) { children, constraints ->
            val width = constraints.maxWidth
            val actionW = 44.dp.roundToPx()
            val permW = if (expanded) 40.dp.roundToPx() else 0
            val submitW = 46.dp.roundToPx()
            val rowH = 46.dp.roundToPx()
            val sidePadding = if (expanded) 16.dp.roundToPx() else 6.dp.roundToPx()
            val topPadding = if (expanded) 12.dp.roundToPx() else 3.dp.roundToPx()
            val bottomPadding = 3.dp.roundToPx()

            val actions = children[0].measure(Constraints.fixed(actionW, rowH))
            val perm = children[1].measure(Constraints.fixed(permW, if (expanded) rowH else 0))
            val fieldWidth = (width - 2 * sidePadding - if (expanded) 0 else (actionW + submitW)).coerceAtLeast(0)
            val field = children[2].measure(Constraints(minWidth = fieldWidth, maxWidth = fieldWidth, maxHeight = constraints.maxHeight))
            val labelWidth = if (expanded) (width - actionW - permW - submitW - 12.dp.roundToPx()).coerceAtLeast(0) else 0
            val label = children[3].measure(Constraints.fixed(labelWidth, if (expanded) rowH else 0))
            val submit = children[4].measure(Constraints.fixed(submitW, rowH))
            val contentHeight = if (expanded) topPadding + field.height + rowH + bottomPadding
                else topPadding + maxOf(field.height, rowH) + bottomPadding

            layout(width, contentHeight.coerceIn(constraints.minHeight, constraints.maxHeight)) {
                if (expanded) {
                    field.placeRelative(sidePadding, topPadding)
                    val rowTop = topPadding + field.height
                    actions.placeRelative(4.dp.roundToPx(), rowTop)
                    perm.placeRelative(4.dp.roundToPx() + actionW, rowTop)
                    label.placeRelative(6.dp.roundToPx() + actionW + permW, rowTop)
                    submit.placeRelative(width - 4.dp.roundToPx() - submitW, rowTop)
                } else {
                    actions.placeRelative(sidePadding, topPadding)
                    perm.placeRelative(0, 0)
                    field.placeRelative(sidePadding + actionW, topPadding)
                    label.placeRelative(0, 0)
                    submit.placeRelative(width - sidePadding - submitW, topPadding)
                }
            }
        }
    }
}

private fun formatAttachmentSize(bytes: Int): String = when {
    bytes >= 1024 * 1024 -> String.format("%.1f MB", bytes / (1024f * 1024f))
    bytes >= 1024 -> "${(bytes / 1024).coerceAtLeast(1)} KB"
    else -> "${bytes} B"
}

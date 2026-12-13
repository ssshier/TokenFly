package com.tokenfly.app

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Composable
internal fun WorkspaceScreen(state: AppState, workspace: WorkspaceState, model: TokenFlyViewModel) {
    val colors = LocalTokenFlyColors.current
    var pickingRoot by remember { mutableStateOf(false) }
    val roots = remember(state.workspaces, state.workspace) {
        state.workspaces.ifEmpty { listOfNotNull(state.workspace.takeIf { it.isNotBlank() }) }
    }
    val activeRoot = workspace.workspacePath.ifBlank { roots.firstOrNull().orEmpty() }
    BackHandler { model.workspaceBack() }

    Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding()) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            BackIconButton(tr(R.string.ui_return_572cf4), { model.workspaceBack() })
            val headerPath = workspace.filePath ?: workspace.directory.ifBlank { activeRoot }
            ContextHeaderTitle(
                title = contextPathName(headerPath).ifBlank { tr(R.string.ui_workspace_379798) },
                workspace = activeRoot,
                deviceName = currentDeviceName(state),
                connection = state.connection,
                modifier = Modifier.weight(1f),
            )
            IconButton(onClick = { pickingRoot = true }, modifier = Modifier.size(48.dp).floatingSurface(CircleShape).semantics { contentDescription = tr(R.string.ui_switch_directory_468e1c) }) {
                WorkspaceGlyph(colors.statusAccentText)
            }
        }

        Row(Modifier.padding(horizontal = 16.dp, vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            FilterChip(selected = workspace.tab == "files", onClick = { model.listDirectory(workspace.directory, activeRoot) }, label = { Text(tr(R.string.ui_file_39932f)) }, shape = CircleShape)
            FilterChip(selected = workspace.tab == "diff", onClick = { model.showDiff(activeRoot) }, label = { Text(tr(R.string.ui_change_diff_93a3ec)) }, shape = CircleShape)
        }

        when {
            workspace.loading -> {
                Box(Modifier.fillMaxWidth().weight(1f), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 2.dp, color = colors.ink)
                }
            }
            workspace.error != null -> {
                ErrorBanner(workspace.error, modifier = Modifier.padding(horizontal = 16.dp))
                workspace.filePath?.let { path ->
                    MediaTile(MediaContext(model, state.activeDeviceId, state.connection, activeRoot), path)
                }
            }
            workspace.tab == "diff" -> {
                val diff = workspace.diff
                if (diff == null || (diff.staged.isEmpty() && diff.unstaged.isEmpty())) {
                    Box(Modifier.fillMaxWidth().weight(1f), contentAlignment = Alignment.Center) {
                        Text(tr(R.string.ui_no_changes_to_tracked_files_8636ca), color = colors.muted)
                    }
                } else {
                    val content = remember(diff) {
                        buildString {
                            if (diff.staged.isNotEmpty()) append(tr(R.string.ui_staged_a3426b)).append(diff.staged)
                            if (diff.unstaged.isNotEmpty()) append(tr(R.string.ui_unstaged_a4efce)).append(diff.unstaged)
                        }
                    }
                    DiffSummaryBar(content)
                    BoundedTextLines(content, isDiff = true, modifier = Modifier.weight(1f))
                }
            }
            workspace.filePath != null -> {
                val media = MediaContext(model, state.activeDeviceId, state.connection, activeRoot)
                val clipboard = LocalClipboardManager.current
                Row(Modifier.padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                    TextButton(onClick = { clipboard.setText(AnnotatedString(workspace.filePath)) }) {
                        Text(tr(R.string.media_copy))
                    }
                    state.sessions.firstOrNull { it.id == state.selectedId && it.workspace == activeRoot }?.let { session ->
                        TextButton(onClick = { model.quoteWorkspaceFile(session.id, workspace.filePath) }) {
                            Text(tr(R.string.media_quote))
                        }
                    }
                }
                val images = remember(workspace.entries) {
                    workspace.entries.filter { it.kind == "file" && isImagePath(it.path) }.map { it.path }
                }
                MediaTile(media, workspace.filePath, inspector = true, gallery = images)
                if (workspace.fileContent?.isNotEmpty() == true) {
                    BoundedTextLines(workspace.fileContent, isDiff = false, modifier = Modifier.weight(1f))
                }
            }
            workspace.entries.isEmpty() -> {
                Box(Modifier.fillMaxWidth().weight(1f), contentAlignment = Alignment.Center) {
                    Text(tr(R.string.ui_this_directory_is_empty_dee9d4), color = colors.muted)
                }
            }
            else -> {
                LazyColumn(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                    items(workspace.entries, key = { it.path }) { entry ->
                        val enabled = entry.kind == "file" || entry.kind == "directory"
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable(enabled = enabled) {
                                    if (entry.kind == "directory") model.listDirectory(entry.path) else model.openFile(entry.path)
                                }
                                .padding(horizontal = 20.dp, vertical = 14.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Icon(
                                imageVector = when (entry.kind) {
                                    "directory" -> AppIcons.Folder
                                    "symlink" -> AppIcons.FileLink
                                    else -> if (isImagePath(entry.name)) AppIcons.Image else AppIcons.FileText
                                },
                                contentDescription = null,
                                tint = if (enabled) colors.muted else colors.faint,
                                modifier = Modifier.size(20.dp),
                            )
                            Spacer(Modifier.width(14.dp))
                            Text(
                                text = entry.name,
                                modifier = Modifier.weight(1f),
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                color = if (enabled) colors.inkSoft else colors.faint,
                            )
                            if (entry.kind == "symlink") {
                                Text(tr(R.string.ui_symbolic_links_restricted_3b43b9), fontSize = 11.sp, color = colors.muted)
                            }
                        }
                        HorizontalDivider(color = colors.border, modifier = Modifier.padding(start = 20.dp))
                    }
                }
            }
        }
    }

    if (pickingRoot) {
        PcDirectoryPickerDialog(
            model = model,
            initialPath = activeRoot.ifBlank { null },
            title = tr(R.string.ui_switch_select_pc_directory_b00a99),
            confirmLabel = tr(R.string.ui_browse_this_directory_9b3ca4),
            onSelected = { path ->
                pickingRoot = false
                model.switchWorkspaceRoot(path)
            },
            onDismiss = { pickingRoot = false },
        )
    }
}

@Composable
private fun DiffSummaryBar(diffText: String) {
    val colors = LocalTokenFlyColors.current
    val (added, removed, files) = remember(diffText) {
        var add = 0
        var del = 0
        var fileCount = 0
        for (line in diffText.lineSequence()) {
            when {
                line.startsWith("diff --git ") -> fileCount++
                line.startsWith("+") && !line.startsWith("+++") -> add++
                line.startsWith("-") && !line.startsWith("---") -> del++
            }
        }
        Triple(add, del, fileCount)
    }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 4.dp)
            .clip(RoundedCornerShape(10.dp))
            .background(colors.raisedSurface)
            .border(1.dp, colors.border, RoundedCornerShape(10.dp))
            .padding(horizontal = 12.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(tr(R.string.ui_files_a75bce, files), color = colors.inkSoft, fontSize = 12.sp, fontWeight = FontWeight.Medium)
        Text("+$added", color = colors.diffAddedText, fontSize = 12.sp, fontFamily = FontFamily.Monospace)
        Text("-$removed", color = colors.diffRemovedText, fontSize = 12.sp, fontFamily = FontFamily.Monospace)
    }
}

@Composable
private fun BoundedTextLines(text: String, isDiff: Boolean, modifier: Modifier = Modifier) {
    val colors = LocalTokenFlyColors.current
    val lines = remember(text) { sanitizeRenderText(text).lineSequence().take(5001).toList() }
    LazyColumn(modifier = modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp)) {
        if (lines.size > 5000) {
            item {
                Text(tr(R.string.ui_show_only_first_5000_rows_e99b67), color = colors.muted, fontSize = 12.sp, modifier = Modifier.padding(bottom = 10.dp))
            }
        }
        itemsIndexed(lines.take(5000)) { index, line ->
            val (bg, fg) = when {
                isDiff && line.startsWith("+") && !line.startsWith("+++") -> colors.diffAddedBg to colors.diffAddedText
                isDiff && line.startsWith("-") && !line.startsWith("---") -> colors.diffRemovedBg to colors.diffRemovedText
                isDiff && line.startsWith("@@") -> colors.activitySurface to colors.statusAccentText
                else -> Color.Transparent to colors.inkSoft
            }
            val marker = when (bg) {
                colors.diffAddedBg -> colors.statusRunning
                colors.diffRemovedBg -> colors.diffRemoved
                else -> null
            }
            Row(
                modifier = Modifier.fillMaxWidth().background(bg).drawBehind {
                    if (marker != null) drawRect(marker, size = Size(2.dp.toPx(), size.height))
                }.padding(horizontal = 4.dp, vertical = 1.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = "${index + 1}",
                    color = colors.faint,
                    fontFamily = FontFamily.Monospace,
                    fontSize = 11.sp,
                    lineHeight = 19.sp,
                )
                SelectionContainer {
                    Text(
                        text = if (line.length > 8192) line.take(8192) + tr(R.string.ui_this_line_has_been_truncated_e4f095) else line.ifEmpty { " " },
                        color = fg,
                        fontFamily = FontFamily.Monospace,
                        fontSize = 12.sp,
                        lineHeight = 19.sp,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }
        }
    }
}

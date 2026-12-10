package com.tokenfly.app

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Check
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/**
 * Interactive host-PC directory browser allowing the mobile user to browse folders
 * on the connected PC or enter any path manually and register it as a workspace.
 */
@Composable
internal fun PcDirectoryPickerDialog(
    model: TokenFlyViewModel,
    initialPath: String? = null,
    title: String = tr(R.string.ui_select_pc_working_directory_84c3c4),
    confirmLabel: String = tr(R.string.ui_select_this_directory_98cad4),
    onSelected: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = LocalTokenFlyColors.current
    val scope = rememberCoroutineScope()
    var pathInput by remember { mutableStateOf(initialPath.orEmpty()) }
    var listing by remember { mutableStateOf<HostDirectoryListing?>(null) }
    var includeHidden by remember { mutableStateOf(false) }
    var loading by remember { mutableStateOf(true) }
    var submitting by remember { mutableStateOf(false) }
    var errorMessage by remember { mutableStateOf<String?>(null) }

    fun loadDirectory(targetPath: String?, hidden: Boolean = includeHidden) {
        scope.launch {
            loading = true
            errorMessage = null
            try {
                val result = model.browsePcDirectories(targetPath?.takeIf { it.isNotBlank() }, hidden)
                listing = result
                pathInput = result.currentPath
            } catch (error: Exception) {
                if (error is CancellationException) throw error
                errorMessage = error.message ?: tr(R.string.ui_unable_to_read_pc_directory_e7215a)
            } finally {
                loading = false
            }
        }
    }

    LaunchedEffect(initialPath) {
        loadDirectory(initialPath?.takeIf { it.isNotBlank() })
    }

    val candidateToConfirm = pathInput.trim().ifEmpty { listing?.currentPath.orEmpty() }

    TokenFlySheetDialog(
        onDismissRequest = onDismiss,
        title = title,
        subtitle = tr(R.string.ui_you_can_freely_browse_the_folders_on_y_240638),
        primaryLabel = if (submitting) tr(R.string.ui_processing_d3d211) else confirmLabel,
        primaryEnabled = !loading && !submitting && candidateToConfirm.isNotBlank(),
        onPrimaryClick = {
            scope.launch {
                submitting = true
                errorMessage = null
                try {
                    val registered = model.registerPcWorkspace(candidateToConfirm)
                    onSelected(registered)
                } catch (error: Exception) {
                    if (error is CancellationException) throw error
                    errorMessage = error.message ?: tr(R.string.ui_the_directory_cannot_be_set_as_a_works_e07550)
                } finally {
                    submitting = false
                }
            }
        },
        secondaryLabel = tr(R.string.ui_close_3fd47e),
        onSecondaryClick = onDismiss,
    ) {
        Column(
            modifier = Modifier.fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                OutlinedTextField(
                    value = pathInput,
                    onValueChange = { pathInput = it },
                    singleLine = true,
                    placeholder = { Text(tr(R.string.ui_for_example_projects_or_users_e83417), fontSize = 12.sp) },
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Go),
                    keyboardActions = KeyboardActions(onGo = { loadDirectory(pathInput.trim()) }),
                    shape = RoundedCornerShape(14.dp),
                    modifier = Modifier.weight(1f),
                )
                TokenFlySecondaryButton(
                    text = tr(R.string.ui_go_to_fa9607),
                    enabled = !loading && !submitting && pathInput.isNotBlank(),
                    onClick = { loadDirectory(pathInput.trim()) },
                )
            }

            listing?.roots?.takeIf { it.isNotEmpty() }?.let { roots ->
                Row(
                    modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    roots.forEach { root ->
                        val active = listing?.currentPath == root.path
                        Text(
                            text = root.label,
                            color = if (active) colors.onPrimaryAction else colors.inkSoft,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium,
                            maxLines = 1,
                            modifier = Modifier
                                .clip(CircleShape)
                                .background(if (active) colors.primaryAction else colors.canvas)
                                .border(0.8.dp, if (active) colors.primaryAction else colors.border, CircleShape)
                                .clickable(enabled = !loading && !submitting) { loadDirectory(root.path) }
                                .padding(horizontal = 12.dp, vertical = 6.dp),
                        )
                    }
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    val parent = listing?.parentPath
                    Box(
                        modifier = Modifier
                            .size(36.dp)
                            .clip(CircleShape)
                            .background(colors.canvas)
                            .border(0.8.dp, colors.border, CircleShape)
                            .semantics { contentDescription = tr(R.string.ui_return_to_the_previous_directory_a01441) }
                            .clickable(enabled = parent != null && !loading && !submitting) {
                                if (parent != null) loadDirectory(parent)
                            },
                        contentAlignment = Alignment.Center,
                    ) { BackGlyph(if (parent != null && !loading && !submitting) colors.ink else colors.faint) }
                    Text(
                        text = if (includeHidden) tr(R.string.ui_hidden_directory_on_623d68) else tr(R.string.ui_hidden_directory_off_64afe4),
                        color = if (includeHidden) colors.ink else colors.muted,
                        fontSize = 12.sp,
                        modifier = Modifier
                            .clip(CircleShape)
                            .background(if (includeHidden) colors.subtle else colors.canvas)
                            .border(0.8.dp, colors.border, CircleShape)
                            .clickable(enabled = !loading && !submitting) {
                                val nextHidden = !includeHidden
                                includeHidden = nextHidden
                                loadDirectory(listing?.currentPath ?: pathInput, nextHidden)
                            }
                            .padding(horizontal = 10.dp, vertical = 5.dp),
                    )
                }
                if (listing?.truncated == true) {
                    Text(tr(R.string.ui_show_only_first_400_737e84), color = colors.muted, fontSize = 11.sp)
                }
            }

            errorMessage?.let { err ->
                Text(err, color = colors.errorText, fontSize = 12.sp)
            }

            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(220.dp)
                    .clip(RoundedCornerShape(16.dp))
                    .background(colors.canvas)
                    .border(0.8.dp, colors.border, RoundedCornerShape(16.dp)),
            ) {
                when {
                    loading -> {
                        Row(
                            modifier = Modifier.align(Alignment.Center),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = colors.ink)
                            Text(tr(R.string.ui_reading_computer_directory_a25aba), color = colors.muted, fontSize = 13.sp)
                        }
                    }
                    listing?.directories.isNullOrEmpty() -> {
                        Column(
                            modifier = Modifier.align(Alignment.Center).padding(16.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            Text(tr(R.string.ui_there_are_no_subfolders_in_this_direct_7bda98), color = colors.muted, fontSize = 13.sp)
                            Text(tr(R.string.ui_you_can_directly_click_below_to_use_th_a102ec, confirmLabel), color = colors.faint, fontSize = 11.sp)
                        }
                    }
                    else -> {
                        val dirs = listing?.directories.orEmpty()
                        LazyColumn(modifier = Modifier.fillMaxWidth()) {
                            items(dirs, key = { it.path }) { item ->
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable(enabled = !submitting) { loadDirectory(item.path) }
                                        .padding(horizontal = 12.dp, vertical = 11.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    WorkspaceGlyph(colors.inkSoft, modifier = Modifier.size(17.dp))
                                    Text(
                                        text = item.name,
                                        color = colors.ink,
                                        fontSize = 14.sp,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f),
                                    )
                                    if (item.registered) {
                                        Icon(Icons.Default.Check, contentDescription = tr(R.string.ui_added_889839), tint = colors.statusAccentText, modifier = Modifier.size(15.dp))
                                    }
                                    Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null, tint = colors.faint, modifier = Modifier.size(18.dp))
                                }
                                HorizontalDivider(color = colors.border, modifier = Modifier.padding(start = 38.dp))
                            }
                        }
                    }
                }
            }
        }
    }
}

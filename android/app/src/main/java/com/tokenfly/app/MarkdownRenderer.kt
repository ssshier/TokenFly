package com.tokenfly.app

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.DisableSelection
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.mikepenz.markdown.compose.components.markdownComponents
import com.mikepenz.markdown.m3.Markdown
import com.mikepenz.markdown.m3.markdownColor
import com.mikepenz.markdown.m3.markdownTypography

internal sealed interface MarkdownBlock {
    data class Paragraph(val text: String) : MarkdownBlock
    data class Heading(val level: Int, val text: String) : MarkdownBlock
    data class Bullet(val text: String) : MarkdownBlock
    data class CodeBlock(val language: String, val code: String, val lineCount: Int) : MarkdownBlock
}

private const val MAX_INLINE_CODE_LINES = 24
private const val MAX_INLINE_CODE_CHARS = 2400
private const val MAX_PARSE_CHARS = 128 * 1024
private val ANSI_CSI_REGEX = Regex("\\u001B\\[[0-?]*[ -/]*[@-~]")
private val CONTROL_CHAR_REGEX = Regex("[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\u007F]")

/** Strips ANSI/control escape sequences so terminal or agent output cannot inject UI control bytes. */
internal fun sanitizeRenderText(raw: String): String {
    val noAnsi = ANSI_CSI_REGEX.replace(raw, "")
    return CONTROL_CHAR_REGEX.replace(noAnsi, "")
}

/**
 * Bounded helper parser retained for deterministic unit/instrumentation checks
 * on sanitization and large fenced code blocks.
 */
internal fun parseSafeMarkdown(rawInput: String): List<MarkdownBlock> {
    val sanitized = sanitizeRenderText(rawInput)
    val input = if (sanitized.length > MAX_PARSE_CHARS) {
        sanitized.take(MAX_PARSE_CHARS) + tr(R.string.ui_content_truncated_3944d9)
    } else {
        sanitized
    }
    val lines = input.split('\n')
    val blocks = mutableListOf<MarkdownBlock>()
    val paragraph = StringBuilder()
    var inFence = false
    var fenceLang = ""
    val codeLines = mutableListOf<String>()

    fun flushParagraph() {
        val text = paragraph.toString().trimEnd()
        if (text.isNotEmpty()) blocks.add(MarkdownBlock.Paragraph(text))
        paragraph.clear()
    }

    for (line in lines) {
        val trimmed = line.trimStart()
        if (trimmed.startsWith("```")) {
            if (!inFence) {
                flushParagraph()
                inFence = true
                fenceLang = trimmed.removePrefix("```").trim().take(32)
                codeLines.clear()
            } else {
                inFence = false
                val code = codeLines.joinToString("\n")
                blocks.add(MarkdownBlock.CodeBlock(fenceLang, code, codeLines.size))
                codeLines.clear()
                fenceLang = ""
            }
            continue
        }
        if (inFence) {
            codeLines.add(line)
            continue
        }

        if (trimmed.isEmpty()) {
            flushParagraph()
        } else if (trimmed.startsWith("# ") || trimmed.startsWith("## ") || trimmed.startsWith("### ")) {
            flushParagraph()
            val level = trimmed.takeWhile { it == '#' }.length
            blocks.add(MarkdownBlock.Heading(level, trimmed.drop(level).trimStart()))
        } else if (trimmed.startsWith("- ") || trimmed.startsWith("* ")) {
            flushParagraph()
            blocks.add(MarkdownBlock.Bullet(trimmed.drop(2)))
        } else {
            if (paragraph.isNotEmpty()) paragraph.append('\n')
            paragraph.append(line)
        }
    }

    if (inFence && codeLines.isNotEmpty()) {
        val code = codeLines.joinToString("\n")
        blocks.add(MarkdownBlock.CodeBlock(fenceLang, code, codeLines.size))
    } else {
        flushParagraph()
    }
    return blocks
}

private fun extractCodeFence(content: String, startOffset: Int, endOffset: Int): Pair<String, String> {
    val safeStart = startOffset.coerceIn(0, content.length)
    val safeEnd = endOffset.coerceIn(safeStart, content.length)
    val raw = content.substring(safeStart, safeEnd)
    val lines = raw.split('\n')
    if (lines.isEmpty()) return "" to ""
    val opening = lines.first().trimStart()
    val fenceChar = opening.firstOrNull()?.takeIf { it == '`' || it == '~' }
    if (fenceChar == null) return "" to raw
    val fenceLen = opening.takeWhile { it == fenceChar }.length
    val language = opening.drop(fenceLen).trim().substringBefore(' ').take(32)
    val bodyLines = lines.drop(1).let { rest ->
        val last = rest.lastOrNull()?.trim()
        if (last != null && last.length >= fenceLen && last.all { it == fenceChar }) {
            rest.dropLast(1)
        } else {
            rest
        }
    }
    return language to bodyLines.joinToString("\n")
}

private fun extractIndentedCodeBlock(content: String, startOffset: Int, endOffset: Int): String {
    val safeStart = startOffset.coerceIn(0, content.length)
    val safeEnd = endOffset.coerceIn(safeStart, content.length)
    return content.substring(safeStart, safeEnd)
        .lines()
        .joinToString("\n") { line ->
            when {
                line.startsWith("    ") -> line.drop(4)
                line.startsWith("\t") -> line.drop(1)
                else -> line
            }
        }
        .trimEnd('\n')
}

@Composable
internal fun SafeMarkdownText(
    rawText: String,
    modifier: Modifier = Modifier,
    onOpenCodePreview: ((language: String, code: String) -> Unit)? = null,
) {
    val colors = LocalTokenFlyColors.current
    val truncatedNotice = tr(R.string.ui_content_truncated_3944d9)
    val safeContent = remember(rawText, truncatedNotice) {
        val sanitized = sanitizeRenderText(rawText)
        if (sanitized.length > MAX_PARSE_CHARS) {
            sanitized.take(MAX_PARSE_CHARS) + truncatedNotice
        } else {
            sanitized
        }
    }

    val mdColors = markdownColor(
        text = colors.inkSoft,
        codeBackground = colors.codeSurface,
        inlineCodeBackground = colors.subtle,
        dividerColor = colors.border,
    )
    val mdTypography = markdownTypography(
        h1 = TextStyle(color = colors.ink, fontSize = 20.sp, lineHeight = 28.sp, fontWeight = FontWeight.Bold),
        h2 = TextStyle(color = colors.ink, fontSize = 18.sp, lineHeight = 26.sp, fontWeight = FontWeight.SemiBold),
        h3 = TextStyle(color = colors.ink, fontSize = 16.sp, lineHeight = 24.sp, fontWeight = FontWeight.SemiBold),
        h4 = TextStyle(color = colors.ink, fontSize = 15.sp, lineHeight = 22.sp, fontWeight = FontWeight.SemiBold),
        h5 = TextStyle(color = colors.ink, fontSize = 14.sp, lineHeight = 21.sp, fontWeight = FontWeight.SemiBold),
        h6 = TextStyle(color = colors.muted, fontSize = 13.sp, lineHeight = 20.sp, fontWeight = FontWeight.SemiBold),
        text = TextStyle(color = colors.inkSoft, fontSize = 15.sp, lineHeight = 24.sp),
        paragraph = TextStyle(color = colors.inkSoft, fontSize = 15.sp, lineHeight = 24.sp),
        quote = TextStyle(color = colors.muted, fontSize = 14.sp, lineHeight = 22.sp, fontStyle = FontStyle.Italic),
        code = TextStyle(color = colors.inkSoft, fontSize = 12.sp, lineHeight = 19.sp, fontFamily = FontFamily.Monospace),
        inlineCode = TextStyle(color = colors.ink, fontSize = 13.sp, fontFamily = FontFamily.Monospace),
        ordered = TextStyle(color = colors.inkSoft, fontSize = 15.sp, lineHeight = 24.sp),
        bullet = TextStyle(color = colors.inkSoft, fontSize = 15.sp, lineHeight = 24.sp),
        list = TextStyle(color = colors.inkSoft, fontSize = 15.sp, lineHeight = 24.sp),
        textLink = TextLinkStyles(style = SpanStyle(color = colors.statusAccentText, fontSize = 15.sp, textDecoration = TextDecoration.Underline)),
    )
    val mdComponents = remember(onOpenCodePreview) {
        markdownComponents(
            codeFence = { model ->
                val (language, code) = remember(model.content, model.node.startOffset, model.node.endOffset) {
                    extractCodeFence(model.content, model.node.startOffset, model.node.endOffset)
                }
                val lineCount = remember(code) { if (code.isEmpty()) 0 else code.lineSequence().count() }
                CodeBlockCard(
                    language = language,
                    code = code,
                    lineCount = lineCount,
                    onOpenFull = onOpenCodePreview,
                )
            },
            codeBlock = { model ->
                val code = remember(model.content, model.node.startOffset, model.node.endOffset) {
                    extractIndentedCodeBlock(model.content, model.node.startOffset, model.node.endOffset)
                }
                val lineCount = remember(code) { if (code.isEmpty()) 0 else code.lineSequence().count() }
                CodeBlockCard(
                    language = "",
                    code = code,
                    lineCount = lineCount,
                    onOpenFull = onOpenCodePreview,
                )
            },
        )
    }

    SelectionContainer {
        Markdown(
            content = safeContent,
            colors = mdColors,
            typography = mdTypography,
            components = mdComponents,
            modifier = modifier,
        )
    }
}

@Composable
private fun CodeBlockCard(
    language: String,
    code: String,
    lineCount: Int,
    onOpenFull: ((String, String) -> Unit)?,
) {
    val colors = LocalTokenFlyColors.current
    val clipboard = LocalClipboardManager.current
    val truncated = lineCount > MAX_INLINE_CODE_LINES || code.length > MAX_INLINE_CODE_CHARS
    val previewText = remember(code, truncated) {
        if (!truncated) code
        else code.lineSequence().take(MAX_INLINE_CODE_LINES).joinToString("\n").take(MAX_INLINE_CODE_CHARS)
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(colors.codeSurface)
            .border(1.dp, colors.border, RoundedCornerShape(12.dp)),
    ) {
        DisableSelection {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(colors.activitySurface)
                    .padding(horizontal = 12.dp, vertical = 6.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = (language.ifEmpty { "code" }) + tr(R.string.ui_ok_befa22, lineCount),
                    color = colors.muted,
                    fontSize = 11.sp,
                    fontFamily = FontFamily.Monospace,
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        text = tr(R.string.ui_copy_63d90d),
                        color = colors.statusAccentText,
                        fontSize = 11.sp,
                        modifier = Modifier.clickable { clipboard.setText(AnnotatedString(code)) },
                    )
                    if (truncated && onOpenFull != null) {
                        Text(
                            text = tr(R.string.ui_view_all_fa2ff3),
                            color = colors.ink,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Medium,
                            modifier = Modifier.clickable { onOpenFull(language, code) },
                        )
                    }
                }
            }
        }
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
                .padding(12.dp),
        ) {
            SelectionContainer {
                Text(
                    text = previewText.ifEmpty { " " },
                    color = colors.inkSoft,
                    fontFamily = FontFamily.Monospace,
                    fontSize = 12.sp,
                    lineHeight = 18.sp,
                )
            }
        }
        if (truncated && onOpenFull != null) {
            DisableSelection {
                Text(
                    text = tr(R.string.ui_the_code_block_is_long_click_view_all_ddbac2),
                    color = colors.muted,
                    fontSize = 11.sp,
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { onOpenFull(language, code) }
                        .padding(horizontal = 12.dp, vertical = 8.dp),
                )
            }
        }
    }
}

@Composable
internal fun CodePreviewDialog(
    language: String,
    code: String,
    onDismiss: () -> Unit,
) {
    val colors = LocalTokenFlyColors.current
    val clipboard = LocalClipboardManager.current
    val lines = remember(code) { code.lineSequence().take(5000).toList() }
    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        Surface(color = colors.canvas, modifier = Modifier.fillMaxSize()) {
            Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding()) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    IconButton(onClick = onDismiss) {
                        Icon(AppIcons.Close, contentDescription = tr(R.string.ui_close_3fd47e), tint = colors.ink)
                    }
                    Text(
                        text = (language.ifEmpty { tr(R.string.ui_code_preview_f30a3e) }) + tr(R.string.ui_ok_befa22, lines.size),
                        color = colors.ink,
                        fontWeight = FontWeight.SemiBold,
                        fontSize = 15.sp,
                        modifier = Modifier.weight(1f),
                    )
                    IconButton(onClick = { clipboard.setText(AnnotatedString(code)) }, modifier = Modifier.semantics { contentDescription = tr(R.string.ui_copy_all_code_140b11) }) {
                        CopyGlyph(colors.statusAccentText)
                    }
                }
                Box(Modifier.fillMaxWidth().height(1.dp).background(colors.border))
                LazyColumn(
                    modifier = Modifier.weight(1f).fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
                ) {
                    itemsIndexed(lines) { index, line ->
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(vertical = 1.dp),
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Text(
                                text = "${index + 1}",
                                color = colors.faint,
                                fontFamily = FontFamily.Monospace,
                                fontSize = 11.sp,
                                lineHeight = 18.sp,
                            )
                            SelectionContainer {
                                Text(
                                    text = if (line.length > 4096) line.take(4096) + " …" else line.ifEmpty { " " },
                                    color = colors.inkSoft,
                                    fontFamily = FontFamily.Monospace,
                                    fontSize = 12.sp,
                                    lineHeight = 18.sp,
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

package com.tokenfly.app

import android.app.Application
import android.app.LocaleManager
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Color
import android.os.Build
import android.os.LocaleList
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertHasNoClickAction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsNotDisplayed
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performImeAction
import androidx.compose.ui.test.performScrollToKey
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeDown
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.appcompat.app.AppCompatDelegate
import androidx.core.os.LocaleListCompat
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.google.zxing.BarcodeFormat
import com.google.zxing.qrcode.QRCodeWriter
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.AfterClass
import org.junit.BeforeClass
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.util.UUID
import kotlin.math.abs

@RunWith(AndroidJUnit4::class)
class UiRenderingTest {
    companion object {
        private var previousLocales = LocaleListCompat.getEmptyLocaleList()
        private var previousPlatformLocales: LocaleList? = null

        @BeforeClass @JvmStatic fun useChineseForUiAssertions() {
            InstrumentationRegistry.getInstrumentation().runOnMainSync {
                if (Build.VERSION.SDK_INT >= 33) {
                    val localeManager = InstrumentationRegistry.getInstrumentation().targetContext.getSystemService(LocaleManager::class.java)
                    previousPlatformLocales = localeManager.applicationLocales
                    localeManager.applicationLocales = LocaleList.forLanguageTags("zh-CN")
                } else {
                    previousLocales = AppCompatDelegate.getApplicationLocales()
                    AppCompatDelegate.setApplicationLocales(LocaleListCompat.forLanguageTags("zh-CN"))
                }
            }
        }

        @AfterClass @JvmStatic fun restoreAppLocales() {
            InstrumentationRegistry.getInstrumentation().runOnMainSync {
                if (Build.VERSION.SDK_INT >= 33) {
                    InstrumentationRegistry.getInstrumentation().targetContext.getSystemService(LocaleManager::class.java).applicationLocales = previousPlatformLocales ?: LocaleList.getEmptyLocaleList()
                } else {
                    AppCompatDelegate.setApplicationLocales(previousLocales)
                }
            }
        }
    }

    @get:Rule val composeRule = createComposeRule()

    @Test fun workspaceEntriesRemainAccessibleAndSymlinksAreDisabled() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Application
        val model = TokenFlyViewModel(context)
        val workspace = WorkspaceState(
            open = true,
            workspacePath = "/tmp/demo",
            entries = listOf(
                WorkspaceEntry("src", "/tmp/demo/src", "directory"),
                WorkspaceEntry("README.md", "/tmp/demo/README.md", "file"),
                WorkspaceEntry("shortcut", "/tmp/demo/shortcut", "symlink"),
            ),
        )
        composeRule.setContent {
            TokenFlyTheme(ThemeMode.Light) { WorkspaceScreen(AppState(workspace = "/tmp/demo"), workspace, model) }
        }
        composeRule.onNodeWithText("src").assertIsDisplayed().assertIsEnabled()
        composeRule.onNodeWithText("README.md").assertIsDisplayed().assertIsEnabled()
        composeRule.onNodeWithText("shortcut").assertIsDisplayed().assertIsNotEnabled()
        composeRule.onNodeWithText("符号链接（受限）").assertIsDisplayed()
    }

    @Test fun floatingComposerKeepsFocusAndItsActionsWorkWhenExpanded() {
        val session = Session(
            id = "composer-ui-1",
            agent = "codex",
            title = "新会话",
            workspace = "/tmp/demo",
            status = "idle",
            revision = 0L,
            timeline = emptyList(),
            historyTruncated = false,
            canAttemptResume = false,
            approvals = emptyList(),
            configOptions = listOf(
                SessionConfigOption(
                    id = "model",
                    name = "Model",
                    category = "model",
                    currentValue = "model-a",
                    options = listOf(SessionConfigChoice("model-a", "Model A")),
                ),
            ),
            error = null,
        )
        var draft by mutableStateOf("")
        var sent = ""
        var openedWorkspace = false
        composeRule.setContent {
            TokenFlyTheme(ThemeMode.Light) {
                FloatingComposer(
                    session = session,
                    draft = draft,
                    isOnline = true,
                    busy = false,
                    onDraftChange = { draft = it },
                    onSend = { sent = draft },
                    onCancel = {},
                    onWorkspace = { openedWorkspace = true },
                    onEditConfig = {},
                )
            }
        }

        composeRule.onNodeWithTag("session_composer").performClick().assertIsFocused()
        val addCenter = composeRule.onNodeWithTag("composer_add_button").fetchSemanticsNode().boundsInRoot.center.y
        val permissionCenter = composeRule.onNodeWithTag("permission_picker_button").fetchSemanticsNode().boundsInRoot.center.y
        val modelCenter = composeRule.onNodeWithText("Model A").fetchSemanticsNode().boundsInRoot.center.y
        val sendCenter = composeRule.onNodeWithContentDescription("发送").fetchSemanticsNode().boundsInRoot.center.y
        assertTrue("Composer controls should share a vertical center", listOf(permissionCenter, modelCenter, sendCenter).all { abs(it - addCenter) <= 1.5f })
        composeRule.onNodeWithTag("session_composer").performTextInput("hello")
        composeRule.onNodeWithTag("session_composer").assertIsFocused()
        composeRule.onNodeWithContentDescription("发送").assertIsEnabled().performClick()
        composeRule.runOnIdle { assertEquals("hello", sent) }
        composeRule.onNodeWithContentDescription("更多操作").performClick()
        composeRule.onNodeWithText("浏览工作区").performClick()
        composeRule.runOnIdle { assertTrue(openedWorkspace) }
    }

    @Test fun floatingHomeNavigationOpensDevicesAndNewSession() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Application
        val model = TokenFlyViewModel(context)
        val state = AppState(connection = ConnectionStatus.Online, workspace = "/tmp/demo")
        composeRule.setContent {
            TokenFlyTheme(ThemeMode.Light) { SessionListScreen(state, model) }
        }

        composeRule.onNodeWithContentDescription("打开导航").performClick()
        composeRule.onNodeWithText("工作区").assertIsDisplayed()
        composeRule.onNodeWithText("设置").assertIsDisplayed()
        composeRule.onNodeWithText("设备").performClick()
        composeRule.onNodeWithText("当前连接").assertIsDisplayed()
        composeRule.onNodeWithContentDescription("打开导航").assertDoesNotExist()
        composeRule.onNodeWithContentDescription("返回会话").performClick()
        composeRule.onAllNodesWithContentDescription("新建会话")[0].performClick()
        composeRule.onNodeWithText("创建会话").assertIsDisplayed()
        composeRule.onNodeWithTag("new_session_permission_selector").performScrollTo().performClick()
        composeRule.onNodeWithText("只读").assertIsDisplayed().performClick()
        composeRule.onNodeWithContentDescription("权限模式：只读").assertIsDisplayed()
        composeRule.onNodeWithTag("new_session_permission_selector").performClick()
        composeRule.onNodeWithText("完整访问权限").assertIsDisplayed()
        composeRule.onNodeWithText("自动允许全部工具权限（风险较高）").assertIsDisplayed()
        composeRule.onNodeWithText("默认权限").performClick()
        composeRule.onNodeWithText("OMP").performScrollTo().performClick().assertIsSelected()
        composeRule.onNodeWithText("Pi Agent").performScrollTo().performClick()
        composeRule.onNodeWithText("Pi 使用工作设备权限", substring = true).performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("取消").performClick()
        composeRule.onNodeWithContentDescription("打开导航").performClick()
        composeRule.onNodeWithText("设置").performClick()
        composeRule.runOnIdle { assertTrue(model.state.value.settingsOpen) }
    }

    @Test fun recognizesOmpSeparatelyFromPi() {
        val info = SessionJsonParser.parseDeviceInfo(
            JSONObject().put("workspace", "/tmp/demo").put("agents", JSONArray(listOf("pi", "omp", "omp", "unknown"))),
        )
        assertEquals(listOf("pi", "omp"), info.agents)
        assertEquals("OMP", agentLabel("omp"))
    }

    @Test fun groupsSessionsAndPersistsPinsPerDevice() {
        fun sample(id: String, agent: String, workspace: String, updatedAt: Long = 100L) = Session(
            id, agent, "会话 $id", workspace, "idle", 1L, emptyList(), false, false, emptyList(), error = null, updatedAt = updatedAt,
        )
        val sessions = listOf(
            sample("a", "codex", "/one/alpha", 200L),
            sample("b", "pi", "/two/beta", 300L),
            sample("c", "codex", "/two/beta", 100L),
        )
        // Agent -> Workdir -> Session hierarchy with pinned group at top.
        val byAgentWs = groupSessions(sessions, setOf("b"), SessionGroupBy.AgentWorkspace)
        assertEquals(listOf("置顶", "Codex CLI"), byAgentWs.map { it.title })
        assertEquals(listOf("b"), byAgentWs[0].sessions.map { it.id })
        assertEquals(listOf("alpha", "beta"), byAgentWs[1].subgroups.map { it.title })
        assertEquals(listOf("a", "c"), byAgentWs[1].subgroups.flatMap { it.sessions }.map { it.id })

        // Workdir -> Agent -> Session hierarchy.
        val byWsAgent = groupSessions(sessions, emptySet(), SessionGroupBy.WorkspaceAgent)
        assertEquals(listOf("beta", "alpha"), byWsAgent.map { it.title })
        assertEquals(listOf("Codex CLI", "Pi Agent"), byWsAgent[0].subgroups.map { it.title })

        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val name = "session-organization-test-${UUID.randomUUID()}"
        val preferences = context.getSharedPreferences(name, android.content.Context.MODE_PRIVATE)
        try {
            val first = SessionPinStore(preferences)
            first.save("remote:device-a", setOf("a", "b"))
            first.saveGroupBy(SessionGroupBy.WorkspaceAgent)
            first.saveDeviceAlias("device-a", "公司 MacBook")
            val reloaded = SessionPinStore(preferences)
            assertEquals(setOf("a", "b"), reloaded.load("remote:device-a"))
            assertTrue(reloaded.load("remote:device-b").isEmpty())
            assertEquals(SessionGroupBy.WorkspaceAgent, reloaded.groupBy())
            assertEquals("公司 MacBook", deviceDisplayName("device-a", reloaded.loadDeviceAliases()))
        } finally {
            context.deleteSharedPreferences(name)
        }
    }

    @Test fun compactApprovalStillLeavesComposerAndActionsAccessible() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Application
        val model = TokenFlyViewModel(context)
        val session = Session(
            id = "compact-approval",
            agent = "codex",
            title = "小屏审批",
            workspace = "/tmp/demo",
            status = "waiting_approval",
            revision = 1L,
            timeline = emptyList(),
            historyTruncated = false,
            canAttemptResume = false,
            approvals = listOf(Approval("approval", (1..20).joinToString("\n") { "详情 $it" }, listOf(
                ApprovalOption("allow", "仅本次允许", "allow_once"),
                ApprovalOption("deny", "拒绝", "reject_once"),
            ))),
            error = null,
        )
        val state = AppState(connection = ConnectionStatus.Online, sessions = listOf(session), selectedId = session.id)
        composeRule.setContent {
            val compactConfiguration = Configuration(LocalConfiguration.current).apply { screenHeightDp = 360 }
            CompositionLocalProvider(LocalConfiguration provides compactConfiguration) {
                TokenFlyTheme(ThemeMode.Light) {
                    Box(Modifier.fillMaxWidth().height(360.dp)) { SessionScreen(state, session, model) }
                }
            }
        }

        composeRule.onNodeWithTag("session_composer").assertIsDisplayed()
        composeRule.onNodeWithText("拒绝").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithTag("session_composer").performClick().assertIsFocused()
        composeRule.onNodeWithContentDescription("停止任务").assertIsDisplayed()
    }

    @Test fun timelineFollowsNewMessagesUntilUserScrollsUp() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Application
        val model = TokenFlyViewModel(context)
        val session = Session(
            id = "follow-tail",
            agent = "codex",
            title = "滚动验证",
            workspace = "/tmp/demo",
            status = "idle",
            revision = 1L,
            timeline = emptyList(),
            historyTruncated = false,
            canAttemptResume = false,
            approvals = emptyList(),
            error = null,
        )
        var timeline by mutableStateOf((1..15).map { TimelineItem("old-$it", "assistant", "历史消息 $it") })
        val state = AppState(connection = ConnectionStatus.Online)
        composeRule.setContent {
            TokenFlyTheme(ThemeMode.Light) {
                Box(Modifier.fillMaxWidth().height(360.dp)) {
                    SessionScreen(state, session.copy(timeline = timeline), model)
                }
            }
        }

        composeRule.onNodeWithText("历史消息 15").assertIsDisplayed()
        composeRule.runOnIdle { timeline = timeline + TimelineItem("new-1", "assistant", "第一条新回复") }
        composeRule.onNodeWithText("第一条新回复").assertIsDisplayed()
        composeRule.runOnIdle {
            timeline = timeline.dropLast(1) + TimelineItem("new-1", "assistant", (1..30).joinToString("\n") { "流式内容 $it" })
        }
        composeRule.onNodeWithContentDescription("回到底部").assertDoesNotExist()
        composeRule.onNodeWithTag("timeline_list").performTouchInput { swipeDown(); swipeDown() }
        composeRule.runOnIdle { timeline = timeline + TimelineItem("new-2", "assistant", "第二条新回复") }
        composeRule.onNodeWithText("第二条新回复").assertIsNotDisplayed()
        composeRule.onNodeWithText("1 条新消息").assertIsDisplayed()
    }

    @Test fun timelineRestoresBottomAfterNavigationAndKeepsItWhenViewportShrinks() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Application
        val model = TokenFlyViewModel(context)
        val session = Session(
            id = "return-to-tail",
            agent = "codex",
            title = "滚动位置",
            workspace = "/tmp/demo",
            status = "idle",
            revision = 1L,
            timeline = (1..24).map { TimelineItem("return-$it", "assistant", "历史消息 $it") },
            historyTruncated = false,
            canAttemptResume = false,
            approvals = emptyList(),
            error = null,
        )
        var showingDetail by mutableStateOf(true)
        var height by mutableStateOf(650.dp)
        composeRule.setContent {
            val live by model.state.collectAsState()
            TokenFlyTheme(ThemeMode.Light) {
                if (showingDetail) {
                    Box(Modifier.fillMaxWidth().height(height)) {
                        SessionScreen(
                            AppState(connection = ConnectionStatus.Online, readingAnchors = live.readingAnchors),
                            session,
                            model,
                        )
                    }
                }
            }
        }

        composeRule.onNodeWithTag("timeline_list").performScrollToKey("footer-spacer")
        composeRule.onNodeWithText("历史消息 24").assertIsDisplayed()
        composeRule.runOnIdle { showingDetail = false }
        composeRule.runOnIdle { assertFalse(session.id in model.state.value.readingAnchors) }
        composeRule.runOnIdle { showingDetail = true }
        composeRule.onNodeWithText("历史消息 24").assertIsDisplayed()
        composeRule.runOnIdle { height = 360.dp }
        composeRule.onNodeWithText("历史消息 24").assertIsDisplayed()
        composeRule.onNodeWithContentDescription("回到底部").assertDoesNotExist()

        // An intentional scroll into history should still be restored on return.
        composeRule.onNodeWithTag("timeline_list").performTouchInput { swipeDown(); swipeDown() }
        composeRule.onNodeWithContentDescription("回到底部").assertIsDisplayed()
        composeRule.runOnIdle { showingDetail = false }
        composeRule.runOnIdle { assertTrue(session.id in model.state.value.readingAnchors) }
        composeRule.runOnIdle { showingDetail = true }
        composeRule.onNodeWithContentDescription("回到底部").assertIsDisplayed()
    }

    @Test fun sanitizesControlSequencesAndParsesLongCodeBlocksSafely() {
        val raw = "\u001B[31m红色警告\u001B[0m\u0007\n\n```kotlin\n" +
            (1..200).joinToString("\n") { "val line$it = $it" } +
            "\n```"
        val clean = sanitizeRenderText(raw)
        assertFalse(clean.contains("\u001B"))
        assertFalse(clean.contains("\u0007"))

        val blocks = parseSafeMarkdown(raw)
        assertEquals(2, blocks.size)
        val code = blocks[1] as MarkdownBlock.CodeBlock
        assertEquals("kotlin", code.language)
        assertEquals(200, code.lineCount)
    }

    @Test fun timedTurnsFoldProgressAndKeepTheWholeAnswerVisibleAcrossPages() {
        val end = TimelineItem("done", "notice", "Turn completed", 8, "turn.end", mapOf(
            "durationMs" to "142000", "promptSequence" to "1", "answerSequence" to "6",
        ))
        val items = listOf(
            TimelineItem("question", "user", "Q", 1),
            TimelineItem("progress", "assistant", "Progress", 2),
            TimelineItem("thought", "thought", "Summary", 3),
            TimelineItem("tool", "tool", "Check", 5),
            TimelineItem("answer", "assistant", "First", 6),
            TimelineItem("more", "assistant", "Second", 7),
            end,
        )
        assertEquals("耗时不到 1 秒", turnLabel(999))
        assertEquals("已工作 2 分 22 秒", turnLabel(142000))
        val folded = groupTimelineItems(items, emptySet())
        assertEquals(listOf("question", "done", "answer", "more"), folded.map { it.key })
        assertEquals(TimelineEntry.Turn("done", 142000, true), folded[1])
        assertEquals(listOf("done", "progress", "thought", "tool", "answer", "more"),
            groupTimelineItems(items.drop(1), setOf("done")).map { it.key })
        assertEquals(TimelineEntry.Turn("done", 142000, false), groupTimelineItems(items.takeLast(3), emptySet()).first())
        for (notice in listOf(end.copy(params = emptyMap()), end.copy(code = "turn.cancelled"))) {
            assertEquals(TimelineEntry.Single(notice), groupTimelineItems(listOf(notice), emptySet()).single())
        }
    }

    @Test fun rendersCollapsibleThoughtToolCardsLongCodeAndOfflineBanner() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Application
        val model = TokenFlyViewModel(context)
        val longCode = "```ts\n" + (1..60).joinToString("\n") { "const x$it = $it;" } + "\n```"
        val session = Session(
            id = "session-ui-1",
            agent = "codex",
            title = "UI 还原验证会话",
            workspace = "/tmp/demo",
            status = "waiting_approval",
            revision = 4L,
            timeline = listOf(
                TimelineItem("m1", "user", "请检查文件"),
                TimelineItem("m2", "thought", "第一行思考摘要\n隐藏的详细思考内容_XYZ"),
                TimelineItem("m3", "tool", "读取 README.txt · completed"),
                TimelineItem("m4", "assistant", "# 检查结论\n已完成分析。\n\n$longCode"),
            ),
            historyTruncated = false,
            canAttemptResume = false,
            approvals = listOf(
                Approval(
                    id = "appr-1",
                    details = "写入 demo.txt",
                    options = listOf(ApprovalOption("allow", "仅本次允许", "allow_once")),
                )
            ),
            configOptions = listOf(
                SessionConfigOption(
                    id = "model",
                    name = "Model",
                    category = "model",
                    currentValue = "model-a",
                    options = listOf(SessionConfigChoice("model-a", "Model A"), SessionConfigChoice("model-b", "Model B")),
                ),
                SessionConfigOption(
                    id = "effort",
                    name = "Thinking",
                    category = "thought_level",
                    currentValue = "medium",
                    options = listOf(SessionConfigChoice("medium", "Medium"), SessionConfigChoice("high", "High")),
                ),
            ),
            error = null,
        )
        val offlineState = AppState(
            connection = ConnectionStatus.Reconnecting,
            isRemote = true,
            activeDeviceId = "a".repeat(32),
            workspace = "/tmp/demo",
            sessions = listOf(session),
            selectedId = session.id,
        )

        composeRule.setContent {
            val live by model.state.collectAsState()
            val merged = offlineState.copy(
                expandedItems = live.expandedItems,
                readingAnchors = live.readingAnchors,
                drafts = live.drafts,
            )
            TokenFlyTheme {
                SessionScreen(merged, session, model)
            }
        }

        composeRule.onNodeWithContentDescription("正在重连…").assertIsDisplayed()
        composeRule.onNodeWithText("demo").assertIsDisplayed()
        composeRule.onNodeWithText("Model A").assertIsDisplayed()
        composeRule.onNodeWithText("Medium").assertIsDisplayed()
        composeRule.onNodeWithContentDescription("离线已禁用").assertIsDisplayed()
        composeRule.onNodeWithText("仅本次允许").assertIsNotEnabled()
        composeRule.onNodeWithTag("timeline_list").performScrollToKey("m4")
        composeRule.onNodeWithText("查看全部").performScrollTo().assertIsDisplayed()

        // Consecutive thought/tool items are collapsed into an IntermediateGroup; expand the group and then the thought card.
        composeRule.onNodeWithTag("timeline_list").performScrollToKey("intermediate:m2")
        composeRule.onNodeWithText("推理过程 1 · 工具调用 1").performClick()
        composeRule.onNodeWithText("推理过程").performClick()
        composeRule.onNodeWithText("第一行思考摘要\n隐藏的详细思考内容_XYZ").assertIsDisplayed()
        assertTrue(true)
    }

    @Test fun pairingUsesScannerAlbumAndRelayWithSeparateDevelopmentPage() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Application
        val model = TokenFlyViewModel(context)

        composeRule.setContent {
            TokenFlyTheme {
                ConnectScreen(AppState(), model)
            }
        }

        composeRule.onNodeWithTag("qr_scan_panel").assertIsDisplayed()
        composeRule.onNodeWithTag("pick_qr_image_button").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithTag("connect_relay_domain_input").assertDoesNotExist()
        composeRule.onNodeWithTag("manual_qr_uri_input").assertDoesNotExist()
        composeRule.onNodeWithTag("development_connection_button").performScrollTo().performClick()
        composeRule.onNodeWithTag("development_connection_screen").assertIsDisplayed()
        composeRule.onNodeWithContentDescription("返回").performClick()
        composeRule.onNodeWithTag("qr_scan_panel").assertIsDisplayed()
    }

    @Test fun pairingShowsVerificationAndRequestsRegistrationOnlyWhenNeeded() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Application
        val model = TokenFlyViewModel(context)
        var screenState by mutableStateOf(AppState(connection = ConnectionStatus.Connecting, isRemote = true, pendingVerificationCode = "123 456"))
        composeRule.setContent { TokenFlyTheme { ConnectScreen(screenState, model) } }
        composeRule.onNodeWithText("123 456").assertIsDisplayed()
        composeRule.onNodeWithText("取消").assertIsDisplayed().assertIsEnabled()
        composeRule.onNodeWithTag("qr_scan_panel").assertDoesNotExist()

        composeRule.runOnIdle {
            screenState = AppState(error = "Registration required", pairingRegistrationRequired = true)
        }
        composeRule.onNodeWithTag("qr_scan_panel").assertIsDisplayed()
        composeRule.onNodeWithTag("pairing_registration_token").performScrollTo().assertIsDisplayed()
    }

    @Test fun decodesStandardAndInvertedPairingQrBitmaps() {
        val uri = "tokenfly://pair?v=1&relay=wss%3A%2F%2Frelay.example.com" +
            "&room=0123456789abcdef0123456789abcdef" +
            "&device=fedcba9876543210fedcba9876543210" +
            "&fp=" + "a".repeat(64) +
            "&invite=11112222333344445555666677778888" +
            "&secret=" + "b".repeat(64) +
            "&exp=1800000000000"

        val matrix = QRCodeWriter().encode(uri, BarcodeFormat.QR_CODE, 320, 320)
        val standardBitmap = Bitmap.createBitmap(320, 320, Bitmap.Config.ARGB_8888)
        val invertedBitmap = Bitmap.createBitmap(320, 320, Bitmap.Config.ARGB_8888)
        for (y in 0 until 320) {
            for (x in 0 until 320) {
                val dark = matrix.get(x, y)
                standardBitmap.setPixel(x, y, if (dark) Color.BLACK else Color.WHITE)
                invertedBitmap.setPixel(x, y, if (dark) Color.WHITE else Color.BLACK)
            }
        }

        val decodedStandard = QrCodeDecoder.decodeFromBitmap(standardBitmap)
        val decodedInverted = QrCodeDecoder.decodeFromBitmap(invertedBitmap)
        standardBitmap.recycle()
        invertedBitmap.recycle()

        assertEquals(uri, decodedStandard)
        assertEquals(uri, decodedInverted)
        val parsed = PairingQrParser.parse(decodedStandard!!)
        assertEquals("fedcba9876543210fedcba9876543210", parsed.deviceId)

        val compactUri = "TOKENFLY://P2/KB0L60\$Y88IHO1QL60\$Y88IHO1Q*9WNQN7/E E6*9WNQN7/E E6+PL+PL+PL+PL+PL+PL+PL+PL+PL+PL+PL+PL+PL+PL+PL+PL4728E4CL6GS8KZAO.CS4FWBH:WN:WN:WN:WN:WN:WN:WN:WN:WN:WN:WN:WN:WN:WN:WN:WNE90Q3355AH00PE4XS8-.C4CHCQLK+PS9UZKEPVDHEFB\$CBECP9ERZCUPC6 DO4F"
        val compactMatrix = QRCodeWriter().encode(compactUri, BarcodeFormat.QR_CODE, 260, 260)
        val compactBitmap = Bitmap.createBitmap(260, 260, Bitmap.Config.ARGB_8888)
        for (y in 0 until 260) {
            for (x in 0 until 260) {
                compactBitmap.setPixel(x, y, if (compactMatrix.get(x, y)) Color.BLACK else Color.WHITE)
            }
        }
        val decodedCompact = QrCodeDecoder.decodeFromBitmap(compactBitmap)
        compactBitmap.recycle()
        assertEquals(compactUri, decodedCompact)
        val parsedCompact = PairingQrParser.parse(decodedCompact!!)
        assertEquals("wss://relay.example.com/ws", parsedCompact.relayUrl)
        assertEquals("00112233445566778899aabbccddeeff", parsedCompact.relayId)
        assertEquals("0123456789abcdef0123456789abcdef", parsedCompact.roomId)
        assertEquals("fedcba9876543210fedcba9876543210", parsedCompact.deviceId)
        assertEquals(1800000000000L, parsedCompact.expiresAt)
    }

    @Test fun parsesWebRtcIceServersAndInitializesNativeFactory() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Application
        WebRtcDirectTransport.ensureInitialized(context)

        assertTrue(WebRtcDirectTransport.parseIceServersList(JSONArray()).isEmpty())
        val configured = JSONArray().apply {
            put(JSONObject().put("urls", JSONArray().put("stun:stun.example.com:3478")))
            put(
                JSONObject()
                    .put("urls", JSONArray().put("turn:coturn.example.com:3478?transport=udp").put("turns:coturn.example.com:5349?transport=tcp"))
                    .put("username", "tokenfly")
                    .put("credential", "secret"),
            )
        }
        val iceServers = WebRtcDirectTransport.parseIceServersList(configured)
        assertEquals(2, iceServers.size)
        assertEquals("tokenfly", iceServers[1].username)

        val invalid = runCatching {
            WebRtcDirectTransport.parseIceServersList(
                JSONArray().put(JSONObject().put("urls", JSONArray().put("https://not-ice.example.com")))
            )
        }
        assertTrue(invalid.isFailure)
    }

    @Test fun togglesSessionPinAndAgentGroupingInHomeUi() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Application
        val model = TokenFlyViewModel(context)
        model.setSessionGroupBy(SessionGroupBy.AgentWorkspace)
        if ("pin-s2" in model.state.value.pinnedSessionIds) {
            model.toggleSessionPin("pin-s2")
        }
        val s1 = Session("pin-s1", "codex", "Codex 修复", "/tmp/ws-alpha", "idle", 1L, emptyList(), false, false, emptyList(), error = null)
        val s2 = Session("pin-s2", "pi", "Pi 实验", "/tmp/ws-beta", "idle", 1L, emptyList(), false, false, emptyList(), error = null)
        val pc1 = PinnedDevice("a".repeat(32), ByteArray(32), "wss://relay1.example.com", "b".repeat(32), "c".repeat(32), 0L)
        val pc2 = PinnedDevice("d".repeat(32), ByteArray(32), "wss://relay2.example.com", "e".repeat(32), "f".repeat(32), 0L)

        composeRule.setContent {
            val live by model.state.collectAsState()
            val merged = AppState(
                connection = ConnectionStatus.Online,
                transportMode = TransportMode.WebRtcLan,
                isRemote = true,
                activeDeviceId = pc1.deviceId,
                pinnedDevices = listOf(pc1, pc2),
                deviceAliases = mapOf(pc1.deviceId to "主力 Mac", pc2.deviceId to "台式工作站"),
                sessions = listOf(s1, s2),
                pinnedSessionIds = live.pinnedSessionIds,
                sessionGroupBy = live.sessionGroupBy,
            )
            TokenFlyTheme(ThemeMode.Light) {
                SessionListScreen(merged, model)
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithContentDescription("E2EE 直连").assertDoesNotExist()
        composeRule.onNodeWithTag("session_group_toggle").assertIsDisplayed()
        composeRule.onNodeWithText("Codex CLI").assertIsDisplayed()
        composeRule.onNodeWithText("ws-alpha (1)").assertIsDisplayed()
        val actionColumn = composeRule.onNodeWithTag("session_group_toggle").fetchSemanticsNode().boundsInRoot.center.x
        val groupAction = composeRule.onNodeWithContentDescription("在 Codex CLI 新建会话").fetchSemanticsNode().boundsInRoot.center.x
        val workspaceAction = composeRule.onNodeWithContentDescription("在 ws-alpha 新建会话").fetchSemanticsNode().boundsInRoot.center.x
        val archiveAction = composeRule.onNodeWithContentDescription("归档 Codex 修复").fetchSemanticsNode().boundsInRoot.center.x
        assertTrue("Session actions should share a trailing column", listOf(groupAction, workspaceAction, archiveAction).all { abs(it - actionColumn) <= 1.5f })
        composeRule.onNodeWithTag("session_list").performScrollToKey("sub:agent:pi|ws:/tmp/ws-beta")
        composeRule.onNodeWithText("Pi Agent").assertIsDisplayed()
        composeRule.onNodeWithText("ws-beta (1)").assertIsDisplayed()
        composeRule.onNodeWithTag("session_list").performScrollToKey("section_header")
        composeRule.onNodeWithContentDescription("同步近30天会话").assertDoesNotExist()

        // Switch hierarchy direction Workdir -> Agent via toggle
        composeRule.onNodeWithTag("session_group_toggle").performClick()
        composeRule.onNodeWithTag("session_list").performScrollToKey("group:workspace:/tmp/ws-alpha")
        composeRule.onNodeWithText("ws-alpha").assertIsDisplayed()
        composeRule.onNodeWithText("Codex CLI (1)").assertIsDisplayed()
        composeRule.onNodeWithTag("session_list").performScrollToKey("sub:ws:/tmp/ws-beta|agent:pi")
        composeRule.onNodeWithText("ws-beta").assertIsDisplayed()

        // Pin session moves it into top 置顶 group
        composeRule.onNodeWithContentDescription("置顶 Pi 实验").performClick()
        composeRule.onNodeWithTag("session_list").performScrollToKey("group:pinned")
        composeRule.onNodeWithText("置顶").assertIsDisplayed()

        // Open multi-PC switcher from top pill
        composeRule.onNodeWithTag("session_list").performScrollToKey("env_strip")
        composeRule.onNodeWithContentDescription("主力 Mac, 配对详情").performClick()
        composeRule.onNodeWithText("配对详情").assertIsDisplayed()
        composeRule.onNodeWithText("E2EE 直连 (LAN)").assertIsDisplayed()
        composeRule.onNodeWithTag("current_connection_status").assertTextEquals("已连接").assertHasNoClickAction()
        val currentName = composeRule.onNodeWithTag("current_connection_name").fetchSemanticsNode().boundsInRoot
        val currentStatus = composeRule.onNodeWithTag("current_connection_status").fetchSemanticsNode().boundsInRoot
        assertTrue("Current connection status should follow the device name", currentName.right <= currentStatus.left && abs(currentName.center.y - currentStatus.center.y) <= 1.5f)
        composeRule.onNodeWithText("检测连接").assertIsDisplayed()
        composeRule.onNodeWithText("浏览工作区").assertIsDisplayed()
        composeRule.onNodeWithTag("paired_device_${pc1.deviceId}").performScrollTo()
        val pairedName = composeRule.onNodeWithTag("paired_device_name_${pc1.deviceId}").fetchSemanticsNode().boundsInRoot
        val pairedStatus = composeRule.onNodeWithTag("paired_connection_status_${pc1.deviceId}").fetchSemanticsNode().boundsInRoot
        assertTrue("Paired connection status should follow the device name", pairedName.right <= pairedStatus.left && abs(pairedName.center.y - pairedStatus.center.y) <= 1.5f)
        composeRule.onNode(hasText("台式工作站") and hasAnyAncestor(hasTestTag("paired_device_${pc2.deviceId}"))).performScrollTo().assertIsDisplayed()
    }

    @Test fun connectionStatusDisplaysTheCurrentStateWithoutPretendingToBeAButton() {
        var status by mutableStateOf(ConnectionStatus.Online)
        composeRule.setContent {
            TokenFlyTheme(ThemeMode.Light) { ConnectionBadge(status, Modifier.testTag("connection_status")) }
        }
        composeRule.onNodeWithTag("connection_status").assertTextEquals("已连接").assertHasNoClickAction()
        composeRule.runOnIdle { status = ConnectionStatus.Reconnecting }
        composeRule.onNodeWithTag("connection_status").assertTextEquals("正在重连…").assertHasNoClickAction()
        composeRule.runOnIdle { status = ConnectionStatus.Connecting }
        composeRule.onNodeWithTag("connection_status").assertTextEquals("连接中…").assertHasNoClickAction()
        composeRule.runOnIdle { status = ConnectionStatus.Unpaired }
        composeRule.onNodeWithTag("connection_status").assertTextEquals("未连接").assertHasNoClickAction()
    }

    @Test fun sessionCacheStoreEnforces30DayRetentionMergesDeltasAndShowsHistoryLoadTrigger() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Application
        val dir = java.io.File(context.noBackupFilesDir, "cache-test-${UUID.randomUUID()}")
        val alias = "tokenfly.cache.test.${UUID.randomUUID()}"
        val now = 1_800_000_000_000L
        try {
            val store = SessionCacheStore(dir, alias) { now }
            val oldSession = Session("s-old", "codex", "40天前", "/tmp/a", "idle", 2L, emptyList(), false, false, emptyList(), error = null, updatedAt = now - 40L * 86_400_000L)
            val activeSession = Session(
                id = "s-recent",
                agent = "opencode",
                title = "近期会话",
                workspace = "/tmp/a",
                status = "idle",
                revision = 5L,
                timeline = listOf(TimelineItem("i2", "user", "第二条", 2L, attachments = listOf(
                    TimelineAttachment("f1", "图.png", "image/png", 128L, "a".repeat(64))
                ))),
                historyTruncated = false,
                canAttemptResume = false,
                approvals = emptyList(),
                error = null,
                updatedAt = now - 3L * 86_400_000L,
                projectionEpoch = 2L,
                hasMoreOlder = true,
                oldestSequence = 2L,
            )
            store.save("remote:dev1", CachedSessionScope(lastTombstoneCursor = 99L, sessions = listOf(oldSession, activeSession)))
            val loaded = store.load("remote:dev1")
            assertEquals(99L, loaded.lastTombstoneCursor)
            assertEquals(listOf("s-recent"), loaded.sessions.map { it.id })

            assertEquals(activeSession.timeline, loaded.sessions.single().timeline)
            val deltaMerged = SessionCacheStore.mergeDeltaTimeline(
                loaded.sessions.first().timeline,
                listOf(TimelineItem("i2", "user", "第二条已更新", 3L), TimelineItem("i3", "assistant", "新回复", 5L)),
            )
            assertEquals(listOf("第二条已更新", "新回复"), deltaMerged.map { it.text })

            val withOlder = SessionCacheStore.prependHistoryPage(
                deltaMerged,
                listOf(TimelineItem("i1", "user", "第一条", 1L), TimelineItem("i2", "user", "重复应去重", 2L)),
            )
            assertEquals(listOf("第一条", "第二条已更新", "新回复"), withOlder.map { it.text })

            val model = TokenFlyViewModel(context)
            val uiSession = loaded.sessions.first().copy(timeline = deltaMerged)
            composeRule.setContent {
                TokenFlyTheme(ThemeMode.Light) {
                    SessionScreen(AppState(connection = ConnectionStatus.Online, sessions = listOf(uiSession), selectedId = uiSession.id), uiSession, model)
                }
            }
            composeRule.onNodeWithTag("timeline_list").performScrollToKey("header-spacer")
            composeRule.onNodeWithText("加载更早消息").assertIsDisplayed()
        } finally {
            dir.deleteRecursively()
            val ks = java.security.KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            if (ks.containsAlias(alias)) ks.deleteEntry(alias)
        }
    }

    @Test fun rendersGptSettingsCardsSearchAndQuickFolderCreate() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Application
        val model = TokenFlyViewModel(context)
        val pc1 = PinnedDevice("a".repeat(32), ByteArray(32), "wss://relay1.example.com", "b".repeat(32), "c".repeat(32), 0L)
        val settingsState = AppState(
            connection = ConnectionStatus.Online,
            transportMode = TransportMode.WebRtcP2p,
            isRemote = true,
            activeDeviceId = pc1.deviceId,
            pinnedDevices = listOf(pc1),
            deviceAliases = mapOf(pc1.deviceId to "主力 Mac"),
            workspaces = listOf("/Users/dev/TokenFly", "/Users/dev/OtherRepo"),
            workspace = "/Users/dev/TokenFly",
            settingsOpen = true,
        )

        composeRule.setContent {
            TokenFlyTheme(ThemeMode.Light) {
                SettingsScreen(settingsState, model)
            }
        }

        composeRule.onNodeWithText("设置").assertIsDisplayed()
        composeRule.onNodeWithText("当前设备").assertIsDisplayed()
        composeRule.onNodeWithText("主力 Mac").assertIsDisplayed()
        composeRule.onNodeWithText("配对新设备").assertIsDisplayed()
        composeRule.onNodeWithText("同步历史会话").assertIsDisplayed()
        composeRule.onNodeWithText("外观").assertIsDisplayed()
        composeRule.onNodeWithText("搜索设置").assertIsDisplayed()

        // Filter settings rows via bottom floating search capsule
        composeRule.onNodeWithTag("settings_search_input").performTextReplacement("主题")
        composeRule.onNodeWithTag("settings_search_input").performImeAction()
        composeRule.waitForIdle()
        composeRule.onNodeWithText("外观").assertIsDisplayed()
        composeRule.onNodeWithText("配对新设备").assertDoesNotExist()
    }

    @Test fun floatingComposerPermissionPickerSelectsModeAndReadOnlyBlocksSend() {
        val baseSession = Session(
            id = "perm-ui-1",
            agent = "codex",
            title = "权限验证",
            workspace = "/tmp/demo",
            status = "idle",
            revision = 1L,
            timeline = emptyList(),
            historyTruncated = false,
            canAttemptResume = false,
            approvals = emptyList(),
            permissionMode = "default",
            error = null,
        )
        var currentMode by mutableStateOf("default")
        var draft by mutableStateOf("")
        composeRule.setContent {
            TokenFlyTheme(ThemeMode.Light) {
                FloatingComposer(
                    session = baseSession.copy(permissionMode = currentMode),
                    draft = draft,
                    isOnline = true,
                    busy = false,
                    onDraftChange = { draft = it },
                    onSend = {},
                    onCancel = {},
                    onWorkspace = {},
                    onEditConfig = {},
                    onSelectPermission = { currentMode = it },
                )
            }
        }

        // Permission picker only reveals once composer is focused or expanded.
        composeRule.onNodeWithTag("permission_picker_button").assertDoesNotExist()
        composeRule.onNodeWithTag("session_composer").performClick().assertIsFocused()
        composeRule.onNodeWithTag("session_composer").performTextInput("hello")
        composeRule.onNodeWithContentDescription("发送").assertIsEnabled()
        composeRule.onNodeWithTag("permission_picker_button").assertIsDisplayed().performClick()
        // Non-focusable popup keeps text field focused so keyboard stays visible.
        composeRule.onNodeWithTag("session_composer").assertIsFocused()
        composeRule.onNodeWithText("默认权限").assertIsDisplayed()
        composeRule.onNodeWithText("自动审核").assertIsDisplayed()
        composeRule.onNodeWithText("只读").assertIsDisplayed()
        composeRule.onNodeWithText("完整访问权限").assertIsDisplayed()

        composeRule.onNodeWithText("只读").performClick()
        composeRule.runOnIdle { assertEquals("read_only", currentMode) }
        composeRule.onNodeWithContentDescription("发送").assertIsNotEnabled()

        // Clicking '+' reveals attachment options without stealing composer focus.
        composeRule.onNodeWithTag("composer_add_button").performClick()
        composeRule.onNodeWithTag("session_composer").assertIsFocused()
        composeRule.onNodeWithText("拍照").assertIsDisplayed()
        composeRule.onNodeWithText("上传照片").assertIsDisplayed()
        composeRule.onNodeWithText("上传文件").assertIsDisplayed()
    }

    @Test fun relayDomainConfigurationValidatesAndPersists() {
        assertEquals("wss://relay.example.com", PairingQrParser.normalizeRelayUrl("relay.example.com"))
        assertEquals("wss://relay.example.com:8443", PairingQrParser.normalizeRelayUrl("https://relay.example.com:8443/"))
        assertEquals("ws://127.0.0.1:8795", PairingQrParser.normalizeRelayUrl("127.0.0.1:8795"))
        assertTrue(runCatching { PairingQrParser.normalizeRelayUrl("ws://public.example.com") }.isFailure)
        assertFalse(WebRtcDirectTransport.hasTurnServer(org.json.JSONArray("""[{"urls":["stun:stun.example.com:3478"]}]""")))
        assertTrue(WebRtcDirectTransport.hasTurnServer(org.json.JSONArray("""[{"urls":["turns:turn.example.com:5349?transport=tcp"]}]""")))

        val context = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Application
        val model = TokenFlyViewModel(context)
        composeRule.setContent {
            val state by model.state.collectAsState()
            TokenFlyTheme(ThemeMode.Light) {
                SettingsScreen(state, model)
            }
        }

        composeRule.onNodeWithText("中继地址").assertIsDisplayed().performClick()
        composeRule.onNodeWithTag("relay_domain_input").performTextReplacement("ws://cleartext.example.com")
        composeRule.onNodeWithText("保存").performClick()
        composeRule.onNodeWithText("公网中继必须使用加密的 wss://（或 https://）域名，禁止明文连接").assertIsDisplayed()

        composeRule.onNodeWithTag("relay_domain_input").performTextReplacement("relay.example.com:8443")
        composeRule.onNodeWithText("保存").performClick()
        composeRule.runOnIdle {
            assertEquals("wss://relay.example.com:8443", model.state.value.configuredRelayUrl)
        }
        composeRule.onNodeWithText("relay.example.com:8443").assertIsDisplayed()

        // Clean up persistent preference after test.
        composeRule.runOnIdle {
            model.updateConfiguredRelayUrl("", applyToPairedDevices = false)
        }
    }
}

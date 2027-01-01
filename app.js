"use strict";
const STORAGE_KEY = "mojian-novel-writer-v1";
// 主数据损坏时的原始文本备份（独立 key，只保留最近一份，见 loadState/backupCorruptRaw）
const CORRUPT_BACKUP_KEY = "mojian-novel-writer-corrupt-backup";
let corruptRecovery = null;
let lastKnownStorageRaw = null; // 本窗口最后已知盘上主数据原文（多窗口防覆盖比对基准） // 本次加载刚发生损坏恢复时的记录 { at, originalLength, savedLength, truncated, backupSaved, readFailed? }
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
const todayKey = () => new Date().toLocaleDateString("sv-SE");
const esc = (v = "") => String(v).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
// 纯函数核心（core.js，浏览器挂 window.MojianCore）：字数/切章/导出文本/分析/查找替换/EPUB。
// 与其他模块一致用 || {} 兜底：core.js 加载失败时不整页白屏，页面底部初始化会
// 显示「核心模块加载失败」横幅并停在静态页面（不绑定事件、不渲染、不保存，绝不覆盖稿件）。
const coreModule = window.MojianCore || {};
const { wordCount, novelToText, prepareTxtDownload, analyzeText, countMatches, findReplace, buildEpub } = coreModule;
const splitChaptersCore = coreModule.splitChapters;
const splitChaptersWithVolumesCore = coreModule.splitChaptersWithVolumes;
const CORE_MODULE_READY = ["wordCount", "novelToText", "analyzeText", "countMatches", "findReplace", "buildEpub", "splitChapters"]
  .every(k => typeof coreModule[k] === "function");
// DOCX 导入导出（docx.js，浏览器挂 window.MojianDocx）
const { buildDocx, parseDocx } = window.MojianDocx || {};
// 文本工具（text-tools.js）与故事分析（story-tools.js）
const { cleanPlatformText, checkSensitiveWords, parseWordList, repeatedPhrases, readabilityHints } = window.MojianTextTools || {};
const { extractCharacterMentions, buildRelationshipGraph, buildTimeline, foreshadowCandidates, matchForeshadows, buildAiCheckPrompt, parseCharacterName } = window.MojianStoryTools || {};
// 历史工具（history-tools.js）：撤销栈 / 自动快照策略；计划工具（planner-tools.js）：连续天数/日历/预测/备份/提醒/冲刺汇总；
// 打印工具（print-tools.js）：打印稿 / 分享卡 / 阅读时长
const { createUndoStack, shouldAutoSnapshot, normalizeEditorPosition, normalizeSnapshots, mergeExternalState } = window.MojianHistoryTools || {};
const { streakInfo, calendarMonth, goalForecast, backupStatus, reminderPlan, sprintStats } = window.MojianPlannerTools || {};
const { buildPrintableHtml, buildShareCardData, renderShareCardSvg, estimateReadingTime } = window.MojianPrintTools || {};
// 多格式导入（import-tools.js）：Markdown/HTML 解析 + 编码识别（UTF-8/UTF-16/GBK）
const { parseMarkdownNovel, parseHtmlNovel, parseEpub, decodeTextBytes, detectEncodingHint } = window.MojianImportTools || {};
// 大纲工具（outline-tools.js）：覆盖率/每章目标/场景卡/大纲提示词；AI 工具（ai-tools.js）：模板/token 粗估/整章解析/文风
const { outlineCoverage, chapterTargets, sceneCardsFromChapter, buildOutlinePrompt } = window.MojianOutlineTools || {};
const { PROMPT_TEMPLATES, getPromptTemplate, renderTemplate, estimateTokens, parseAiChapter, cleanAiInsertText, aiOriginCheck, aiReplaceTarget, aiPreserveResultOnFailure, buildStylePrompt, AI_PROVIDER_PRESETS, classifyAiError, buildAiTestRequest, aiChatUrl, extractAiText, formatAiError, selectAiNotesContext, AI_REQUEST_TIMEOUT_MS } = window.MojianAiTools || {};
const { shouldShowOnboarding, ONBOARDING_STEPS, ONBOARDING_SEEN_KEY } = window.MojianOnboardingTools || {};
// 本地校对（proofread-tools.js）：proofreadNovel(liveNovelView) 的 chapterIndex 为传入数组（即未删章）下标
const { proofreadNovel, summarizeIssues } = window.MojianProofreadTools || {};
// 本地起名（name-tools.js）与发布助手（publish-tools.js）：纯本地生成/排版，不联网
const { generatePersonNames, generatePlaceNames, generateItemNames, generateBookTitles, nameScore } = window.MojianNameTools || {};
const { formatChapterForPublish, splitChapterForPublish, publishChecklist, updateScheduleStats, introVariants } = window.MojianPublishTools || {};
// 本地封面生成（cover-tools.js）与整书阅读（reader-tools.js）：纯本地，不联网；
// 阅读书由 buildReadingBook 过滤回收站章，书签只做序列化，存取在下方阅读层代码里。
const { renderCoverSvg, coverPalettes, pickPaletteByGenre, svgToDataUrl } = window.MojianCoverTools || {};
const { buildReadingBook, paginateChapter, readingProgress, splitForSpeech, bookmarkKey, serializeBookmark, parseBookmark, searchInBook } = window.MojianReaderTools || {};
// AI 对话搭档（chat-tools.js）：对话数据/请求组装/建议提取，纯函数不发请求，fetch 在下方对话区
const { createConversation, addMessage, serializeConversation, parseConversation, buildChatRequest, extractSuggestions, conversationStats } = window.MojianChatTools || {};
// 世界观工具（world-tools.js）：设定卡模板/力量体系/人物卡完整度/地理图/灵感抽卡。
// 注意其 renderTemplate 与 ai-tools 的同名函数不同义，这里别名为 renderSettingTemplate。
const { SETTING_TEMPLATES, renderTemplate: renderSettingTemplate, powerSystemLadder, checkPowerConsistency, characterSheetCheck, geographyGraph, inspirationCards } = window.MojianWorldTools || {};
// 版本对比（diff-tools.js）：快照与当前正文的段落级 diff + 相似度；
// 目标成就（goal-tools.js）：成就评估/周报/写作挑战，纯函数不改 state，持久化在下方 UI 层。
const { diffParagraphs, similarity } = window.MojianDiffTools || {};
const { ACHIEVEMENTS, evaluateAchievements, computeStats, weeklyReport, challengePlan, checkChallenge } = window.MojianGoalTools || {};
// 一键排版（format-tools.js）与多设备同步（sync-tools.js）：纯函数不发请求，fetch 在同步中心 UI 层。
// 同步包绝不含 apiKey；WebDAV 密码只存 sessionStorage/内存（见同步中心代码）。
const { formatText, detectLongParagraphs } = window.MojianFormatTools || {};
const { buildSyncPayload, parseSyncPayload, compareSync, mergeStates, webdavRequestPlan } = window.MojianSyncTools || {};
// 全书健康检查（health-tools.js）与章节工具（chapter-tools.js）：纯函数，只读入参。
// 注意两模块的 chapterIndex 都是 novel.chapters 原始下标（内部排除回收站章），
// 因此传整本 novel（不要传 liveNovelView），点击时按原始下标映射回章节并校验未删。
const { healthCheck, HOOK_LABELS } = window.MojianHealthTools || {};
const { renumberChapters, applyRenumber, scanMarkers, duplicateNovelData, shelfFilterSort, deadlinePlan, chapterAfterRemoval, dedupeNovelIds } = window.MojianChapterTools || {};
// 数据安全层（data-tools.js）：完整性检查/修复/存储估算/快照瘦身，纯函数不落盘，写回在 UI 层。
// 章节批量层（batch-tools.js）：批量状态/回收站/恢复/导出/移动/连选/章纲覆盖率/合并，
// 纯函数不改入参、统一返回 { chapters, report }（导出/合并另带字段）；回收站章下标不变。
const { validateState, estimateStorageSize, pruneSnapshots, integrityReport, formatBytes } = window.MojianDataTools || {};
const { batchSetStatus, batchTrash, batchRestore, batchExportText, batchMove, selectRange, chapterOutlineStats, mergeSelectedChapters } = window.MojianBatchTools || {};
// 存稿/连载计划与对话集（schedule-tools.js）：纯函数，只读入参。stockpilePlan / extractDialogues /
// dialogueStats 的 chapterIndex 都是 novel.chapters 原始下标（模块内部排除回收站章），传整本章节数组；
// publishStreak 的 breakDays 口径是「距最近发布天数」（昨天发=1），界面文案按「距上次发布」表述。
const { stockpilePlan, publishStreak, catchUpPlan, extractDialogues, dialogueStats, buildHookPrompt, buildDeAiPrompt } = window.MojianScheduleTools || {};
// 分卷工具（volume-tools.js）：novel.volumes=[{id,title,intro?}]（顺序即卷序）+ chapter.volumeId
// 均为兼容新增字段，旧数据无此字段按无卷/未分卷处理；孤儿 volumeId 分组时按未分卷展示，
// 只在用户实际分卷操作（建卷/归卷/删卷/快速分卷）时才把清洗结果写回，不无操作改数据。
const { normalizeVolumes, groupChaptersByVolume, assignChapterVolume, createVolume, renameVolume, deleteVolume, moveVolume, volumeStats, exportWithVolumes, splitIntoVolumes, volumeOutline, inheritedVolumeId } = window.MojianVolumeTools || {};
// 写作报表与日历导出（report-tools.js）：滚动近 N 天报表 / 纯文本报表 / 发布计划 .ics / 自然月小结。
// 现有 state.daily 是扁平 { 'YYYY-MM-DD': 字数 }（全部作品合并、不分书），直接传扁平结构，
// 模块归入「全部作品」一桶；不编造按书每日数据。纯函数不改 state，切换天数只存内存。
const { writingReport, reportText, publishPlanToIcs, monthlySummary } = window.MojianReportTools || {};
// 用词检查（worduse-tools.js）：错别字词典/高频词组/口头禅密度/阅读时长，纯函数只读入参。
// chapterIndex 是 novel.chapters 原始下标（模块内部排除回收站，标题+正文都查错别字），
// 因此传完整章节数组，点击/修正时按原始下标 + 章节 id 复核（与健康检查/待补清单一致）。
const { worduseReport, formatDuration: formatWorduseDuration } = window.MojianWorduseTools || {};
// 叙事体检（narrative-tools.js）：视角漂移/场景切分/标题编号，纯函数只读入参、绝不改稿。
// chapterIndex 是 novel.chapters 原始下标（模块内部排除回收站），传完整章节数组，
// 点击跳章时按原始下标 + 章节 id 复核（与健康检查/用词检查一致）。
const { narrativeReport, POV_LABELS: NARRATIVE_POV_LABELS } = window.MojianNarrativeTools || {};
// AI 章节计划（plan-tools.js）：提示词组装/计划解析/校验/批量建章/并入大纲，纯函数只读入参。
// 新章 outline/targetWords/status 均为兼容字段；AI 请求走现有 OpenAI 兼容通道（Key 只存本地）。
const { buildChapterPlanPrompt, parseChapterPlan, planToChapters, allocateWords,
  validatePlan, mergePlanIntoOutline, planDraftChangedDuringGeneration,
  chapterNumberOf: planChapterNumberOf } = window.MojianPlanTools || {};
// 修订待办与金句卡（todo-tools.js）：novel.todos 为兼容新增字段，旧数据缺失按 []；
// 纯函数只读入参、返回新数组，写回 novel.todos 在下方 UI 层。金句卡 SVG 文本已转义。
const { normalizeTodos, addTodo, toggleTodo, updateTodo, removeTodo, clearDoneTodos,
  sortTodos, filterTodos, todoStats, extractTodosFromMarkers, buildQuoteCardSvg,
  PRIORITY_LABELS: TODO_PRIORITY_LABELS, QUOTE_THEMES: QUOTE_CARD_THEMES } = window.MojianTodoTools || {};
// 正文批注 / 章节模板库 / 设定集导出（annotation-tools.js）：novel.annotations 为兼容新增
// 字段，旧数据缺失按 []；纯函数只读入参、返回新数组，写回 novel.annotations 在下方 UI 层。
const { normalizeAnnotations, addAnnotation, toggleAnnotation, updateAnnotation,
  removeAnnotation, clearResolvedAnnotations, sortAnnotations, filterAnnotations,
  annotationStats, locateQuote, CHAPTER_TEMPLATES, templateInsertText,
  exportSettingsMarkdown, exportSettingsText,
  QUOTE_MAX_LENGTH: ANNOTATION_QUOTE_MAX, COMMENT_MAX_LENGTH: ANNOTATION_COMMENT_MAX } =
  window.MojianAnnotationTools || {};
// 节奏曲线 / 本章提及（rhythm-tools.js）与全书搜索 / 替换预览（search-tools.js）：
// 纯函数只读入参、内部排除回收站章，chapterIndex 为 novel.chapters 原始下标，
// 传完整章节数组，点击按原始下标 + 章节 id 复核跳章（与健康/用词/叙事一致）。
const { rhythmCurve, chapterMentions } = window.MojianRhythmTools || {};
const { searchBook, searchNotes, replacePreview, highlightSegments,
  pushSearchHistory, clearSearchHistory } = window.MojianSearchTools || {};
// 叙事体检扩展（storycheck-tools.js）：开头钩子/情绪曲线/章纲落实，纯函数只读入参、绝不改稿。
// chapterIndex 是 novel.chapters 原始下标（模块内部排除回收站），传完整章节数组，
// 点击跳章时按原始下标 + 章节 id 复核（与叙事体检/节奏曲线一致）。
const { storycheckReport, OPENING_LABELS: STORYCHECK_OPENING_LABELS,
  EMOTION_LABELS: STORYCHECK_EMOTION_LABELS } = window.MojianStorycheckTools || {};
// 人物出场矩阵 / 章节字数体检（cast-tools.js）：纯函数只读入参、绝不改稿。
// 传完整章节数组 + 设定卡：模块内部排除回收站，chapterIndex 为原始下标，
// 点击跳章时按原始下标 + 章节 id 复核（与叙事体检/节奏曲线一致）。
const { castMatrix, castMatrixText, chapterWordStats, chapterWordStatsText } =
  window.MojianCastTools || {};
// 场景板 / 段落聚焦 / 选中字数（scene-tools.js）：纯函数只读入参，场景板喂当前章
// 标题+编辑器正文与设定卡（人物提及只认人物卡）；paragraphAtOffset 供段落聚焦
// 算光标所在段，selectionWords 供状态栏已选字数。模块缺失时场景板入口 toast
// 说明，段落聚焦回退本地行定位，绝不让编辑器文字隐形。
const { sceneBoard, sceneListText, paragraphAtOffset, selectionWords } =
  window.MojianSceneTools || {};
// 句段体检 / 章节衔接（sentence-tools.js）：纯函数只读入参、绝不改稿。
// 传完整章节数组（衔接另传设定卡判人物断档）：模块内部排除回收站，
// chapterIndex/fromIndex/toIndex 为原始下标，点击按原始下标 + 章节 id 复核。
// 与本地校对口径不同（整句 >80 字 / 整段 >500 字 vs 无标点停顿 >120 字 /
// 段 >800 字），界面文案已说明，避免同一处两边都报时被误认重复报错。
const { sentenceStats, chapterSeams, sentenceReportText, seamReportText } =
  window.MojianSentenceTools || {};
// 修订工作台 / 本章字数目标 / 阅读书签进度（workbench-tools.js）：纯函数只读入参、
// 内部排除回收站章，item.chapterIndex 为 novel.chapters 原始下标，传整本 novel；
// 全书统一每章目标存兼容字段 novel.defaultChapterTarget（章节自带 targetWords 优先），
// 阅读书签存兼容字段 novel.readingBookmark={chapterId,ratio,updatedAt}，随备份/同步走。
const { revisionWorkbench, workbenchText, chapterGoalProgress, bookmarkProgress,
  KINDS: WORKBENCH_KINDS, KIND_LABELS: WORKBENCH_KIND_LABELS,
  SEVERITY_LABELS: WORKBENCH_SEVERITY_LABELS } = window.MojianWorkbenchTools || {};
// 前情提要 / 地点势力 / 设定落地 / 灵感收件箱（glossary-tools.js）：纯函数只读入参、
// 内部排除回收站章，chapterIndex 为 novel.chapters 原始下标，传完整章节数组 + 设定卡，
// 点击按原始下标 + 章节 id 复核跳章。收件箱是 state 级全局兼容字段 state.inbox
// （旧数据缺失按 []），不属于任何一本书、切书不隔离；随整库备份与同步包携带。
const { recapText, placeStats, glossaryCheck, glossaryText,
  normalizeInbox, addInboxItem, removeInboxItem, sortInbox, inboxToNote } =
  window.MojianGlossaryTools || {};
// 章节看板 / 全书词云 / 选章导出（board-tools.js）：纯函数只读入参、内部排除
// 回收站章，chapterIndex 为 novel.chapters 原始下标，传整本 novel，点击按
// 原始下标 + 章节 id 复核跳章（与设定落地一致）；选章导出的 fromIndex/toIndex
// 是未删章序列下标，与起止章下拉的 value 口径一致。状态只存内存，不新增字段。
const { chapterBoard, boardText, wordCloud, selectChaptersExport } =
  window.MojianBoardTools || {};
// 数值账本 / 场景调序（ledger-tools.js）：numericLedger 传整本 novel（内部排除
// 回收站章、人物归属认人物设定卡主名+别名），chapterIndex 为 novel.chapters
// 原始下标，点击按原始下标 + 章节 id 复核跳章（与章节看板一致）；筛选重跑
// numericLedger 的 category/keyword 选项。moveScene 只对当前编辑章正文调序，
// 调序前先存历史快照（标注「场景调序前」），moved=false 只提示不改文。
const { numericLedger, ledgerText, moveScene } =
  window.MojianLedgerTools || {};
// 文风体检（stylecheck-tools.js）：写法一致 / 称谓体检 / 句式体检三项纯函数
// 只读入参、内部排除回收站章，chapterIndex 为 novel.chapters 原始下标，传整本
// novel，点击按原始下标 + 章节 id 复核跳章（与数值账本一致）；三项结果只存
// 内存、可分别运行，复制报告用 stylecheckText 合并（未运行项复制时自动补跑）。
const { consistencyCheck, appellationCheck, sentenceStyleCheck, stylecheckText } =
  window.MojianStylecheckTools || {};
// 开局与稿费（golden-tools.js）：黄金三章体检 / 我的错别字词典 / 稿费测算，
// 纯函数只读入参、内部排除回收站章，chapterIndex 为 novel.chapters 原始下标，
// 传整本 novel，点击按原始下标 + 章节 id 复核跳章（与文风体检一致）。词典文本
// 存兼容字段 novel.typoDictionary、稿费参数存 novel.royaltyParams（旧数据缺失
// 按空/作品目标默认），均为整书 JSON 的普通字段，随备份/同步包自动携带，
// 只存词典文本与数字参数本身，绝不带 API 密钥等敏感字段。
const { goldenThreeCheck, parseTypoDictionary, scanTypoDictionary,
  fixTypoDictionary, royaltyEstimate, goldenText } =
  window.MojianGoldenTools || {};
const NOTE_TYPES = ["人物", "世界观", "大纲", "灵感", "伏笔"];
const COVER_STYLES = [
  { value: "classic", label: "经典（竖排+边框印章）" },
  { value: "minimal", label: "极简（左对齐）" },
  { value: "ink", label: "水墨（晕染山水）" },
  { value: "gradient", label: "渐变（星点光晕）" }
];
function coverStyleOf(novel) {
  const s = novel && novel.coverStyle;
  return COVER_STYLES.some(x => x.value === s) ? s : "classic"; // 旧数据无 coverStyle 时默认 classic
}
// 生成封面 SVG；seed 用 novel.id 保证同一本书装饰稳定。模块缺失/异常时返回 null，调用方回退旧色块封面。
function coverSvgFor(novel, overrides = {}) {
  if (!renderCoverSvg || !novel) return null;
  try {
    return renderCoverSvg({ ...novel, ...overrides }, {
      style: coverStyleOf({ ...novel, ...overrides }),
      seed: novel.id || overrides.title || novel.title || "mojian"
    });
  } catch { return null; }
}
function coverHtml(novel) {
  const svg = coverSvgFor(novel);
  if (svg && svgToDataUrl) {
    return `<div class="cover cover-svg"><img class="cover-img" src="${esc(svgToDataUrl(svg))}" alt="《${esc(novel.title || "未命名")}》封面"></div>`;
  }
  return `<div class="cover" style="--cover:${/^#[0-9a-fA-F]{3,8}$/.test(novel.coverColor || "") ? novel.coverColor : "#7c4a2d"}">
        <span class="genre">${esc(novel.genre || "未分类")}</span>
        <h2>${esc(novel.title)}</h2>
        <span>${esc(novel.status || "连载中")}</span>
      </div>`;
}
const AI_CHECK_MODES = ["consistency", "summary", "plot-hole", "foreshadow"];
const AI_OUTLINE_SCOPES = { "outline-book": "book", "outline-next": "next-chapter" };
const STYLE_SAMPLE_MIN_WORDS = 200; // 文风样本不足此字数不附文风要求，避免指标失真
const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const fmtDate = ts => ts ? new Date(ts).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";

const THEME_COLORS = { paper: "#7c4a2d", eye: "#3f6b3a", night: "#171512", ocean: "#0b1d2e", sakura: "#a83255", ink: "#000000" };
let state = loadState();
let saveTimer = null;
let lastEditorWordCount = 0;
let wordCountBaseText = ""; // 状态栏基础字数文案（不含「已选 N 字」后缀，选区变化时拼接）

function defaultState() {
  return {
    novels: [],
    activeNovelId: null,
    activeChapterId: null,
    daily: {},
    sprintSessions: [],
    conversations: {}, // novelId -> serializeConversation 结果字符串（兼容新增，旧数据无此字段）
    unlockedAchievements: [], // 已解锁成就 id 数组（兼容新增，旧数据无此字段；解锁后不收回）
    inbox: [], // 灵感速记收件箱（全局、兼容新增，旧数据无此字段按 []；item={id,text,createdAt,tag?}）
    challenge: null, // 写作挑战 { days, totalWords, startKey } 或 null（兼容新增）
    settings: { theme: "paper", fontSize: 19, lineHeight: 1.9, indent: false, sensitiveWords: "", lastBackupAt: null, reminderEnabled: false, reminderTime: "21:00", lastRemindedKey: "", swipeChapter: true, paragraphFocus: false, typewriterScroll: false, deviceName: "", webdavUrl: "", webdavUsername: "" },
    ai: { baseUrl: "https://api.openai.com/v1", model: "", apiKey: "" }
  };
}
// 挑战计划入参校验：只保留 { days, totalWords, startKey }，非法一律回退 null（不抛错、不丢其他数据）。
function sanitizeChallenge(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const days = Math.floor(Number(raw.days));
  const totalWords = Math.floor(Number(raw.totalWords));
  const startKey = typeof raw.startKey === "string" ? raw.startKey : "";
  if (!Number.isFinite(days) || days < 1 || days > 3660) return null;
  if (!Number.isFinite(totalWords) || totalWords < 1) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startKey)) return null;
  const d = new Date(startKey + "T00:00:00Z");
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== startKey) return null;
  return { days, totalWords, startKey };
}
// 读取损坏备份信封 { savedAt, sourceKey, originalLength, truncated, raw }；无备份/备份本身损坏返回 null。
function readCorruptBackup() {
  try {
    const text = localStorage.getItem(CORRUPT_BACKUP_KEY);
    if (!text) return null;
    const data = JSON.parse(text);
    if (!data || typeof data !== "object" || typeof data.raw !== "string" || !data.raw) return null;
    return data;
  } catch { return null; }
}
// 主数据解析失败时先把原始损坏字符串备份到独立 key，再返回默认状态，
// 避免后续自动保存把损坏数据静默覆盖、稿件无从找回。只保留最近一份；
// 与已有备份内容相同则不重写（刷新/核心模块缺失时重复检测不刷时间戳）；
// 超大或配额不足时逐级截断重试（全文 → 100 万 → 25 万 → 5 万字符），
// 全部失败才放弃，并把结果记入 corruptRecovery 供页面明示，绝不静默。
function backupCorruptRaw(raw) {
  const info = { at: Date.now(), originalLength: raw.length, savedLength: 0, truncated: false, backupSaved: false };
  const existing = readCorruptBackup();
  if (existing && existing.raw === raw && !existing.truncated) {
    return { ...info, at: existing.savedAt || info.at, savedLength: raw.length, backupSaved: true };
  }
  const sizes = [...new Set([raw.length, 1000000, 250000, 50000].filter(n => n <= raw.length))];
  for (const size of sizes) {
    try {
      localStorage.setItem(CORRUPT_BACKUP_KEY, JSON.stringify({
        savedAt: info.at, sourceKey: STORAGE_KEY,
        originalLength: raw.length, truncated: size < raw.length,
        raw: raw.slice(0, size)
      }));
      info.savedLength = size;
      info.truncated = size < raw.length;
      info.backupSaved = true;
      break;
    } catch { /* 配额不足：换更小的截断长度重试 */ }
  }
  if (!info.backupSaved) console.warn("[墨间] 损坏数据备份失败（本地存储空间不足），原始长度 " + raw.length + " 字符");
  else if (info.truncated) console.warn("[墨间] 损坏数据过大，备份已截断为前 " + info.savedLength + " / " + raw.length + " 字符");
  return info;
}
// 历史快照清洗入口：坏条目（null/缺 content 等，同步/导入可能带入）会让
// renderSnapshots 抛错、整本书打不开。统一走 history-tools 纯函数；模块
// 缺失时兜底只留正文为字符串的对象条目，绝不裸用 s.content。
function snapshotsOf(chapter) {
  const raw = chapter && Array.isArray(chapter.snapshots) ? chapter.snapshots : [];
  if (normalizeSnapshots) { try { return normalizeSnapshots(raw); } catch { /* 落到兜底 */ } }
  return raw.filter(x => x && typeof x === "object" && !Array.isArray(x) && typeof x.content === "string")
    .map(x => ({ id: String(x.id || ""), time: Number(x.time) || 0, title: typeof x.title === "string" ? x.title : "", content: x.content }));
}
// 作品数组清洗：同步/导入/旧版本可能写入 null、数字、chapters 非数组等畸形条目，
// 不清洗会在 activeNovel/render 处抛错白屏、整架稿件打不开。只丢弃完全无法识别的
// 条目，能保留的书尽量保留（补 id/标题、章节与设定卡强制为对象数组），不改其他字段。
function sanitizeNovels(raw) {
  if (!Array.isArray(raw)) return [];
  const isObj = v => v && typeof v === "object" && !Array.isArray(v);
  // 重复 id 去重（首个保留、后续重生成）：否则第二章打不开、删一章/删一书误删两份
  const cleaned = raw.filter(isObj).map(n => ({
    ...n,
    id: typeof n.id === "string" && n.id ? n.id : uid(),
    title: typeof n.title === "string" && n.title ? n.title : "未命名作品",
    chapters: Array.isArray(n.chapters) ? n.chapters.filter(isObj).map(c => {
      const content = typeof c.content === "string" ? c.content : "";
      const chapter = {
        ...c,
        id: typeof c.id === "string" && c.id ? c.id : uid(),
        title: typeof c.title === "string" ? c.title : "",
        content,
        snapshots: snapshotsOf(c)
      };
      // 光标/滚动位置（兼容新增字段）：畸形值直接删掉按无记录处理，
      // 合法值钳制到当前正文长度内，避免同步/导入改短正文后光标越界
      const pos = normalizeEditorPosition
        ? normalizeEditorPosition(c, content.length)
        : null;
      if (pos) { chapter.cursorPos = pos.cursor; chapter.scrollTop = pos.scroll; }
      else { delete chapter.cursorPos; delete chapter.scrollTop; }
      return chapter;
    }) : [],
    notes: Array.isArray(n.notes) ? n.notes.filter(isObj) : []
  }));
  return dedupeNovelIds ? dedupeNovelIds(cleaned, uid) : cleaned;
}
function loadState(externalRaw) {
  let raw = null;
  if (typeof externalRaw === "string") raw = externalRaw;
  else try { raw = localStorage.getItem(STORAGE_KEY); }
  catch {
    corruptRecovery = { at: Date.now(), originalLength: 0, savedLength: 0, truncated: false, backupSaved: false, readFailed: true };
    return defaultState();
  }
  if (typeof externalRaw !== "string") lastKnownStorageRaw = raw;
  if (!raw) return defaultState();
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("本地数据结构损坏");
    const base = defaultState();
    const settings = { ...base.settings, ...(parsed.settings || {}) };
    if (typeof settings.sensitiveWords !== "string") settings.sensitiveWords = "";
    if (typeof settings.lastBackupAt !== "number" || !Number.isFinite(settings.lastBackupAt)) settings.lastBackupAt = null;
    settings.reminderEnabled = !!settings.reminderEnabled;
    if (!/^\d{1,2}:\d{2}$/.test(settings.reminderTime || "")) settings.reminderTime = "21:00";
    if (typeof settings.lastRemindedKey !== "string") settings.lastRemindedKey = "";
    if (typeof settings.swipeChapter !== "boolean") settings.swipeChapter = true; // 旧数据无此字段默认开
    // 段落聚焦 / 打字机滚动兼容字段：旧数据无此字段默认关，不改变现有体验
    if (typeof settings.paragraphFocus !== "boolean") settings.paragraphFocus = false;
    if (typeof settings.typewriterScroll !== "boolean") settings.typewriterScroll = false;
    // 同步兼容字段：设备名/WebDAV 地址/用户名（非敏感）；密码绝不存 settings/localStorage
    ["deviceName", "webdavUrl", "webdavUsername"].forEach(k => { if (typeof settings[k] !== "string") settings[k] = ""; });
    if (!THEME_COLORS[settings.theme]) settings.theme = "paper";
    return {
      ...base, ...parsed,
      settings,
      ai: { ...base.ai, ...(parsed.ai || {}) },
      novels: sanitizeNovels(parsed.novels),
      daily: parsed.daily || {},
      sprintSessions: Array.isArray(parsed.sprintSessions) ? parsed.sprintSessions.slice(-100) : [],
      // 对话按书存序列化字符串；只保留字符串值，损坏条目在读取时再校验丢弃
      conversations: parsed.conversations && typeof parsed.conversations === "object" && !Array.isArray(parsed.conversations)
        ? Object.fromEntries(Object.entries(parsed.conversations).filter(([, v]) => typeof v === "string")) : {},
      // 成就只保留字符串 id 并去重；未知 id 在评估时会被 goal-tools 忽略
      unlockedAchievements: Array.isArray(parsed.unlockedAchievements)
        ? [...new Set(parsed.unlockedAchievements.filter(id => typeof id === "string" && id))] : [],
      challenge: sanitizeChallenge(parsed.challenge),
      // 收件箱只做数组兜底、原样保留，清洗在读取/写入时走 normalizeInbox，不无操作改数据
      inbox: Array.isArray(parsed.inbox) ? parsed.inbox : []
    };
  } catch {
    if (typeof externalRaw === "string") return null; // 另一窗口写坏的数据：拒绝采纳/合并，本窗口稿件原样保留
    // 解析/结构损坏：先备份原始字符串再以默认状态启动，页面加载后明示（见 notifyCorruptRecovery）
    corruptRecovery = backupCorruptRaw(raw);
    return defaultState();
  }
}
let saveFailureNotified = false;
let savePending = false; // 有防抖中的未落盘修改（切后台/关页时据此立即 flush）
let positionDirty = false; // 光标/滚动位置已变但还没随任何一次保存落盘
let quotaWarnedLevel = 0; // 0 未提醒 / 1 接近上限 / 2 非常接近（每会话每档只提醒一次）
const QUOTA_WARN_CHARS = 3000000; // localStorage 常见配额约 5MB(UTF-16)，序列化超 300 万字符即预警
const QUOTA_CRITICAL_CHARS = 4000000;
function saveState(immediate = false) {
  $("#saveState") && ($("#saveState").textContent = "保存中…");
  clearTimeout(saveTimer);
  savePending = true;
  const write = () => {
    savePending = false;
    let serialized = "";
    try {
      // 多窗口防覆盖：盘上已被别的窗口改过（与本窗口已知版本不同）时先合并
      // 再写，绝不用本窗口旧状态整包覆盖另一窗口的新稿。正在编辑的章以
      // 本窗口为准（mergeExternalState 口径），合并后明示用户。
      const diskRaw = localStorage.getItem(STORAGE_KEY);
      if (diskRaw && diskRaw !== lastKnownStorageRaw && mergeExternalState) {
        const external = loadState(diskRaw);
        if (external) {
          state = mergeExternalState(state, external, { activeChapterId: state.activeChapterId });
          showAlertBanner("multiTabMergeBanner",
            "🪟 检测到另一个墨间窗口也修改了稿件，已自动合并两边内容（正在编辑的章以本窗口为准，另一窗口新建的书/章都保留）。若看到已删章节复活，删掉即可；建议只在一个窗口写作。");
        }
      }
      serialized = JSON.stringify(state);
      localStorage.setItem(STORAGE_KEY, serialized);
      lastKnownStorageRaw = serialized;
    } catch (err) {
      // 配额溢出/隐私模式：绝不抛错打断写作，也绝不假装已保存——
      // 状态栏明示失败 + 横幅提醒先导出备份/清理历史快照，只提醒一次防刷屏。
      const el = $("#saveState"); if (el) el.textContent = "⚠️ 保存失败：本地空间不足";
      if (!saveFailureNotified) {
        saveFailureNotified = true;
        showAlertBanner("saveFailureBanner",
          "⚠️ 自动保存失败：浏览器本地存储空间不足或被拦截，最新修改还没有存下来。请立刻导出 JSON 备份，并到统计页「数据健康」清理历史快照或删除不需要的作品，腾出空间后继续写作会自动恢复保存。");
        toast("保存失败：本地空间不足，请先导出备份");
      }
      return false;
    }
    positionDirty = false; // 本次落盘已包含最新光标/滚动位置
    if (saveFailureNotified) {
      saveFailureNotified = false;
      const banner = document.getElementById("saveFailureBanner");
      if (banner) banner.remove();
      toast("自动保存已恢复");
    }
    const el = $("#saveState"); if (el) el.textContent = "已自动保存 " + new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
    // 配额预警：保存成功但已接近上限时提前提醒备份/清理，别等保存失败才发现
    const level = serialized.length >= QUOTA_CRITICAL_CHARS ? 2 : serialized.length >= QUOTA_WARN_CHARS ? 1 : 0;
    if (level > quotaWarnedLevel) {
      quotaWarnedLevel = level;
      showAlertBanner("quotaWarnBanner",
        level === 2
          ? "⚠️ 本地存储已非常接近上限，继续写作可能保存失败。请立刻导出 JSON 备份，并到统计页「数据健康」清理历史快照或删除不需要的作品。"
          : "⚠️ 本地存储已用掉大半（稿件与历史快照较多）。建议尽快导出 JSON 备份，并留意统计页「数据健康」的占用提示。");
    }
    return true;
  };
  if (immediate) return write();
  saveTimer = setTimeout(write, 350);
  return true;
}
function toast(msg) {
  const el = $("#toast"); el.textContent = msg; el.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => el.hidden = true, 2600);
}
// 顶部警示横幅（核心模块缺失 / 损坏恢复）：DOM 就绪后插入 body 顶部，
// 可关闭、可带操作按钮；移动端自动换行不溢出（.alert-banner）。
function showAlertBanner(id, text, action) {
  const insert = () => {
    if (!document.body || document.getElementById(id)) return;
    const banner = document.createElement("div");
    banner.id = id;
    banner.className = "alert-banner";
    banner.setAttribute("role", "alert");
    const span = document.createElement("span");
    span.textContent = text;
    banner.appendChild(span);
    if (action) {
      const btn = document.createElement("button");
      btn.className = "btn small primary";
      btn.textContent = action.label;
      btn.onclick = action.onClick;
      banner.appendChild(btn);
    }
    const close = document.createElement("button");
    close.className = "btn small ghost";
    close.textContent = "知道了";
    close.onclick = () => banner.remove();
    banner.appendChild(close);
    document.body.insertBefore(banner, document.body.firstChild);
  };
  if (document.body) insert();
  else document.addEventListener("DOMContentLoaded", insert, { once: true });
}
function showCoreLoadError() {
  showAlertBanner("coreLoadErrorBanner",
    "⚠️ 核心模块加载失败，请刷新或检查网络。你的稿件仍保存在本浏览器中，未被修改；刷新成功后即可继续写作。");
}
// 导出损坏备份的原始文本（数据健康区按钮与损坏恢复横幅共用）
function exportCorruptBackup() {
  const backup = readCorruptBackup();
  if (!backup) return toast("没有可导出的损坏备份");
  const stamp = new Date(backup.savedAt || Date.now()).toISOString().slice(0, 16).replace(/[:T]/g, "-");
  download(`墨间-损坏数据备份-${stamp}.txt`, backup.raw, "text/plain;charset=utf-8");
  toast(backup.truncated
    ? "损坏备份已导出（注意：因数据过大/空间不足，备份只保留了前一部分）"
    : "损坏备份已导出（原始文本，可发给开发者或自行抢救正文）");
}
// 本次加载刚发生损坏恢复时明示：横幅（可直接导出）+ toast，绝不静默以空书架启动。
function notifyCorruptRecovery() {
  if (!corruptRecovery) return;
  const info = corruptRecovery;
  let text;
  if (info.readFailed) {
    text = "⚠️ 无法读取本浏览器的本地稿件数据（可能被浏览器拦截），已以空书架启动。请检查浏览器是否允许本站使用本地存储，刷新后重试；不要清除浏览器数据。";
  } else if (info.backupSaved && info.truncated) {
    text = "⚠️ 检测到本地稿件数据损坏，已把原始数据备份到本浏览器（因数据过大/空间不足只保留了前一部分），并以空书架启动。点「导出损坏备份」下载原始文本抢救正文；之后也可在打开一本书后到统计页「数据健康」导出。损坏备份不会被自动保存覆盖。";
  } else if (info.backupSaved) {
    text = "⚠️ 检测到本地稿件数据损坏，已把原始数据完整备份到本浏览器，并以空书架启动。点「导出损坏备份」下载原始文本抢救正文；之后也可在打开一本书后到统计页「数据健康」导出。损坏备份不会被自动保存覆盖。";
  } else {
    text = "⚠️ 检测到本地稿件数据损坏，但本地存储空间不足、原始数据备份失败，已以空书架启动。请先不要清除浏览器数据，尽量腾出空间后刷新重试，或联系开发者抢救。";
  }
  showAlertBanner("corruptRecoveryBanner", text,
    info.backupSaved ? { label: "导出损坏备份", onClick: exportCorruptBackup } : null);
  toast("本地数据损坏，已处理并显示说明（见页面顶部）");
}
function activeNovel() { return state.novels.find(n => n.id === state.activeNovelId) || null; }
/* 章节回收站：chapter.trashed=true 为已删（旧数据无此字段=未删，兼容新增）。
   回收站章节不计入字数/搜索/投稿导出/洞察/AI 上下文：引用处统一走 liveChapters，
   需整书对象的纯函数（导出/洞察/AI 检查/打印/分享/阅读时长）传 liveNovelView 浅拷贝。
   例外：JSON 备份（整库/单本）是备份不是投稿，整本带走含回收站章。 */
const isTrashed = c => !!(c && c.trashed);
function liveChapters(n) { return (n && Array.isArray(n.chapters) ? n.chapters : []).filter(c => !isTrashed(c)); }
// 删除当前章后的落点（chapter-tools chapterAfterRemoval）：下一章优先、无则上一章，
// 不再一律跳回第一章丢位置。模块缺失时回退旧口径（存活第一章），无存活返回 null。
function pickChapterAfterRemoval(beforeIds, afterIds, activeId) {
  if (chapterAfterRemoval) {
    try { return chapterAfterRemoval(beforeIds, afterIds, activeId); } catch { /* 落到兜底 */ }
  }
  const after = Array.isArray(afterIds) ? afterIds : [];
  return after.length ? after[0] : null;
}
function trashedChapters(n) { return (n && Array.isArray(n.chapters) ? n.chapters : []).filter(isTrashed); }
function liveNovelView(n) { return n ? { ...n, chapters: liveChapters(n) } : n; }
function ensureLiveChapter(n) {
  if (!Array.isArray(n.chapters)) n.chapters = [];
  if (!liveChapters(n).length) n.chapters.push(newChapter(1));
  return liveChapters(n)[0];
}
function activeChapter() {
  const n = activeNovel(); if (!n) return null;
  const live = liveChapters(n);
  return live.find(c => c.id === state.activeChapterId) || live[0] || null;
}
const chapterWordsCache = new WeakMap(); // chapter -> { content, words }，仅内存
function chapterWords(chapter) {
  if (!chapter || typeof chapter !== "object") return wordCount(chapter && chapter.content);
  const content = chapter.content || "";
  const hit = chapterWordsCache.get(chapter);
  if (hit && hit.content === content) return hit.words;
  const words = wordCount(content);
  chapterWordsCache.set(chapter, { content, words });
  return words;
}
function novelWords(n) { return liveChapters(n).reduce((s, c) => s + chapterWords(c), 0); }
function applySettings() {
  document.body.dataset.theme = state.settings.theme;
  document.body.classList.toggle("indent", !!state.settings.indent);
  document.documentElement.style.setProperty("--font-size", state.settings.fontSize + "px");
  document.documentElement.style.setProperty("--line-height", state.settings.lineHeight);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = THEME_COLORS[state.settings.theme] || THEME_COLORS.paper;
}

function render() {
  applySettings();
  updateInboxBadge();
  const novel = activeNovel();
  document.body.classList.toggle("in-editor", !!novel);
  $("#shelfView").hidden = !!novel;
  $("#editorView").hidden = !novel;
  $("#brandSub").textContent = novel ? novel.title : "全平台写小说";
  if (novel) renderEditor(); else renderShelf();
}

function renderBackupBanner() {
  const banner = $("#backupBanner"); if (!banner) return;
  if (!backupStatus || !state.novels.length) { banner.hidden = true; return; }
  const st = backupStatus(state.settings.lastBackupAt, Date.now());
  banner.hidden = !st.shouldRemind;
  if (st.shouldRemind) $("#backupBannerText").textContent = "💾 " + st.message;
}
function markBackedUp() {
  state.settings.lastBackupAt = Date.now();
  saveState(true); renderBackupBanner();
}
function exportAllBackup() {
  // JSON 是备份不是投稿导出：整本带走（含回收站章与 trashed 标记），
  // 恢复后回收站原样回来；此前走 liveNovelView 静默剔除回收站章。
  const trashedCount = state.novels.reduce((s, n) => s + trashedChapters(n).length, 0);
  download("墨间-全部作品备份.json", JSON.stringify({ app: "mojian-novel-writer", version: 1, exportedAt: new Date().toISOString(), novels: state.novels, inbox: inboxItems() }, null, 2), "application/json");
  markBackedUp();
  toast(`全部备份已导出（不含 API Key${trashedCount ? `，含回收站 ${trashedCount} 章` : ""}）`);
}
/* ---------- 新手引导 ---------- */
let onboardingForceShow = false;
function markOnboardingSeen() { try { localStorage.setItem(ONBOARDING_SEEN_KEY || "mojian-onboarding-seen", String(Date.now())); } catch { /* 忽略 */ } }
function dismissOnboarding() { onboardingForceShow = false; markOnboardingSeen(); const c = $("#onboardingCard"); if (c) c.hidden = true; }
function showOnboarding(force) { onboardingForceShow = !!force; renderOnboarding(); const c = $("#onboardingCard"); if (c && !c.hidden) c.scrollIntoView({ block: "nearest" }); }
function renderOnboarding() {
  let card = $("#onboardingCard");
  const seen = (() => { try { return localStorage.getItem(ONBOARDING_SEEN_KEY || "mojian-onboarding-seen"); } catch { return null; } })();
  const show = onboardingForceShow || (shouldShowOnboarding ? shouldShowOnboarding({ novelCount: state.novels.length, seenFlag: seen }) : false);
  if (!show) { if (card) card.hidden = true; return; }
  if (!card) {
    card = document.createElement("section");
    card.id = "onboardingCard"; card.className = "onboarding-card card";
    card.setAttribute("aria-label", "新手引导");
    const empty = $("#emptyShelf");
    if (empty && empty.parentNode) empty.parentNode.insertBefore(card, empty); else return;
  }
  const steps = ONBOARDING_STEPS || [];
  card.hidden = false;
  card.innerHTML = `<div class="onboarding-head"><h2 class="onboarding-title">三步开始写你的小说</h2><button type="button" class="onboarding-close" id="btnOnboardingClose" aria-label="跳过引导">✕</button></div>
    <div class="onboarding-steps">${steps.map((st, i) => `<div class="onboarding-step"><span class="onboarding-step-num">${i + 1}</span><div><div class="onboarding-step-title">${esc(st.title)}</div><p class="onboarding-step-text">${esc(st.body)}</p></div></div>`).join("")}</div>
    <div class="onboarding-actions"><button type="button" class="onboarding-btn primary" id="btnOnboardingStart">${esc(steps[0] ? steps[0].actionLabel : "新建第一本书")}</button><button type="button" class="onboarding-btn ghost" id="btnOnboardingSkip">跳过，我自己来</button></div>`;
  $("#btnOnboardingClose").onclick = dismissOnboarding;
  $("#btnOnboardingSkip").onclick = dismissOnboarding;
  $("#btnOnboardingStart").onclick = () => { dismissOnboarding(); novelForm(); };
}
function renderShelf() {
  renderBackupBanner();
  const totalWords = state.novels.reduce((s, n) => s + novelWords(n), 0);
  const today = state.daily[todayKey()] || 0;
  $("#heroStats").innerHTML = `
    <div class="stat-chip"><b>${state.novels.length}</b><span>部作品</span></div>
    <div class="stat-chip"><b>${totalWords.toLocaleString()}</b><span>总字数</span></div>
    <div class="stat-chip"><b>${esc(today.toLocaleString())}</b><span>今日已写</span></div>`;
  const q = $("#shelfSearch").value.trim().toLowerCase();
  const statusFilter = $("#shelfStatusFilter") ? $("#shelfStatusFilter").value : "all";
  const sortBy = $("#shelfSort") ? $("#shelfSort").value : "updated";
  // 状态筛选 + 排序走 shelfFilterSort（返回带 words/chapterCount 的浅拷贝，不改原数组）；
  // 关键词仍按原有口径在 UI 层过滤（含章节正文），避免搜索范围缩小。
  let list = shelfFilterSort
    ? shelfFilterSort(state.novels, { status: statusFilter, sortBy })
    : state.novels.slice();
  list = list.filter(n => !q || [n.title, n.genre, n.intro,
    ...liveChapters(n).flatMap(c => [c.title, c.content]),
    ...(n.notes || []).flatMap(x => [x.title, x.content])].join("\n").toLowerCase().includes(q));
  $("#emptyShelf").hidden = state.novels.length !== 0;
  renderOnboarding();
  $("#novelGrid").innerHTML = list.map(n => `
    <article class="novel-card card">
      ${coverHtml(n)}
      <div class="novel-body">
        <p>${esc(n.intro || "暂无简介，点开后可在作品设置里补充。")}</p>
        <div class="meta-line">${esc(n.genre || "未分类")} · ${esc(n.status || "连载中")} · ${(n.chapterCount != null ? n.chapterCount : liveChapters(n).length)} 章 · ${(n.words != null ? n.words : novelWords(n)).toLocaleString()} 字 · 更新于 ${fmtDate(n.updatedAt)}</div>
        ${deadlineLineHtml(n)}
        <div class="row wrap">
          <button class="btn primary" data-open-novel="${esc(n.id)}">继续写作</button>
          <button class="btn ghost" data-read-novel="${esc(n.id)}">📖 阅读</button>
          <button class="btn ghost" data-edit-novel="${esc(n.id)}">设置</button>
          <button class="btn ghost" data-duplicate-novel="${esc(n.id)}" title="整书复制一份（含章节、设定卡、修订待办、正文批注、字数目标、阅读书签与回收站，全部 id 重新生成）">复制整书</button>
          <button class="btn ghost danger" data-delete-novel="${esc(n.id)}">删除</button>
        </div>
      </div>
    </article>`).join("") || (state.novels.length ? `<p class="hint">没有符合当前筛选/搜索的作品，换个状态或清空搜索看看。</p>` : "");
  $$("[data-open-novel]").forEach(b => b.onclick = () => openNovel(b.dataset.openNovel));
  $$("[data-read-novel]").forEach(b => b.onclick = () => openReader(b.dataset.readNovel));
  $$("[data-edit-novel]").forEach(b => b.onclick = () => novelForm(state.novels.find(n => n.id === b.dataset.editNovel)));
  $$("[data-duplicate-novel]").forEach(b => b.onclick = () => duplicateNovel(b.dataset.duplicateNovel));
  $$("[data-delete-novel]").forEach(b => b.onclick = () => confirmModal("删除作品", "这部作品的全部章节、设定卡和快照都会从本浏览器删除，无法恢复。建议先导出 JSON 备份。", () => {
    state.novels = state.novels.filter(n => n.id !== b.dataset.deleteNovel);
    if (bookmarkKey) { // 旧版独立书签记录一并清掉，不留孤儿
      const key = bookmarkKey(b.dataset.deleteNovel);
      if (key) { try { localStorage.removeItem(key); } catch { /* 忽略 */ } }
    }
    if (state.conversations) delete state.conversations[b.dataset.deleteNovel];
    delete aiResultStash[b.dataset.deleteNovel];
    if (chatState.novelId === b.dataset.deleteNovel) { chatState.generation++; chatState.novelId = null; chatState.conv = null; }
    if (state.activeNovelId === b.dataset.deleteNovel) state.activeNovelId = null;
    saveState(true); render(); toast("作品已删除");
  }));
}

function openNovel(id, chapterId) {
  const n = state.novels.find(x => x.id === id); if (!n) return;
  ensureLiveChapter(n);
  const live = liveChapters(n);
  state.activeNovelId = id;
  state.activeChapterId = chapterId && live.some(c => c.id === chapterId) ? chapterId : (n.lastChapterId && live.some(c => c.id === n.lastChapterId) ? n.lastChapterId : live[0].id);
  saveState(true); render();
  document.body.classList.remove("show-chapters", "show-tools");
}
function newChapter(num, title, content = "") {
  // outline/summary 为兼容新增字段（章纲/摘要），旧数据无此字段时按空字符串看待
  return { id: uid(), title: title || `第${num}章`, content, status: "draft", outline: "", summary: "", updatedAt: Date.now(), snapshots: [] };
}
// 新建章节继承分卷：拆章传被拆章（同卷），追加建章不传（继承最后一章未删章所在卷）。
// 此前四条建章路径都不带 volumeId，有分卷的书新章掉进「未分卷」组排到所有卷之前。
// 无卷/来源未分卷/孤儿引用时不写字段，保持旧数据形态。须在新章入列前调用。
function applyInheritedVolume(novel, chapter, sourceChapter) {
  if (!novel || !chapter || !inheritedVolumeId) return chapter;
  const volumeId = inheritedVolumeId(novel.chapters, novel.volumes, sourceChapter);
  if (volumeId != null) chapter.volumeId = volumeId;
  return chapter;
}

function renderEditor() {
  const novel = activeNovel(); if (!novel) return;
  ensureLiveChapter(novel);
  let chapter = activeChapter();
  state.activeChapterId = chapter.id; novel.lastChapterId = chapter.id;
  const chapterSwitched = undoChapterId !== chapter.id;
  // 切章/切书/首次打开：覆盖正文前先把旧章光标/滚动记下来，
  // 正文同步完（函数末尾）再恢复新章上次的位置
  if (chapterSwitched) { captureEditorPosition(); editorShownChapterId = chapter.id; }
  $("#novelTitleSide").textContent = novel.title;
  const live = liveChapters(novel);
  $("#novelMetaSide").textContent = `${novel.genre || "未分类"} · ${live.length} 章 · ${novelWords(novel).toLocaleString()} 字`;
  const trashBtn = $("#btnTrash");
  if (trashBtn) trashBtn.textContent = `🗑 回收站 (${trashedChapters(novel).length})`;
  const today = state.daily[todayKey()] || 0, goal = novel.dailyGoal || 2000;
  $("#dailyProgressText").textContent = `${today.toLocaleString()} / ${goal.toLocaleString()} 字`;
  $("#dailyProgressBar").style.width = Math.min(100, goal ? today / goal * 100 : 0) + "%";

  // 批量模式只属于当前作品：切书自动退出并清空选择，避免跨书误操作
  if (batchMode && batchNovelId !== novel.id) { batchMode = false; batchSelected.clear(); batchAnchorId = null; }
  if (batchMode) { // 选择集只保留仍存在的未删章（删除/合并后自动收敛）
    const liveIds = new Set(live.map(c => c.id));
    [...batchSelected].forEach(id => { if (!liveIds.has(id)) batchSelected.delete(id); });
  }
  const batchBtn = $("#btnBatchToggle");
  if (batchBtn) {
    batchBtn.textContent = batchMode ? "✕ 退出批量" : "☑ 批量操作";
    batchBtn.setAttribute("aria-pressed", String(batchMode));
  }
  renderBatchBar(novel);
  // 目录：有卷时按卷折叠分组（未分卷在前），无卷保持平铺；章节行/批量/拖拽逻辑见分卷区
  $("#chapterList").innerHTML = chapterListHtml(novel, chapter, live);
  bindChapterList(novel);

  // 标题与正文/章纲/摘要同口径：切章强制同步。否则在标题框里按
  // Alt+↑/↓ 切章或 Ctrl+Enter 新建章时焦点还在标题框，框里留着上一章
  // 标题，随后一打字 touchChapter 就把旧标题写进新章、覆盖新章标题。
  if (chapterSwitched || document.activeElement !== $("#chapterTitle")) $("#chapterTitle").value = chapter.title;
  // 切章时强制同步编辑器正文（即使焦点还在编辑器里，如 Alt+↑/↓ 切章），并重置撤销栈与自动快照基线
  if (chapterSwitched || document.activeElement !== $("#editor")) $("#editor").value = chapter.content;
  if (chapterSwitched) seedUndo(chapter); else refreshUndoButtons();
  $("#chapterStatus").value = chapter.status || "draft";
  // 章纲/摘要输入框：切章强制同步，编辑中（焦点在框内）不回写以免打断输入
  const outlineEl = $("#chapterOutline"), summaryEl = $("#chapterSummary");
  if (outlineEl && (chapterSwitched || document.activeElement !== outlineEl)) outlineEl.value = chapter.outline || "";
  if (summaryEl && (chapterSwitched || document.activeElement !== summaryEl)) summaryEl.value = chapter.summary || "";
  const covLine = $("#outlineCoverageLine");
  if (covLine) {
    const cov = chapterOutlineStats ? chapterOutlineStats(novel.chapters) : null;
    covLine.textContent = cov && cov.total
      ? `章纲覆盖 ${cov.outlinePercent}%（${cov.outlineCount}/${cov.total}）· 摘要覆盖 ${cov.summaryPercent}%（${cov.summaryCount}/${cov.total}），缺失清单在统计页`
      : "";
  }
  lastEditorWordCount = wordCount($("#editor").value);
  updateWordCount();
  renderNotes(); renderSnapshots(); renderStats(); renderSprintStats(); updateAiHint();
  renderChapterCharacters(); updateMarkerBadge(); updateTodoBadge(); updateAnnotationBadge();
  updateWorkbenchBadge();
  if (templateNovelId !== novel.id) { templateNovelId = novel.id; renderAiTemplateVars(); }
  syncAiResultForNovel(novel);
  updateAiTokenEstimate();
  syncSensitiveWordsInput();
  if (proofreadState.novelId && proofreadState.novelId !== novel.id) resetProofread();
  if (healthState.novelId && healthState.novelId !== novel.id) resetHealth();
  if (worduseState.novelId && worduseState.novelId !== novel.id) resetWorduse();
  if (narrativeState.novelId && narrativeState.novelId !== novel.id) resetNarrative();
  if (rhythmState.novelId && rhythmState.novelId !== novel.id) resetRhythm();
  if (storycheckState.novelId && storycheckState.novelId !== novel.id) resetStorycheck();
  if (castState.novelId && castState.novelId !== novel.id) resetCast();
  if (sentenceState.novelId && sentenceState.novelId !== novel.id) resetSentence();
  if (placeState.novelId && placeState.novelId !== novel.id) resetPlace();
  if (glossaryState.novelId && glossaryState.novelId !== novel.id) resetGlossary();
  if (boardState.novelId && boardState.novelId !== novel.id) resetChapterBoard();
  if (wordCloudState.novelId && wordCloudState.novelId !== novel.id) resetWordCloud();
  if (ledgerState.novelId && ledgerState.novelId !== novel.id) resetLedger();
  if (stylecheckState.novelId && stylecheckState.novelId !== novel.id) resetStylecheck();
  syncGoldenInputs(novel); // 开局与稿费：切书重置结果并加载该书词典/稿费参数（内部按书 id 判断）
  syncSelectExportOptions(novel);
  if (inspirationState.novelId && inspirationState.novelId !== novel.id) resetInspiration();
  if ($("#tab-chat") && $("#tab-chat").classList.contains("active")) renderChat();
  if ($("#tab-insight").classList.contains("active")) renderInsight();
  applyEditorModes(false); // 段落聚焦镜像 / 打字机留白与当前章正文同步（默认关时仅隐藏镜像）
  if (chapterSwitched) restoreEditorPosition(chapter); // 回到本章上次写到的位置
}
// 全书统一每章字数目标（兼容字段 novel.defaultChapterTarget，旧数据缺失/非法按未设）
function defaultChapterTargetOf(novel) {
  const n = Math.floor(Number(novel && novel.defaultChapterTarget));
  return Number.isFinite(n) && n > 0 ? n : 0;
}
// 本章目标进度：章节自带 targetWords 优先，缺失用全书统一目标；
// 正文以编辑器当前内容为准（未落盘的输入也计入差额）。模块缺失时本地兜底同口径。
function chapterGoalOf(novel, chapter) {
  const content = $("#editor") ? $("#editor").value : (chapter && chapter.content) || "";
  const fallback = defaultChapterTargetOf(novel);
  if (chapterGoalProgress) {
    try { return chapterGoalProgress({ content, targetWords: chapter && chapter.targetWords }, fallback); }
    catch { /* 落到下方兜底 */ }
  }
  const words = wordCount(content);
  const own = Math.floor(Number(chapter && chapter.targetWords));
  const target = (Number.isFinite(own) && own > 0 ? own : 0) || fallback;
  if (!target) return { words, target: null, remaining: null, percent: null, reached: false };
  return {
    words, target, remaining: Math.max(0, target - words),
    percent: Math.min(100, Math.round(words / target * 1000) / 10), reached: words >= target
  };
}
function updateWordCount() {
  const novel = activeNovel();
  const chapter = activeChapter();
  const goal = chapterGoalOf(novel, chapter);
  let goalText = "";
  if (goal.target) {
    goalText = ` / 目标 ${goal.target.toLocaleString()} 字`
      + (goal.reached
        ? (goal.words > goal.target ? `，已达标（超出 ${(goal.words - goal.target).toLocaleString()} 字）` : "，已达标 🎉")
        : `，还差 ${goal.remaining.toLocaleString()} 字（${goal.percent}%）`);
  }
  wordCountBaseText = `本章 ${goal.words.toLocaleString()} 字` + goalText
    + (novel ? ` · 全书 ${novelWords(novel).toLocaleString()} 字` : "");
  // 状态栏进度条：有目标才显示，达标变色；无目标隐藏不占位
  const wrap = $("#chapterGoalProgress"), bar = $("#chapterGoalBar");
  if (wrap && bar) {
    wrap.hidden = !goal.target;
    if (goal.target) {
      bar.style.width = goal.percent + "%";
      wrap.classList.toggle("reached", !!goal.reached);
      wrap.title = `本章目标 ${goal.target.toLocaleString()} 字，已完成 ${goal.percent}%`
        + (goal.reached ? "，已达标" : `，还差 ${goal.remaining.toLocaleString()} 字`);
    }
  }
  updateSelectionWordsDisplay(); // 有选区时在基础文案后拼「已选 N 字」，无选区恢复原显示
}
/* ---------- 场景板 / 段落聚焦 / 打字机滚动 / 选中字数（scene-tools） ----------
   段落聚焦镜像层方案：textarea 无法淡化部分文本，故在编辑器下垫一层同字体/
   字号/行高/内边距/换行规则的 backdrop（#editorMirror），宽度按 editor.clientWidth
   同步以避开滚动条占位，滚动用 transform 跟随 scrollTop/scrollLeft；聚焦开启时
   textarea 文字透明、只留光标与选区底色，镜像层当前段正常色、其余 opacity 淡化。
   输入法组合期间临时恢复原文显示（composing 类），避免拼音组合串被透明字隐藏。
   打字机滚动复用镜像层测光标行位置（Range 取光标在镜像文本中的矩形），
   上下留白 = min(编辑区高度/2, 480px) 经 --editor-pad-y 同时作用于两层，
   小编辑区留白随高度封顶、正文不会被推出可视区。两开关默认关、存 settings
   兼容字段 paragraphFocus/typewriterScroll，可同时开。镜像只在任一开关开启时
   维护（rAF 合并、正文与当前段未变不重建），关闭时完全不介入现有体验。 */
const editorModeState = { raf: 0, lastText: null, lastStart: -1, lastEnd: -1, padY: 22 };
const paragraphFocusOn = () => !!(state.settings && state.settings.paragraphFocus);
const typewriterOn = () => !!(state.settings && state.settings.typewriterScroll);
function editorLineHeightPx() {
  const fs = Number(state.settings && state.settings.fontSize) || 19;
  const lh = Number(state.settings && state.settings.lineHeight) || 1.9;
  return Math.max(1, fs * lh);
}
// 光标所在段范围：优先 scene-tools 的 paragraphAtOffset；模块缺失时按行回退，
// 保证聚焦开启时镜像层永远有当前段、文字绝不隐形。
function currentParagraphRange(text, caret) {
  if (paragraphAtOffset) {
    try {
      const p = paragraphAtOffset(text, caret);
      if (p && Number.isFinite(p.start) && Number.isFinite(p.end)) {
        return { start: Math.max(0, Math.min(p.start, text.length)), end: Math.max(0, Math.min(p.end, text.length)) };
      }
    } catch { /* 落到下方回退 */ }
  }
  const pos = Math.max(0, Math.min(Number(caret) || 0, text.length));
  let start = text.lastIndexOf("\n", Math.max(0, pos - 1)) + 1;
  let end = text.indexOf("\n", pos); if (end < 0) end = text.length;
  while (start < end && /\s/.test(text[start])) start++;
  while (end > start && /\s/.test(text[end - 1])) end--;
  return { start, end: Math.max(start, end) };
}
function syncMirrorTransform() {
  const editor = $("#editor"), inner = $("#editorMirrorInner");
  if (!editor || !inner) return;
  inner.style.transform = `translate(${-(editor.scrollLeft || 0)}px, ${-(editor.scrollTop || 0)}px)`;
}
function syncMirrorGeometry() {
  const editor = $("#editor"), mirror = $("#editorMirror");
  if (!editor || !mirror) return;
  if (editor.clientWidth) mirror.style.width = editor.clientWidth + "px";
  if (editor.clientHeight) mirror.style.height = editor.clientHeight + "px";
  mirror.style.top = (editor.offsetTop || 0) + "px";
  mirror.style.left = (editor.offsetLeft || 0) + "px";
  syncMirrorTransform();
}
// 维护镜像文本：任一开关开启才显示/测量；正文与当前段范围未变时不重建 DOM，
// 光标在同一段内移动零成本。返回 { text, caret, start, end } 供打字机测行。
function buildEditorMirror() {
  const editor = $("#editor"), mirror = $("#editorMirror"), inner = $("#editorMirrorInner");
  if (!editor || !mirror || !inner) return null;
  if (!paragraphFocusOn() && !typewriterOn()) { mirror.hidden = true; return null; }
  mirror.hidden = false;
  mirror.classList.toggle("measure-only", !paragraphFocusOn()); // 只打字机时镜像仅测量、不显示
  const text = editor.value || "";
  const caret = editor.selectionStart == null ? text.length : editor.selectionStart;
  const range = currentParagraphRange(text, caret);
  if (text !== editorModeState.lastText || range.start !== editorModeState.lastStart || range.end !== editorModeState.lastEnd) {
    editorModeState.lastText = text; editorModeState.lastStart = range.start; editorModeState.lastEnd = range.end;
    // 三段拼回原文（before/current/after 逐字对应），末尾零宽字符保证末行高度；
    // 全部经 esc 转义，正文里的 < > & 不会突破镜像层。
    inner.innerHTML =
      `<span class="mirror-dim">${esc(text.slice(0, range.start))}</span>` +
      `<span class="mirror-current">${esc(text.slice(range.start, range.end))}</span>` +
      `<span class="mirror-dim">${esc(text.slice(range.end))}</span>` +
      `<span class="mirror-dim">\u200b</span>`;
  }
  syncMirrorGeometry();
  return { text, caret, start: range.start, end: range.end };
}
// 光标行在正文坐标中的 Y（距编辑区内容顶）：优先用 Range 量镜像文本中光标处
// 的矩形（自动含自动换行）；量不到时按逻辑行估算兜底。
function measureCaretY(info) {
  const editor = $("#editor"), mirror = $("#editorMirror"), inner = $("#editorMirrorInner");
  const lineH = editorLineHeightPx();
  try {
    if (inner && mirror && document.createRange && inner.childNodes && inner.childNodes.length >= 3) {
      const spans = [info.start, info.end - info.start, info.text.length - info.end];
      let node = null, offset = 0, acc = 0;
      for (let i = 0; i < 3; i++) {
        if (info.caret <= acc + spans[i] || i === 2) {
          node = inner.childNodes[i] && inner.childNodes[i].firstChild;
          offset = Math.max(0, Math.min(info.caret - acc, spans[i]));
          break;
        }
        acc += spans[i];
      }
      if (node) {
        const range = document.createRange();
        range.setStart(node, offset); range.setEnd(node, offset);
        const rects = range.getClientRects ? range.getClientRects() : null;
        const rect = (rects && rects[0]) || (range.getBoundingClientRect && range.getBoundingClientRect());
        const mirrorRect = mirror.getBoundingClientRect && mirror.getBoundingClientRect();
        if (rect && mirrorRect && (rect.height || rect.top !== mirrorRect.top)) {
          return rect.top - mirrorRect.top + (editor.scrollTop || 0);
        }
      }
    }
  } catch { /* 落到下方估算 */ }
  const linesBefore = info.text.slice(0, info.caret).split("\n").length - 1;
  return editorModeState.padY + linesBefore * lineH;
}
function centerCaretTypewriter(info) {
  const editor = $("#editor");
  if (!editor || !info || !typewriterOn()) return;
  if (editor.selectionStart !== editor.selectionEnd) return; // 选文本时不抢滚动
  if (!editor.clientHeight) return;
  const caretY = measureCaretY(info);
  const target = caretY + editorLineHeightPx() / 2 - editor.clientHeight / 2;
  const maxScroll = Math.max(0, (editor.scrollHeight || 0) - editor.clientHeight);
  const next = Math.max(0, Math.min(target, maxScroll));
  if (Math.abs(next - (editor.scrollTop || 0)) > 2) editor.scrollTop = next;
  syncMirrorTransform();
}
function syncEditorModesNow(center) {
  const info = buildEditorMirror();
  if (center && info) centerCaretTypewriter(info);
}
// rAF 合并高频事件（输入/选区变化/拖选），一帧最多重建一次镜像；无 rAF 时同步执行。
function scheduleEditorModes(center) {
  if (typeof requestAnimationFrame !== "function") { syncEditorModesNow(center); return; }
  if (editorModeState.raf) return;
  editorModeState.raf = requestAnimationFrame(() => {
    editorModeState.raf = 0;
    syncEditorModesNow(true);
  });
}
// 应用开关状态到 DOM：聚焦类、打字机留白（按编辑区高度封顶，最大 480px，
// 小编辑区留白随之缩小、正文不被推出可视区）、镜像同步。
function applyEditorModes(center) {
  const wrap = $("#editorWrap"), editor = $("#editor");
  if (!wrap || !editor) return;
  wrap.classList.toggle("focus-on", paragraphFocusOn());
  wrap.classList.toggle("typewriter-on", typewriterOn());
  const pad = typewriterOn() && editor.clientHeight
    ? Math.max(22, Math.min(Math.floor(editor.clientHeight / 2), 480)) : 22;
  if (pad !== editorModeState.padY) {
    editorModeState.padY = pad;
    wrap.style.setProperty("--editor-pad-y", pad + "px");
  }
  syncEditorModesNow(!!center);
}
function toggleParagraphFocus() {
  state.settings.paragraphFocus = !paragraphFocusOn();
  saveState(true); applyEditorModes(false);
  toast(state.settings.paragraphFocus ? "段落聚焦已开启：只高亮光标所在段（Alt+F 关闭）" : "段落聚焦已关闭");
}
function toggleTypewriterScroll() {
  state.settings.typewriterScroll = !typewriterOn();
  saveState(true); applyEditorModes(true);
  toast(state.settings.typewriterScroll ? "打字机滚动已开启：当前行保持在编辑区中央（Alt+T 关闭）" : "打字机滚动已关闭");
}
// 状态栏已选字数：有选区拼「已选 N 字」（selectionWords 去空白口径），无选区恢复原显示。
function updateSelectionWordsDisplay() {
  const el = $("#wordCount"), editor = $("#editor");
  if (!el || !editor) return;
  const base = wordCountBaseText || el.textContent || "";
  const s = editor.selectionStart, e = editor.selectionEnd;
  if (s != null && e != null && e > s) {
    const selected = (editor.value || "").slice(s, e);
    const n = selectionWords ? selectionWords(selected) : wordCount(selected);
    el.textContent = `${base} · 已选 ${n.toLocaleString()} 字`;
  } else {
    el.textContent = base;
  }
}
function bindEditorModes() {
  const editor = $("#editor"), wrap = $("#editorWrap");
  if (!editor || !wrap || editor._modesBound) return;
  editor._modesBound = true;
  editor.addEventListener("input", () => scheduleEditorModes(true));
  editor.addEventListener("scroll", () => { syncMirrorTransform(); captureEditorPositionSoon(); }, { passive: true });
  editor.addEventListener("compositionstart", () => { editorComposing = true; wrap.classList.add("composing"); });
  editor.addEventListener("compositionend", () => {
    editorComposing = false;
    wrap.classList.remove("composing");
    scheduleEditorModes(true);
    syncEditorAfterComposition(); // 上屏文本进撤销栈/计字数/落盘（组合中被守卫跳过）
  });
  document.addEventListener("selectionchange", () => {
    if (document.activeElement !== editor) return;
    updateSelectionWordsDisplay();
    scheduleEditorModes(true);
    captureEditorPositionSoon();
  });
  if (typeof window !== "undefined" && window.addEventListener) {
    window.addEventListener("resize", () => applyEditorModes(false));
  }
  if (typeof ResizeObserver === "function") {
    // 编辑器尺寸变化（窗口缩放/专注模式/拖拽 resize）时同步镜像几何与留白封顶
    new ResizeObserver(() => applyEditorModes(false)).observe(editor);
  }
}
/* 场景板弹窗：当前章按分隔线拆场，每场卡片显示字数/段落/对话占比/出场人物/
   首尾句/提醒徽标；「定位」关弹窗并在编辑器选中该场（startOffset/endOffset），
   「复制场景清单」复制 sceneListText。每场另有「上移/下移」调序（首场无上移、
   末场无下移，禁用呈现）：调序只动当前编辑章，先存标注「场景调序前」的历史
   快照再用 ledger-tools 的 moveScene 整块互换相邻场景、写回编辑器并刷新场景板，
   分隔行留在原位；moved=false（越界/单场）只提示不改文、不存快照。 */
function sceneBoardModal() {
  const novel = activeNovel(), chapter = activeChapter();
  if (!novel || !chapter) return;
  if (!sceneBoard || !sceneListText) return toast("场景工具模块未加载，请刷新页面后重试");
  touchChapter(); // 先同步编辑器正文与标题，拆场才准
  const title = $("#chapterTitle").value || chapter.title || "";
  const board = sceneBoard({ title, content: $("#editor").value }, novel.notes || []);
  const sum = board.summary || { sceneCount: 0, totalWords: 0, avgSceneWords: 0, dialogueRatio: 0, separatorCount: 0 };
  const pct = r => { const p = Math.round((Number(r) || 0) * 1000) / 10; return (p % 1 === 0 ? String(Math.round(p)) : String(p)) + "%"; };
  const sceneTotal = (board.scenes || []).length;
  const cards = (board.scenes || []).map(scene => {
    const chars = (scene.characters || []).map(c => `${esc(c.name)}×${c.count}`).join("、");
    const flags = (scene.flags || []).map(f =>
      `<span class="badge scene-flag" title="${esc(f.message || f.label)}">${esc(f.label)}</span>`).join("");
    const flagMsgs = (scene.flags || []).map(f => `<p class="scene-flag-msg">${esc(f.message || "")}</p>`).join("");
    const isFirst = scene.index <= 0, isLast = scene.index >= sceneTotal - 1;
    return `<article class="scene-card">
      <div class="scene-card-head"><h4>第 ${scene.index + 1} 场</h4>
        <span class="badge">${scene.words.toLocaleString()} 字</span>
        <span class="scene-card-actions">
          <button class="btn small ghost" data-scene-move-up="${scene.index}"${isFirst ? " disabled" : ""} aria-label="把第 ${scene.index + 1} 场上移" title="${isFirst ? "已经是第一场，不能再上移" : "与上一场互换顺序（调序前自动存历史快照）"}">↑ 上移</button>
          <button class="btn small ghost" data-scene-move-down="${scene.index}"${isLast ? " disabled" : ""} aria-label="把第 ${scene.index + 1} 场下移" title="${isLast ? "已经是最后一场，不能再下移" : "与下一场互换顺序（调序前自动存历史快照）"}">↓ 下移</button>
          <button class="btn small ghost" data-scene-locate="${scene.index}">定位</button>
        </span></div>
      <p class="scene-meta">${scene.paragraphs} 段 · 对话占比 ${pct(scene.dialogueRatio)} · 出场人物：${chars || "无（未匹配到人物设定卡）"}</p>
      ${scene.firstSentence ? `<p class="scene-sentence"><b>首句</b> ${esc(scene.firstSentence)}</p>` : ""}
      ${scene.lastSentence && scene.lastSentence !== scene.firstSentence ? `<p class="scene-sentence"><b>末句</b> ${esc(scene.lastSentence)}</p>` : ""}
      ${flags ? `<div class="scene-flags">${flags}</div>${flagMsgs}` : ""}
    </article>`;
  }).join("");
  const noSeparatorHint = sum.sceneCount === 1 && !sum.separatorCount
    ? `<p class="hint">本章没有场景分隔符，整章算一场。在转场处单独一行写 <b>***</b>（或 ---、【场景二】）即可分场，场景板会逐场统计。</p>` : "";
  const body = `
    <p class="scene-summary">共 ${sum.sceneCount} 场 · ${sum.totalWords.toLocaleString()} 字 · 平均每场 ${sum.avgSceneWords} 字 · 对话占比 ${pct(sum.dialogueRatio)} · 分隔行 ${sum.separatorCount} 处</p>
    ${(board.hints || []).length ? `<ul class="scene-hints">${board.hints.map(h => `<li>${esc(h)}</li>`).join("")}</ul>` : ""}
    ${noSeparatorHint}
    ${sceneTotal > 1 ? `<p class="hint">点每场的「↑ 上移 / ↓ 下移」可与相邻场景互换顺序（分隔行留在原位作位置标签）；调序前会自动存一份标注「场景调序前」的历史快照，可在「历史」页签恢复，也可撤销。</p>` : ""}
    <div class="row wrap"><button class="btn small primary" id="btnSceneCopyList">复制场景清单</button></div>
    ${cards ? `<div class="scene-list">${cards}</div>` : `<p class="hint">本章暂无正文，暂无场景。写下正文后可用 *** 分场，再打开场景板逐场检查。</p>`}`;
  openModal(`场景板${title ? " · " + title : ""}`, body, [{ label: "关闭", onClick: closeModal }]);
  const copyBtn = $("#btnSceneCopyList");
  if (copyBtn) copyBtn.onclick = () => copyText(sceneListText(board, title), "场景清单已复制");
  $$("[data-scene-locate]").forEach(btn => btn.onclick = () => {
    const scene = (board.scenes || [])[Number(btn.dataset.sceneLocate)];
    if (!scene) return;
    closeModal();
    selectInEditor(scene.startOffset, scene.endOffset); // 选中该场文本并滚动可见
    syncEditorModesNow(false);
    updateSelectionWordsDisplay();
  });
  // 调序按钮绑定打开弹窗时的章节 id：切章后旧弹窗按钮绝不误改新章（状态随弹窗重开重置）
  $$("[data-scene-move-up]").forEach(btn => btn.onclick = () =>
    moveSceneInBoard(chapter.id, Number(btn.dataset.sceneMoveUp), "up"));
  $$("[data-scene-move-down]").forEach(btn => btn.onclick = () =>
    moveSceneInBoard(chapter.id, Number(btn.dataset.sceneMoveDown), "down"));
}
/* 场景调序：只对当前编辑章操作。先 touchChapter 同步编辑器最新正文，用
   moveScene 试算——moved=false（越界/单场/非法）只提示、绝不改文也不存快照；
   可调时先存标注「场景调序前」的历史快照（addSnapshot 取编辑器调序前正文），
   再把新正文写回编辑器（pushUndo 可一步撤销、字数变化不计今日量），落盘后
   重开场景板刷新场序。切章后 chapterId 对不上直接拒绝，提示重开场景板。 */
function moveSceneInBoard(chapterId, sceneIndex, direction) {
  const novel = activeNovel(), chapter = activeChapter();
  if (!novel || !chapter) return;
  if (chapter.id !== chapterId) return toast("当前章节已切换，请重新打开场景板再调序");
  if (!moveScene) return toast("场景调序模块未加载，请刷新页面后重试");
  touchChapter(); // 先同步编辑器正文与标题，调序才准
  let result;
  try { result = moveScene($("#editor").value, sceneIndex, direction); }
  catch (err) { return toast("场景调序失败：" + (err && err.message ? err.message : err)); }
  if (!result || !result.moved)
    return toast(direction === "up" ? "已经是第一场，不能再上移" : "已经是最后一场，不能再下移");
  addSnapshot(chapter, true, "场景调序前"); // 快照取编辑器里的调序前正文
  $("#editor").value = result.text;
  pushUndo("scene-move");
  lastEditorWordCount = wordCount(result.text); // 调序不增减字数，不计今日写作量
  touchChapter(); saveState(true);
  syncEditorModesNow(false);
  updateSelectionWordsDisplay();
  sceneBoardModal(); // 刷新场景板场序（内部再 touchChapter 同步，字数差为 0）
  toast(`已把第 ${result.fromIndex + 1} 场${direction === "up" ? "上移" : "下移"}到第 ${result.toIndex + 1} 场，调序前版本已存历史快照（标注「场景调序前」）`);
}
/* ---------- 章节拖拽排序（HTML5 draggable；触摸端保留 ↑↓ 按钮） ---------- */
let dragChapterId = null;
function bindChapterDrag(novel) {
  $$("[data-drag-chapter]").forEach(item => {
    item.addEventListener("dragstart", e => {
      dragChapterId = item.dataset.dragChapter;
      item.classList.add("dragging");
      if (e.dataTransfer) { e.dataTransfer.effectAllowed = "move"; try { e.dataTransfer.setData("text/plain", dragChapterId); } catch { /* 忽略 */ } }
    });
    item.addEventListener("dragend", () => {
      dragChapterId = null;
      $$(".chapter-item").forEach(x => x.classList.remove("dragging", "drop-before", "drop-after"));
    });
    item.addEventListener("dragover", e => {
      if (!dragChapterId || dragChapterId === item.dataset.dragChapter) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
      const rect = item.getBoundingClientRect();
      const after = rect.height ? (e.clientY - rect.top) > rect.height / 2 : false;
      item.classList.toggle("drop-after", after);
      item.classList.toggle("drop-before", !after);
      item.dataset.dropAfter = after ? "1" : "";
    });
    item.addEventListener("dragleave", () => item.classList.remove("drop-before", "drop-after"));
    item.addEventListener("drop", e => {
      e.preventDefault();
      const targetId = item.dataset.dragChapter;
      const after = item.dataset.dropAfter === "1";
      const draggedId = dragChapterId;
      dragChapterId = null;
      if (!draggedId || draggedId === targetId) return;
      const live = liveChapters(novel);
      const from = live.findIndex(c => c.id === draggedId);
      if (from < 0) return;
      const [moved] = live.splice(from, 1);
      let to = live.findIndex(c => c.id === targetId);
      if (to < 0) return;
      if (after) to += 1;
      live.splice(to, 0, moved);
      // 写回底层数组的未删章槽位，回收站章位置保持不变
      let k = 0;
      novel.chapters = novel.chapters.map(c => isTrashed(c) ? c : live[k++]);
      novel.updatedAt = Date.now(); saveState(true); render(); toast("章节顺序已更新");
    });
  });
}

/* ---------- 章节回收站 ---------- */
function trashModal() {
  const novel = activeNovel(); if (!novel) return;
  const trashed = trashedChapters(novel).slice().sort((a, b) => (b.trashedAt || 0) - (a.trashedAt || 0));
  const body = trashed.length ? `
    <p class="hint">回收站里的章节不计入字数、搜索、投稿导出、洞察与 AI 上下文（JSON 备份会带上它们，恢复后仍在回收站）。恢复后回到原位置；彻底删除无法恢复。勾选多章可批量恢复。</p>
    <div class="row wrap">
      <button class="btn small ghost" id="btnTrashSelectAll">全选</button>
      <button class="btn small primary" id="btnTrashBatchRestore" disabled>批量恢复所选 (0)</button>
    </div>
    <div class="trash-list">${trashed.map(c => `
      <article class="note-card">
        <label class="row trash-check-row"><input type="checkbox" data-trash-check="${esc(c.id)}" aria-label="选择回收站章节「${esc(c.title || "未命名章节")}」"> <h4>${esc(c.title || "未命名章节")}</h4></label>
        <small>${wordCount(c.content).toLocaleString()} 字${c.trashedAt ? ` · 删除于 ${fmtDate(c.trashedAt)}` : ""}</small>
        <p>${esc((c.content || "").slice(0, 90))}${(c.content || "").length > 90 ? "…" : ""}</p>
        <div class="row wrap">
          <button class="btn small primary" data-restore-chapter="${esc(c.id)}">恢复</button>
          <button class="btn small ghost danger" data-purge-chapter="${esc(c.id)}">彻底删除</button>
        </div>
      </article>`).join("")}</div>`
    : `<p class="hint">回收站是空的。删除的章节会先来到这里，可以恢复或彻底删除。</p>`;
  openModal(`回收站 (${trashed.length})`, body, [
    ...(trashed.length ? [{ label: "清空回收站", danger: true, onClick: () => confirmModal("清空回收站", `回收站里 ${trashed.length} 章将全部彻底删除，无法恢复。确定清空吗？`, () => {
      novel.chapters = liveChapters(novel);
      ensureLiveChapter(novel);
      novel.updatedAt = Date.now(); saveState(true); render(); toast("回收站已清空");
    }) }] : []),
    { label: "关闭", onClick: closeModal }
  ]);
  // 批量恢复（batch-tools batchRestore）：勾选集仅弹窗内内存，恢复后刷新弹窗
  const trashSelected = new Set();
  const syncTrashBatchBtn = () => {
    const btn = $("#btnTrashBatchRestore");
    if (btn) { btn.disabled = !trashSelected.size; btn.textContent = `批量恢复所选 (${trashSelected.size})`; }
  };
  $$("[data-trash-check]").forEach(box => box.onchange = () => {
    if (box.checked) trashSelected.add(box.dataset.trashCheck); else trashSelected.delete(box.dataset.trashCheck);
    syncTrashBatchBtn();
  });
  const trashAllBtn = $("#btnTrashSelectAll");
  if (trashAllBtn) trashAllBtn.onclick = () => {
    const allChecked = trashSelected.size === trashed.length;
    trashSelected.clear();
    if (!allChecked) trashed.forEach(c => trashSelected.add(c.id));
    $$("[data-trash-check]").forEach(box => box.checked = trashSelected.has(box.dataset.trashCheck));
    syncTrashBatchBtn();
  };
  const trashBatchBtn = $("#btnTrashBatchRestore");
  if (trashBatchBtn) trashBatchBtn.onclick = () => {
    if (!trashSelected.size || !batchRestore) return;
    const result = batchRestore(novel.chapters, [...trashSelected]);
    novel.chapters = result.chapters;
    novel.updatedAt = Date.now(); saveState(true); render();
    toast(result.report.message);
    trashModal(); // 刷新列表（空了也显示空状态）
  };
  $$("[data-restore-chapter]").forEach(b => b.onclick = () => {
    const target = novel.chapters.find(c => c.id === b.dataset.restoreChapter);
    if (!target) return;
    delete target.trashed; delete target.trashedAt;
    novel.updatedAt = Date.now(); saveState(true); render(); toast(`已恢复「${target.title || "未命名章节"}」`);
    trashModal(); // 刷新列表（空了也显示空状态）
  });
  $$("[data-purge-chapter]").forEach(b => b.onclick = () => {
    const target = novel.chapters.find(c => c.id === b.dataset.purgeChapter);
    if (!target) return;
    confirmModal("彻底删除", `「${target.title || "未命名章节"}」将从本浏览器彻底删除（含历史快照），无法恢复。确定吗？`, () => {
      novel.chapters = novel.chapters.filter(c => c.id !== target.id);
      ensureLiveChapter(novel);
      novel.updatedAt = Date.now(); saveState(true); render(); toast("已彻底删除");
      if (trashedChapters(novel).length) trashModal();
    });
  });
}

/* ---------- 章节批量操作（batch-tools.js） ----------
   批量模式仅内存状态，不持久化；选择集存章节 id。所有批量函数纯函数返回新 chapters，
   写回 novel.chapters 后统一修正 activeChapterId（当前章被合并/删除时切到合并章或相邻存活章）。
   回收站章在底层数组中的下标不变（模块保证），目录只列未删章。 */
let batchMode = false;
let batchNovelId = null;
const batchSelected = new Set();
let batchAnchorId = null; // Shift 连选锚点

function toggleBatchMode() {
  const novel = activeNovel(); if (!novel) return;
  if (!batchSetStatus) return toast("批量操作模块未加载，请刷新页面后重试");
  batchMode = !batchMode;
  batchNovelId = batchMode ? novel.id : null;
  batchSelected.clear(); batchAnchorId = null;
  render();
  toast(batchMode ? "已进入批量模式：勾选章节（Shift 点击连选），再点上方操作" : "已退出批量模式");
}
function toggleBatchSelect(novel, id, shiftKey) {
  if (shiftKey && batchAnchorId && batchAnchorId !== id && selectRange) {
    selectRange(novel.chapters, batchAnchorId, id).forEach(x => batchSelected.add(x));
  } else {
    if (batchSelected.has(id)) batchSelected.delete(id); else batchSelected.add(id);
    batchAnchorId = id;
  }
  render();
}
function renderBatchBar(novel) {
  const bar = $("#batchBar"); if (!bar) return;
  bar.hidden = !batchMode;
  if (!batchMode) { bar.innerHTML = ""; return; }
  const live = liveChapters(novel);
  const selected = live.filter(c => batchSelected.has(c.id));
  const words = selected.reduce((s, c) => s + wordCount(c.content), 0);
  const dis = selected.length ? "" : " disabled";
  bar.innerHTML = `
    <p class="batch-count">已选 <b>${selected.length}</b> / ${live.length} 章 · 共 ${words.toLocaleString()} 字</p>
    <div class="row wrap batch-actions">
      <button class="btn small ghost" data-batch-act="all">全选</button>
      <button class="btn small ghost" data-batch-act="invert">反选</button>
      <button class="btn small ghost" data-batch-act="clear"${dis}>清空</button>
    </div>
    <div class="row wrap batch-actions">
      <button class="btn small ghost" data-batch-act="done"${dis}>标为已完成</button>
      <button class="btn small ghost" data-batch-act="draft"${dis}>标为草稿</button>
      <button class="btn small ghost" data-batch-act="up"${dis}>上移</button>
      <button class="btn small ghost" data-batch-act="down"${dis}>下移</button>
    </div>
    <div class="row wrap batch-actions">
      <button class="btn small ghost" data-batch-act="export-txt"${dis}>导出所选 TXT</button>
      <button class="btn small ghost" data-batch-act="export-md"${dis}>导出所选 Markdown</button>
      <button class="btn small ghost" data-batch-act="merge"${selected.length >= 2 ? "" : " disabled"}>合并所选为一章</button>
      <button class="btn small ghost danger" data-batch-act="trash"${dis}>移入回收站</button>
    </div>
    ${volumeToolsReady() && volumesOf(novel).length ? `<div class="row wrap batch-actions batch-volume-row">
      <select id="batchVolumeSelect" aria-label="把所选章节归入哪一卷" ${selected.length ? "" : "disabled"}>
        <option value="">归入：未分卷</option>
        ${volumesOf(novel).map(v => `<option value="${esc(v.id)}">归入：${esc(v.title)}</option>`).join("")}
      </select>
      <button class="btn small ghost" id="btnBatchAssignVolume"${dis}>批量归卷</button>
    </div>` : ""}`;
  $$("[data-batch-act]", bar).forEach(b => b.onclick = () => runBatchAction(novel, b.dataset.batchAct));
  const batchAssignBtn = $("#btnBatchAssignVolume", bar);
  if (batchAssignBtn) batchAssignBtn.onclick = () => {
    const sel = $("#batchVolumeSelect", bar);
    assignChaptersToVolume(novel, live.filter(c => batchSelected.has(c.id)).map(c => c.id), sel ? sel.value : "");
  };
}
// 写回批量结果并修正当前章：mergedId 优先（当前章在合并来源里时切到合并章），
// 否则当前章已删/不存在时落到相邻存活章（下一章优先，不再跳回第一章丢位置）；
// 删光时自动补一章空章（与单章删除一致）。
function applyBatchResult(novel, result, opts = {}) {
  const prevActiveId = state.activeChapterId;
  const liveBeforeBatch = liveChapters(novel).map(c => c.id); // 写回前记序列，算相邻落点
  novel.chapters = result.chapters;
  ensureLiveChapter(novel);
  const live = liveChapters(novel);
  const sourceIds = (result.report && result.report.sourceIds) || [];
  if (result.mergedId && live.some(c => c.id === result.mergedId)
      && (sourceIds.includes(prevActiveId) || !live.some(c => c.id === prevActiveId))) {
    state.activeChapterId = result.mergedId;
  } else if (!live.some(c => c.id === state.activeChapterId)) {
    state.activeChapterId = pickChapterAfterRemoval(liveBeforeBatch, live.map(c => c.id), prevActiveId) || live[0].id;
  }
  novel.lastChapterId = state.activeChapterId;
  novel.updatedAt = Date.now();
  if (opts.clearSelection) { batchSelected.clear(); batchAnchorId = null; }
  if (opts.forceEditorSync) undoChapterId = null; // 正文在同一章 id 下变了，强制同步编辑器并重置撤销栈
  saveState(true); render();
  if (result.report && result.report.message) toast(result.report.message);
}
function runBatchAction(novel, act) {
  const live = liveChapters(novel);
  const ids = live.filter(c => batchSelected.has(c.id)).map(c => c.id); // 书序
  if (act === "all") { live.forEach(c => batchSelected.add(c.id)); render(); return; }
  if (act === "invert") {
    live.forEach(c => batchSelected.has(c.id) ? batchSelected.delete(c.id) : batchSelected.add(c.id));
    render(); return;
  }
  if (act === "clear") { batchSelected.clear(); batchAnchorId = null; render(); return; }
  if (!ids.length) return toast("先勾选要操作的章节");
  touchChapter(); // 先同步编辑器最新正文/章纲/摘要，批量结果才准
  if (act === "done" || act === "draft") {
    applyBatchResult(novel, batchSetStatus(novel.chapters, ids, act));
  } else if (act === "up" || act === "down") {
    applyBatchResult(novel, batchMove(novel.chapters, ids, act));
  } else if (act === "export-txt" || act === "export-md") {
    const format = act === "export-md" ? "markdown" : "txt";
    const result = batchExportText(novel.chapters, ids, novel.title, { format });
    download(result.fileName, result.text, format === "markdown" ? "text/markdown;charset=utf-8" : "text/plain;charset=utf-8");
    toast(result.report.message);
  } else if (act === "trash") {
    const titles = live.filter(c => batchSelected.has(c.id)).map(c => `「${c.title || "未命名章节"}」`);
    confirmModal("批量移入回收站",
      `将把 ${ids.length} 章移入回收站：${titles.slice(0, 8).join("、")}${titles.length > 8 ? ` 等 ${titles.length} 章` : ""}。回收站章不计入字数、搜索与导出，之后可在目录底部「回收站」里恢复；为保证至少保留一章未删，全选时第一章会自动保留。`,
      () => applyBatchResult(novel, batchTrash(novel.chapters, ids), { clearSelection: true }));
  } else if (act === "merge") {
    if (ids.length < 2) return toast("合并至少要选 2 章");
    const titles = live.filter(c => batchSelected.has(c.id)).map(c => `「${c.title || "未命名章节"}」`);
    confirmModal("合并所选章节",
      `将按书序把 ${ids.length} 章合并为一章：${titles.slice(0, 8).join("、")}${titles.length > 8 ? ` 等 ${titles.length} 章` : ""}。合并章保留第一章的标题，其余章移入回收站（可恢复）；合并前会为每一章存一份「合并前快照」，可在「历史」里查看。`,
      () => applyBatchResult(novel, mergeSelectedChapters(novel.chapters, ids),
        { clearSelection: true, forceEditorSync: true }));
  }
}

/* ---------- 分卷（volume-tools.js） ----------
   数据：novel.volumes=[{id,title,intro?}]（顺序即卷序）+ chapter.volumeId（空/缺省=未分卷），
   均为兼容新增字段。展示一律走 normalizeVolumes/groupChaptersByVolume 的内存清洗结果
   （孤儿 volumeId 按未分卷显示）；只有用户实际做分卷操作时才把清洗后的 volumes 与
   chapters 写回保存，不因打开页面就改数据。折叠状态只存内存（按作品+卷 id），不落盘。
   目录分组只影响显示顺序：章节在 novel.chapters 中的原始顺序不变，拖拽/↑↓ 仍按未删章
   书序交换（与平铺时一致），归卷不移动章节位置。 */
const collapsedVolumeKeys = new Set(); // `${novelId}|${volumeId}`，未分卷组用空串
function volumeToolsReady() {
  return !!(normalizeVolumes && groupChaptersByVolume && assignChapterVolume && createVolume
    && renameVolume && deleteVolume && moveVolume && volumeStats && exportWithVolumes
    && splitIntoVolumes && volumeOutline);
}
// 清洗后的卷表（内存视图）：旧数据无 volumes / 非数组 / 含坏项都安全回退
function volumesOf(novel) {
  if (!novel || !normalizeVolumes) return [];
  try { return normalizeVolumes(novel.volumes, novel.chapters).volumes; } catch { return []; }
}
function volumeKeyOf(novel, volumeId) { return novel.id + "|" + (volumeId == null ? "" : String(volumeId)); }
// 单章行 HTML：平铺与分组共用。liveIndex 为未删章书序下标（↑↓ 禁用判断），
// volumes 非空且非批量模式时行内多一个「归入卷」下拉（当前归属选中，孤儿按未分卷）。
function chapterItemHtml(novel, c, liveIndex, liveCount, activeChapterId, volumes) {
  const title = esc(c.title || "未命名章节");
  const currentVolumeId = volumes.some(v => String(v.id) === String(c.volumeId)) ? String(c.volumeId) : "";
  return `
    <div class="chapter-item ${c.id === activeChapterId ? "active" : ""}${batchMode && batchSelected.has(c.id) ? " batch-selected" : ""}" ${batchMode ? "" : `draggable="true" data-drag-chapter="${esc(c.id)}" title="拖拽排序（触摸端可用 ↑↓；归卷不改变章节顺序）"`}>
      ${batchMode ? `<input type="checkbox" class="batch-check" data-batch-check="${esc(c.id)}" ${batchSelected.has(c.id) ? "checked" : ""} aria-label="选择章节「${title}」（Shift 点击连选）">` : ""}
      <button class="grow" data-chapter="${esc(c.id)}" style="border:0;background:none;text-align:left;padding:0">
        <b>${title}</b>
        <small>${wordCount(c.content).toLocaleString()} 字</small>
        <span class="badge ${c.status === "done" ? "done" : ""}">${c.status === "done" ? "完成" : "草稿"}</span>
      </button>
      ${batchMode ? "" : `${volumes.length ? `<select class="chapter-volume-select" data-assign-volume="${esc(c.id)}" title="把本章归入卷（不改变章节顺序）" aria-label="把章节「${title}」归入卷">
        <option value="" ${currentVolumeId === "" ? "selected" : ""}>未分卷</option>
        ${volumes.map(v => `<option value="${esc(v.id)}" ${String(v.id) === currentVolumeId ? "selected" : ""}>${esc(v.title)}</option>`).join("")}
      </select>` : ""}
      <button class="mini-btn" data-move="${esc(c.id)}|-1" title="上移" aria-label="上移章节「${title}」" ${liveIndex === 0 ? "disabled" : ""}>↑</button>
      <button class="mini-btn" data-move="${esc(c.id)}|1" title="下移" aria-label="下移章节「${title}」" ${liveIndex === liveCount - 1 ? "disabled" : ""}>↓</button>
      <button class="mini-btn" data-del-chapter="${esc(c.id)}" title="移入回收站" aria-label="把章节「${title}」移入回收站">×</button>`}
    </div>`;
}
// 目录 HTML：无卷平铺（与原有一致）；有卷时未分卷组在前、逐卷折叠分组。
// 分组章节的原始下标由 groupChaptersByVolume 给出，换算回未删章下标供 ↑↓ 判断；
// 空的未分卷组不显示，空卷保留标题行（方便确认卷还在）。
function chapterListHtml(novel, chapter, live) {
  const volumes = volumesOf(novel);
  const liveIndexById = new Map(live.map((c, i) => [c.id, i]));
  if (!volumes.length || !groupChaptersByVolume) {
    return live.map((c, i) => chapterItemHtml(novel, c, i, live.length, chapter.id, volumes)).join("");
  }
  let groups;
  try { groups = groupChaptersByVolume(novel.chapters, volumes); } catch { groups = null; }
  if (!groups) return live.map((c, i) => chapterItemHtml(novel, c, i, live.length, chapter.id, volumes)).join("");
  return groups.map(group => {
    if (group.volumeId == null && !group.chapters.length) return ""; // 空未分卷组省略
    const collapsed = collapsedVolumeKeys.has(volumeKeyOf(novel, group.volumeId));
    const rows = collapsed ? "" : group.chapters.map(({ chapter: gc }) => {
      const real = novel.chapters.find(c => c.id === gc.id) || gc; // 用真实对象渲染，字段最全
      return chapterItemHtml(novel, real, liveIndexById.get(gc.id) ?? 0, live.length, chapter.id, volumes);
    }).join("");
    return `
    <div class="volume-group">
      <button class="volume-head" data-toggle-volume="${group.volumeId == null ? "" : esc(group.volumeId)}" aria-expanded="${String(!collapsed)}" title="${collapsed ? "展开" : "折叠"}这一卷">
        <span class="volume-caret" aria-hidden="true">${collapsed ? "▸" : "▾"}</span>
        <b>${esc(group.title)}</b>
        <small>${group.liveChapterCount} 章 · ${group.wordCount.toLocaleString()} 字</small>
      </button>
      ${group.intro && !collapsed ? `<p class="volume-intro">${esc(group.intro)}</p>` : ""}
      ${rows}
      ${!collapsed && !group.chapters.length ? `<p class="hint volume-empty">这一卷还没有章节，用章节行右侧下拉或批量归卷把章节归进来。</p>` : ""}
    </div>`;
  }).join("");
}
// 目录事件绑定：跳章/勾选/↑↓/删除与原平铺逻辑一致，另加折叠与单章归卷下拉。
function bindChapterList(novel) {
  $$("[data-chapter]").forEach(b => b.onclick = e => {
    if (batchMode) { toggleBatchSelect(novel, b.dataset.chapter, e.shiftKey); return; } // 批量模式点标题=勾选，不跳章
    state.activeChapterId = b.dataset.chapter; saveState(true); render(); document.body.classList.remove("show-chapters");
  });
  $$("[data-batch-check]").forEach(box => box.onclick = e => {
    e.preventDefault(); // 勾选状态统一由 batchSelected 驱动重渲染，避免与 Shift 连选打架
    toggleBatchSelect(novel, box.dataset.batchCheck, e.shiftKey);
  });
  $$("[data-toggle-volume]").forEach(b => b.onclick = () => {
    const key = volumeKeyOf(novel, b.dataset.toggleVolume || null);
    if (collapsedVolumeKeys.has(key)) collapsedVolumeKeys.delete(key); else collapsedVolumeKeys.add(key);
    render();
  });
  $$("[data-assign-volume]").forEach(sel => sel.onchange = () => {
    assignChaptersToVolume(novel, [sel.dataset.assignVolume], sel.value);
  });
  // 上下移动：在底层数组中与相邻的未删章交换位置（回收站章位置不动；分组下同样按书序）
  $$("[data-move]").forEach(b => b.onclick = () => {
    const [id, dir] = b.dataset.move.split("|");
    const liveNow = liveChapters(novel);
    const li = liveNow.findIndex(c => c.id === id); const lj = li + Number(dir);
    if (li < 0 || lj < 0 || lj >= liveNow.length) return;
    const i = novel.chapters.indexOf(liveNow[li]), j = novel.chapters.indexOf(liveNow[lj]);
    [novel.chapters[i], novel.chapters[j]] = [novel.chapters[j], novel.chapters[i]];
    novel.updatedAt = Date.now(); saveState(true); render();
  });
  // 删除章节 = 移入回收站（可恢复）；删光时自动补一章空章
  $$("[data-del-chapter]").forEach(b => b.onclick = () => confirmModal("移入回收站", "这一章会移入回收站，不再计入字数、搜索与导出；之后可在目录底部「回收站」里恢复或彻底删除。", () => {
    touchChapter();
    const target = novel.chapters.find(c => c.id === b.dataset.delChapter);
    if (!target) return;
    const liveBeforeDelete = liveChapters(novel).map(c => c.id); // 删当前章后落相邻章要用删除前序列
    target.trashed = true; target.trashedAt = Date.now();
    const remaining = liveChapters(novel);
    if (!remaining.length) { ensureLiveChapter(novel); state.activeChapterId = liveChapters(novel)[0].id; }
    else if (state.activeChapterId === target.id) {
      state.activeChapterId = pickChapterAfterRemoval(liveBeforeDelete, remaining.map(c => c.id), target.id) || remaining[0].id;
    }
    novel.updatedAt = Date.now(); saveState(true); render(); toast("已移入回收站");
  }));
  bindChapterDrag(novel);
}
// 归卷写回：assignChapterVolume 返回深拷贝 chapters，整体替换后修正当前章仍存在即可
// （章节 id 不变，编辑器正文已由 touchChapter 同步，撤销栈不受影响）。
function assignChaptersToVolume(novel, chapterIds, volumeId) {
  if (!volumeToolsReady()) return toast("分卷模块未加载，请刷新页面后重试");
  if (!chapterIds.length) return toast("先勾选要归卷的章节");
  touchChapter();
  const target = volumeId ? String(volumeId) : null;
  if (target && !volumesOf(novel).some(v => String(v.id) === target)) return toast("这一卷不存在了，请刷新后重试");
  const result = assignChapterVolume(novel.chapters, chapterIds, target);
  novel.volumes = volumesOf(novel); // 实际操作时顺带把清洗后的卷表写回
  novel.chapters = result.chapters;
  novel.updatedAt = Date.now();
  saveState(true); render();
  const volTitle = target ? (volumesOf(novel).find(v => String(v.id) === target) || {}).title : "";
  toast(result.report.changedCount
    ? (target ? `已将 ${result.report.changedCount} 章归入「${volTitle}」` : `已将 ${result.report.changedCount} 章移出分卷（未分卷）`)
    : result.report.message);
}
// 卷管理弹窗：新建（标题+可选简介）/改名（含简介）/删除/上移下移/每卷统计/
// 快速分卷（每 N 章一卷，整表重建）/复制结构大纲。所有改动即时保存并刷新弹窗与目录。
function volumeModal() {
  const novel = activeNovel(); if (!novel) return;
  if (!volumeToolsReady()) return toast("分卷模块未加载，请刷新页面后重试");
  touchChapter();
  const volumes = volumesOf(novel);
  const stats = volumeStats(novel.chapters, volumes);
  const liveCount = liveChapters(novel).length;
  const statLine = s => `${s.chapterCount} 章 · ${s.wordCount.toLocaleString()} 字 · 占全书 ${s.wordPercent}%${s.chapterCount ? ` · 章均 ${Math.round(s.averageChapterWords).toLocaleString()} 字` : ""}${s.doneCount ? ` · 已完成 ${s.doneCount} 章` : ""}${s.trashedCount ? ` · 回收站 ${s.trashedCount} 章` : ""}`;
  const volumeRows = stats.volumes.map((s, i) => `
    <article class="note-card volume-row">
      <div class="row between volume-row-head">
        <h4>${esc(s.title)}</h4>
        <span class="row volume-row-actions">
          <button class="btn small ghost" data-volume-move="${esc(s.volumeId)}|up" ${i === 0 ? "disabled" : ""} aria-label="上移卷「${esc(s.title)}」">↑</button>
          <button class="btn small ghost" data-volume-move="${esc(s.volumeId)}|down" ${i === stats.volumes.length - 1 ? "disabled" : ""} aria-label="下移卷「${esc(s.title)}」">↓</button>
          <button class="btn small ghost" data-volume-rename="${esc(s.volumeId)}">改名</button>
          <button class="btn small ghost danger" data-volume-delete="${esc(s.volumeId)}">删除卷</button>
        </span>
      </div>
      ${s.intro ? `<p>${esc(s.intro)}</p>` : ""}
      <small>${statLine(s)}</small>
    </article>`).join("");
  openModal("分卷管理", `
    <p class="hint">把章节按卷组织：目录会按卷折叠分组（未分卷在前），导出可带卷标题。归卷只改归属、不改变章节顺序；回收站章不计入每卷章数/字数。当前共 ${stats.total.volumeCount} 卷、${stats.total.chapterCount} 章、${stats.total.wordCount.toLocaleString()} 字。</p>
    ${stats.unassigned.chapterCount || stats.unassigned.trashedCount ? `<p class="hint">未分卷：${statLine(stats.unassigned)}</p>` : ""}
    <div class="volume-list">${volumeRows || `<p class="hint">还没有卷。先在下方新建第一卷，或用「快速分卷」按每 N 章一卷自动切分。</p>`}</div>
    <h3>新建卷</h3>
    <label>卷名<input id="volNewTitle" placeholder="例如：第一卷 风起（留空自动命名）"></label>
    <label>卷简介（可选）<textarea id="volNewIntro" rows="2" placeholder="这一卷讲什么，会随带卷导出一起输出"></textarea></label>
    <div class="row wrap"><button class="btn primary" id="btnVolumeCreate">＋ 新建卷</button></div>
    <h3>快速分卷</h3>
    <p class="hint">按未删章书序每 N 章切一卷（卷名自动「第1卷、第2卷…」，之后可改名）。注意：这会整表重建分卷——现有卷与归属全部清除重排，回收站章变为未分卷。</p>
    <div class="row wrap volume-split-row">
      <label>每卷章数<input id="volSplitCount" type="number" min="1" step="1" value="50"></label>
      <button class="btn ghost" id="btnVolumeSplit">按每 N 章一卷切分（共 ${liveCount} 章）</button>
    </div>
    <h3>结构大纲</h3>
    <p class="hint">生成「卷 → 章（字数·状态·章纲摘要）」的纯文本大纲，可复制给编辑或 AI。</p>
    <div class="row wrap"><button class="btn ghost" id="btnVolumeOutline">📋 复制结构大纲</button></div>`, [
    { label: "关闭", onClick: closeModal }
  ]);
  const refresh = msg => { saveState(true); render(); volumeModal(); if (msg) toast(msg); };
  $("#btnVolumeCreate").onclick = () => {
    const title = $("#volNewTitle").value.trim();
    const intro = $("#volNewIntro").value.trim();
    const result = createVolume(volumesOf(novel), title, () => uid());
    if (intro) { const created = result.volumes.find(v => String(v.id) === String(result.volume.id)); if (created) created.intro = intro; }
    novel.volumes = result.volumes;
    novel.updatedAt = Date.now();
    refresh(result.report.message + "，在目录章节行右侧下拉或批量模式里把章节归进来");
  };
  $$("[data-volume-move]").forEach(b => b.onclick = () => {
    const [id, dir] = b.dataset.volumeMove.split("|");
    const result = moveVolume(volumesOf(novel), id, dir);
    if (!result.moved) return toast(result.report.message);
    novel.volumes = result.volumes;
    novel.updatedAt = Date.now();
    refresh(result.report.message);
  });
  $$("[data-volume-rename]").forEach(b => b.onclick = () => {
    const vol = volumesOf(novel).find(v => String(v.id) === String(b.dataset.volumeRename));
    if (!vol) return toast("这一卷不存在了，请刷新后重试");
    openModal("编辑卷", `
      <label>卷名<input id="volEditTitle" value="${esc(vol.title)}" placeholder="留空恢复默认卷名"></label>
      <label>卷简介（可选）<textarea id="volEditIntro" rows="3" placeholder="这一卷讲什么，会随带卷导出一起输出">${esc(vol.intro || "")}</textarea></label>`, [
      { label: "取消", onClick: volumeModal },
      { label: "保存", primary: true, onClick: () => {
        const result = renameVolume(volumesOf(novel), vol.id, $("#volEditTitle").value.trim());
        if (!result.report.ok) return toast(result.report.message);
        const intro = $("#volEditIntro").value.trim();
        const target = result.volumes.find(v => String(v.id) === String(vol.id));
        if (target) { if (intro) target.intro = intro; else delete target.intro; }
        novel.volumes = result.volumes;
        novel.updatedAt = Date.now();
        refresh(result.report.message);
      } }
    ]);
    setTimeout(() => { const el = $("#volEditTitle"); if (el) { el.focus(); el.select(); } }, 50);
  });
  $$("[data-volume-delete]").forEach(b => b.onclick = () => {
    const vol = volumesOf(novel).find(v => String(v.id) === String(b.dataset.volumeDelete));
    if (!vol) return toast("这一卷不存在了，请刷新后重试");
    const s = stats.volumes.find(x => String(x.volumeId) === String(vol.id));
    confirmModal("删除卷", `确定删除「${vol.title}」吗？卷内 ${s ? s.chapterCount : 0} 章不会被删除，会回到未分卷（回收站章同样回到未分卷）；章节顺序不变。`, () => {
      const result = deleteVolume(volumesOf(novel), novel.chapters, vol.id);
      if (!result.report.ok) return toast(result.report.message);
      novel.volumes = result.volumes;
      novel.chapters = result.chapters;
      collapsedVolumeKeys.delete(volumeKeyOf(novel, vol.id));
      novel.updatedAt = Date.now();
      refresh(result.report.message);
    });
  });
  $("#btnVolumeSplit").onclick = () => {
    const per = Math.floor(Number($("#volSplitCount").value));
    if (!Number.isFinite(per) || per < 1) return toast("每卷章数至少填 1");
    if (!liveCount) return toast("还没有未删章节可切分");
    const volCount = Math.ceil(liveCount / per);
    const plan = Array.from({ length: volCount }, (_, i) => ({ title: `第${i + 1}卷`, chapterCount: per }));
    confirmModal("快速分卷", `将按每 ${per} 章一卷把 ${liveCount} 章切成 ${volCount} 卷。这会整表重建分卷：现有 ${volumesOf(novel).length} 卷及其归属全部清除重排，回收站章变为未分卷。章节顺序与正文不受影响。确定切分吗？`, () => {
      const result = splitIntoVolumes(novel.chapters, plan, { idGen: () => uid() });
      novel.volumes = result.volumes;
      novel.chapters = result.chapters;
      novel.updatedAt = Date.now();
      refresh(result.report.message);
    });
  };
  $("#btnVolumeOutline").onclick = () => {
    touchChapter();
    copyText(volumeOutline(novel.chapters, volumesOf(novel)), "结构大纲已复制");
  };
}
// 带分卷导出：未分卷章排最前（不加标题行），随后逐卷输出卷名/简介/章节；回收站章不导出。
// 无卷时不硬拦：提示先分卷，并按平铺文本直接导出（文案说明清楚）。
function exportNovelWithVolumes(format) {
  const novel = activeNovel(); if (!novel) return;
  if (!volumeToolsReady()) return toast("分卷模块未加载，请刷新页面后重试");
  touchChapter();
  const volumes = volumesOf(novel);
  const result = exportWithVolumes({ ...novel, volumes }, { format });
  download(result.fileName, result.text, format === "md" ? "text/markdown;charset=utf-8" : "text/plain;charset=utf-8");
  toast(volumes.length ? result.report.message : "本书还没有分卷，已按平铺导出；点目录区「📚 分卷」可先分卷再带卷导出");
}

/* ---------- 数据健康（data-tools.js，统计页区块） ----------
   存储估算要序列化整个 state，缓存 5 秒避免统计页打开时逐字输入反复计算；
   完整性检查/修复/瘦身只在点击时跑。修复前先下载 JSON 备份（不含 API Key）。 */
let dataHealthResultHtml = "";
let storageEstimateCache = { at: 0, est: null };
function invalidateStorageEstimate() { storageEstimateCache = { at: 0, est: null }; }
function cachedStorageEstimate() {
  if (!estimateStorageSize) return null;
  if (!storageEstimateCache.est || Date.now() - storageEstimateCache.at > 5000) {
    try { storageEstimateCache = { at: Date.now(), est: estimateStorageSize(state) }; }
    catch { return null; }
  }
  return storageEstimateCache.est;
}
function dataCounts() {
  let chapters = 0, live = 0, trashed = 0, snapshots = 0;
  (state.novels || []).forEach(n => (n.chapters || []).forEach(c => {
    chapters++; if (isTrashed(c)) trashed++; else live++;
    snapshots += Array.isArray(c.snapshots) ? c.snapshots.length : 0;
  }));
  return { novels: (state.novels || []).length, chapters, live, trashed, snapshots };
}
function corruptBackupHtml() {
  const backup = readCorruptBackup();
  if (!backup) return "";
  const when = backup.savedAt ? fmtDate(backup.savedAt) : "未知时间";
  const size = backup.raw.length.toLocaleString();
  const note = backup.truncated
    ? `原始数据共 ${esc((backup.originalLength || backup.raw.length).toLocaleString())} 字符，因过大/空间不足只备份了前 ${size} 字符。`
    : `共 ${size} 字符，完整保留。`;
  return `
    <p class="hint">⚠️ 本浏览器存有一份损坏数据备份（${esc(when)} 检测到主数据损坏时自动保存，${note}）导出后可自行抢救正文或发给开发者；它不会被自动保存覆盖，只保留最近一份。</p>
    <div class="row wrap"><button class="btn small ghost" id="btnExportCorruptBackup">导出损坏备份</button></div>`;
}
function dataHealthHtml() {
  const corruptHtml = corruptBackupHtml();
  if (!estimateStorageSize) {
    // 数据工具模块缺失时平时整区不显示，但有损坏备份时仍要能导出（绝不堵死抢救入口）
    return corruptHtml ? `<h3>数据健康</h3>${corruptHtml}` : "";
  }
  const est = cachedStorageEstimate();
  const counts = dataCounts();
  const fmt = formatBytes || (n => n + " B");
  return `
    <h3>数据健康</h3>
    <div class="stats-grid">
      <div class="stat-chip"><b>${est ? fmt(est.bytes) : "—"}</b><span>本地存储占用估算${est ? `（约占参考配额 ${est.quotaPercent}%）` : ""}</span></div>
      <div class="stat-chip"><b>${counts.novels} 部 · ${counts.chapters} 章</b><span>作品 / 章节总数（未删 ${counts.live} · 回收站 ${counts.trashed}）</span></div>
      <div class="stat-chip"><b>${counts.snapshots} 份${est ? ` · ${fmt(est.snapshotBytes)}` : ""}</b><span>历史快照总数与占用</span></div>
      <div class="stat-chip"><b>${est ? esc(est.level === "ok" ? "空间充足" : est.level === "warn" ? "接近上限" : "空间告急") : "—"}</b><span>${est && est.warning ? esc(est.warning) : "存储状态（估算口径，实际配额因浏览器而异）"}</span></div>
    </div>
    <div class="row wrap">
      <button class="btn small ghost" id="btnDataCheck">完整性检查</button>
      <button class="btn small ghost" id="btnDataRepair">一键修复</button>
      <button class="btn small ghost" id="btnDataPrune">快照瘦身</button>
      <button class="btn small ghost" id="btnDataRefresh">刷新占用</button>
    </div>
    <p class="hint">完整性检查只读不改数据；一键修复会先下载修复前 JSON 备份（不含 API Key，含回收站章），再补齐缺失字段、重生成重复/缺失 id，绝不删除正文；快照瘦身保留每章最近 30 份快照（至少保留最新 1 份），执行前会确认将删除的数量。</p>
    ${corruptHtml}
    <div id="dataHealthResult">${dataHealthResultHtml}</div>`;
}
function issueListHtml(issues, cap = 50) {
  if (!issues.length) return `<p class="hint">无问题。</p>`;
  const label = { error: "错误", warn: "警告", info: "提示" };
  return `<ul class="hint-list data-issue-list">${issues.slice(0, cap).map(i =>
    `<li><span class="badge ${i.level === "error" ? "warn" : ""}">${label[i.level] || esc(i.level)}</span> ${esc(i.message)} <small>${esc(i.path)}</small></li>`).join("")}</ul>`
    + (issues.length > cap ? `<p class="hint">仅显示前 ${cap} 条，共 ${issues.length} 条。</p>` : "");
}
function runDataCheck() {
  if (!integrityReport || !validateState) return toast("数据工具模块未加载，请刷新页面后重试");
  touchChapter();
  const report = integrityReport(state);
  const validation = validateState(state);
  const c = report.counts;
  dataHealthResultHtml = `
    <p class="hint">完整性：${report.ok ? "✅ 无错误级问题" : "⚠️ 存在错误级问题，建议一键修复"} · 作品 ${c.novels} · 章节 ${c.chapters}（未删 ${c.liveChapters} / 回收站 ${c.trashedChapters}）· 设定卡 ${c.notes} · 快照 ${c.snapshots} · 空章 ${c.emptyChapters}</p>
    ${report.duplicateIds.length ? `<p class="hint">重复 id ${report.duplicateIds.length} 处；</p>` : ""}
    ${report.orphanReferences.length ? `<p class="hint">孤儿引用 ${report.orphanReferences.length} 处：${report.orphanReferences.slice(0, 10).map(o => esc(o.message || o.path || "")).join("；")}</p>` : ""}
    ${report.emptyChapters.length ? `<p class="hint">空章 ${report.emptyChapters.length} 章：${report.emptyChapters.slice(0, 10).map(e => `「${esc(e.title || "未命名章节")}」`).join("、")}${report.emptyChapters.length > 10 ? " 等" : ""}（空章只是提示，不影响数据安全）</p>` : ""}
    <h4 class="outline-sub">完整性问题（${report.issues.length}）</h4>${issueListHtml(report.issues)}
    <h4 class="outline-sub">结构校验（错误 ${validation.errorCount} · 警告 ${validation.warningCount}，警告多为可自动补齐的缺失字段）</h4>${issueListHtml(validation.issues)}`;
  renderStats();
  toast(report.ok && !validation.errorCount ? "完整性检查完成：无错误级问题" : "完整性检查完成：发现问题，详见统计页「数据健康」");
}
function downloadRepairBackup() {
  // 修复前备份：含全部作品（含回收站章）与非敏感状态，绝不含 API Key
  const stamp = todayKey() + "-" + new Date().toTimeString().slice(0, 5).replace(":", "");
  download(`墨间-修复前备份-${stamp}.json`, JSON.stringify({
    app: "mojian-novel-writer", version: 1, reason: "repair-backup",
    exportedAt: new Date().toISOString(),
    novels: state.novels, daily: state.daily, settings: state.settings,
    conversations: state.conversations, unlockedAchievements: state.unlockedAchievements,
    inbox: inboxItems(),
    challenge: state.challenge, sprintSessions: state.sprintSessions,
    activeNovelId: state.activeNovelId, activeChapterId: state.activeChapterId
  }, null, 2), "application/json");
}
function runDataRepair() {
  if (!validateState) return toast("数据工具模块未加载，请刷新页面后重试");
  touchChapter();
  const validation = validateState(state);
  if (!validation.errorCount && !validation.warningCount) {
    dataHealthResultHtml = `<p class="hint">✅ 数据结构健康，无需修复。</p>`;
    renderStats(); return toast("数据结构健康，无需修复");
  }
  confirmModal("一键修复数据",
    `检测到错误 ${validation.errorCount} 处、警告 ${validation.warningCount} 处。修复会补齐缺失字段、重生成重复/缺失 id、清理非法每日记录，绝不删除正文（无法识别的内容会包装保留）。执行前会先自动下载一份修复前 JSON 备份（不含 API Key，含回收站章），万一结果不满意可用「恢复 JSON 备份」找回。确定修复吗？`,
    () => {
      downloadRepairBackup();
      const prevActiveNovelId = state.activeNovelId, prevActiveChapterId = state.activeChapterId;
      const prevApiKey = state.ai && state.ai.apiKey;
      const repaired = validation.repairedState;
      state = { ...defaultState(), ...repaired };
      if (prevApiKey && !(state.ai && state.ai.apiKey)) state.ai = { ...(state.ai || {}), apiKey: prevApiKey };
      // 修复可能重生成 id：当前作品/章节失效时回退到第一部作品的第一未删章
      if (!state.novels.some(n => n.id === state.activeNovelId)) {
        state.activeNovelId = prevActiveNovelId && state.novels.length ? state.novels[0].id : null;
      }
      const novel = activeNovel();
      if (novel) {
        ensureLiveChapter(novel);
        if (!liveChapters(novel).some(c => c.id === state.activeChapterId)) {
          state.activeChapterId = liveChapters(novel)[0].id;
        }
        novel.lastChapterId = state.activeChapterId;
      }
      if (state.activeChapterId !== prevActiveChapterId) undoChapterId = null;
      batchMode = false; batchSelected.clear(); batchAnchorId = null;
      invalidateStorageEstimate();
      dataHealthResultHtml = `<p class="hint">✅ 已修复：处理错误 ${validation.errorCount} 处、警告 ${validation.warningCount} 处，修复前备份已下载。</p>`
        + issueListHtml(validation.issues, 30);
      saveState(true); render();
      toast(`已修复 ${validation.errorCount + validation.warningCount} 处问题，修复前备份已下载`);
    });
}
function runDataPrune() {
  if (!pruneSnapshots) return toast("数据工具模块未加载，请刷新页面后重试");
  touchChapter();
  const dry = pruneSnapshots(state, { maxPerChapter: 30 });
  if (!dry.removedCount) return toast("快照已经很精简（每章不超过 30 份），无需瘦身");
  const fmt = formatBytes || (n => n + " B");
  confirmModal("快照瘦身",
    `将删除 ${dry.removedCount} 份旧快照，预计释放约 ${fmt(dry.freedBytes)}（保留 ${dry.keptCount} 份）。保留策略：每章保留最近 30 份，且每章至少保留最新 1 份；正文与设定卡不受影响，删除的快照无法恢复。确定瘦身吗？`,
    () => {
      const result = pruneSnapshots(state, { maxPerChapter: 30 });
      state = { ...defaultState(), ...result.state };
      const novel = activeNovel();
      if (novel && !liveChapters(novel).some(c => c.id === state.activeChapterId)) {
        ensureLiveChapter(novel);
        state.activeChapterId = liveChapters(novel)[0].id;
      }
      invalidateStorageEstimate();
      dataHealthResultHtml = `<p class="hint">✅ 快照瘦身完成：删除 ${result.removedCount} 份，保留 ${result.keptCount} 份，释放约 ${fmt(result.freedBytes)}。</p>`;
      saveState(true); render();
      toast(`快照瘦身完成：已删除 ${result.removedCount} 份旧快照，释放约 ${fmt(result.freedBytes)}`);
    });
}
function bindDataHealth() {
  const check = $("#btnDataCheck"); if (check) check.onclick = runDataCheck;
  const repair = $("#btnDataRepair"); if (repair) repair.onclick = runDataRepair;
  const prune = $("#btnDataPrune"); if (prune) prune.onclick = runDataPrune;
  const refresh = $("#btnDataRefresh");
  if (refresh) refresh.onclick = () => { invalidateStorageEstimate(); renderStats(); toast("存储占用已刷新"); };
  const corruptBtn = $("#btnExportCorruptBackup");
  if (corruptBtn) corruptBtn.onclick = exportCorruptBackup;
}

/* ---------- 章纲 / 摘要覆盖率（batch-tools.js chapterOutlineStats） ---------- */
function outlineCoverageHtml(novel) {
  if (!chapterOutlineStats || !novel) return "";
  const cov = chapterOutlineStats(novel.chapters); // 回收站章不计入
  if (!cov.total) return "";
  const missing = cov.missing || [];
  return `
    <h3>章纲 / 摘要覆盖率</h3>
    <div class="stats-grid">
      <div class="stat-chip"><b>${cov.outlinePercent}%</b><span>章纲覆盖（${cov.outlineCount}/${cov.total} 章）</span></div>
      <div class="stat-chip"><b>${cov.summaryPercent}%</b><span>摘要覆盖（${cov.summaryCount}/${cov.total} 章）</span></div>
    </div>
    ${missing.length ? `<h4 class="outline-sub">缺失清单（${missing.length}，点击跳到对应章填写）</h4>
    <div class="outline-missing-list">${missing.slice(0, 30).map(m => `
      <button class="btn small ghost" data-outline-jump="${esc(m.id)}" data-outline-field="${m.missing.includes("outline") ? "outline" : "summary"}">
        ${esc(m.title || "未命名章节")} <span class="badge warn">缺${m.missing.map(x => x === "outline" ? "章纲" : "摘要").join("、")}</span>
      </button>`).join("")}</div>
    ${missing.length > 30 ? `<p class="hint">仅显示前 30 章，共 ${missing.length} 章缺失。</p>` : ""}`
    : `<p class="hint">✅ 每章都有章纲和摘要。</p>`}
    <p class="hint">在写作台「本章章纲 / 摘要」里填写；AI 生成时会自动参考本章章纲/摘要与前几章摘要。</p>`;
}
function bindOutlineCoverage() {
  $$("[data-outline-jump]").forEach(b => b.onclick = () => {
    const novel = activeNovel(); if (!novel) return;
    const target = liveChapters(novel).find(c => c.id === b.dataset.outlineJump);
    if (!target) return toast("该章已不在目录中（可能已移入回收站）");
    touchChapter();
    state.activeChapterId = target.id;
    saveState(true); render();
    document.body.classList.remove("show-chapters", "show-tools");
    const box = $("#chapterMetaBox"); if (box) box.open = true;
    const field = b.dataset.outlineField === "summary" ? $("#chapterSummary") : $("#chapterOutline");
    if (field) field.focus();
  });
}
// AI 上下文：本章章纲/摘要 + 前 3 章摘要（回收站不带入），逐段截断控制总长
function chapterMetaContext(novel, chapter) {
  if (!novel || !chapter) return "";
  const clip = (s, n) => { s = String(s || "").trim(); return s.length > n ? s.slice(0, n) + "…" : s; };
  const isActive = chapter.id === state.activeChapterId;
  const outline = clip(isActive && $("#chapterOutline") ? $("#chapterOutline").value : chapter.outline, 500);
  const summary = clip(isActive && $("#chapterSummary") ? $("#chapterSummary").value : chapter.summary, 500);
  const live = liveChapters(novel);
  const idx = live.findIndex(c => c.id === chapter.id);
  const prev = live.slice(0, idx < 0 ? live.length : idx)
    .filter(c => String(c.summary || "").trim()).slice(-3)
    .map(c => `「${c.title || "未命名章节"}」${clip(c.summary, 200)}`);
  const parts = [];
  if (outline) parts.push(`本章章纲：${outline}`);
  if (summary) parts.push(`本章摘要：${summary}`);
  if (prev.length) parts.push(`前几章摘要：\n${prev.join("\n")}`);
  return parts.length ? `章纲与前情（作者填写，请与之保持一致）：\n${parts.join("\n")}` : "";
}

/* ---------- 拆分本章 / 合并下一章 ---------- */
function splitChapterModal() {
  const novel = activeNovel(), chapter = activeChapter();
  if (!novel || !chapter) return;
  const editor = $("#editor");
  const pos = editor.selectionStart == null ? editor.value.length : editor.selectionStart;
  const before = editor.value.slice(0, pos).replace(/\s+$/, "");
  const after = editor.value.slice(pos).replace(/^\s+/, "");
  if (!before.trim() || !after.trim())
    return toast("请把光标放到正文中间（前后都要有内容）再拆分");
  const baseTitle = ($("#chapterTitle").value || chapter.title || "").trim();
  const newTitle = /（上）$/.test(baseTitle) ? baseTitle.replace(/（上）$/, "（下）")
    : baseTitle ? `${baseTitle}（下）` : `第${liveChapters(novel).length + 1}章`;
  confirmModal("拆分本章",
    `将在光标处把本章拆成两章：前半保留在本章，后半成为新章「${newTitle}」插入紧随其后。拆分前会自动为本章存一份历史快照，可在「历史」里恢复整章。`,
    () => {
      touchChapter();
      addSnapshot(chapter, true); // 快照取编辑器当前整章正文
      const created = newChapter(liveChapters(novel).length + 1, newTitle, after);
      applyInheritedVolume(novel, created, chapter); // 拆出的下半章与原章同卷
      novel.chapters.splice(novel.chapters.indexOf(chapter) + 1, 0, created);
      chapter.content = before; chapter.updatedAt = Date.now(); novel.updatedAt = Date.now();
      $("#editor").value = before;
      lastEditorWordCount = wordCount(before); // 拆分不计今日字数变化
      saveState(true); render(); seedUndo(chapter);
      toast(`已拆分，新章「${newTitle}」已插入本章之后`);
    });
}
function mergeNextChapterModal() {
  const novel = activeNovel(), chapter = activeChapter();
  if (!novel || !chapter) return;
  const live = liveChapters(novel);
  const next = live[live.indexOf(chapter) + 1];
  if (!next) return toast("已经是最后一章，没有下一章可合并");
  confirmModal("合并下一章",
    `将把下一章「${next.title || "未命名章节"}」的正文合并进本章（标题保留本章），被合并章移入回收站。合并前会为两章各存一份历史快照。`,
    () => {
      touchChapter();
      addSnapshot(chapter, true);
      addSnapshot(next, true);
      const merged = [chapter.content.replace(/\s+$/, ""), (next.content || "").replace(/^\s+/, "")]
        .filter(x => x.trim()).join("\n\n");
      chapter.content = merged; chapter.updatedAt = Date.now();
      next.trashed = true; next.trashedAt = Date.now();
      novel.updatedAt = Date.now();
      $("#editor").value = merged;
      lastEditorWordCount = wordCount(merged); // 合并不计今日字数变化
      saveState(true); render(); seedUndo(chapter);
      toast(`已合并「${next.title || "下一章"}」，原章已移入回收站`);
    });
}

/* ---------- 灵感速记 ---------- */
function quickNoteModal() {
  if (!state.novels.length) {
    openModal("灵感速记", `<p style="line-height:1.7">书架还是空的，灵感速记会存为某部作品的「灵感」设定卡。先建一本书吧。</p>`, [
      { label: "取消", onClick: closeModal },
      { label: "新建作品", primary: true, onClick: () => { closeModal(); novelForm(); } }
    ]);
    return;
  }
  const current = activeNovel();
  const recent = state.novels.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0];
  const defaultId = current ? current.id : recent.id;
  openModal("灵感速记", `
    <label>存入作品<select id="qnNovel">${state.novels.map(n =>
      `<option value="${esc(n.id)}" ${n.id === defaultId ? "selected" : ""}>${esc(n.title)}${current && n.id === current.id ? "（当前）" : !current && n.id === recent.id ? "（最近）" : ""}</option>`).join("")}</select></label>
    <label>标题（可选）<input id="qnTitle" placeholder="留空自动取灵感第一句"></label>
    <label>灵感<textarea id="qnContent" rows="5" placeholder="闪过的念头、画面、台词、反转……先记下来再说"></textarea></label>
    <p class="hint">保存为该作品的「灵感」设定卡，AI 生成时也会参考。快捷键 Ctrl/⌘+Shift+N。</p>`, [
    { label: "取消", onClick: closeModal },
    { label: "存为灵感卡", primary: true, onClick: () => {
      const content = $("#qnContent").value.trim();
      if (!content) return toast("先写一句灵感吧");
      const novel = state.novels.find(n => n.id === $("#qnNovel").value) || recent;
      if (!Array.isArray(novel.notes)) novel.notes = [];
      const title = $("#qnTitle").value.trim()
        || content.split(/\n/)[0].trim().slice(0, 24)
        || `灵感 · ${new Date().toLocaleDateString("zh-CN")}`;
      novel.notes.unshift({ id: uid(), type: "灵感", title, content, updatedAt: Date.now() });
      novel.updatedAt = Date.now(); saveState(true); closeModal();
      if (activeNovel() && activeNovel().id === novel.id) renderNotes();
      toast(`灵感已存入《${novel.title}》`);
    } }
  ]);
  setTimeout(() => { const el = $("#qnContent"); if (el) el.focus(); }, 50);
}

/* ---------- 灵感速记收件箱 / 前情提要 / 地点势力 / 设定落地（glossary-tools） ----------
   收件箱是 state 级全局兼容字段 state.inbox（旧数据缺失按 []），不属于任何一本书：
   切书不隔离、不清空；只在用户增删/归档时把 normalizeInbox 清洗结果写回。
   随整库备份（exportAllBackup/修复前备份）与同步包（sync-tools 白名单清洗、
   按 id 并集合并）携带，JSON 备份恢复时并入现有收件箱（同 id 同文去重）。
   前情提要/地点势力/设定落地均为只读扫描不改稿（收件箱归档成卡除外，属用户操作）；
   传完整章节数组，模块内部排除回收站，chapterIndex 为原始下标，跳章按 id 复核。 */
function inboxItems() {
  if (normalizeInbox) {
    try { return normalizeInbox(state.inbox); } catch { /* 落到下方兜底 */ }
  }
  return (Array.isArray(state.inbox) ? state.inbox : [])
    .filter(it => it && typeof it === "object" && String(it.text || "").trim());
}
function updateInboxBadge() {
  const badge = $("#inboxBadge"); if (!badge) return;
  const count = inboxItems().length;
  badge.textContent = String(count);
  badge.hidden = count === 0;
  const btn = $("#btnInbox");
  if (btn) btn.title = count
    ? `灵感速记收件箱：共 ${count} 条未归档的碎片想法（全局，不属于任何一本书），点击查看并可归档成设定卡`
    : "灵感速记收件箱：全局碎片想法，不属于任何一本书，之后可归档成某本书的设定卡";
}
// 并入收件箱（JSON 恢复用）：同 id 同文去重、同 id 异文加后缀保留两条，
// 与 sync-tools mergeStates 的 inbox 合并同口径；返回旧→新存储顺序。
function mergeInboxLists(existing, incoming) {
  const merged = normalizeInbox ? normalizeInbox(existing) : inboxItems();
  const incomingClean = normalizeInbox ? normalizeInbox(incoming) : [];
  const byId = new Map(merged.map(it => [it.id, it]));
  const used = new Set(byId.keys());
  incomingClean.forEach(item => {
    if (byId.has(item.id)) {
      if (byId.get(item.id).text === item.text) return;
      let n = 2;
      while (used.has(item.id + "-" + n)) n++;
      const copy = { ...item, id: item.id + "-" + n };
      used.add(copy.id); merged.push(copy);
      return;
    }
    used.add(item.id); byId.set(item.id, item); merged.push(item);
  });
  return merged
    .map((item, index) => ({ item, index }))
    .sort((a, b) => (a.item.createdAt || 0) - (b.item.createdAt || 0) || a.index - b.index)
    .map(row => row.item);
}
const inboxUiState = { choices: {} }; // 每条速记的归档选书/类型（仅内存，重渲染不丢）
function inboxDefaultNovelId() {
  const current = activeNovel();
  if (current) return current.id;
  const recent = state.novels.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0];
  return recent ? recent.id : null;
}
function inboxModal() {
  if (!normalizeInbox || !addInboxItem || !removeInboxItem || !sortInbox || !inboxToNote)
    return toast("收件箱模块未加载，请刷新页面后重试");
  openModal("灵感收件箱", `
    <p class="hint">先记下来再说：碎片想法、画面、台词、反转都可以先丢进收件箱，不用先决定属于哪本书。收件箱是全局的（切书不清空），随整库备份与同步包一起走；想好了再一键归到某本书变成设定卡，归档后自动从收件箱移除。</p>
    <label>新速记<textarea id="inboxText" rows="3" maxlength="2000" placeholder="闪过的念头……（Ctrl/⌘+Enter 快速收进收件箱）"></textarea></label>
    <div class="row wrap inbox-add-row">
      <label class="inbox-tag-label">标签（可选）<input id="inboxTag" maxlength="30" placeholder="例如：伏笔 / 开局"></label>
      <button type="button" class="btn primary" id="btnInboxAdd">收进收件箱</button>
    </div>
    <div id="inboxList" aria-live="polite"></div>`,
    [{ label: "关闭", primary: true, onClick: closeModal }]);
  const add = () => {
    const textEl = $("#inboxText"), tagEl = $("#inboxTag");
    const text = textEl ? textEl.value.trim() : "";
    if (!text) return toast("先写一句想法吧");
    state.inbox = addInboxItem(state.inbox, { text, tag: tagEl ? tagEl.value.trim() : "" },
      { id: uid(), now: Date.now() });
    saveState(true); updateInboxBadge(); renderInboxList();
    if (textEl) { textEl.value = ""; textEl.focus(); }
    if (tagEl) tagEl.value = "";
    toast(`已收进收件箱（共 ${inboxItems().length} 条待归档）`);
  };
  const addBtn = $("#btnInboxAdd"); if (addBtn) addBtn.onclick = add;
  const textEl = $("#inboxText");
  if (textEl) {
    textEl.addEventListener("keydown", e => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); add(); }
    });
    setTimeout(() => textEl.focus(), 50);
  }
  renderInboxList();
}
function renderInboxList() {
  const box = $("#inboxList"); if (!box) return;
  const items = sortInbox(state.inbox); // 新→旧
  if (!items.length) {
    box.innerHTML = `<div class="proof-ok">收件箱是空的。想到什么先写在上面收进来，之后再决定归到哪本书、变成什么设定卡；没有作品时也能先记，建书后再归档。</div>`;
    return;
  }
  const defaultNovelId = inboxDefaultNovelId();
  box.innerHTML = `<p class="hint">共 ${items.length} 条待归档（新→旧）。归档会把速记变成所选作品的设定卡（首行作标题、全文作内容），并从收件箱移除。</p>` +
    items.map(item => {
      const choice = inboxUiState.choices[item.id] || {};
      const novelId = state.novels.some(n => n.id === choice.novelId) ? choice.novelId : defaultNovelId;
      const type = NOTE_TYPES.includes(choice.type) ? choice.type : "灵感";
      const archiveControls = state.novels.length ? `
        <div class="row wrap inbox-archive-row">
          <label class="inbox-archive-label">归到
            <select data-inbox-novel="${esc(item.id)}" aria-label="归档到哪本书">${state.novels.map(n =>
              `<option value="${esc(n.id)}" ${n.id === novelId ? "selected" : ""}>${esc(n.title || "未命名")}</option>`).join("")}</select>
          </label>
          <label class="inbox-archive-label">类型
            <select data-inbox-type="${esc(item.id)}" aria-label="归档设定卡类型">${NOTE_TYPES.map(t =>
              `<option value="${esc(t)}" ${t === type ? "selected" : ""}>${esc(t)}</option>`).join("")}</select>
          </label>
          <button type="button" class="btn small primary" data-inbox-archive="${esc(item.id)}">归档成卡</button>
          <button type="button" class="btn small ghost danger" data-inbox-delete="${esc(item.id)}">删除</button>
        </div>`
        : `<div class="row wrap inbox-archive-row">
          <span class="hint">书架还是空的，先建一本书再归档；速记会一直留在收件箱里。</span>
          <button type="button" class="btn small ghost danger" data-inbox-delete="${esc(item.id)}">删除</button>
        </div>`;
      return `<article class="inbox-item">
        <div class="inbox-item-head">
          ${item.tag ? `<span class="badge">${esc(item.tag)}</span>` : ""}
          <span class="insight-meta">${esc(fmtDate(item.createdAt))}</span>
        </div>
        <p class="inbox-item-text">${esc(item.text)}</p>
        ${archiveControls}
      </article>`;
    }).join("");
  const rememberChoice = id => {
    const novelSel = $$("[data-inbox-novel]", box).find(el => el.dataset.inboxNovel === id);
    const typeSel = $$("[data-inbox-type]", box).find(el => el.dataset.inboxType === id);
    inboxUiState.choices[id] = {
      novelId: novelSel ? novelSel.value : null,
      type: typeSel ? typeSel.value : "灵感"
    };
  };
  $$("[data-inbox-novel]", box).forEach(sel => sel.onchange = () => rememberChoice(sel.dataset.inboxNovel));
  $$("[data-inbox-type]", box).forEach(sel => sel.onchange = () => rememberChoice(sel.dataset.inboxType));
  $$("[data-inbox-delete]", box).forEach(b => b.onclick = () => {
    state.inbox = removeInboxItem(state.inbox, b.dataset.inboxDelete);
    delete inboxUiState.choices[b.dataset.inboxDelete];
    saveState(true); updateInboxBadge(); renderInboxList();
    toast("速记已删除");
  });
  $$("[data-inbox-archive]", box).forEach(b => b.onclick = () => {
    const id = b.dataset.inboxArchive;
    const item = inboxItems().find(it => it.id === id);
    if (!item) { renderInboxList(); return toast("这条速记已不在收件箱里"); }
    const novelSel = $$("[data-inbox-novel]", box).find(el => el.dataset.inboxNovel === id);
    const typeSel = $$("[data-inbox-type]", box).find(el => el.dataset.inboxType === id);
    const novel = state.novels.find(n => n.id === (novelSel ? novelSel.value : null));
    if (!novel) return toast("先选一本书再归档（书架为空时先建书）");
    const draft = inboxToNote(item, typeSel ? typeSel.value : "灵感");
    if (!draft) return toast("这条速记是空的，无法归档");
    if (!Array.isArray(novel.notes)) novel.notes = [];
    novel.notes.unshift({ id: uid(), type: draft.type, title: draft.title, content: draft.content, updatedAt: Date.now() });
    novel.updatedAt = Date.now();
    state.inbox = removeInboxItem(state.inbox, id);
    delete inboxUiState.choices[id];
    saveState(true); updateInboxBadge(); renderInboxList();
    if (activeNovel() && activeNovel().id === novel.id) renderNotes();
    toast(`已归档到《${novel.title || "未命名"}》的「${draft.type}」设定卡「${draft.title}」，并从收件箱移除`);
  });
}

/* ---------- 前情提要（recapText） ---------- */
const recapState = { novelId: null, scope: "all", result: null, chapterIds: [] };
function computeRecap(novel) {
  const recentN = recapState.scope === "all" ? undefined : Number(recapState.scope);
  return recapText(novel.chapters || [], { recentN, novelTitle: novel.title || "" });
}
function recapModal() {
  const novel = activeNovel(); if (!novel) return;
  if (!recapText) return toast("前情提要模块未加载，请刷新页面后重试");
  touchChapter(); // 以编辑器最新章纲/摘要为准
  recapState.novelId = novel.id;
  recapState.scope = "all";
  try { recapState.result = computeRecap(novel); }
  catch (err) { return toast("前情提要生成失败：" + (err && err.message ? err.message : err)); }
  recapState.chapterIds = (novel.chapters || []).map(c => c && c.id);
  openModal("前情提要", `<div id="recapPanel"></div>`,
    [{ label: "关闭", primary: true, onClick: closeModal }]);
  renderRecapPanel();
}
function renderRecapPanel() {
  const box = $("#recapPanel"); if (!box) return;
  const novel = state.novels.find(n => n.id === recapState.novelId) || null;
  if (!novel || !recapState.result) {
    box.innerHTML = `<p class="hint">作品已切换，请关闭后重新打开前情提要。</p>`;
    return;
  }
  const result = recapState.result;
  const scopeOptions = [["all", "全书"], ["10", "最近 10 章"], ["20", "最近 20 章"]]
    .map(([v, label]) => `<option value="${v}" ${recapState.scope === v ? "selected" : ""}>${label}</option>`).join("");
  let html = `<div class="row wrap recap-tools-row">
      <label class="recap-scope-label">范围
        <select id="recapScope" aria-label="前情提要范围">${scopeOptions}</select>
      </label>
      <button type="button" class="btn small ghost" id="btnRecapCopy">复制提要</button>
      <button type="button" class="btn small ghost" id="btnRecapExport">导出 TXT</button>
    </div>
    <p class="hint">按每章「摘要」逐章拼接（缺摘要时用章纲兜底并标注，回收站章不计）。当前覆盖 ${result.coveredChapters} / ${result.totalChapters} 章${result.missingSummary.length ? `，其中 ${result.missingSummary.length} 章缺摘要，点击下方条目跳到该章补摘要` : "，每章都有摘要"}。</p>`;
  if (!result.totalChapters) {
    html += `<div class="proof-ok">暂无未删章节，先写一章、并在写作台「本章章纲 / 摘要」里填摘要，再来看前情提要。</div>`;
  } else if (!result.coveredChapters) {
    html += `<div class="proof-ok">当前范围内没有章节，换个范围看看。</div>`;
  } else {
    const sourceBadge = {
      summary: `<span class="badge done">摘要</span>`,
      outline: `<span class="badge warn">缺摘要 · 章纲兜底</span>`,
      missing: `<span class="badge warn">缺摘要</span>`
    };
    html += `<div class="recap-list">` + result.chapters.map(row => {
      const chapter = (novel.chapters || [])[row.chapterIndex] || {};
      const body = row.source === "summary" ? String(chapter.summary || "").replace(/\s+/g, " ").trim()
        : row.source === "outline" ? String(chapter.outline || "").replace(/\s+/g, " ").trim()
        : "还没有摘要，点这里跳到该章补上，前情提要与 AI 上下文都会更准。";
      const inner = `<span class="badge">第${row.chapterIndex + 1}章</span>
        <b>${esc(row.chapterTitle || "未命名章节")}</b> ${sourceBadge[row.source] || ""}
        <span class="insight-context">${esc(body)}</span>`;
      return row.source === "summary"
        ? `<div class="insight-item outline-static recap-item">${inner}</div>`
        : `<button type="button" class="insight-item recap-item" data-recap-jump="${row.chapterIndex}" aria-label="第${row.chapterIndex + 1}章${esc(row.chapterTitle || "")}缺摘要，点击跳到该章补摘要">${inner}</button>`;
    }).join("") + `</div>
    <label>提要文本预览（只读，复制/导出与此一致）
      <textarea id="recapPreview" rows="10" readonly>${esc(result.text)}</textarea>
    </label>`;
  }
  box.innerHTML = html;
  const scopeEl = $("#recapScope");
  if (scopeEl) scopeEl.onchange = () => {
    recapState.scope = scopeEl.value;
    touchChapter();
    try { recapState.result = computeRecap(novel); }
    catch (err) { return toast("前情提要生成失败：" + (err && err.message ? err.message : err)); }
    recapState.chapterIds = (novel.chapters || []).map(c => c && c.id);
    renderRecapPanel();
  };
  const copyBtn = $("#btnRecapCopy");
  if (copyBtn) copyBtn.onclick = () => {
    if (!recapState.result.text.trim()) return toast("当前范围没有可复制的提要");
    copyText(recapState.result.text, "前情提要已复制");
  };
  const exportBtn = $("#btnRecapExport");
  if (exportBtn) exportBtn.onclick = () => {
    if (!recapState.result.text.trim()) return toast("当前范围没有可导出的提要");
    download(`${novel.title || "未命名"}-前情提要.txt`, recapState.result.text + "\n", "text/plain;charset=utf-8");
    toast("前情提要 TXT 已导出");
  };
  $$("[data-recap-jump]", box).forEach(b => b.onclick = () => {
    const index = Number(b.dataset.recapJump);
    const chapter = (novel.chapters || [])[index];
    if (!chapter || isTrashed(chapter) || recapState.chapterIds[index] !== chapter.id)
      return toast("该章节已变化（可能已移入回收站），请重新打开前情提要");
    closeModal();
    if (jumpToOriginalChapterIndex(index)) {
      const metaBox = $("#chapterMetaBox"); if (metaBox) metaBox.open = true;
      const field = $("#chapterSummary"); if (field) field.focus();
    }
  });
}

/* ---------- 地点势力登场（placeStats） ---------- */
const PLACE_LIST_CAP = 50;
const placeState = { novelId: null, result: null, chapterIds: [], scanning: false, token: 0 };
function resetPlace() {
  placeState.novelId = null; placeState.result = null;
  placeState.chapterIds = []; placeState.scanning = false; placeState.token++;
  const btn = $("#btnPlaceScan");
  if (btn) { btn.disabled = false; btn.textContent = "扫描地点势力"; }
  const box = $("#placeResults");
  if (box) box.innerHTML = `<p class="hint">尚未扫描。点「扫描地点势力」看各地点 / 势力的登场情况。</p>`;
}
function runPlaceScan() {
  const novel = activeNovel(); if (!novel) return;
  if (!placeStats) return toast("地点势力模块未加载，请刷新页面后重试");
  if (placeState.scanning) return;
  touchChapter();
  const btn = $("#btnPlaceScan");
  const token = ++placeState.token;
  placeState.scanning = true;
  if (btn) { btn.disabled = true; btn.textContent = "扫描中…"; }
  setTimeout(() => {
    if (token !== placeState.token) return; // 已被切书重置作废
    placeState.scanning = false;
    if (btn) { btn.disabled = false; btn.textContent = "扫描地点势力"; }
    const current = activeNovel();
    if (!current || current.id !== novel.id) { resetPlace(); return; }
    let result;
    try { result = placeStats(novel.chapters || [], novel.notes || []); }
    catch (err) { return toast("地点势力扫描失败：" + (err && err.message ? err.message : err)); }
    placeState.novelId = novel.id;
    placeState.result = result;
    placeState.chapterIds = (novel.chapters || []).map(c => c && c.id);
    renderPlaceResults();
    const s = result.summary || {};
    toast(s.placeCount
      ? `扫描完成：${s.placeCount} 个地点/势力，已登场 ${s.appearedCount || 0} 个，未落地 ${s.neverAppearedCount || 0} 个`
      : "扫描完成：还没有世界观 / 地点 / 势力设定卡");
  }, 0);
}
function glossaryPct(rate) {
  const p = Math.round((Number(rate) || 0) * 1000) / 10;
  return (p % 1 === 0 ? String(Math.round(p)) : String(p)) + "%";
}
function glossaryChapterRef(index, title) {
  return index == null ? "未登场" : `第${index + 1}章${title ? `《${esc(title)}》` : ""}`;
}
function renderPlaceResults() {
  const box = $("#placeResults"); if (!box) return;
  const novel = activeNovel();
  if (!placeState.result || !novel || placeState.novelId !== novel.id) { resetPlace(); return; }
  const result = placeState.result;
  const summary = result.summary || {};
  const places = result.places || [];
  const total = result.totalChapters || 0;
  if (!places.length) {
    box.innerHTML = `<div class="proof-ok">还没有世界观 / 地点 / 势力设定卡，无法统计场景登场。到设定卡页新建类型为「世界观」的卡片（标题写地点或势力名，别名可写成「青云宗/青云」，或在卡内加一行「别名：山门」），再回来扫描即可看到主舞台与各处登场率。</div>`;
    return;
  }
  if (!total) {
    box.innerHTML = `<div class="proof-ok">暂无未删章节，先写一章再来看地点 / 势力登场统计（已有 ${places.length} 张地点类设定卡）。</div>`;
    return;
  }
  let html = `<div class="stats-grid narrative-summary">
      <div class="stat-chip"><b>${summary.placeCount || places.length}</b><span>地点 / 势力设定卡</span></div>
      <div class="stat-chip"><b>${total}</b><span>扫描章节（不含回收站）</span></div>
      <div class="stat-chip"><b>${summary.appearedCount || 0}</b><span>已登场</span></div>
      <div class="stat-chip"><b>${summary.neverAppearedCount || 0}</b><span>设定未落地</span></div>
    </div>`;
  if (summary.mainStage) {
    html += `<p class="hint"><b>主舞台：${esc(summary.mainStage.name)}</b>（${esc(summary.mainStage.type || "世界观")}），登场率 ${glossaryPct(summary.mainStage.presenceRate)}（${summary.mainStage.chaptersPresent || 0}/${total} 章），提及 ${summary.mainStage.totalMentions || 0} 次。</p>`;
  } else {
    html += `<p class="hint">还没有任何地点 / 势力在正文登场，暂无主舞台。</p>`;
  }
  const longAbsent = summary.longAbsent || [];
  if (longAbsent.length) {
    html += `<div class="cast-alert" role="alert"><b>⚠ 久未登场（${longAbsent.length} 处已连续 ${summary.absentThreshold || 15} 章以上未登场）</b>` +
      longAbsent.slice(0, PLACE_LIST_CAP).map(p => `
      <button type="button" class="insight-item narrative-item" data-place-jump="${p.lastChapterIndex}" aria-label="${esc(p.name || "")}已缺席 ${p.absentChapters || 0} 章，点击跳到上次登场章">
        <span class="badge warn">缺席 ${p.absentChapters || 0} 章</span>
        <b>${esc(p.name || "")}</b>
        <span class="insight-context">${esc(p.message || "")}点击跳到上次登场章。</span>
      </button>`).join("") +
      (longAbsent.length > PLACE_LIST_CAP ? `<p class="hint">久未登场共 ${longAbsent.length} 处，仅显示前 ${PLACE_LIST_CAP} 处。</p>` : "") +
      `</div>`;
  }
  const never = places.filter(p => !p.chaptersPresent);
  if (never.length) {
    html += `<div class="cast-never"><b>设定未落地（${never.length} 处从未在正文出现，点击定位设定卡）</b>
      <p class="narrative-pov-row">${never.slice(0, PLACE_LIST_CAP).map(p =>
        `<button type="button" class="badge warn glossary-term-chip" data-place-note="${esc(p.noteId == null ? "" : p.noteId)}" title="定位「${esc(p.name || "")}」设定卡">${esc(p.name || "")}</button>`).join("")}</p>
      <p class="hint">确认是还没写到、已改名（改名后请同步设定卡标题或登记别名），还是可以删掉的废卡。</p></div>`;
  }
  html += places.slice(0, PLACE_LIST_CAP).map(p => {
    const rate = Math.max(0, Math.min(100, (Number(p.presenceRate) || 0) * 100));
    const aliases = (p.aliases || []).length ? `（别名：${esc(p.aliases.join("、"))}）` : "";
    return `<div class="cast-person">
      <div class="cast-person-head">
        <button type="button" class="glossary-name-btn" data-place-note="${esc(p.noteId == null ? "" : p.noteId)}" title="定位「${esc(p.name || "")}」设定卡"><b>${esc(p.name || "未命名")}</b></button>
        <span class="badge">${esc(p.type || "世界观")}</span><span class="cast-alias">${aliases}</span>
        <span class="badge${p.chaptersPresent ? "" : " warn"}">登场率 ${glossaryPct(p.presenceRate)}（${p.chaptersPresent || 0}/${total}章）</span>
      </div>
      <div class="progress cast-rate" role="img" aria-label="${esc(p.name || "")}登场率 ${glossaryPct(p.presenceRate)}"><i style="width:${rate}%"></i></div>
      <span class="insight-meta">提及 ${p.totalMentions || 0} 次 · 首现 ${glossaryChapterRef(p.firstChapterIndex, p.firstChapterTitle)} · 最近 ${glossaryChapterRef(p.lastChapterIndex, p.lastChapterTitle)} · 缺席 ${p.absentChapters || 0} 章</span>
    </div>`;
  }).join("");
  if (places.length > PLACE_LIST_CAP)
    html += `<p class="hint">地点 / 势力共 ${places.length} 处，仅显示登场率靠前的 ${PLACE_LIST_CAP} 处。</p>`;
  const noScene = summary.noSceneChapters || [];
  if (noScene.length) {
    html += `<h4 class="proof-group-head">无场景章节（${noScene.length} 章没有任何地点词条出现，点击跳章）</h4>` +
      noScene.slice(0, PLACE_LIST_CAP).map(c => `
      <button type="button" class="insight-item narrative-item" data-place-jump="${c.chapterIndex}" aria-label="无场景章节，第${c.chapterIndex + 1}章${esc(c.chapterTitle || "")}，点击跳到该章">
        <span class="badge warn">无场景</span>
        <b>第${c.chapterIndex + 1}章《${esc(c.chapterTitle || "未命名章节")}》</b>
        <span class="insight-meta">本章没有已建卡的地点 / 势力词条，场景交代可能偏弱。</span>
      </button>`).join("") +
      (noScene.length > PLACE_LIST_CAP ? `<p class="hint">无场景章节共 ${noScene.length} 章，仅显示前 ${PLACE_LIST_CAP} 章。</p>` : "");
  } else {
    html += `<div class="proof-ok">🎉 每章都有地点 / 势力词条出现，场景落点齐全。</div>`;
  }
  if (Array.isArray(result.hints) && result.hints.length)
    html += `<div class="narrative-hints">${result.hints.map(h => `<p class="hint">${esc(h)}</p>`).join("")}</div>`;
  box.innerHTML = html;
  $$("[data-place-jump]", box).forEach(b => b.onclick = () => jumpToGlossaryChapter(placeState, Number(b.dataset.placeJump)));
  $$("[data-place-note]", box).forEach(b => b.onclick = () => locateGlossaryNote(b.dataset.placeNote));
}
function jumpToGlossaryChapter(scanState, index) {
  const novel = activeNovel();
  if (!novel || scanState.novelId !== novel.id) return toast("作品已切换，请重新扫描");
  const chapter = (novel.chapters || [])[index];
  if (!chapter || isTrashed(chapter) || scanState.chapterIds[index] !== chapter.id)
    return toast("该章节已变化（可能已移入回收站），请重新扫描");
  jumpToOriginalChapterIndex(index);
}
function locateGlossaryNote(noteId) {
  if (!noteId) return toast("这张设定卡没有 id，无法定位（可在设定卡页手动查找）");
  openCharacterNote(noteId);
}

/* ---------- 设定落地核对（glossaryCheck / glossaryText） ---------- */
const GLOSSARY_LIST_CAP = 100;
const glossaryState = { novelId: null, result: null, chapterIds: [], scanning: false, token: 0 };
function resetGlossary() {
  glossaryState.novelId = null; glossaryState.result = null;
  glossaryState.chapterIds = []; glossaryState.scanning = false; glossaryState.token++;
  const btn = $("#btnGlossaryScan");
  if (btn) { btn.disabled = false; btn.textContent = "核对设定落地"; }
  const box = $("#glossaryResults");
  if (box) box.innerHTML = `<p class="hint">尚未核对。点「核对设定落地」检查全部人物 / 世界观类设定卡。</p>`;
}
function runGlossaryScan() {
  const novel = activeNovel(); if (!novel) return;
  if (!glossaryCheck || !glossaryText) return toast("设定落地模块未加载，请刷新页面后重试");
  if (glossaryState.scanning) return;
  touchChapter();
  const btn = $("#btnGlossaryScan");
  const token = ++glossaryState.token;
  glossaryState.scanning = true;
  if (btn) { btn.disabled = true; btn.textContent = "核对中…"; }
  setTimeout(() => {
    if (token !== glossaryState.token) return;
    glossaryState.scanning = false;
    if (btn) { btn.disabled = false; btn.textContent = "核对设定落地"; }
    const current = activeNovel();
    if (!current || current.id !== novel.id) { resetGlossary(); return; }
    let result;
    try { result = glossaryCheck(novel.chapters || [], novel.notes || []); }
    catch (err) { return toast("设定落地核对失败：" + (err && err.message ? err.message : err)); }
    glossaryState.novelId = novel.id;
    glossaryState.result = result;
    glossaryState.chapterIds = (novel.chapters || []).map(c => c && c.id);
    renderGlossaryResults();
    const s = result.summary || {};
    toast(s.termCount
      ? `核对完成：${s.termCount} 个词条，已落地 ${s.landedCount || 0} 个，未落地 ${s.unlandedCount || 0} 个，冲突 ${s.conflictCount || 0} 处`
      : "核对完成：还没有人物 / 世界观类设定卡");
  }, 0);
}
const GLOSSARY_CONFLICT_LABELS = {
  "duplicate-name": "同名卡",
  "alias-main-conflict": "别名撞主名",
  "shared-alias": "别名多属"
};
function renderGlossaryResults() {
  const box = $("#glossaryResults"); if (!box) return;
  const novel = activeNovel();
  if (!glossaryState.result || !novel || glossaryState.novelId !== novel.id) { resetGlossary(); return; }
  const result = glossaryState.result;
  const summary = result.summary || {};
  const terms = result.terms || [];
  if (!terms.length) {
    box.innerHTML = `<div class="proof-ok">还没有人物 / 世界观类设定卡，无词条可核对。到设定卡页新建类型为「人物」或「世界观」的卡片（标题写词条名，别名可写成「沈青/阿青」或在卡内加一行「别名：晚晚」），再回来核对是否已在正文落地。</div>`;
    return;
  }
  let html = `<div class="row between cast-subhead"><h4 class="proof-group-head">核对结果</h4>
      <span class="row wrap">
        <button type="button" class="btn small ghost" id="btnCopyGlossary">复制术语表</button>
        <button type="button" class="btn small ghost" id="btnExportGlossary">导出术语表 TXT</button>
      </span></div>
    <div class="stats-grid narrative-summary">
      <div class="stat-chip"><b>${summary.termCount || terms.length}</b><span>词条（人物/世界观类卡）</span></div>
      <div class="stat-chip"><b>${summary.landedCount || 0}</b><span>已落地</span></div>
      <div class="stat-chip"><b>${summary.unlandedCount || 0}</b><span>未落地</span></div>
      <div class="stat-chip"><b>${summary.emptyCardCount || 0} / ${summary.conflictCount || 0}</b><span>空卡 / 冲突</span></div>
    </div>
    <p class="hint">扫描 ${summary.totalChapters || 0} 章（不含回收站）。点击词条定位到对应设定卡。</p>`;
  const unlanded = terms.filter(t => !t.landed);
  if (unlanded.length) {
    html += `<div class="cast-never"><b>未落地词条（${unlanded.length} 个从未在正文出现，点击定位设定卡）</b>
      <p class="narrative-pov-row">${unlanded.slice(0, GLOSSARY_LIST_CAP).map(t =>
        `<button type="button" class="badge warn glossary-term-chip" data-glossary-note="${esc(t.noteId == null ? "" : t.noteId)}" title="定位「${esc(t.name || "")}」设定卡">${esc(t.name || "")}（${esc(t.type || "")}）</button>`).join("")}</p>
      <p class="hint">确认是还没写到、已改名（同步设定卡标题或登记别名），还是可以删掉的废卡。</p></div>`;
  }
  const emptyCards = terms.filter(t => t.emptyCard);
  if (emptyCards.length) {
    html += `<h4 class="proof-group-head">空卡（${emptyCards.length} 张只有名字、没有设定内容，点击定位补写）</h4>
      <p class="narrative-pov-row">${emptyCards.slice(0, GLOSSARY_LIST_CAP).map(t =>
        `<button type="button" class="badge warn glossary-term-chip" data-glossary-note="${esc(t.noteId == null ? "" : t.noteId)}" title="定位「${esc(t.name || "")}」设定卡">${esc(t.name || "")}（${esc(t.type || "")}）</button>`).join("")}</p>`;
  }
  const conflicts = result.conflicts || [];
  if (conflicts.length) {
    html += `<h4 class="proof-group-head">词条冲突（${conflicts.length} 处）</h4>` +
      conflicts.slice(0, GLOSSARY_LIST_CAP).map(c => `
      <div class="insight-item outline-static glossary-conflict">
        <span class="badge warn">${esc(GLOSSARY_CONFLICT_LABELS[c.type] || c.type || "冲突")}</span>
        <span class="insight-context">${esc(c.message || "")}</span>
        ${(c.noteIds || []).length ? `<span class="row wrap glossary-conflict-actions">${(c.noteIds || []).map((noteId, i) =>
          `<button type="button" class="btn small ghost" data-glossary-note="${esc(noteId == null ? "" : noteId)}">定位相关卡${(c.noteIds || []).length > 1 ? " " + (i + 1) : ""}</button>`).join("")}</span>` : ""}
      </div>`).join("") +
      (conflicts.length > GLOSSARY_LIST_CAP ? `<p class="hint">冲突共 ${conflicts.length} 处，仅显示前 ${GLOSSARY_LIST_CAP} 处；术语表导出含全部冲突。</p>` : "");
  }
  if (!unlanded.length && !emptyCards.length && !conflicts.length)
    html += `<div class="proof-ok">🎉 全部词条都已落地，无空卡、无冲突。</div>`;
  html += `<h4 class="proof-group-head">全部词条（${terms.length}，点击定位设定卡）</h4>` +
    terms.slice(0, GLOSSARY_LIST_CAP).map(t => {
      const aliases = (t.aliases || []).length ? `（别名：${esc(t.aliases.join("、"))}）` : "";
      return `<button type="button" class="insight-item narrative-item" data-glossary-note="${esc(t.noteId == null ? "" : t.noteId)}" aria-label="词条${esc(t.name || "")}，${t.landed ? "已落地" : "未落地"}，点击定位设定卡">
        <span class="badge">${esc(t.type || "")}</span>
        <b>${esc(t.name || "未命名")}</b><span class="cast-alias">${aliases}</span>
        ${t.landed ? `<span class="badge done">已落地</span>` : `<span class="badge warn">未落地</span>`}
        ${t.emptyCard ? `<span class="badge warn">空卡</span>` : ""}
        <span class="insight-meta">提及 ${t.totalMentions || 0} 次 · ${t.chaptersPresent || 0} 章 · 首现 ${glossaryChapterRef(t.firstChapterIndex, t.firstChapterTitle)} · 最近 ${glossaryChapterRef(t.lastChapterIndex, t.lastChapterTitle)}</span>
      </button>`;
    }).join("") +
    (terms.length > GLOSSARY_LIST_CAP ? `<p class="hint">词条共 ${terms.length} 个，仅显示前 ${GLOSSARY_LIST_CAP} 个；「复制术语表 / 导出术语表 TXT」为全量。</p>` : "");
  if (Array.isArray(result.hints) && result.hints.length)
    html += `<div class="narrative-hints">${result.hints.map(h => `<p class="hint">${esc(h)}</p>`).join("")}</div>`;
  box.innerHTML = html;
  $$("[data-glossary-note]", box).forEach(b => b.onclick = () => locateGlossaryNote(b.dataset.glossaryNote));
  const copyBtn = $("#btnCopyGlossary");
  if (copyBtn) copyBtn.onclick = () => copyText(glossaryText(result, novel.title || ""), "术语表已复制");
  const exportBtn = $("#btnExportGlossary");
  if (exportBtn) exportBtn.onclick = () => {
    download(`${novel.title || "未命名"}-术语表.txt`, glossaryText(result, novel.title || ""), "text/plain;charset=utf-8");
    toast("术语表 TXT 已导出");
  };
}

/* ---------- 章节看板 / 全书词云 / 选章导出（board-tools） ---------- */
const BOARD_LIST_CAP = 100;
const boardState = { novelId: null, result: null, chapterIds: [], scanning: false, token: 0 };
const wordCloudState = { novelId: null, result: null, chapterIds: [], scanning: false, token: 0, selected: -1 };
function boardPct(v) {
  const p = Math.round((Number(v) || 0) * 10) / 10;
  return (p % 1 === 0 ? String(Math.round(p)) : String(p)) + "%";
}
function resetChapterBoard() {
  boardState.novelId = null; boardState.result = null;
  boardState.chapterIds = []; boardState.scanning = false; boardState.token++;
  const btn = $("#btnChapterBoard");
  if (btn) { btn.disabled = false; btn.textContent = "查看章节看板"; }
  const box = $("#boardResults");
  if (box) box.innerHTML = `<p class="hint">尚未生成。点「查看章节看板」汇总全部未删章节的进度。</p>`;
}
function runChapterBoard() {
  const novel = activeNovel(); if (!novel) return;
  if (!chapterBoard || !boardText) return toast("章节看板模块未加载，请刷新页面后重试");
  if (boardState.scanning) return;
  touchChapter();
  const btn = $("#btnChapterBoard");
  const token = ++boardState.token;
  boardState.scanning = true;
  if (btn) { btn.disabled = true; btn.textContent = "汇总中…"; }
  setTimeout(() => {
    if (token !== boardState.token) return;
    boardState.scanning = false;
    if (btn) { btn.disabled = false; btn.textContent = "查看章节看板"; }
    const current = activeNovel();
    if (!current || current.id !== novel.id) { resetChapterBoard(); return; }
    let result;
    try { result = chapterBoard(novel); }
    catch (err) { return toast("章节看板生成失败：" + (err && err.message ? err.message : err)); }
    boardState.novelId = novel.id;
    boardState.result = result;
    boardState.chapterIds = (novel.chapters || []).map(c => c && c.id);
    renderChapterBoard();
    toast(result.totalChapters
      ? `看板已生成：完成率 ${boardPct(result.completionPercent)}（已完成 ${result.doneCount || 0} / 共 ${result.totalChapters} 章）`
      : "看板已生成：暂无未删章节");
  }, 0);
}
function boardCardHtml(card) {
  const goal = card.targetWords
    ? ` · 目标 ${Number(card.targetWords).toLocaleString()} 字（${boardPct(card.goalPercent)}）` : "";
  return `<button type="button" class="board-card" data-board-jump="${card.chapterIndex}" data-board-id="${esc(card.chapterId == null ? "" : card.chapterId)}" aria-label="章节${esc(card.title || "未命名章节")}，${card.status === "done" ? "已完成" : "草稿"}，点击跳到该章编辑">
      <b class="board-card-title">${esc(card.title || "未命名章节")}</b>
      <span class="board-card-meta">${Number(card.words || 0).toLocaleString()} 字${goal}</span>
      <span class="board-card-tags">
        <span class="badge">${esc(card.volumeTitle || "未分卷")}</span>
        ${card.isEmpty ? `<span class="badge warn">空章</span>` : ""}
        ${card.hasOutline ? "" : `<span class="badge warn">缺章纲</span>`}
      </span>
    </button>`;
}
function boardColumnHtml(label, cards) {
  const shown = cards.slice(0, BOARD_LIST_CAP);
  return `<div class="board-col">
      <h4 class="proof-group-head">${label}（${cards.length}）</h4>
      ${shown.length ? shown.map(boardCardHtml).join("") : `<p class="hint">暂无${label}章节。</p>`}
      ${cards.length > BOARD_LIST_CAP ? `<p class="hint">${label}共 ${cards.length} 章，仅显示前 ${BOARD_LIST_CAP} 章；「复制进度清单」为全量。</p>` : ""}
    </div>`;
}
function renderChapterBoard() {
  const box = $("#boardResults"); if (!box) return;
  const novel = activeNovel();
  if (!boardState.result || !novel || boardState.novelId !== novel.id) { resetChapterBoard(); return; }
  const result = boardState.result;
  const summary = result.summary || {};
  const draft = (result.columns && result.columns.draft) || [];
  const done = (result.columns && result.columns.done) || [];
  if (!result.totalChapters) {
    box.innerHTML = `<div class="proof-ok">暂无未删章节，先新建一章再来看板（回收站章节不计入看板）。</div>`;
    return;
  }
  const rate = Math.max(0, Math.min(100, Number(result.completionPercent) || 0));
  let html = `<div class="row between cast-subhead"><h4 class="proof-group-head">全书进度</h4>
      <span class="row wrap">
        <button type="button" class="btn small ghost" id="btnCopyBoard">复制进度清单</button>
      </span></div>
    <div class="stats-grid narrative-summary">
      <div class="stat-chip"><b>${boardPct(result.completionPercent)}</b><span>完成率（${result.doneCount || 0}/${result.totalChapters} 章）</span></div>
      <div class="stat-chip"><b>${result.draftCount || 0}</b><span>草稿章</span></div>
      <div class="stat-chip"><b>${Number(result.totalWords || 0).toLocaleString()}</b><span>全书字数</span></div>
      <div class="stat-chip"><b>${summary.emptyCount || 0} / ${summary.missingOutlineCount || 0}</b><span>空章 / 缺章纲</span></div>
    </div>
    <div class="progress board-rate" role="img" aria-label="全书完成率 ${boardPct(result.completionPercent)}"><i style="width:${rate}%"></i></div>`;
  if (summary.message) html += `<p class="hint">${esc(summary.message)}</p>`;
  const volumes = result.volumes || [];
  if (volumes.length) {
    html += `<h4 class="proof-group-head">分卷进度</h4>` + volumes.map(v => {
      const vRate = Math.max(0, Math.min(100, Number(v.completionPercent) || 0));
      return `<div class="board-volume">
        <div class="board-volume-head"><b>${esc(v.title || "未分卷")}</b>
          <span class="insight-meta">${v.doneCount || 0}/${v.chapterCount || 0} 章完成（${boardPct(v.completionPercent)}）· ${Number(v.words || 0).toLocaleString()} 字</span></div>
        <div class="progress board-rate" role="img" aria-label="${esc(v.title || "未分卷")}完成率 ${boardPct(v.completionPercent)}"><i style="width:${vRate}%"></i></div>
      </div>`;
    }).join("");
  }
  const recs = result.recommendations || [];
  if (recs.length) {
    html += `<h4 class="proof-group-head">接下来先写（点击跳章）</h4>` + recs.map((r, i) => `
      <button type="button" class="insight-item narrative-item board-rec" data-board-jump="${r.chapterIndex}" data-board-id="${esc(r.chapterId == null ? "" : r.chapterId)}" aria-label="推荐${i + 1}：${esc(r.title || "未命名章节")}，点击跳到该章编辑">
        <span class="badge">${i + 1}</span>
        <b>${esc(r.title || "未命名章节")}</b>
        <span class="insight-meta">${Number(r.words || 0).toLocaleString()} 字${r.volumeTitle ? ` · ${esc(r.volumeTitle)}` : ""}${r.targetWords ? ` · 目标 ${Number(r.targetWords).toLocaleString()} 字（${boardPct(r.goalPercent)}）` : ""}</span>
        <span class="insight-context">${esc(r.reason || "")}</span>
      </button>`).join("");
  } else if (!draft.length) {
    html += `<div class="proof-ok">🎉 全部章节都已完成，没有待写的草稿。</div>`;
  }
  html += `<div class="board-cols">${boardColumnHtml("草稿", draft)}${boardColumnHtml("已完成", done)}</div>`;
  box.innerHTML = html;
  $$("[data-board-jump]", box).forEach(b => b.onclick = () =>
    jumpToGlossaryChapter(boardState, Number(b.dataset.boardJump)));
  const copyBtn = $("#btnCopyBoard");
  if (copyBtn) copyBtn.onclick = () => copyText(boardText(result, novel.title || ""), "进度清单已复制");
}

function resetWordCloud() {
  wordCloudState.novelId = null; wordCloudState.result = null;
  wordCloudState.chapterIds = []; wordCloudState.scanning = false;
  wordCloudState.token++; wordCloudState.selected = -1;
  const btn = $("#btnWordCloud");
  if (btn) { btn.disabled = false; btn.textContent = "生成词云"; }
  const box = $("#wordCloudResults");
  if (box) box.innerHTML = `<p class="hint">尚未生成。点「生成词云」统计全书高频词组与设定词条。</p>`;
}
function runWordCloud() {
  const novel = activeNovel(); if (!novel) return;
  if (!wordCloud) return toast("词云模块未加载，请刷新页面后重试");
  if (wordCloudState.scanning) return;
  touchChapter();
  const limitEl = $("#wordCloudLimit");
  const limit = [30, 60, 100].includes(Number(limitEl && limitEl.value)) ? Number(limitEl.value) : 60;
  const btn = $("#btnWordCloud");
  const token = ++wordCloudState.token;
  wordCloudState.scanning = true;
  if (btn) { btn.disabled = true; btn.textContent = "统计中…"; }
  setTimeout(() => {
    if (token !== wordCloudState.token) return;
    wordCloudState.scanning = false;
    if (btn) { btn.disabled = false; btn.textContent = "生成词云"; }
    const current = activeNovel();
    if (!current || current.id !== novel.id) { resetWordCloud(); return; }
    let result;
    try { result = wordCloud(novel.chapters || [], novel.notes || [], { limit }); }
    catch (err) { return toast("词云生成失败：" + (err && err.message ? err.message : err)); }
    wordCloudState.novelId = novel.id;
    wordCloudState.result = result;
    wordCloudState.chapterIds = (novel.chapters || []).map(c => c && c.id);
    wordCloudState.selected = -1;
    renderWordCloud();
    toast(result.length ? `词云已生成：${result.length} 个词条，点击词条看章节分布` : "词云已生成：正文还太少，暂无高频词条");
  }, 0);
}
function renderWordCloud() {
  const box = $("#wordCloudResults"); if (!box) return;
  const novel = activeNovel();
  if (!wordCloudState.result || !novel || wordCloudState.novelId !== novel.id) { resetWordCloud(); return; }
  const words = wordCloudState.result;
  if (!words.length) {
    box.innerHTML = `<div class="proof-ok">暂无可展示的词条：正文还太少（高频词组至少出现 3 次才入选），或设定词条还没在正文出现。先多写几章再来生成词云。</div>`;
    return;
  }
  const settingCount = words.filter(w => w.isSettingTerm).length;
  let html = `<p class="hint">共 ${words.length} 个词条（设定词条 ${settingCount} 个，带类型标记、突出显示），字号越大出现越多。点击词条看章节分布。</p>
    <div class="word-cloud">` + words.map((w, i) => {
      const size = Math.round((13 + Math.max(0, Math.min(1, Number(w.weight) || 0)) * 17) * 10) / 10;
      const label = w.isSettingTerm
        ? `${esc(w.word || "")}<span class="word-cloud-type">${esc(w.type || "设定")}</span>`
        : esc(w.word || "");
      return `<button type="button" class="word-cloud-chip${w.isSettingTerm ? " setting" : ""}${i === wordCloudState.selected ? " selected" : ""}" data-cloud-word="${i}" style="font-size:${size}px" aria-pressed="${i === wordCloudState.selected}" title="「${esc(w.word || "")}」出现 ${w.count || 0} 次，分布在 ${w.chapterCount || 0} 章，点击看分布">${label}</button>`;
    }).join("") + `</div>`;
  const sel = words[wordCloudState.selected];
  if (sel) {
    const aliases = (sel.aliases || []).length ? `（别名：${esc(sel.aliases.join("、"))}）` : "";
    const dist = sel.distribution || [];
    html += `<div class="word-cloud-detail">
      <h4 class="proof-group-head">「${esc(sel.word || "")}」${sel.isSettingTerm ? `<span class="badge">${esc(sel.type || "设定")}</span>` : ""}${aliases}</h4>
      <p class="hint">全书出现 ${sel.count || 0} 次，分布在 ${sel.chapterCount || dist.length} 章。点击章节跳转。</p>` +
      dist.slice(0, BOARD_LIST_CAP).map(d => `
      <button type="button" class="insight-item narrative-item" data-cloud-jump="${d.chapterIndex}" aria-label="第${d.chapterIndex + 1}章${esc(d.chapterTitle || "")}，出现 ${d.count || 0} 次，点击跳到该章">
        <b>第${d.chapterIndex + 1}章《${esc(d.chapterTitle || "未命名章节")}》</b>
        <span class="badge">${d.count || 0} 次</span>
      </button>`).join("") +
      (dist.length > BOARD_LIST_CAP ? `<p class="hint">分布共 ${dist.length} 章，仅显示前 ${BOARD_LIST_CAP} 章。</p>` : "") +
      `</div>`;
  }
  box.innerHTML = html;
  $$("[data-cloud-word]", box).forEach(b => b.onclick = () => {
    const i = Number(b.dataset.cloudWord);
    wordCloudState.selected = wordCloudState.selected === i ? -1 : i;
    renderWordCloud();
  });
  $$("[data-cloud-jump]", box).forEach(b => b.onclick = () =>
    jumpToGlossaryChapter(wordCloudState, Number(b.dataset.cloudJump)));
}

/* ---------- 数值账本（ledger-tools） ---------- */
const LEDGER_GROUP_CAP = 50; // 变化组最多渲染组数（标注总数，复制账本为全量）
const LEDGER_SEQUENCE_CAP = 30; // 每组变化序列最多渲染条目数（标注总数）
const LEDGER_LIST_CAP = 100; // 全部条目展开后最多渲染条数（标注总数，防长篇卡顿）
const ledgerState = { novelId: null, result: null, view: null, chapterIds: [],
  scanning: false, token: 0, category: "all", keyword: "", showAll: false };
let ledgerKeywordTimer = null;
function resetLedger() {
  ledgerState.novelId = null; ledgerState.result = null; ledgerState.view = null;
  ledgerState.chapterIds = []; ledgerState.scanning = false; ledgerState.token++;
  ledgerState.category = "all"; ledgerState.keyword = ""; ledgerState.showAll = false;
  if (ledgerKeywordTimer) { clearTimeout(ledgerKeywordTimer); ledgerKeywordTimer = null; }
  const btn = $("#btnLedger");
  if (btn) { btn.disabled = false; btn.textContent = "生成数值账本"; }
  const catEl = $("#ledgerCategoryFilter"); if (catEl) catEl.value = "all";
  const kwEl = $("#ledgerKeyword"); if (kwEl) kwEl.value = "";
  const box = $("#ledgerResults");
  if (box) box.innerHTML = `<p class="hint">尚未生成。点「生成数值账本」抽取全书数值并按人物记账。</p>`;
}
function ledgerFilterOptions() {
  const catEl = $("#ledgerCategoryFilter"), kwEl = $("#ledgerKeyword");
  const category = catEl && catEl.value ? catEl.value : "all";
  const keyword = kwEl ? kwEl.value.trim() : "";
  return { category, keyword, active: category !== "all" || !!keyword };
}
function runLedger() {
  const novel = activeNovel(); if (!novel) return;
  if (!numericLedger || !ledgerText) return toast("数值账本模块未加载，请刷新页面后重试");
  if (ledgerState.scanning) return;
  touchChapter();
  const btn = $("#btnLedger");
  const token = ++ledgerState.token;
  ledgerState.scanning = true;
  if (btn) { btn.disabled = true; btn.textContent = "记账中…"; }
  setTimeout(() => {
    if (token !== ledgerState.token) return;
    ledgerState.scanning = false;
    if (btn) { btn.disabled = false; btn.textContent = "生成数值账本"; }
    const current = activeNovel();
    if (!current || current.id !== novel.id) { resetLedger(); return; }
    let result, view;
    const filter = ledgerFilterOptions();
    try {
      result = numericLedger(novel);
      view = filter.active
        ? numericLedger(novel, { category: filter.category === "all" ? undefined : filter.category,
            keyword: filter.keyword || undefined })
        : result;
    } catch (err) { return toast("数值账本生成失败：" + (err && err.message ? err.message : err)); }
    ledgerState.novelId = novel.id;
    ledgerState.result = result;
    ledgerState.view = view;
    ledgerState.category = filter.category;
    ledgerState.keyword = filter.keyword;
    ledgerState.showAll = false;
    ledgerState.chapterIds = (novel.chapters || []).map(c => c && c.id);
    renderLedgerResults();
    const s = result.summary || {};
    toast(s.totalEntries
      ? `数值账本已生成：${s.totalEntries} 条数值，变化组 ${s.changedGroupCount || 0} 组，可疑倒退 ${s.suspiciousCount || 0} 处`
      : "数值账本已生成：正文里暂未抽到带单位的数值");
  }, 0);
}
/* 类别/关键词筛选：重跑 numericLedger 的 category/keyword 选项（先过滤再分组，
   变化/可疑判定以筛选后序列为准），全量结果保留作汇总对照；按当前正文重算，
   章节 id 映射同步刷新，跳章复核口径不变。未生成时只记住控件值，生成时生效。 */
function applyLedgerFilter() {
  const filter = ledgerFilterOptions();
  ledgerState.category = filter.category;
  ledgerState.keyword = filter.keyword;
  if (!ledgerState.result) return;
  const novel = activeNovel();
  if (!novel || ledgerState.novelId !== novel.id) { resetLedger(); return; }
  if (!numericLedger) return toast("数值账本模块未加载，请刷新页面后重试");
  touchChapter();
  try {
    ledgerState.view = filter.active
      ? numericLedger(novel, { category: filter.category === "all" ? undefined : filter.category,
          keyword: filter.keyword || undefined })
      : ledgerState.result;
  } catch (err) { return toast("数值账本筛选失败：" + (err && err.message ? err.message : err)); }
  ledgerState.chapterIds = (novel.chapters || []).map(c => c && c.id);
  renderLedgerResults();
}
function ledgerEntryAttrs(entry) {
  return `data-ledger-jump="${entry.chapterIndex}" data-ledger-id="${esc(entry.chapterId == null ? "" : entry.chapterId)}" data-ledger-offset="${Number(entry.offset) || 0}" data-ledger-len="${String(entry.rawText || "").length}"`;
}
function ledgerSequenceHtml(group) {
  const entries = group.entries || [];
  const shown = entries.slice(0, LEDGER_SEQUENCE_CAP);
  const chips = shown.map(entry =>
    `<button type="button" class="ledger-seq-chip${entry.suspicious ? " suspicious" : ""}" ${ledgerEntryAttrs(entry)} title="第${entry.chapterIndex + 1}章《${esc(entry.chapterTitle || "未命名章节")}》：${esc(entry.context || "")}，点击跳章核对" aria-label="${esc(entry.category || "")}数值${esc(entry.rawText || "")}，第${entry.chapterIndex + 1}章${esc(entry.chapterTitle || "")}${entry.suspicious ? "，可疑倒退" : ""}，点击跳章核对">${esc(entry.rawText || "")}${entry.suspicious ? " ⚠" : ""}<small>第${entry.chapterIndex + 1}章</small></button>`
  ).join(`<span class="ledger-seq-arrow" aria-hidden="true">→</span>`);
  return `<p class="ledger-sequence">${chips}${entries.length > LEDGER_SEQUENCE_CAP
    ? `<span class="hint">…共 ${entries.length} 条，仅显示前 ${LEDGER_SEQUENCE_CAP} 条，全部条目在下方展开查看，「复制账本」为全量。</span>` : ""}</p>`;
}
function renderLedgerResults() {
  const box = $("#ledgerResults"); if (!box) return;
  const novel = activeNovel();
  if (!ledgerState.result || !novel || ledgerState.novelId !== novel.id) { resetLedger(); return; }
  const view = ledgerState.view || ledgerState.result;
  const summary = view.summary || {};
  const fullSummary = ledgerState.result.summary || {};
  const entries = view.entries || [];
  const changedGroups = view.changedGroups || [];
  const filtered = ledgerState.category !== "all" || !!ledgerState.keyword;
  let html = `<div class="row between cast-subhead"><h4 class="proof-group-head">账本结果</h4>
      <span class="row wrap">
        <button type="button" class="btn small ghost" id="btnCopyLedger">${filtered ? "复制筛选后账本" : "复制账本"}</button>
      </span></div>
    <div class="stats-grid narrative-summary">
      <div class="stat-chip"><b>${summary.totalEntries || 0}</b><span>数值条目</span></div>
      <div class="stat-chip"><b>${summary.changedGroupCount || 0}</b><span>变化组</span></div>
      <div class="stat-chip"><b>${summary.suspiciousCount || 0}</b><span>可疑倒退（处）</span></div>
      <div class="stat-chip"><b>${summary.groupCount || 0}</b><span>分组（类别 × 人物）</span></div>
    </div>
    <p class="hint">扫描 ${summary.chapterCount || 0} 章（不含回收站）${summary.unownedCount ? `，其中未归属 ${summary.unownedCount} 条` : ""}。点击条目跳到对应章并选中该数值核对。</p>`;
  if (filtered) {
    const parts = [];
    if (ledgerState.category !== "all") parts.push(`类别「${esc(ledgerState.category)}」`);
    if (ledgerState.keyword) parts.push(`关键词「${esc(ledgerState.keyword)}」`);
    html += `<p class="hint">当前筛选：${parts.join(" + ")}，显示 ${entries.length} 条（全书共 ${fullSummary.totalEntries || 0} 条，按当前正文重算）；清空筛选看全部账本。</p>`;
  }
  if (!entries.length) {
    html += filtered
      ? `<div class="proof-ok">当前筛选下没有数值条目，换个类别或清空关键词再看。</div>`
      : `<div class="proof-ok">正文里暂未抽到带单位的数值（如「十六岁」「三百灵石」「筑基三层」）。写下年龄、境界、金额等数值后再来生成账本；人物归属需要人物设定卡（类型「人物」），没有卡时数值会记为未归属。</div>`;
    box.innerHTML = html;
    bindLedgerResults(box, novel, view, filtered);
    return;
  }
  if (Array.isArray(view.hints) && view.hints.length)
    html += `<div class="narrative-hints">${view.hints.map(h => `<p class="hint">${esc(h)}</p>`).join("")}</div>`;
  if (changedGroups.length) {
    html += `<h4 class="proof-group-head">变化组（${changedGroups.length} 组，可疑倒退置顶，点击数值跳章核对）</h4>` +
      changedGroups.slice(0, LEDGER_GROUP_CAP).map(group => `
      <div class="ledger-group${group.suspicious ? " suspicious" : ""}">
        <div class="ledger-group-head">
          <span class="badge">${esc(group.category || "")}</span>
          <b>${esc(group.ownerLabel || "未归属")}</b>
          ${group.suspicious ? `<span class="badge warn">⚠ 可疑倒退</span>` : `<span class="badge">有变化</span>`}
          <span class="insight-meta">${group.count || (group.entries || []).length} 条</span>
        </div>
        ${ledgerSequenceHtml(group)}
      </div>`).join("") +
      (changedGroups.length > LEDGER_GROUP_CAP
        ? `<p class="hint">变化组共 ${changedGroups.length} 组，仅显示前 ${LEDGER_GROUP_CAP} 组；「${filtered ? "复制筛选后账本" : "复制账本"}」为全量。</p>` : "");
  } else {
    html += `<div class="proof-ok">🎉 没有数值前后变化的组${filtered ? "（当前筛选下）" : ""}，账本数值前后一致。</div>`;
  }
  html += `<details class="ledger-all" id="ledgerAllDetails"${ledgerState.showAll ? " open" : ""}>
      <summary>全部条目（${entries.length} 条，点击展开）</summary>` +
    entries.slice(0, LEDGER_LIST_CAP).map(entry => `
      <button type="button" class="insight-item narrative-item ledger-entry${entry.suspicious ? " suspicious" : ""}" ${ledgerEntryAttrs(entry)} aria-label="${esc(entry.category || "")}数值${esc(entry.rawText || "")}，归属${esc(entry.ownerLabel || "未归属")}，第${entry.chapterIndex + 1}章${esc(entry.chapterTitle || "")}${entry.suspicious ? "，可疑倒退" : ""}，点击跳章核对">
        <span class="badge">${esc(entry.category || "")}</span>
        <b>${esc(entry.rawText || "")}</b>
        <span class="badge">${esc(entry.ownerLabel || "未归属")}</span>
        ${entry.suspicious ? `<span class="badge warn">⚠ 可疑倒退</span>` : ""}
        <span class="insight-meta">第${entry.chapterIndex + 1}章《${esc(entry.chapterTitle || "未命名章节")}》 · = ${esc(String(entry.value))}${esc(entry.unit || "")}</span>
        ${entry.context ? `<span class="insight-context">${esc(entry.context)}</span>` : ""}
      </button>`).join("") +
    (entries.length > LEDGER_LIST_CAP
      ? `<p class="hint">条目共 ${entries.length} 条，仅显示前 ${LEDGER_LIST_CAP} 条防长篇卡顿；用类别筛选 / 关键词缩小范围，或「${filtered ? "复制筛选后账本" : "复制账本"}」看全量。</p>` : "") +
    `</details>`;
  box.innerHTML = html;
  bindLedgerResults(box, novel, view, filtered);
}
function bindLedgerResults(box, novel, view, filtered) {
  $$("[data-ledger-jump]", box).forEach(b => b.onclick = () =>
    jumpToLedgerChapter(Number(b.dataset.ledgerJump), b.dataset.ledgerId,
      Number(b.dataset.ledgerOffset), Number(b.dataset.ledgerLen)));
  const copyBtn = $("#btnCopyLedger", box);
  if (copyBtn) copyBtn.onclick = () =>
    copyText(ledgerText(view, novel.title || ""), filtered ? "筛选后账本已复制" : "数值账本已复制");
  const details = $("#ledgerAllDetails", box);
  if (details) details.ontoggle = () => { ledgerState.showAll = !!details.open; };
}
/* 点条目跳章核对：按原始下标 + 章节 id 复核（与看板/词云一致），跳章后在
   编辑器选中该数值原文（offset + rawText 长度），方便对照上下文。 */
function jumpToLedgerChapter(index, chapterId, offset, len) {
  const novel = activeNovel();
  if (!novel || ledgerState.novelId !== novel.id) return toast("作品已切换，请重新生成数值账本");
  const chapter = (novel.chapters || [])[index];
  if (!chapter || isTrashed(chapter) || ledgerState.chapterIds[index] !== chapter.id ||
      (chapterId && chapter.id !== chapterId))
    return toast("该章节已变化（可能已移入回收站），请重新生成数值账本");
  if (!jumpToOriginalChapterIndex(index)) return;
  if (Number.isFinite(offset)) {
    selectInEditor(offset, offset + Math.max(0, Number(len) || 0));
    syncEditorModesNow(false);
    updateSelectionWordsDisplay();
  }
}

/* ---------- 文风体检（stylecheck-tools） ---------- */
const STYLECHECK_GROUP_CAP = 50; // 混用组最多渲染组数（标注总数，复制报告为全量）
const STYLECHECK_CHAPTER_CAP = 30; // 每种形式最多渲染出现章节数（标注总数）
const STYLECHECK_OCCURRENCE_CAP = 30; // 全角位置片段最多渲染条数（标注总数）
const STYLECHECK_RUN_CAP = 50; // 连续同首字段落最多渲染条数（标注总数）
const STYLECHECK_KINDS = [
  { key: "consistency", label: "写法一致", btn: "#btnStylecheckConsistency" },
  { key: "appellation", label: "称谓体检", btn: "#btnStylecheckAppellation" },
  { key: "sentence", label: "句式体检", btn: "#btnStylecheckSentence" }
];
const stylecheckState = { novelId: null, chapterIds: [], scanning: false, token: 0,
  results: { consistency: null, appellation: null, sentence: null } };
function stylecheckReady() {
  return !!(consistencyCheck && appellationCheck && sentenceStyleCheck && stylecheckText);
}
function stylecheckCompute(kind, novel) {
  if (kind === "consistency") return consistencyCheck(novel);
  if (kind === "appellation") return appellationCheck(novel);
  return sentenceStyleCheck(novel);
}
function stylecheckSetButtons(scanning) {
  const allBtn = $("#btnStylecheckAll");
  if (allBtn) { allBtn.disabled = scanning; allBtn.textContent = scanning ? "体检中…" : "一键全查"; }
  STYLECHECK_KINDS.forEach(k => {
    const btn = $(k.btn);
    if (btn) btn.disabled = scanning;
  });
  const copyBtn = $("#btnCopyStylecheck");
  if (copyBtn) copyBtn.disabled = scanning;
}
function resetStylecheck() {
  stylecheckState.novelId = null;
  stylecheckState.results = { consistency: null, appellation: null, sentence: null };
  stylecheckState.chapterIds = []; stylecheckState.scanning = false; stylecheckState.token++;
  stylecheckSetButtons(false);
  const box = $("#stylecheckResults");
  if (box) box.innerHTML = `<p class="hint">尚未体检。点「一键全查」一次查完三项，或分别点「写法一致 / 称谓体检 / 句式体检」只查一项。</p>`;
}
/* kind 为 "all" 一键全查，或单个子项 key 分别运行；已运行的其它子项结果保留。 */
function runStylecheck(kind) {
  const novel = activeNovel(); if (!novel) return;
  if (!stylecheckReady()) return toast("文风体检模块未加载，请刷新页面后重试");
  if (stylecheckState.scanning) return;
  touchChapter();
  const kinds = kind === "all" ? STYLECHECK_KINDS.map(k => k.key) : [kind];
  const token = ++stylecheckState.token;
  stylecheckState.scanning = true;
  stylecheckSetButtons(true);
  setTimeout(() => {
    if (token !== stylecheckState.token) return;
    stylecheckState.scanning = false;
    stylecheckSetButtons(false);
    const current = activeNovel();
    if (!current || current.id !== novel.id) { resetStylecheck(); return; }
    try {
      kinds.forEach(k => { stylecheckState.results[k] = stylecheckCompute(k, novel); });
    } catch (err) { return toast("文风体检失败：" + (err && err.message ? err.message : err)); }
    stylecheckState.novelId = novel.id;
    stylecheckState.chapterIds = (novel.chapters || []).map(c => c && c.id);
    renderStylecheckResults();
    const done = STYLECHECK_KINDS.filter(k => stylecheckState.results[k.key]).length;
    toast(kind === "all"
      ? "文风体检完成：三项已查完，可点「复制体检报告」合并导出"
      : `「${(STYLECHECK_KINDS.find(k => k.key === kind) || {}).label || "文风"}」已查完（已完成 ${done}/3 项）`);
  }, 0);
}
/* 复制合并报告：尚未运行的子项先按当前正文自动补跑（界面文案已明示），
   再用 stylecheckText 一次导出三项；补跑结果同步渲染到面板。 */
function copyStylecheckReport() {
  const novel = activeNovel(); if (!novel) return;
  if (!stylecheckReady()) return toast("文风体检模块未加载，请刷新页面后重试");
  if (stylecheckState.scanning) return toast("文风体检正在运行，稍等一下再复制");
  touchChapter();
  if (stylecheckState.novelId !== novel.id) resetStylecheck();
  const missing = STYLECHECK_KINDS.filter(k => !stylecheckState.results[k.key]);
  if (missing.length) {
    try {
      missing.forEach(k => { stylecheckState.results[k.key] = stylecheckCompute(k.key, novel); });
    } catch (err) { return toast("文风体检失败：" + (err && err.message ? err.message : err)); }
    stylecheckState.novelId = novel.id;
    stylecheckState.chapterIds = (novel.chapters || []).map(c => c && c.id);
    renderStylecheckResults();
  }
  copyText(stylecheckText({ consistency: stylecheckState.results.consistency,
      appellation: stylecheckState.results.appellation,
      sentence: stylecheckState.results.sentence }, null, novel.title || ""),
    missing.length
      ? `体检报告已复制（已自动补跑未运行的${missing.map(k => `「${k.label}」`).join("")}）`
      : "体检报告已复制（三项合并）");
}
function stylecheckNum(v) {
  const n = Math.round((Number(v) || 0) * 100) / 100;
  return String(n);
}
function stylecheckJumpAttrs(index, offset, len) {
  const id = stylecheckState.chapterIds[index];
  let attrs = `data-stylecheck-jump="${Number(index) || 0}" data-stylecheck-id="${esc(id == null ? "" : id)}"`;
  if (Number.isFinite(Number(offset)) && offset != null)
    attrs += ` data-stylecheck-offset="${Number(offset) || 0}" data-stylecheck-len="${Math.max(0, Number(len) || 0)}"`;
  return attrs;
}
function stylecheckChapterChips(chapters, formLabel) {
  const list = chapters || [];
  const shown = list.slice(0, STYLECHECK_CHAPTER_CAP);
  return `<span class="stylecheck-chapters">` + shown.map(c =>
    `<button type="button" class="stylecheck-chip" ${stylecheckJumpAttrs(c.chapterIndex)} title="第${c.chapterIndex + 1}章《${esc(c.chapterTitle || "未命名章节")}》出现 ${c.count || 0} 次，点击跳章核对" aria-label="「${esc(formLabel || "")}」在第${c.chapterIndex + 1}章${esc(c.chapterTitle || "")}出现 ${c.count || 0} 次，点击跳章核对">第${c.chapterIndex + 1}章《${esc(c.chapterTitle || "未命名章节")}》· ${c.count || 0} 次</button>`
  ).join("") + (list.length > STYLECHECK_CHAPTER_CAP
    ? `<span class="hint">共 ${list.length} 章，仅显示前 ${STYLECHECK_CHAPTER_CAP} 章；「复制体检报告」为全量。</span>` : "")
    + `</span>`;
}
function stylecheckHintsHtml(hints) {
  return Array.isArray(hints) && hints.length
    ? `<div class="narrative-hints">${hints.map(h => `<p class="hint">${esc(h)}</p>`).join("")}</div>` : "";
}
function stylecheckConsistencyHtml(result) {
  const summary = result.summary || {};
  const groups = result.groups || [];
  let html = `<div class="stats-grid narrative-summary">
      <div class="stat-chip"><b>${summary.groupCount || 0}</b><span>写法混用组</span></div>
      <div class="stat-chip"><b>${summary.englishCaseCount || 0}</b><span>英文大小写组</span></div>
      <div class="stat-chip"><b>${summary.numberStyleCount || 0}</b><span>中阿数字组</span></div>
      <div class="stat-chip"><b>${summary.fullwidthCount || 0}</b><span>全角片段（处）</span></div>
    </div>
    <p class="hint">扫描 ${summary.chapterCount || 0} 章（不含回收站）· 全书 ${Number(summary.totalWords || 0).toLocaleString()} 字。点击章节跳转核对。</p>`
    + stylecheckHintsHtml(result.hints);
  if (!groups.length) {
    html += summary.chapterCount
      ? `<div class="proof-ok">🎉 没有写法混用：英文专名大小写、中阿数字与全角字母数字都前后一致。</div>`
      : `<div class="proof-ok">暂无可检查的章节（空书或章节都在回收站），先写一章再来查写法一致。</div>`;
    return html;
  }
  html += groups.slice(0, STYLECHECK_GROUP_CAP).map(group => {
    const title = group.kind === "number-style"
      ? `单位「${esc(group.unit || group.key || "")}」`
      : group.kind === "fullwidth"
        ? `共 ${group.totalCount || 0} 处`
        : `「${esc(group.key || "")}」`;
    let g = `<div class="stylecheck-group">
        <div class="stylecheck-group-head">
          <span class="badge warn">${esc(group.kindLabel || group.kind || "混用")}</span>
          <b>${title}</b>
          <span class="insight-meta">共 ${group.totalCount || 0} 次</span>
        </div>`;
    g += (group.variants || []).map(v => {
      const examples = (v.examples || []).length ? `（如 ${esc(v.examples.join("、"))}）` : "";
      const half = v.halfwidth ? ` → ${esc(v.halfwidth)}` : "";
      return `<div class="stylecheck-variant">
          <span class="stylecheck-form"><b>${esc(v.form || "")}</b>${half}${examples}</span>
          <span class="badge">${v.count || 0} 次</span>
          ${stylecheckChapterChips(v.chapters, v.form)}
        </div>`;
    }).join("");
    if (group.kind === "fullwidth" && (group.occurrences || []).length) {
      const occ = group.occurrences;
      g += `<h5 class="stylecheck-subhead">出现位置（点击跳章并选中该片段）</h5>`
        + occ.slice(0, STYLECHECK_OCCURRENCE_CAP).map(o => `
        <button type="button" class="insight-item narrative-item stylecheck-occurrence" ${stylecheckJumpAttrs(o.chapterIndex, o.offset, String(o.form || "").length)} aria-label="全角片段${esc(o.form || "")}，第${o.chapterIndex + 1}章${esc(o.chapterTitle || "")}，点击跳章核对">
          <b>${esc(o.form || "")} → ${esc(o.halfwidth || "")}</b>
          <span class="insight-meta">第${o.chapterIndex + 1}章《${esc(o.chapterTitle || "未命名章节")}》</span>
          ${o.context ? `<span class="insight-context">${esc(o.context)}</span>` : ""}
        </button>`).join("")
        + (occ.length > STYLECHECK_OCCURRENCE_CAP
          ? `<p class="hint">位置共 ${occ.length} 处，仅显示前 ${STYLECHECK_OCCURRENCE_CAP} 处；「复制体检报告」为全量。</p>` : "");
    }
    if (group.suggestion) g += `<p class="stylecheck-suggestion">建议：${esc(group.suggestion)}</p>`;
    return g + `</div>`;
  }).join("");
  if (groups.length > STYLECHECK_GROUP_CAP)
    html += `<p class="hint">混用组共 ${groups.length} 组，仅显示前 ${STYLECHECK_GROUP_CAP} 组；「复制体检报告」为全量。</p>`;
  return html;
}
function stylecheckAppellationHtml(result) {
  const summary = result.summary || {};
  const groups = result.groups || [];
  let html = `<div class="stats-grid narrative-summary">
      <div class="stat-chip"><b>${summary.groupCount || 0}</b><span>称谓混用组</span></div>
      <div class="stat-chip"><b>${summary.checkedGroupCount || 0}</b><span>已查称谓组</span></div>
      <div class="stat-chip"><b>${summary.mixedMentions || 0}</b><span>混用组提及（次）</span></div>
      <div class="stat-chip"><b>${summary.totalMentions || 0}</b><span>全部称谓提及（次）</span></div>
    </div>
    <p class="hint">扫描 ${summary.chapterCount || 0} 章（不含回收站）· 全书 ${Number(summary.totalWords || 0).toLocaleString()} 字。只查指同一类人的称呼组；同一组只出现一种称呼不算混用。点击首现章节跳转核对。</p>`
    + stylecheckHintsHtml(result.hints);
  if (!groups.length) {
    html += summary.chapterCount
      ? `<div class="proof-ok">🎉 没有称谓混用：每组称呼全书只用了一种（或还没出现）。</div>`
      : `<div class="proof-ok">暂无可检查的章节（空书或章节都在回收站），先写一章再来查称谓。</div>`;
    return html;
  }
  html += groups.slice(0, STYLECHECK_GROUP_CAP).map(group => `
      <div class="stylecheck-group">
        <div class="stylecheck-group-head">
          <span class="badge warn">称谓混用</span>
          <b>${esc(group.label || "")}</b>
          <span class="insight-meta">共 ${group.totalCount || 0} 次</span>
        </div>`
    + (group.forms || []).map(f => `
        <div class="stylecheck-variant">
          <span class="stylecheck-form"><b>${esc(f.form || "")}</b></span>
          <span class="badge">${f.count || 0} 次</span>
          <span class="stylecheck-chapters"><button type="button" class="stylecheck-chip" ${stylecheckJumpAttrs(f.firstChapterIndex)} title="「${esc(f.form || "")}」首现于第${(f.firstChapterIndex || 0) + 1}章《${esc(f.firstChapterTitle || "未命名章节")}》，点击跳章核对" aria-label="「${esc(f.form || "")}」首现于第${(f.firstChapterIndex || 0) + 1}章${esc(f.firstChapterTitle || "")}，点击跳章核对">首现 第${(f.firstChapterIndex || 0) + 1}章《${esc(f.firstChapterTitle || "未命名章节")}》</button></span>
          ${f.firstContext ? `<span class="insight-context stylecheck-context">${esc(f.firstContext)}</span>` : ""}
        </div>`).join("")
    + (group.note ? `<p class="stylecheck-suggestion">说明：${esc(group.note)}</p>` : "")
    + `</div>`).join("");
  if (groups.length > STYLECHECK_GROUP_CAP)
    html += `<p class="hint">混用组共 ${groups.length} 组，仅显示前 ${STYLECHECK_GROUP_CAP} 组；「复制体检报告」为全量。</p>`;
  return html;
}
function stylecheckDensityRow(word, count, density, threshold, over, extra) {
  return `<div class="stylecheck-density-row${over ? " over" : ""}">
      <span class="stylecheck-density-word"><b>${esc(word || "")}</b>${extra || ""}</span>
      <span class="stylecheck-density-meta">${count || 0} 次 · ${stylecheckNum(density)} 次/千字（阈值 ${stylecheckNum(threshold)}）</span>
      ${over ? `<span class="badge warn">⚠ 超阈值</span>` : ""}
    </div>`;
}
function stylecheckSentenceHtml(result) {
  const summary = result.summary || {};
  const start = result.paragraphStart || { total: 0, top: [] };
  const connectors = result.connectors || { items: [] };
  const functionWords = result.functionWords || [];
  const runs = result.sameStartRuns || [];
  const reminders = result.reminders || [];
  let html = `<div class="stats-grid narrative-summary">
      <div class="stat-chip"><b>${summary.totalParagraphs || start.total || 0}</b><span>全书段落</span></div>
      <div class="stat-chip"><b>${stylecheckNum(summary.connectorDensityPer1000)}</b><span>连接词密度（次/千字）${connectors.overThreshold ? " ⚠ 超阈值" : ""}</span></div>
      <div class="stat-chip"><b>${summary.sameStartRunCount || 0}</b><span>连续同首字段落组</span></div>
      <div class="stat-chip"><b>${summary.reminderCount || 0}</b><span>提醒（条）</span></div>
    </div>
    <p class="hint">扫描 ${summary.chapterCount || 0} 章（不含回收站）· 全书 ${Number(summary.totalWords || 0).toLocaleString()} 字。密度为次/千字，超阈值标红；全书少于 500 字时样本太小，只展示密度不报超阈值。</p>`;
  if (!summary.chapterCount) {
    html += `<div class="proof-ok">暂无可检查的章节（空书或章节都在回收站），先写一章再来查句式。</div>`;
    return html + stylecheckHintsHtml(reminders);
  }
  const top = (start.top || []).slice(0, 10);
  html += `<h5 class="stylecheck-subhead">段首字分布（前 ${top.length || 10}，共 ${start.total || 0} 段）</h5>`;
  if (top.length) {
    html += top.map((t, i) => {
      const pct = Math.max(0, Math.min(100, Number(t.percent) || 0));
      // 与模块默认口径一致：总段数 >= 20、全书 >= 500 字、最高占比 > 25% 才标偏高
      const over = i === 0 && (Number(t.ratio) || 0) > 0.25
        && (start.total || 0) >= 20 && (summary.totalWords || 0) >= 500;
      return `<div class="stylecheck-head-row${over ? " over" : ""}">
          <span class="stylecheck-head-char"><b>${esc(t.char || "")}</b></span>
          <span class="progress stylecheck-head-bar" role="img" aria-label="段首字「${esc(t.char || "")}」占 ${stylecheckNum(t.percent)}%"><i style="width:${pct}%"></i></span>
          <span class="stylecheck-density-meta">${t.count || 0} 段 · ${stylecheckNum(t.percent)}%</span>
          ${over ? `<span class="badge warn">⚠ 占比偏高</span>` : ""}
        </div>`;
    }).join("");
  } else {
    html += `<p class="hint">暂无段落可统计段首字。</p>`;
  }
  html += `<h5 class="stylecheck-subhead">连续同首字段落（${runs.length} 组，点击跳章）</h5>`;
  if (runs.length) {
    html += runs.slice(0, STYLECHECK_RUN_CAP).map(r => `
      <button type="button" class="insight-item narrative-item stylecheck-run" ${stylecheckJumpAttrs(r.chapterIndex)} aria-label="第${r.chapterIndex + 1}章${esc(r.chapterTitle || "")}第${r.startParagraph}到${r.endParagraph}段连续以「${esc(r.char || "")}」开头，点击跳章核对">
        <span class="badge warn">同首字「${esc(r.char || "")}」</span>
        <b>第${r.chapterIndex + 1}章《${esc(r.chapterTitle || "未命名章节")}》</b>
        <span class="insight-meta">第 ${r.startParagraph}–${r.endParagraph} 段 · 连续 ${r.length || 0} 段</span>
      </button>`).join("")
      + (runs.length > STYLECHECK_RUN_CAP
        ? `<p class="hint">共 ${runs.length} 组，仅显示前 ${STYLECHECK_RUN_CAP} 组；「复制体检报告」为全量。</p>` : "");
  } else {
    html += `<div class="proof-ok">🎉 没有连续 3 段以上同首字的段落。</div>`;
  }
  html += `<h5 class="stylecheck-subhead">连接词密度（共 ${connectors.totalCount || 0} 次，其中句首 ${connectors.sentenceInitialCount || 0} 次 · 总密度 ${stylecheckNum(connectors.densityPer1000)} 次/千字，阈值 ${stylecheckNum(connectors.threshold)}${connectors.overThreshold ? "，⚠ 已超阈值" : ""}）</h5>`
    + (connectors.items || []).map(item => stylecheckDensityRow(item.word, item.count,
        item.densityPer1000, 3, !!item.overThreshold,
        `<span class="stylecheck-density-sub">句首 ${item.sentenceInitialCount || 0} 次</span>`)).join("");
  html += `<h5 class="stylecheck-subhead">虚词密度（的 / 了 / 被 / 把）</h5>`
    + functionWords.map(f => stylecheckDensityRow(f.word, f.count, f.densityPer1000,
        f.threshold, !!f.overThreshold)
        + (f.overThreshold && f.note ? `<p class="hint stylecheck-note">${esc(f.note)}</p>` : "")).join("");
  html += `<h5 class="stylecheck-subhead">提醒（${reminders.length} 条）</h5>`;
  html += reminders.length
    ? `<ul class="stylecheck-reminders">${reminders.map(r => `<li>${esc(r)}</li>`).join("")}</ul>`
    : `<div class="proof-ok">🎉 句式暂无提醒：段首、连接词与虚词密度都在阈值内。</div>`;
  return html;
}
function renderStylecheckResults() {
  const box = $("#stylecheckResults"); if (!box) return;
  const novel = activeNovel();
  if (!novel || (stylecheckState.novelId && stylecheckState.novelId !== novel.id)) {
    resetStylecheck(); return;
  }
  const renderers = { consistency: stylecheckConsistencyHtml,
    appellation: stylecheckAppellationHtml, sentence: stylecheckSentenceHtml };
  const done = STYLECHECK_KINDS.filter(k => stylecheckState.results[k.key]).length;
  let html = `<p class="hint">已完成 ${done}/3 项${done < 3 ? "，未运行的子项点上方对应按钮单独查，或点「复制体检报告」时自动补跑" : "，点「复制体检报告」可合并导出三项"}。</p>`;
  html += STYLECHECK_KINDS.map(k => {
    const result = stylecheckState.results[k.key];
    return `<div class="stylecheck-section">
        <h4 class="proof-group-head">${k.label}${result ? "" : "（尚未运行）"}</h4>`
      + (result ? renderers[k.key](result)
        : `<p class="hint">尚未运行。点上方「${k.label}」只查这一项，或点「一键全查」一次查完三项。</p>`)
      + `</div>`;
  }).join("");
  box.innerHTML = html;
  $$("[data-stylecheck-jump]", box).forEach(b => b.onclick = () =>
    jumpToStylecheckChapter(Number(b.dataset.stylecheckJump), b.dataset.stylecheckId,
      b.dataset.stylecheckOffset == null ? null : Number(b.dataset.stylecheckOffset),
      Number(b.dataset.stylecheckLen)));
}
/* 点章节跳章核对：按原始下标 + 章节 id 复核（与数值账本一致）；全角位置
   条目另带 offset，在编辑器选中该片段方便对照。 */
function jumpToStylecheckChapter(index, chapterId, offset, len) {
  const novel = activeNovel();
  if (!novel || stylecheckState.novelId !== novel.id) return toast("作品已切换，请重新运行文风体检");
  const chapter = (novel.chapters || [])[index];
  if (!chapter || isTrashed(chapter) || stylecheckState.chapterIds[index] !== chapter.id ||
      (chapterId && chapter.id !== chapterId))
    return toast("该章节已变化（可能已移入回收站），请重新运行文风体检");
  if (!jumpToOriginalChapterIndex(index)) return;
  if (Number.isFinite(offset)) {
    selectInEditor(offset, offset + Math.max(0, Number(len) || 0));
    syncEditorModesNow(false);
    updateSelectionWordsDisplay();
  }
}

/* ---------- 开局与稿费（golden-tools） ----------
   黄金三章体检 / 我的错别字词典 / 稿费与完结测算三小节，纯函数只读入参、
   内部排除回收站章，chapterIndex 为 novel.chapters 原始下标，传整本 novel，
   扫描时保存下标→章节 id 映射，点击按 id 复核跳章（与文风体检一致）。
   词典文本存兼容字段 novel.typoDictionary（字符串，旧数据缺失按空），稿费
   参数存 novel.royaltyParams（只存五个数字参数，旧数据缺失按作品每日目标/
   目标总字数默认）；两者都是整书 JSON 的普通字段，随备份/同步包/复制整书
   自动携带，不含任何密钥。一键修复绝不静默改稿：先弹窗确认处数，确认后
   逐章存标注「错别字词典修复前」的历史快照再替换（与用词检查同一套
   addSnapshot 机制），只改有命中的未删章节正文（不改章名）。 */
const GOLDEN_STATUS_LABELS = { pass: "通过", warn: "待改进", fail: "标红", na: "无法判断" };
const TYPO_ENTRY_CAP = 100; // 词典扫描最多渲染条目数（标注总数）
const TYPO_CHAPTER_CAP = 30; // 每条最多渲染命中章节数（标注总数）
const goldenState = { novelId: null, loadedNovelId: null, chapterIds: [],
  goldenResult: null, typoScan: null, royaltyResult: null,
  scanning: false, token: 0, typoDirty: false, royaltyDirty: false };
function goldenReady() {
  return !!(goldenThreeCheck && parseTypoDictionary && scanTypoDictionary
    && fixTypoDictionary && royaltyEstimate && goldenText);
}
function goldenNum(v) {
  const n = Math.round((Number(v) || 0) * 10) / 10;
  return String(n);
}
function goldenMoney(v) {
  return "¥" + (Number(v) || 0).toLocaleString("zh-CN",
    { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function goldenWords(v) { return (Number(v) || 0).toLocaleString(); }
function goldenSetButtons(scanning) {
  const btn = $("#btnGoldenCheck");
  if (btn) { btn.disabled = scanning; btn.textContent = scanning ? "体检中…" : "黄金三章体检"; }
  const copyBtn = $("#btnCopyGolden");
  if (copyBtn) copyBtn.disabled = scanning;
}
function resetGoldenResults() {
  goldenState.novelId = null;
  goldenState.goldenResult = null; goldenState.typoScan = null;
  goldenState.royaltyResult = null; goldenState.chapterIds = [];
  goldenState.scanning = false; goldenState.token++; // 作废进行中的体检回调
  goldenState.typoDirty = false; goldenState.royaltyDirty = false;
  goldenSetButtons(false);
  const goldenBox = $("#goldenResults");
  if (goldenBox) goldenBox.innerHTML = `<p class="hint">尚未体检。点「黄金三章体检」核对书名、简介与前三章的开局信号。</p>`;
  const statusBox = $("#typoDictStatus");
  if (statusBox) statusBox.innerHTML = "";
  const typoBox = $("#typoDictResults");
  if (typoBox) typoBox.innerHTML = `<p class="hint">尚未扫描。填好词典后点「扫描全书」看每条错形在全书的命中次数与章节。</p>`;
  const royaltyBox = $("#royaltyResults");
  if (royaltyBox) royaltyBox.innerHTML = `<p class="hint">尚未测算。填好千字单价与日更字数后点「测算稿费」。</p>`;
}
/* 该书保存的稿费参数（清洗为非负有限数，月入目标可为 null）；无保存记录返回 null。 */
function royaltyParamsOf(novel) {
  const p = novel && novel.royaltyParams;
  if (!p || typeof p !== "object") return null;
  const num = v => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };
  const goal = Number(p.monthlyIncomeGoal);
  return {
    pricePerThousand: num(p.pricePerThousand),
    dailyWords: Math.floor(num(p.dailyWords)),
    targetTotalWords: Math.floor(num(p.targetTotalWords)),
    fullAttendanceMonthly: num(p.fullAttendanceMonthly),
    monthlyIncomeGoal: Number.isFinite(goal) && goal > 0 ? goal : null
  };
}
function fillRoyaltyInputs(novel) {
  const saved = royaltyParamsOf(novel);
  // 未保存过参数时，日更/目标默认取作品的每日目标与目标总字数（若有）
  const params = saved || {
    pricePerThousand: 0,
    dailyWords: novel.dailyGoal > 0 ? Math.floor(novel.dailyGoal) : 2000,
    targetTotalWords: novel.targetWords > 0 ? Math.floor(novel.targetWords) : 0,
    fullAttendanceMonthly: 0,
    monthlyIncomeGoal: null
  };
  const set = (sel, v, emptyWhenZero) => {
    const el = $(sel);
    if (el) el.value = v == null || (emptyWhenZero && !v) ? "" : String(v);
  };
  set("#royaltyPrice", params.pricePerThousand, true);
  set("#royaltyDaily", params.dailyWords, false);
  set("#royaltyTarget", params.targetTotalWords, true);
  set("#royaltyAttendance", params.fullAttendanceMonthly, true);
  set("#royaltyGoal", params.monthlyIncomeGoal, true);
}
/* 切书（含首次打开）重置三小节结果并加载该书词典/稿费参数；同书重渲染时
   只在用户未改动输入框的前提下同步外部变化（如同步合并带回的新词典），
   绝不覆盖正在编辑的文本。renderEditor 每次调用，内部按书 id 判断。 */
function syncGoldenInputs(novel) {
  if (!novel) return;
  const dictEl = $("#typoDictInput");
  const savedDict = typeof novel.typoDictionary === "string" ? novel.typoDictionary : "";
  if (goldenState.loadedNovelId !== novel.id) {
    goldenState.loadedNovelId = novel.id;
    resetGoldenResults();
    if (dictEl) dictEl.value = savedDict;
    fillRoyaltyInputs(novel);
    return;
  }
  if (dictEl && !goldenState.typoDirty && document.activeElement !== dictEl
      && dictEl.value !== savedDict) dictEl.value = savedDict;
  if (!goldenState.royaltyDirty && !royaltyParamsOf(novel)) {
    const dailyEl = $("#royaltyDaily"), targetEl = $("#royaltyTarget");
    if (dailyEl && document.activeElement !== dailyEl)
      dailyEl.value = String(novel.dailyGoal > 0 ? Math.floor(novel.dailyGoal) : 2000);
    if (targetEl && document.activeElement !== targetEl)
      targetEl.value = novel.targetWords > 0 ? String(Math.floor(novel.targetWords)) : "";
  }
}
/* ----- 黄金三章体检 ----- */
function runGoldenCheck(opts = {}) {
  const novel = activeNovel(); if (!novel) return null;
  if (!goldenReady()) { toast("开局与稿费模块未加载，请刷新页面后重试"); return null; }
  if (goldenState.scanning) return null;
  touchChapter(); // 以编辑器最新正文为准
  if (opts.sync) { // 复制报告时同步补跑，不走延后回调
    try { goldenState.goldenResult = goldenThreeCheck(novel); }
    catch (err) { toast("黄金三章体检失败：" + (err && err.message ? err.message : err)); return null; }
    goldenState.novelId = novel.id;
    goldenState.chapterIds = (novel.chapters || []).map(c => c && c.id);
    renderGoldenResults();
    return goldenState.goldenResult;
  }
  const token = ++goldenState.token;
  goldenState.scanning = true;
  goldenSetButtons(true);
  setTimeout(() => {
    if (token !== goldenState.token) return; // 已被切书重置作废
    goldenState.scanning = false;
    goldenSetButtons(false);
    const current = activeNovel();
    if (!current || current.id !== novel.id) { syncGoldenInputs(current); return; }
    let result;
    try { result = goldenThreeCheck(novel); }
    catch (err) { return toast("黄金三章体检失败：" + (err && err.message ? err.message : err)); }
    goldenState.novelId = novel.id;
    goldenState.goldenResult = result;
    goldenState.chapterIds = (novel.chapters || []).map(c => c && c.id);
    renderGoldenResults();
    toast(`黄金三章体检完成：${goldenNum(result.score)} 分（${result.gradeLabel || ""}）`);
  }, 0);
  return null;
}
function copyGoldenReport() {
  const novel = activeNovel(); if (!novel) return;
  if (!goldenReady()) return toast("开局与稿费模块未加载，请刷新页面后重试");
  if (goldenState.scanning) return toast("黄金三章体检正在运行，稍等一下再复制");
  let autoRan = false;
  if (!goldenState.goldenResult || goldenState.novelId !== novel.id) {
    if (!runGoldenCheck({ sync: true })) return;
    autoRan = true;
  }
  copyText(goldenText(goldenState.goldenResult, novel.title || ""),
    autoRan ? "黄金三章报告已复制（已自动先运行体检）" : "黄金三章报告已复制");
}
function goldenJumpAttrs(index) {
  const id = goldenState.chapterIds[index];
  return `data-golden-jump="${Number(index) || 0}" data-golden-id="${esc(id == null ? "" : id)}"`;
}
function renderGoldenResults() {
  const box = $("#goldenResults"); if (!box) return;
  const novel = activeNovel();
  const result = goldenState.goldenResult;
  if (!result || !novel || goldenState.novelId !== novel.id) {
    box.innerHTML = `<p class="hint">尚未体检。点「黄金三章体检」核对书名、简介与前三章的开局信号。</p>`;
    return;
  }
  const summary = result.summary || {};
  const items = result.items || [];
  let html = `<div class="stats-grid golden-summary">
      <div class="stat-chip"><b>${goldenNum(result.score)} / ${result.maxScore || 100}</b><span>总分</span></div>
      <div class="stat-chip"><b>${esc(result.gradeLabel || "")}</b><span>等级${result.grade ? `（${esc(result.grade)}）` : ""}</span></div>
      <div class="stat-chip"><b>${goldenWords(summary.firstThreeWords)} 字</b><span>前三章字数（核对 ${summary.checkedChapterCount || 0} 章${summary.missingChapters ? `，缺 ${summary.missingChapters} 章` : ""}）</span></div>
      <div class="stat-chip"><b>通过 ${summary.passCount || 0} · 待改进 ${summary.warnCount || 0} · 标红 ${summary.failCount || 0} · 无法判断 ${summary.naCount || 0}</b><span>逐项状态计数</span></div>
    </div>`;
  if (!summary.checkedChapterCount)
    html += `<div class="proof-ok">暂无未删章节：先写第一章再来体检开局。下方逐项已如实标注缺章与无法判断，不缩水换算。</div>`;
  html += items.map(item => {
    const status = GOLDEN_STATUS_LABELS[item.status] ? item.status : "na";
    const chapter = Number.isInteger(item.chapterIndex)
      ? (novel.chapters || [])[item.chapterIndex] : null;
    const jump = chapter && !isTrashed(chapter)
      ? `<span class="golden-chapters"><button type="button" class="stylecheck-chip" ${goldenJumpAttrs(item.chapterIndex)} title="跳到《${esc(chapter.title || "未命名章节")}》核对" aria-label="「${esc(item.label || "")}」在《${esc(chapter.title || "未命名章节")}》，点击跳章核对">去《${esc(chapter.title || "未命名章节")}》核对</button></span>`
      : "";
    return `<div class="golden-item golden-item-${status}">
        <div class="golden-item-head">
          <span class="badge golden-status golden-status-${status}">${GOLDEN_STATUS_LABELS[status]}</span>
          <b>${esc(item.label || "")}</b>
          <span class="insight-meta">${goldenNum(item.score)} / ${goldenNum(item.maxScore)} 分</span>
          ${jump}
        </div>
        ${item.detail ? `<p class="golden-detail">${esc(item.detail)}</p>` : ""}
        ${item.suggestion ? `<p class="golden-suggestion">建议：${esc(item.suggestion)}</p>` : ""}
      </div>`;
  }).join("");
  const suggestions = result.suggestions || [];
  html += `<h5 class="stylecheck-subhead">改进建议汇总</h5>`;
  html += suggestions.length
    ? `<ul class="stylecheck-reminders">${suggestions.map(s => `<li>${esc(s)}</li>`).join("")}</ul>`
    : `<div class="proof-ok">🎉 逐项均无待改进/标红项，开局信号齐全，继续保持钩子与冲突兑现。</div>`;
  if (result.disclaimer) html += `<p class="hint">规则说明：${esc(result.disclaimer)}</p>`;
  box.innerHTML = html;
  $$("[data-golden-jump]", box).forEach(b => b.onclick = () =>
    jumpToGoldenChapter(Number(b.dataset.goldenJump), b.dataset.goldenId));
}
function jumpToGoldenChapter(index, chapterId) {
  const novel = activeNovel();
  if (!novel || goldenState.novelId !== novel.id) return toast("作品已切换，请重新运行黄金三章体检");
  const chapter = (novel.chapters || [])[index];
  if (!chapter || isTrashed(chapter) || goldenState.chapterIds[index] !== chapter.id ||
      (chapterId && chapter.id !== chapterId))
    return toast("该章节已变化（可能已移入回收站），请重新运行黄金三章体检");
  jumpToOriginalChapterIndex(index);
}
/* ----- 我的错别字词典 ----- */
function renderTypoDictStatus(parsed) {
  const box = $("#typoDictStatus"); if (!box) return;
  if (!parsed) { box.innerHTML = ""; return; }
  const errors = parsed.errors || [], conflicts = parsed.conflicts || [];
  let html = `<p class="hint">词典校验：有效条目 ${parsed.entries.length} 条`
    + (errors.length ? ` · 格式错误 ${errors.length} 行（已忽略）` : "")
    + (conflicts.length ? ` · 重复冲突 ${conflicts.length} 处（后者覆盖前者）` : "")
    + `。</p>`;
  if (errors.length)
    html += `<ul class="golden-typo-issues">${errors.map(e =>
      `<li>第 ${e.line || "?"} 行：${esc(e.reason || "格式错误")}（原文：${esc(e.text || "")}）</li>`).join("")}</ul>`;
  if (conflicts.length)
    html += `<ul class="golden-typo-issues">${conflicts.map(c =>
      `<li>第 ${c.line || "?"} 行：「${esc(c.wrong || "")}」重复定义，${esc(c.reason || "后者覆盖前者")}（原正形「${esc(c.previousRight || "")}」→ 新正形「${esc(c.right || "")}」）</li>`).join("")}</ul>`;
  box.innerHTML = html;
}
/* 保存词典文本到当前书并校验展示；返回 parse 结果，模块缺失/无作品返回 null。
   原始文本照存（含错误行，方便回来改），扫描/修复只用有效条目。 */
function saveTypoDictionary(opts = {}) {
  const novel = activeNovel(); if (!novel) return null;
  if (!goldenReady()) { toast("开局与稿费模块未加载，请刷新页面后重试"); return null; }
  const el = $("#typoDictInput");
  const text = el ? el.value : (typeof novel.typoDictionary === "string" ? novel.typoDictionary : "");
  let parsed;
  try { parsed = parseTypoDictionary(text); }
  catch (err) { toast("词典校验失败：" + (err && err.message ? err.message : err)); return null; }
  if (text.trim()) novel.typoDictionary = text;
  else delete novel.typoDictionary; // 清空即移除兼容字段，旧数据口径一致
  novel.updatedAt = Date.now();
  goldenState.typoDirty = false;
  saveState(true);
  renderTypoDictStatus(parsed);
  if (!opts.silent)
    toast(parsed.entries.length
      ? `错别字词典已保存：有效条目 ${parsed.entries.length} 条${parsed.errors.length ? `，${parsed.errors.length} 行格式错误已忽略` : ""}`
      : "错别字词典已保存：暂无有效条目（每行一条「错形=正形」）");
  return parsed;
}
function runTypoDictScan(opts = {}) {
  const novel = activeNovel(); if (!novel) return null;
  const parsed = saveTypoDictionary({ silent: true }); // 扫描前自动保存当前文本
  if (!parsed) return null;
  if (!parsed.entries.length) {
    const box = $("#typoDictResults");
    if (box) box.innerHTML = `<div class="proof-ok">词典暂无有效条目。先按每行一条「错形=正形」填写（例如「因该=应该」），再点「扫描全书」。</div>`;
    if (!opts.silent) toast("词典暂无有效条目，先填写「错形=正形」对照表");
    return null;
  }
  touchChapter(); // 以编辑器最新正文为准
  let scan;
  try { scan = scanTypoDictionary(novel, parsed.entries); }
  catch (err) { toast("词典扫描失败：" + (err && err.message ? err.message : err)); return null; }
  goldenState.novelId = novel.id;
  goldenState.typoScan = scan;
  goldenState.chapterIds = (novel.chapters || []).map(c => c && c.id);
  renderTypoDictResults();
  if (!opts.silent) {
    const total = scan.summary ? scan.summary.totalCount : 0;
    toast(total ? `词典扫描完成：全书命中 ${total} 处` : "词典扫描完成：全书未命中词典中的错形");
  }
  return scan;
}
function renderTypoDictResults(prefixHtml = "") {
  const box = $("#typoDictResults"); if (!box) return;
  const novel = activeNovel();
  const scan = goldenState.typoScan;
  if (!scan || !novel || goldenState.novelId !== novel.id) {
    box.innerHTML = prefixHtml
      + `<p class="hint">尚未扫描。填好词典后点「扫描全书」看每条错形在全书的命中次数与章节。</p>`;
    return;
  }
  const summary = scan.summary || {};
  const entries = scan.entries || [];
  let html = prefixHtml + `<div class="stats-grid golden-summary">
      <div class="stat-chip"><b>${summary.entryCount || 0}</b><span>词典条目</span></div>
      <div class="stat-chip"><b>${summary.hitEntryCount || 0}</b><span>命中条目</span></div>
      <div class="stat-chip"><b>${summary.totalCount || 0}</b><span>全书命中（处）</span></div>
      <div class="stat-chip"><b>${summary.chapterCount || 0}</b><span>扫描章节（不含回收站）</span></div>
    </div>`;
  if (!summary.chapterCount)
    html += `<div class="proof-ok">暂无未删章节可扫描，先写一章再来查错形。</div>`;
  else if (!summary.totalCount)
    html += `<div class="proof-ok">🎉 全书正文未命中词典中的错形（正形出现处不误报）。</div>`;
  html += entries.slice(0, TYPO_ENTRY_CAP).map(entry => {
    const chapters = entry.chapters || [];
    const chips = chapters.slice(0, TYPO_CHAPTER_CAP).map(c =>
      `<button type="button" class="stylecheck-chip" ${goldenJumpAttrs(c.chapterIndex)} title="《${esc(c.chapterTitle || "未命名章节")}》命中 ${c.count || 0} 处，点击跳章核对" aria-label="错形「${esc(entry.wrong || "")}」在《${esc(c.chapterTitle || "未命名章节")}》命中 ${c.count || 0} 处，点击跳章核对">《${esc(c.chapterTitle || "未命名章节")}》· ${c.count || 0} 处</button>`
    ).join("")
      + (chapters.length > TYPO_CHAPTER_CAP
        ? `<span class="hint">共 ${chapters.length} 章，仅显示前 ${TYPO_CHAPTER_CAP} 章。</span>` : "");
    return `<div class="golden-typo-entry">
        <div class="golden-item-head">
          <span class="badge ${entry.totalCount ? "warn" : ""}">${entry.totalCount ? "命中" : "未命中"}</span>
          <b>${esc(entry.wrong || "")}</b> <span aria-hidden="true">→</span> <b>${esc(entry.right || "")}</b>
          <span class="insight-meta">全书 ${entry.totalCount || 0} 处</span>
        </div>
        ${chapters.length ? `<span class="golden-chapters">${chips}</span>` : ""}
      </div>`;
  }).join("");
  if (entries.length > TYPO_ENTRY_CAP)
    html += `<p class="hint">词典条目共 ${entries.length} 条，仅显示命中最多的前 ${TYPO_ENTRY_CAP} 条；一键修复仍按全部条目执行。</p>`;
  box.innerHTML = html;
  $$("[data-golden-jump]", box).forEach(b => b.onclick = () =>
    jumpToGoldenChapter(Number(b.dataset.goldenJump), b.dataset.goldenId));
}
/* 一键修复计划：逐未删章试算 fixTypoDictionary，只留有命中的章。 */
function typoFixPlan(novel, entries) {
  return (novel.chapters || [])
    .map((chapter, index) => {
      if (!chapter || isTrashed(chapter)) return null;
      const fixed = fixTypoDictionary(chapter.content || "", entries);
      return fixed.replacements > 0
        ? { chapter, index, text: fixed.text, replacements: fixed.replacements } : null;
    })
    .filter(Boolean);
}
function fixTypoDictAll() {
  const novel = activeNovel(); if (!novel) return;
  const parsed = saveTypoDictionary({ silent: true }); // 修复前自动保存当前文本
  if (!parsed) return;
  if (!parsed.entries.length) return toast("词典暂无有效条目，先填写「错形=正形」对照表再修复");
  touchChapter();
  let plan;
  try { plan = typoFixPlan(novel, parsed.entries); }
  catch (err) { return toast("词典修复试算失败：" + (err && err.message ? err.message : err)); }
  const total = plan.reduce((s, x) => s + x.replacements, 0);
  if (!total) {
    runTypoDictScan({ silent: true });
    return toast("全书正文未命中词典中的错形，无需修复");
  }
  confirmModal("一键修复错别字词典",
    `将按词典 ${parsed.entries.length} 条对照，把全书正文共 ${total} 处错形替换为正形（涉及 ${plan.length} 章；只改正文不改章名，回收站章节不改，正形出现处不误改）。修复前会为每个受影响章节存标注「错别字词典修复前」的历史快照，可在「历史」里恢复。确定修复吗？`,
    () => {
      const current = activeNovel();
      if (!current || current.id !== novel.id) return toast("作品已切换，未做修复");
      touchChapter(); // 以确认时的最新正文为准重新试算
      let fresh;
      try { fresh = typoFixPlan(current, parsed.entries); }
      catch (err) { return toast("词典修复失败：" + (err && err.message ? err.message : err)); }
      const freshTotal = fresh.reduce((s, x) => s + x.replacements, 0);
      if (!freshTotal) return toast("全书已找不到词典中的错形，未做修复");
      fresh.forEach(x => addSnapshot(x.chapter, true, "错别字词典修复前")); // 先逐章存快照，再统一替换
      let activeContentChanged = false;
      fresh.forEach(x => {
        x.chapter.content = x.text;
        x.chapter.updatedAt = Date.now();
        if (x.chapter.id === state.activeChapterId) activeContentChanged = true;
      });
      const chapter = activeChapter();
      if (chapter && $("#editor")) {
        $("#editor").value = chapter.content || ""; // 当前编辑章同步刷新
        lastEditorWordCount = wordCount($("#editor").value); // 修复不计今日写作量
        if (activeContentChanged) pushUndo("replace"); // 当前章修复可一步撤销
      }
      current.updatedAt = Date.now();
      saveState(true); render();
      const scan = runTypoDictScan({ silent: true }); // 修复后重扫刷新命中
      if (scan) renderTypoDictResults(
        `<div class="proof-ok">✅ 已一键修复全书：共替换 ${freshTotal} 处（涉及 ${fresh.length} 章），修复前版本已存历史快照（标注「错别字词典修复前」）。下方为修复后重扫结果。</div>`);
      toast(`已一键修复全书：共替换 ${freshTotal} 处（${fresh.length} 章，原稿已存历史快照）`);
    });
}
/* ----- 稿费与完结测算 ----- */
function readRoyaltyForm() {
  const fields = [
    ["#royaltyPrice", "千字单价", false],
    ["#royaltyDaily", "日更字数", true],
    ["#royaltyTarget", "目标总字数", true],
    ["#royaltyAttendance", "全勤月奖", false],
    ["#royaltyGoal", "月入目标", false]
  ];
  const values = [];
  for (const [sel, label, isInt] of fields) {
    const el = $(sel);
    const raw = el ? String(el.value).trim() : "";
    if (!raw) { values.push(null); continue; }
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0) return { error: `「${label}」请填不小于 0 的数字` };
    values.push(isInt ? Math.floor(n) : n);
  }
  return { params: {
    pricePerThousand: values[0] || 0,
    dailyWords: values[1] || 0,
    targetTotalWords: values[2] || 0,
    fullAttendanceMonthly: values[3] || 0,
    monthlyIncomeGoal: values[4] > 0 ? values[4] : null
  } };
}
function runRoyaltyEstimate() {
  const novel = activeNovel(); if (!novel) return;
  if (!goldenReady()) return toast("开局与稿费模块未加载，请刷新页面后重试");
  const { params, error } = readRoyaltyForm();
  if (error) return toast(error);
  touchChapter(); // 当前字数以编辑器最新正文为准
  let result;
  try { result = royaltyEstimate(novel, { ...params, today: todayKey() }); }
  catch (err) { return toast("稿费测算失败：" + (err && err.message ? err.message : err)); }
  novel.royaltyParams = params; // 参数按书保存（只存五个数字参数本身）
  novel.updatedAt = Date.now();
  goldenState.royaltyDirty = false;
  saveState(true);
  goldenState.novelId = novel.id;
  goldenState.royaltyResult = result;
  renderRoyaltyResults();
  toast("稿费测算完成，参数已按本书保存");
}
function renderRoyaltyResults() {
  const box = $("#royaltyResults"); if (!box) return;
  const novel = activeNovel();
  const r = goldenState.royaltyResult;
  if (!r || !novel || goldenState.novelId !== novel.id) {
    box.innerHTML = `<p class="hint">尚未测算。填好千字单价与日更字数后点「测算稿费」。</p>`;
    return;
  }
  const finishText = r.remainingDays == null
    ? "无法测算（日更字数为 0）"
    : r.remainingWords > 0
      ? `${r.remainingDays} 天 · 预计 ${esc(r.finishDate || "")} 完结`
      : `已达目标字数（测算日 ${esc(r.baseDate || "")}）`;
  const requiredText = r.monthlyIncomeGoal == null
    ? "未填月入目标（填了会算所需日更）"
    : r.requiredDailyWords == null
      ? `月入目标 ${goldenMoney(r.monthlyIncomeGoal)}：千字单价为 0，无法测算所需日更`
      : `月入目标 ${goldenMoney(r.monthlyIncomeGoal)} 需日更约 ${goldenWords(r.requiredDailyWords)} 字`
        + (r.monthlyIncome >= r.monthlyIncomeGoal ? "（按当前日更已可达到）" : "");
  let html = `<div class="stats-grid golden-summary">
      <div class="stat-chip"><b>${goldenMoney(r.earnedRoyalty)}</b><span>已挣稿费（当前 ${goldenWords(r.currentWords)} 字）</span></div>
      <div class="stat-chip"><b>${goldenMoney(r.totalRoyalty)}</b><span>完结总稿费（按 ${goldenWords(r.effectiveTargetWords)} 字）</span></div>
      <div class="stat-chip"><b>${goldenMoney(r.monthlyIncome)}</b><span>预计月收入（日更 ${goldenWords(r.dailyWords)} 字）</span></div>
      <div class="stat-chip"><b>${finishText}</b><span>剩余 ${goldenWords(r.remainingWords)} 字 · 剩余稿费 ${goldenMoney(r.remainingRoyalty)}</span></div>
    </div>
    <ul class="golden-royalty-lines">
      <li>当前字数 ${goldenWords(r.currentWords)} 字（${r.chapterCount || 0} 章，不含回收站）· 目标总字数 ${goldenWords(r.targetTotalWords)} 字 · 千字单价 ${goldenMoney(r.pricePerThousand)}</li>
      <li>月更约 ${goldenWords(r.monthlyWords)} 字，月字数稿费 ${goldenMoney(r.monthlyRoyalty)} + 全勤月奖 ${goldenMoney(r.fullAttendanceMonthly)} = 月收入 ${goldenMoney(r.monthlyIncome)}</li>
      <li>${requiredText}</li>
      <li>含全勤预计总收入 ${goldenMoney(r.estimatedTotalIncome)}（完结字数稿费 ${goldenMoney(r.totalRoyalty)} + 预计全勤合计 ${goldenMoney(r.estimatedFullAttendanceTotal)}）</li>
    </ul>`;
  const assumptions = r.assumptions || [];
  if (assumptions.length)
    html += `<h5 class="stylecheck-subhead">测算口径与假设</h5>`
      + `<ul class="stylecheck-reminders">${assumptions.map(a => `<li>${esc(a)}</li>`).join("")}</ul>`;
  box.innerHTML = html;
}

/* 选章导出：范围下拉只存内存（不落盘）；起止章选项随当前书章节同步，
   签名不变时不重建，避免打断用户已选的范围。 */
let selectExportSignature = "";
function syncSelectExportOptions(novel) {
  const fromEl = $("#selectExportFrom"), toEl = $("#selectExportTo");
  if (!fromEl || !toEl || !novel) return;
  const live = liveChapters(novel);
  const signature = novel.id + "|" + live.map(c => c.id + ":" + (c.title || "")).join("|");
  if (signature !== selectExportSignature) {
    const prevFrom = fromEl.value === "" ? NaN : Number(fromEl.value);
    const prevTo = toEl.value === "" ? NaN : Number(toEl.value);
    const options = live.map((c, i) =>
      `<option value="${i}">第${i + 1}章 ${esc(c.title || "未命名章节")}</option>`).join("");
    fromEl.innerHTML = options;
    toEl.innerHTML = options;
    const clamp = (v, fallback) => live.length
      ? String(Math.min(Math.max(Number.isFinite(v) ? v : fallback, 0), live.length - 1)) : "";
    fromEl.value = clamp(prevFrom, 0);
    toEl.value = clamp(prevTo, live.length - 1);
    selectExportSignature = signature;
  }
  syncSelectExportHint(novel);
}
function syncSelectExportHint(novel) {
  const presetEl = $("#selectExportPreset"), hint = $("#selectExportHint");
  const fromEl = $("#selectExportFrom"), toEl = $("#selectExportTo");
  if (!presetEl || !hint) return;
  const preset = presetEl.value;
  const custom = preset === "custom";
  if (fromEl) fromEl.disabled = !custom;
  if (toEl) toEl.disabled = !custom;
  const book = novel || activeNovel();
  const live = book ? liveChapters(book) : [];
  if (!live.length) { hint.textContent = "暂无未删章节可导出。"; return; }
  if (preset === "first3") hint.textContent = `将导出前 ${Math.min(3, live.length)} 章（共 ${live.length} 章）。`;
  else if (preset === "last10") hint.textContent = `将导出最近 ${Math.min(10, live.length)} 章（共 ${live.length} 章）。`;
  else if (preset === "done-only") {
    const done = live.filter(c => c.status === "done").length;
    hint.textContent = done ? `将导出全部 ${done} 章已完成章（共 ${live.length} 章）。` : "暂无已完成章，换个范围再导出。";
  } else {
    const from = Number(fromEl && fromEl.value) || 0;
    const to = Number(toEl && toEl.value) || 0;
    const lo = Math.min(from, to), hi = Math.max(from, to);
    hint.textContent = `将导出第 ${lo + 1}–${hi + 1} 章，共 ${hi - lo + 1} 章（全书 ${live.length} 章，起止颠倒会自动交换）。`;
  }
}
function exportSelectedChapters() {
  const novel = activeNovel(); if (!novel) return;
  if (!selectChaptersExport) return toast("选章导出模块未加载，请刷新页面后重试");
  touchChapter(); // 以编辑器最新正文/标题为准
  syncSelectExportOptions(novel);
  const preset = ($("#selectExportPreset") || {}).value || "custom";
  const format = ($("#selectExportFormat") || {}).value === "md" ? "md" : "txt";
  const options = {
    format,
    includeIntro: !!($("#selectExportIntro") && $("#selectExportIntro").checked)
  };
  if (preset === "custom") {
    options.fromIndex = Number(($("#selectExportFrom") || {}).value);
    options.toIndex = Number(($("#selectExportTo") || {}).value);
  } else {
    options.preset = preset;
  }
  let result;
  try { result = selectChaptersExport(novel, options); }
  catch (err) { return toast("选章导出失败：" + (err && err.message ? err.message : err)); }
  if (!result.chapterCount) return toast("所选范围内没有可导出的章节（回收站章不导出）");
  download(result.fileName, result.text,
    format === "md" ? "text/markdown;charset=utf-8" : "text/plain;charset=utf-8");
  const empty = result.emptyChapters || [];
  const emptyNote = empty.length
    ? `；注意 ${empty.length} 章为空章（${empty.slice(0, 3).join("、")}${empty.length > 3 ? " 等" : ""}，只导出了标题）`
    : "";
  toast(`已导出 ${result.chapterCount} 章 · ${Number(result.wordCount || 0).toLocaleString()} 字${emptyNote}`);
}

/* 输入保存时轻量同步左侧栏：当前章行标题/字数/状态、作品总字数、今日目标。
   只改文本不重建目录，避免逐字输入时整页重渲染打断编辑（焦点/滚动/拖拽状态都保留）。 */
function syncChapterSidebar(novel, chapter) {
  if (!novel || !chapter) return;
  const live = liveChapters(novel);
  const meta = $("#novelMetaSide");
  if (meta) meta.textContent = `${novel.genre || "未分类"} · ${live.length} 章 · ${novelWords(novel).toLocaleString()} 字`;
  const today = state.daily[todayKey()] || 0, goal = novel.dailyGoal || 2000;
  const dailyText = $("#dailyProgressText"), dailyBar = $("#dailyProgressBar");
  if (dailyText) dailyText.textContent = `${today.toLocaleString()} / ${goal.toLocaleString()} 字`;
  if (dailyBar) dailyBar.style.width = Math.min(100, goal ? today / goal * 100 : 0) + "%";
  const rowBtn = $$("[data-chapter]").find(b => b.dataset && b.dataset.chapter === chapter.id);
  if (!rowBtn) return; // 当前章所在卷折叠时目录里没有该行，展开时 renderEditor 会按最新数据重建
  const titleEl = rowBtn.querySelector("b");
  if (titleEl) titleEl.textContent = chapter.title || "未命名章节";
  const wordsEl = rowBtn.querySelector("small");
  if (wordsEl) wordsEl.textContent = `${wordCount(chapter.content).toLocaleString()} 字`;
  const badgeEl = rowBtn.querySelector(".badge");
  if (badgeEl) {
    badgeEl.textContent = chapter.status === "done" ? "完成" : "草稿";
    badgeEl.classList.toggle("done", chapter.status === "done");
  }
  // 分组目录下同步所在卷标题行的章数/字数（按该组实际渲染的章节行汇总）
  const group = rowBtn.closest ? rowBtn.closest(".volume-group") : null;
  if (group) {
    const byId = new Map(live.map(c => [c.id, c]));
    const groupChapters = $$("[data-chapter]", group).map(b => byId.get(b.dataset.chapter)).filter(Boolean);
    const headSmall = group.querySelector(".volume-head small");
    if (headSmall && groupChapters.length) {
      headSmall.textContent = `${groupChapters.length} 章 · ${groupChapters.reduce((sum, c) => sum + wordCount(c.content), 0).toLocaleString()} 字`;
    }
  }
}
/* ---------- 每章光标 / 滚动位置记忆 ----------
   切章、切书、刷新后回到上次写到的位置（标杆写作软件的底线体验）。
   位置存在章节兼容字段 cursorPos/scrollTop；只动位置不算内容修改：
   绝不 bump chapter/novel 的 updatedAt，避免污染同步 newer-wins 与
   书架排序。落盘时机：打字时随内容保存一起走；纯移光标/滚动先记
   脏标记，切章/切后台/关页时立即落盘，另有 8 秒静默兜底防崩溃丢位
   （不在阅读滚动时频繁整包序列化）。 */
let editorShownChapterId = null; // 编辑器当前正文属于哪一章（捕获时认这个，不认 activeChapterId）
let positionSaveTimer = null;
let positionCaptureTimer = null;
function chapterById(id) {
  for (const n of state.novels) {
    const c = (n.chapters || []).find(x => x.id === id);
    if (c) return c;
  }
  return null;
}
function captureEditorPosition() {
  const editor = $("#editor");
  if (!editor || !editorShownChapterId) return;
  const chapter = chapterById(editorShownChapterId);
  if (!chapter) return;
  const cursor = editor.selectionStart;
  if (cursor == null) return;
  const scroll = Math.max(0, editor.scrollTop || 0);
  if (chapter.cursorPos === cursor && chapter.scrollTop === scroll) return;
  chapter.cursorPos = cursor;
  chapter.scrollTop = scroll;
  positionDirty = true;
  clearTimeout(positionSaveTimer);
  positionSaveTimer = setTimeout(() => {
    positionSaveTimer = null;
    if (positionDirty) saveState(true);
  }, 8000);
}
// 滚动/选区变化高频触发：防抖后捕获，避免逐事件扫章节表
function captureEditorPositionSoon() {
  clearTimeout(positionCaptureTimer);
  positionCaptureTimer = setTimeout(() => { positionCaptureTimer = null; captureEditorPosition(); }, 300);
}
function restoreEditorPosition(chapter) {
  const editor = $("#editor");
  if (!editor || !chapter) return;
  const pos = normalizeEditorPosition
    ? normalizeEditorPosition(chapter, (chapter.content || "").length)
    : null;
  const cursor = pos ? pos.cursor : 0;
  // 只设选区与滚动、绝不抢焦点：手机上打开章节不该自动弹键盘
  try { editor.setSelectionRange(cursor, cursor); } catch { /* 选区已钳制，忽略异常 */ }
  const maxScroll = Math.max(0, (editor.scrollHeight || 0) - (editor.clientHeight || 0));
  editor.scrollTop = pos ? Math.min(pos.scroll, maxScroll) : 0;
  syncMirrorTransform();
}
function touchChapter() {
  const novel = activeNovel(), chapter = activeChapter(); if (!novel || !chapter) return;
  const nowWords = wordCount($("#editor").value);
  const delta = nowWords - lastEditorWordCount;
  if (delta > 0) state.daily[todayKey()] = (state.daily[todayKey()] || 0) + delta;
  lastEditorWordCount = nowWords;
  chapter.title = $("#chapterTitle").value;
  chapter.content = $("#editor").value;
  chapter.status = $("#chapterStatus").value;
  const outlineEl = $("#chapterOutline"), summaryEl = $("#chapterSummary");
  if (outlineEl) chapter.outline = outlineEl.value;
  if (summaryEl) chapter.summary = summaryEl.value;
  chapter.updatedAt = Date.now(); novel.updatedAt = Date.now(); novel.lastChapterId = chapter.id;
  captureEditorPosition(); // 光标/滚动随本次内容保存一起落盘
  updateWordCount(); syncChapterSidebar(novel, chapter); saveState();
  if ($("#tab-stats").classList.contains("active")) scheduleStatsRender();
  updateSprintWords();
  scheduleWritingExtras();
}

let statsRenderTimer = null;
function scheduleStatsRender() {
  clearTimeout(statsRenderTimer);
  statsRenderTimer = setTimeout(() => {
    statsRenderTimer = null;
    if ($("#tab-stats") && $("#tab-stats").classList.contains("active")) renderStats();
  }, 600);
}

/* ---------- 撤销 / 重做 + 自动快照 ---------- */
// 撤销栈只属于当前章：切章时 clear(seed) 重置，避免跨章撤销。
// touchChapter 只负责同步正文与今日字数、从不 push；push 由输入事件与各大改动入口显式调用，
// 这样撤销/重做（先把 lastEditorWordCount 对齐再 touchChapter）不会把字数变化计入今日量。
// 合并窗口 800ms（停顿分步）+ 合并总时长上限 5 秒：一口气连打不停顿，
// 也每约 5 秒自动分一步，一次撤销最多退几秒的量，绝不整段全没。
const undoStack = createUndoStack ? createUndoStack({ limit: 100, mergeWindowMs: 800, maxMergeDurationMs: 5000 }) : null;
let undoChapterId = null;
let editorComposing = false; // 中文输入法组合中（拼音还没选词上屏）
let fieldComposing = false; // 章节标题/章纲/摘要组合中（同上，这三个字段同样不能把拼音当内容）
const autoSnapState = new Map(); // chapterId -> { time, words }，仅内存，不污染持久化结构
function refreshUndoButtons() {
  const u = $("#btnUndo"), r = $("#btnRedo");
  if (u) u.disabled = !undoStack || !undoStack.canUndo;
  if (r) r.disabled = !undoStack || !undoStack.canRedo;
}
function seedUndo(chapter) {
  undoChapterId = chapter.id;
  const pos = normalizeEditorPosition
    ? normalizeEditorPosition(chapter, (chapter.content || "").length)
    : null;
  const cursor = pos ? pos.cursor : 0;
  if (undoStack) undoStack.clear({ value: chapter.content || "", selectionStart: cursor, selectionEnd: cursor });
  if (!autoSnapState.has(chapter.id)) {
    const snaps = snapshotsOf(chapter);
    const last = snaps[snaps.length - 1];
    autoSnapState.set(chapter.id, last
      ? { time: last.time, words: wordCount(last.content) }
      : { time: Date.now(), words: wordCount(chapter.content) });
  }
  refreshUndoButtons();
}
function pushUndo(type, meta) {
  if (!undoStack || undoChapterId !== state.activeChapterId) return;
  const editor = $("#editor");
  undoStack.push({ value: editor.value, selectionStart: editor.selectionStart, selectionEnd: editor.selectionEnd },
    { type, ...(meta || {}) });
  refreshUndoButtons();
}
/* 输入法上屏同步：组合期间 oninput 被守卫跳过（拼音不进撤销栈、不计
   今日字数、不落盘），选词上屏（compositionend）后在这里把最终文本
   同步一次。Chrome 在 compositionend 后还会补发 input（同状态 push 被
   撤销栈忽略、touchChapter 字数增量为 0），Safari 先 input 后
   compositionend 也靠这里兜底；组合被取消（Esc）时正文与章节一致则
   什么都不做，不冒充一次修改。 */
function syncEditorAfterComposition() {
  const chapter = activeChapter();
  if (!chapter) return;
  if (editorShownChapterId && editorShownChapterId !== state.activeChapterId) return;
  if ($("#editor").value === (chapter.content || "")) return;
  const editor = $("#editor");
  const caret = editor.selectionStart == null ? editor.value.length : editor.selectionStart;
  const beforeCaret = editor.value.slice(Math.max(0, caret - 2), caret);
  pushUndo("typing", { breakAfter: /[。！？!?…\n]$/.test(beforeCaret) });
  touchChapter();
  maybeAutoSnapshot();
}
/* 章节标题/章纲/摘要的输入绑定：与正文编辑器同一口径——组合中（拼音
   未上屏）不把字母串同步进章节（此前裸绑 oninput=touchChapter，拼音
   直接写进 chapter.title/outline/summary 并随自动保存落盘，选词慢或
   中途关页标题就成了拼音）；上屏（compositionend）后同步一次，组合
   被取消且值与已存一致则什么都不做、不冒充修改。fieldComposing 供
   切后台 flush 与多窗口 storage 守卫判断（组合中落盘防丢、不采纳
   外部状态覆盖正在输入的字段）。 */
function bindChapterFieldInput(el, field) {
  if (!el) return;
  let composing = false;
  el.addEventListener("compositionstart", () => { composing = true; fieldComposing = true; });
  el.addEventListener("compositionend", () => {
    composing = false; fieldComposing = false;
    const chapter = activeChapter();
    if (chapter && (chapter[field] || "") === el.value) return; // 取消组合：无变化
    touchChapter();
  });
  el.oninput = e => {
    if (e.isComposing || composing) return;
    touchChapter();
  };
}
function applyUndoRedo(dir) {
  if (!undoStack) return;
  const target = dir < 0 ? undoStack.undo() : undoStack.redo();
  if (!target) return toast(dir < 0 ? "没有可撤销的修改" : "没有可重做的修改");
  const editor = $("#editor");
  editor.value = target.value;
  lastEditorWordCount = wordCount(target.value); // 撤销/重做引起的字数变化不计今日量
  editor.focus();
  try { editor.setSelectionRange(target.selectionStart, target.selectionEnd); } catch { /* 选区已钳制，忽略异常 */ }
  touchChapter();
  refreshUndoButtons();
}
function maybeAutoSnapshot() {
  const chapter = activeChapter();
  if (!chapter || !shouldAutoSnapshot) return;
  const rec = autoSnapState.get(chapter.id);
  if (!rec) return;
  const decision = shouldAutoSnapshot(rec.time, rec.words, Date.now(), wordCount($("#editor").value));
  if (decision.should) {
    addSnapshot(chapter, true); // 内部会刷新 autoSnapState 基线
    toast("已自动存档");
  }
}

let highlightedNoteId = null; // 本章人物条点击后高亮的设定卡 id（仅内存）
function renderNotes() {
  const novel = activeNovel(); if (!novel) return;
  const filter = $("#noteFilter").value;
  // 置顶（note.pinned，兼容新增字段，旧数据无此字段=未置顶）优先；同组保持原顺序（稳定排序），筛选下同样生效
  const notes = (novel.notes || []).filter(n => filter === "all" || n.type === filter)
    .slice().sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0));
  $("#noteList").innerHTML = notes.map(n => `
    <article class="note-card${n.pinned ? " note-pinned" : ""}${n.id === highlightedNoteId ? " note-highlight" : ""}" data-note-card="${esc(n.id)}">
      <span class="badge">${esc(n.type)}</span>${n.pinned ? ` <span class="badge pin-badge">📌 置顶</span>` : ""}
      <h4>${esc(n.title)}</h4><p>${esc(n.content)}</p>
      <div class="row wrap"><button class="btn small ghost" data-pin-note="${esc(n.id)}" aria-pressed="${n.pinned ? "true" : "false"}" title="${n.pinned ? "取消置顶" : "置顶这张设定卡"}">${n.pinned ? "取消置顶" : "📌 置顶"}</button>
      <button class="btn small ghost" data-edit-note="${esc(n.id)}">编辑</button>
      <button class="btn small ghost danger" data-del-note="${esc(n.id)}">删除</button></div>
    </article>`).join("") || `<p class="hint">还没有${filter === "all" ? "" : esc(filter)}设定卡。人物、世界观、大纲、灵感和伏笔都可以记在这里，AI 生成时也会参考。</p>`;
  $$("[data-pin-note]").forEach(b => b.onclick = () => {
    const note = novel.notes.find(n => n.id === b.dataset.pinNote); if (!note) return;
    note.pinned = !note.pinned; // 兼容字段：true 置顶，false/缺失未置顶
    novel.updatedAt = Date.now(); saveState(true); renderNotes();
    toast(note.pinned ? `已置顶「${note.title}」` : `已取消置顶「${note.title}」`);
  });
  $$("[data-edit-note]").forEach(b => b.onclick = () => noteForm(novel.notes.find(n => n.id === b.dataset.editNote)));
  $$("[data-del-note]").forEach(b => b.onclick = () => confirmModal("删除设定卡", "确定删除这张设定卡吗？", () => {
    novel.notes = novel.notes.filter(n => n.id !== b.dataset.delNote); saveState(true); renderNotes();
  }));
  // 设定卡增删改后同步刷新「本章提及」区，避免新建设定卡后仍显示「还没有设定卡」
  renderChapterCharacters();
}
function renderSnapshots() {
  const chapter = activeChapter(); if (!chapter) return;
  const cleanSnaps = snapshotsOf(chapter);
  const snaps = [...cleanSnaps].reverse();
  $("#snapshotList").innerHTML = snaps.map(s => `
    <article class="snapshot-card">
      <h4>${esc(s.title || chapter.title)}${s.label ? ` <span class="badge snapshot-label">${esc(s.label)}</span>` : ""}</h4>
      <small>${fmtDate(s.time)} · ${wordCount(s.content).toLocaleString()} 字</small>
      <p class="hint">${esc(String(s.content || "").slice(0, 90))}${String(s.content || "").length > 90 ? "…" : ""}</p>
      <div class="row wrap"><button class="btn small ghost" data-diff-snap="${esc(s.id)}">与当前对比</button>
      <button class="btn small ghost" data-restore-snap="${esc(s.id)}">恢复这一版</button>
      <button class="btn small ghost danger" data-del-snap="${esc(s.id)}">删除</button></div>
    </article>`).join("") || `<p class="hint">本章还没有历史快照。重要改稿前点上方按钮存一份。</p>`;
  $$("[data-diff-snap]").forEach(b => b.onclick = () => {
    const snap = cleanSnaps.find(x => x.id === b.dataset.diffSnap); if (!snap) return;
    openSnapshotDiff(snap, chapter);
  });
  $$("[data-restore-snap]").forEach(b => b.onclick = () => {
    const snap = cleanSnaps.find(s => s.id === b.dataset.restoreSnap); if (!snap) return;
    confirmModal("恢复历史版本", "当前正文会先自动存为一份新快照，然后恢复所选版本。", () => {
      addSnapshot(chapter, true);
      chapter.title = snap.title; chapter.content = snap.content; chapter.updatedAt = Date.now();
      lastEditorWordCount = wordCount(snap.content); // 恢复旧版不计今日量
      saveState(true); render(); pushUndo("restore"); toast("已恢复历史版本（可撤销）");
    });
  });
  $$("[data-del-snap]").forEach(b => b.onclick = () => {
    chapter.snapshots = cleanSnaps.filter(s => s.id !== b.dataset.delSnap); saveState(true); renderSnapshots();
  });
}
/* ---------- 历史快照对比（diff-tools） ---------- */
// 快照为 before、当前正文为 after：新增=当前多出的段（绿），删除=快照有而当前没有的段（红删除线）。
function openSnapshotDiff(snap, chapter) {
  if (!diffParagraphs) return toast("对比模块未加载，请刷新页面后重试");
  const current = chapter && chapter.id === state.activeChapterId && $("#editor")
    ? $("#editor").value : (chapter ? chapter.content || "" : "");
  const before = snap.content || "";
  const result = diffParagraphs(before, current);
  const sim = similarity ? similarity(before, current) : null;
  const st = result.stats;
  const DIFF_RENDER_LIMIT = 1000;
  const shown = result.parts.slice(0, DIFF_RENDER_LIMIT);
  const sign = { added: "＋", removed: "－", same: "＝" };
  const label = { added: "新增", removed: "删除", same: "相同" };
  openModal(`与当前对比 · ${fmtDate(snap.time)}`, `
    <div class="diff-stats" aria-label="对比统计">
      <span class="badge diff-badge-added">新增 ${st.added} 段 · ${st.addedChars.toLocaleString()} 字</span>
      <span class="badge diff-badge-removed">删除 ${st.removed} 段 · ${st.removedChars.toLocaleString()} 字</span>
      <span class="badge">相同 ${st.same} 段</span>
      ${sim != null ? `<span class="badge">相似度 ${(sim * 100).toFixed(1)}%</span>` : ""}
    </div>
    <p class="hint">左为快照（${wordCount(before).toLocaleString()} 字）→ 当前正文（${wordCount(current).toLocaleString()} 字），按段落对比；仅空行/段首尾空白变化不计。${result.approximate ? "文本较大，为近似对比（增删计数精确，新增段位置近似）。" : ""}</p>
    ${st.added === 0 && st.removed === 0 ? `<p class="hint">🎉 与当前正文段落完全相同。</p>` : ""}
    <div class="diff-list">${shown.map(part => `
      <p class="diff-part diff-${esc(part.type)}"><span class="diff-sign" aria-label="${esc(label[part.type] || "")}">${esc(sign[part.type] || "")}</span><span>${esc(part.text)}</span></p>`).join("") || `<p class="hint">快照与当前正文都为空。</p>`}
    </div>
    ${result.parts.length > shown.length ? `<p class="hint">段落较多，仅显示前 ${shown.length} 段（共 ${result.parts.length} 段），上方统计为全量。</p>` : ""}`,
    [{ label: "关闭", primary: true, onClick: closeModal }]);
}
function addSnapshot(chapter, silent = false, label = "") {
  if (!chapter) return;
  chapter.snapshots = snapshotsOf(chapter); // 先清坏条目，避免坏快照长期驻留/渲染崩溃
  // 当前章取编辑器里的最新内容；其他章（全书替换时）取其已保存的正文。
  // label 为兼容可选标注（如场景调序前的「场景调序前」），旧快照无此字段、
  // 历史列表按无标注显示，恢复逻辑不读 label、标题正文口径不变。
  const isActive = chapter.id === state.activeChapterId;
  const snap = {
    id: uid(), time: Date.now(),
    title: isActive ? ($("#chapterTitle").value || chapter.title) : chapter.title,
    content: isActive ? $("#editor").value : chapter.content
  };
  if (label) snap.label = String(label);
  chapter.snapshots.push(snap);
  if (chapter.snapshots.length > 30) chapter.snapshots = chapter.snapshots.slice(-30);
  const savedSnap = chapter.snapshots[chapter.snapshots.length - 1];
  if (savedSnap) autoSnapState.set(chapter.id, { time: savedSnap.time, words: wordCount(savedSnap.content) });
  saveState(true); renderSnapshots();
  if (!silent) toast("历史快照已保存");
}
/* ---------- 成就 / 周报 / 写作挑战（goal-tools） ---------- */
// computeStats 入参：作品传 liveNovelView（回收站章排除，与全站口径一致）；
// 伏笔回收数从「伏笔」设定卡的「当前状态：已回收/已揭晓」行派生（模板卡字段），
// 与作品自带 foreshadows 数组合并后交给 computeStats 计数。
function goalStateLike() {
  return {
    novels: state.novels.map(n => {
      const fromNotes = (Array.isArray(n.notes) ? n.notes : [])
        .filter(note => note && note.type === "伏笔")
        .map(note => ({
          status: /当前状态\s*[:：]\s*(已回收|已揭晓)/.test(note.content || "") ? "已回收" : "未回收"
        }));
      return { ...liveNovelView(n), foreshadows: [...(Array.isArray(n.foreshadows) ? n.foreshadows : []), ...fromNotes] };
    }),
    daily: state.daily,
    sprintSessions: state.sprintSessions
  };
}
// 评估成就并持久化新解锁；只在确有新解锁时 toast 庆祝（已记录的不会重复弹）。
// 返回 { stats, result }，模块未加载时返回 null（调用方显示占位提示，不崩）。
function evaluateAndPersistAchievements() {
  if (!computeStats || !evaluateAchievements) return null;
  if (!Array.isArray(state.unlockedAchievements)) state.unlockedAchievements = [];
  const stats = computeStats(goalStateLike(), todayKey());
  const result = evaluateAchievements(stats, state.unlockedAchievements);
  if (result.newlyUnlocked.length) {
    const known = new Set(state.unlockedAchievements);
    result.newlyUnlocked.forEach(a => known.add(a.id));
    state.unlockedAchievements = [...known];
    saveState(true);
    const names = result.newlyUnlocked.map(a => `${a.icon} ${a.name}`).join("、");
    toast(`🎉 解锁成就：${names}`);
  }
  return { stats, result };
}
function achievementsHtml(evaluated) {
  if (!evaluated) return `<h3>成就</h3><p class="hint">成就模块未加载，请刷新页面后重试。</p>`;
  const { result } = evaluated;
  const byId = new Map([...result.unlocked, ...result.locked].map(a => [a.id, a]));
  const ordered = (ACHIEVEMENTS || []).map(def => byId.get(def.id)).filter(Boolean);
  return `<h3>成就 <small>${result.unlockedCount} / ${result.total}（${result.percent}%）</small></h3>
    <div class="progress achievement-overall"><i style="width:${result.percent}%"></i></div>
    <div class="achievement-grid">${ordered.map(a => `
      <article class="achievement-card ${a.unlocked ? "unlocked" : "locked"}" title="${esc(a.desc)}">
        <div class="achievement-icon" aria-hidden="true">${esc(a.icon)}</div>
        <b>${esc(a.name)}</b>
        <span class="achievement-desc">${esc(a.desc)}</span>
        <div class="progress achievement-progress"><i style="width:${a.progress.percent}%"></i></div>
        <span class="achievement-meta">${a.unlocked ? "已解锁" : `${a.progress.current.toLocaleString()} / ${a.progress.target.toLocaleString()}（${a.progress.percent}%）`}</span>
      </article>`).join("")}
    </div>
    <p class="hint">成就按全部作品统计（回收站章节不计）；解锁后永久保留，删稿也不会收回。</p>`;
}
function weeklyHtml(report) {
  if (!report) return `<h3>本周周报</h3><p class="hint">周报模块未加载，请刷新页面后重试。</p>`;
  return `<h3>本周周报 <small>${esc(report.weekStart)} — ${esc(report.weekEnd)}（周一起算）</small></h3>
    <p class="weekly-text">${esc(report.text)}</p>
    <table class="analysis-table weekly-table">
      <thead><tr><th>日期</th><th>字数</th><th>目标</th></tr></thead>
      <tbody>${report.days.map(d => `<tr class="${d.isToday ? "weekly-today" : ""}${d.isFuture ? " weekly-future" : ""}">
        <td>${esc(d.label)} ${esc(d.dateKey.slice(5))}${d.isToday ? "（今天）" : ""}</td>
        <td>${d.isFuture ? "—" : d.words.toLocaleString()}</td>
        <td>${d.isFuture || d.goalMet == null ? "—" : d.goalMet ? "✅ 达标" : "未达标"}</td>
      </tr>`).join("")}</tbody>
    </table>
    <div class="row wrap"><button class="btn small ghost" id="btnCopyWeekly">复制周报</button></div>`;
}
/* ---------- 写作报表 / 本月小结（report-tools） ----------
   与上方 goal-tools「本周周报」（周一起算的自然周）口径不同：这里是滚动近 7/30 天
   （含今天往前数），并带环比、每日柱状图与本月小结，故标题与文案明确区分、不重名。
   state.daily 为扁平合并记录，传扁平结构，占比只显示「全部作品」一行。 */
let reportRangeDays = 7; // 报表区间（7 或 30），只存内存、重渲染不丢
// 环比文案 + 涨跌色：上一周期为 0 时百分比无从计算，如实说明不编造。
function reportCompareHtml(changeWords, changePercent, prevWords, prevLabel) {
  if (!(prevWords > 0)) return `<span class="report-compare report-flat">${esc(prevLabel)}无记录，无法计算环比</span>`;
  if (!changeWords) return `<span class="report-compare report-flat">与${esc(prevLabel)}持平（${prevWords.toLocaleString()} 字）</span>`;
  const up = changeWords > 0;
  const pct = changePercent == null ? "" : `（${up ? "+" : ""}${changePercent}%）`;
  return `<span class="report-compare ${up ? "report-up" : "report-down"}">${up ? "▲ 多写" : "▼ 少写"} ${Math.abs(changeWords).toLocaleString()} 字${pct}</span><span class="report-compare-prev">${esc(prevLabel)} ${prevWords.toLocaleString()} 字</span>`;
}
function reportHtml() {
  if (!writingReport || !reportText || !monthlySummary) {
    return `<h3>写作报表</h3><p class="hint">报表模块未加载，请刷新页面后重试。</p>`;
  }
  const days = reportRangeDays === 30 ? 30 : 7;
  const report = writingReport(state.daily, state.novels, { days, today: todayKey() });
  const now = new Date();
  const month = monthlySummary(state.daily, now.getFullYear(), now.getMonth() + 1, { today: todayKey() });
  const maxWords = Math.max(1, ...report.daily.map(d => d.words));
  const best = report.bestDay && report.bestDay.words > 0 ? report.bestDay : null;
  return `<h3>写作报表 <small>滚动近 ${days} 天 · ${esc(report.startDate)} — ${esc(report.endDate)}</small></h3>
    <p class="hint">与上方「本周周报」（周一起算）不同：这里按含今天的滚动近 ${days} 天统计，并与紧邻的前 ${days} 天环比。每日字数是全部作品合并记录，暂不区分单本。</p>
    <div class="row wrap report-range" role="group" aria-label="报表区间">
      ${[7, 30].map(n => `<button class="btn small ${n === days ? "primary" : "ghost"}" data-report-days="${n}" aria-pressed="${n === days}">近 ${n} 天</button>`).join("")}
      <button class="btn small ghost" id="btnCopyReport">复制报表</button>
    </div>
    <div class="stats-grid report-grid">
      <div class="stat-chip"><b>${report.totalWords.toLocaleString()} 字</b><span>近 ${days} 天总字数（日均 ${Math.round(report.averagePerDay).toLocaleString()} 字）</span></div>
      <div class="stat-chip"><b>${report.activeDays} / ${days} 天</b><span>动笔天数</span></div>
      <div class="stat-chip"><b>${best ? `${best.words.toLocaleString()} 字` : "—"}</b><span>最高产日${best ? `（${esc(best.date)} ${esc(best.weekdayLabel)}）` : "（暂无动笔记录）"}</span></div>
      <div class="stat-chip"><b>${report.longestStreak} 天</b><span>区间内最长连续动笔</span></div>
    </div>
    <p class="report-compare-line">环比：${reportCompareHtml(report.changeWords, report.changePercent, report.prevWords, `前 ${days} 天`)}</p>
    ${report.totalWords > 0 ? "" : `<p class="hint">近 ${days} 天暂无写作记录，开始写作后这里会显示每日柱状图与占比。</p>`}
    <div class="report-chart" role="img" aria-label="近 ${days} 天每日字数柱状图，总字数 ${report.totalWords.toLocaleString()} 字，动笔 ${report.activeDays} 天">
      ${report.daily.map(d => `<div class="report-bar-col" title="${esc(d.date)}（${esc(d.weekdayLabel)}）：${d.words.toLocaleString()} 字">
        ${days <= 7 ? `<span class="report-bar-value">${d.words > 0 ? d.words.toLocaleString() : ""}</span>` : ""}
        <span class="report-bar-track"><i class="report-bar${d.date === report.endDate ? " report-bar-today" : ""}" style="height:${d.words > 0 ? Math.max(3, Math.round(d.words / maxWords * 100)) : 0}%"></i></span>
        <span class="report-bar-label">${days <= 7 ? esc(d.weekdayLabel) : esc(d.date.slice(8))}</span>
      </div>`).join("")}
    </div>
    <h4 class="outline-sub">各书占比</h4>
    ${report.byNovel.length ? report.byNovel.map(e => `<div class="report-share-row">
        <span class="report-share-title">${esc(e.title)}</span>
        <span class="report-share-bar"><i style="width:${Math.round((e.share || 0) * 100)}%"></i></span>
        <span class="report-share-num">${e.words.toLocaleString()} 字（${Math.round((e.share || 0) * 1000) / 10}%）</span>
      </div>`).join("") : `<p class="hint">暂无（区间内没有写作记录）。</p>`}
    ${month ? `<h4 class="outline-sub">本月小结 <small>${month.year} 年 ${month.month} 月 · 截至今天（已过 ${month.elapsedDays} 天）</small></h4>
    <div class="stats-grid report-grid">
      <div class="stat-chip"><b>${month.totalWords.toLocaleString()} 字</b><span>本月总字数</span></div>
      <div class="stat-chip"><b>${month.activeDays} 天</b><span>本月动笔天数</span></div>
      <div class="stat-chip"><b>${Math.round(month.averagePerDay).toLocaleString()} 字</b><span>日均（按本月已过天数）</span></div>
      <div class="stat-chip"><b class="report-month-compare">${reportCompareHtml(month.changeWords, month.changePercent, month.prevWords, "上月整月")}</b><span>与上月环比</span></div>
    </div>` : ""}`;
}
function bindReportTools() {
  $$("[data-report-days]").forEach(btn => btn.onclick = () => {
    reportRangeDays = Number(btn.dataset.reportDays) === 30 ? 30 : 7;
    renderStats();
  });
  const copyBtn = $("#btnCopyReport");
  if (copyBtn) copyBtn.onclick = () => {
    if (!writingReport || !reportText) return toast("报表模块未加载，请刷新页面后重试");
    const days = reportRangeDays === 30 ? 30 : 7;
    const report = writingReport(state.daily, state.novels, { days, today: todayKey() });
    copyText(reportText(report), `近 ${days} 天报表已复制`);
  };
}
// 挑战表单草稿与每日表展开状态只存内存：统计页随打字重渲染时不丢输入/不自动收起。
let challengeDraft = null;
let challengeScheduleOpen = false;
function challengeHtml() {
  const stored = sanitizeChallenge(state.challenge);
  if (!stored) {
    const draft = challengeDraft || { days: 30, totalWords: 100000, startKey: todayKey() };
    return `<h3>写作挑战</h3>
      <p class="hint">给自己定一个期限目标，例如 30 天写 10 万字。进度按每日写作字数自动计算。</p>
      <div class="challenge-form">
        <label>天数<input id="challengeDays" type="number" min="1" max="3660" step="1" value="${esc(draft.days)}"></label>
        <label>总字数<input id="challengeTotalWords" type="number" min="1" step="1000" value="${esc(draft.totalWords)}"></label>
        <label>开始日期<input id="challengeStartKey" type="date" value="${esc(draft.startKey)}"></label>
      </div>
      <div class="row wrap"><button class="btn small primary" id="btnCreateChallenge">开始挑战</button></div>`;
  }
  if (!challengePlan || !checkChallenge) {
    return `<h3>写作挑战</h3><p class="hint">挑战模块未加载，请刷新页面后重试。</p>
      <div class="row wrap"><button class="btn small ghost danger" id="btnCancelChallenge">取消挑战</button></div>`;
  }
  let plan, check;
  try {
    plan = challengePlan(stored);
    check = checkChallenge(plan, state.daily, todayKey());
  } catch (err) {
    return `<h3>写作挑战</h3><p class="hint">已保存的挑战计划无法解析（${esc(err && err.message ? err.message : err)}），可取消后重新设置。</p>
      <div class="row wrap"><button class="btn small ghost danger" id="btnCancelChallenge">取消挑战</button></div>`;
  }
  const diffText = check.diffWords > 0 ? `超前 ${check.diffWords.toLocaleString()} 字`
    : check.diffWords < 0 ? `落后 ${(-check.diffWords).toLocaleString()} 字` : "与计划持平";
  return `<h3>写作挑战 <small>${esc(plan.title)} · ${esc(plan.startKey)} — ${esc(plan.endKey)}</small></h3>
    <p class="challenge-status challenge-${esc(check.status)}">${esc(check.statusText)}</p>
    <div class="progress challenge-progress"><i style="width:${check.progressPercent}%"></i></div>
    <div class="stats-grid challenge-grid">
      <div class="stat-chip"><b>${check.actualWords.toLocaleString()} / ${check.totalWords.toLocaleString()}</b><span>已写 / 目标（${check.progressPercent}%）</span></div>
      <div class="stat-chip"><b>${check.expectedWords.toLocaleString()}</b><span>截至今天应累计</span></div>
      <div class="stat-chip"><b>${esc(diffText)}</b><span>进度差</span></div>
      <div class="stat-chip"><b>${check.catchUpWords.toLocaleString()} 字</b><span>需补字数</span></div>
      <div class="stat-chip"><b>${check.remainingWords.toLocaleString()} 字</b><span>距目标还差</span></div>
      <div class="stat-chip"><b>${check.remainingDays} 天</b><span>剩余天数（含今天）</span></div>
      <div class="stat-chip"><b>${check.requiredPerDay == null ? "—" : check.requiredPerDay.toLocaleString() + " 字"}</b><span>剩余日均需写</span></div>
      <div class="stat-chip"><b>${check.todayWords.toLocaleString()} / ${check.todayTarget.toLocaleString()}</b><span>今日已写 / 今日目标</span></div>
    </div>
    <details class="challenge-schedule" id="challengeSchedule" ${challengeScheduleOpen ? "open" : ""}>
      <summary>每日目标表（${plan.schedule.length} 天，日均 ${plan.dailyAverage.toLocaleString()} 字）</summary>
      <table class="analysis-table">
        <thead><tr><th>日期</th><th>目标</th><th>实际</th><th>累计目标</th></tr></thead>
        <tbody>${plan.schedule.map(d => `<tr class="${d.dateKey === todayKey() ? "weekly-today" : ""}">
          <td>${esc(d.dateKey)} ${esc(d.label)}${d.dateKey === todayKey() ? "（今天）" : ""}</td>
          <td>${d.target.toLocaleString()}</td>
          <td>${d.dateKey > todayKey() ? "—" : esc((state.daily[d.dateKey] || 0).toLocaleString())}</td>
          <td>${d.cumulativeTarget.toLocaleString()}</td>
        </tr>`).join("")}</tbody>
      </table>
    </details>
    <div class="row wrap"><button class="btn small ghost danger" id="btnCancelChallenge">取消挑战</button></div>`;
}
function bindGoalTools(report) {
  const copyBtn = $("#btnCopyWeekly");
  if (copyBtn && report) copyBtn.onclick = () => copyText(report.text, "周报已复制");
  const createBtn = $("#btnCreateChallenge");
  if (createBtn) {
    const readDraft = () => ({
      days: $("#challengeDays") ? $("#challengeDays").value : "",
      totalWords: $("#challengeTotalWords") ? $("#challengeTotalWords").value : "",
      startKey: $("#challengeStartKey") ? $("#challengeStartKey").value : ""
    });
    ["#challengeDays", "#challengeTotalWords", "#challengeStartKey"].forEach(sel => {
      const el = $(sel);
      if (el) el.oninput = () => { challengeDraft = readDraft(); };
    });
    createBtn.onclick = () => {
      const raw = readDraft();
      const candidate = sanitizeChallenge({ days: Number(raw.days), totalWords: Number(raw.totalWords), startKey: raw.startKey });
      if (!candidate) return toast("请填写有效的天数、总字数与开始日期");
      try { if (challengePlan) challengePlan(candidate); }
      catch (err) { return toast("挑战计划无效：" + (err && err.message ? err.message : err)); }
      state.challenge = candidate;
      challengeDraft = null;
      challengeScheduleOpen = false;
      saveState(true);
      renderStats();
      toast(`挑战开始：${candidate.days} 天写 ${candidate.totalWords.toLocaleString()} 字，加油！`);
    };
  }
  const cancelBtn = $("#btnCancelChallenge");
  if (cancelBtn) cancelBtn.onclick = () => confirmModal("取消挑战", "当前写作挑战会被取消（每日字数记录不受影响），之后可重新设置。确定取消吗？", () => {
    state.challenge = null;
    challengeDraft = null;
    challengeScheduleOpen = false;
    saveState(true);
    renderStats();
    toast("挑战已取消");
  });
  const schedule = $("#challengeSchedule");
  if (schedule && schedule.addEventListener) {
    schedule.addEventListener("toggle", () => { challengeScheduleOpen = !!schedule.open; });
  }
}
let statsCal = null; // 统计日历当前显示的 { year, month }，null 表示本月
/* ---------- 连载计划（schedule-tools.js：存稿 / 发布记录 / 补稿） ----------
   设置存兼容字段 novel.publishPlan={ dailyCount, weekdays, targetStockpile }
   （weekdays 为 JS 星期 0=周日…6=周六），发布记录存 novel.publishLog=
   { 'YYYY-MM-DD': 当天发布章数 }；旧数据无此二字段时一律按默认值读，
   只在用户改设置/记发布时才写回，不破坏 localStorage 结构。 */
const PUBLISH_WEEKDAY_OPTS = [
  { value: 1, label: "周一" }, { value: 2, label: "周二" }, { value: 3, label: "周三" },
  { value: 4, label: "周四" }, { value: 5, label: "周五" }, { value: 6, label: "周六" },
  { value: 0, label: "周日" }
];
const PLAN_STATUS = {
  ample: { label: "充足", cls: "plan-ample" },
  tight: { label: "偏紧", cls: "plan-tight" },
  danger: { label: "危险", cls: "plan-danger" },
  out: { label: "已断更", cls: "plan-out" }
};
function publishPlanOf(novel) {
  const raw = novel && novel.publishPlan && typeof novel.publishPlan === "object" && !Array.isArray(novel.publishPlan)
    ? novel.publishPlan : {};
  const daily = Math.floor(Number(raw.dailyCount));
  const target = Math.floor(Number(raw.targetStockpile));
  let weekdays = Array.isArray(raw.weekdays)
    ? [...new Set(raw.weekdays.map(v => Math.floor(Number(v))).filter(v => v >= 0 && v <= 6))] : [];
  if (!weekdays.length) weekdays = [0, 1, 2, 3, 4, 5, 6]; // 缺失/全非法默认每天发
  return {
    dailyCount: Number.isFinite(daily) ? Math.min(5, Math.max(1, daily)) : 1,
    weekdays,
    targetStockpile: Number.isFinite(target) && raw.targetStockpile != null
      ? Math.min(999, Math.max(0, target)) : 7
  };
}
function publishLogOf(novel) {
  const raw = novel && novel.publishLog && typeof novel.publishLog === "object" && !Array.isArray(novel.publishLog)
    ? novel.publishLog : {};
  const log = {};
  Object.entries(raw).forEach(([key, value]) => {
    const n = Math.floor(Number(value));
    if (/^\d{4}-\d{2}-\d{2}$/.test(key) && Number.isFinite(n) && n > 0) log[key] = Math.min(99, n);
  });
  return log;
}
function serialPlanHtml(novel) {
  if (!stockpilePlan || !publishStreak || !catchUpPlan) {
    return `<h3>连载计划</h3><p class="hint">连载计划模块未加载，请刷新页面后重试。</p>`;
  }
  const planCfg = publishPlanOf(novel);
  const log = publishLogOf(novel);
  const today = todayKey();
  const todayCount = log[today] || 0;
  // 传完整章节数组：模块内部排除回收站章，只算 status=done 为存稿、按原顺序排期
  const plan = stockpilePlan(novel.chapters || [], {
    dailyPublishCount: planCfg.dailyCount,
    publishWeekdays: planCfg.weekdays,
    startDate: today,
    scheduleDays: 14
  });
  const streak = publishStreak(log, today);
  const live = liveChapters(novel);
  const written = live.map(c => wordCount(c.content)).filter(w => w > 0);
  const avgWords = plan.avgWordsPerChapter
    || (written.length ? Math.round(written.reduce((s, w) => s + w, 0) / written.length) : 0)
    || (novel.dailyGoal > 0 ? novel.dailyGoal : 2000);
  const catchUp = catchUpPlan({
    stockpileChapters: plan.stockpileCount,
    targetStockpile: planCfg.targetStockpile,
    dailyPublishCount: planCfg.dailyCount,
    days: 7,
    avgChapterWords: avgWords
  });
  const status = PLAN_STATUS[plan.statusLevel] || PLAN_STATUS.out;
  const lastText = streak.daysSinceLastPublish == null ? "从未记录"
    : streak.daysSinceLastPublish === 0 ? `今天（${streak.lastPublishDate}）`
    : streak.daysSinceLastPublish === 1 ? `昨天（${streak.lastPublishDate}，距今 1 天）`
    : `${streak.lastPublishDate}（${streak.daysSinceLastPublish} 天前）`;
  const breakNote = plan.stockpileCount === 0
    ? `没有存稿，首个无章可发的发布日是 <b>${esc(plan.firstMissedPublishDate || "—")}</b>，尽快写一章补上。`
    : `存稿可发到 <b>${esc(plan.lastPublishDate || "—")}</b>；预计断更 <b>${esc(plan.firstMissedPublishDate || "—")}</b>（首个无章可发的发布日${plan.breakDate && plan.breakDate !== plan.firstMissedPublishDate ? `；存稿发完的次日是 ${esc(plan.breakDate)}，若那天不发布则顺延到上述发布日` : ""}）。`;
  return `
    <h3>连载计划</h3>
    <p class="hint">存稿只算状态为「完成」的未删章节，按章节顺序排期发布；设置与发布记录按作品保存在本浏览器。把章节标为「完成」即计入存稿。</p>
    <div class="serial-settings">
      <label>每天发几章
        <select id="planDailyCount" aria-label="每天发布章数">
          ${[1, 2, 3, 4, 5].map(n => `<option value="${n}" ${n === planCfg.dailyCount ? "selected" : ""}>${n} 章</option>`).join("")}
        </select>
      </label>
      <label>目标存稿（章）
        <input id="planTarget" type="number" min="0" max="999" step="1" value="${planCfg.targetStockpile}" aria-label="目标存稿章数">
      </label>
      <div class="serial-weekdays" role="group" aria-label="发布星期">
        <span>发布星期</span>
        ${PUBLISH_WEEKDAY_OPTS.map(d => `<label><input type="checkbox" data-plan-weekday="${d.value}" ${planCfg.weekdays.includes(d.value) ? "checked" : ""}> ${d.label}</label>`).join("")}
      </div>
    </div>
    <div class="stats-grid">
      <div class="stat-chip"><b>${plan.stockpileCount} 章 <span class="badge plan-badge ${status.cls}">${status.label}</span></b><span>当前存稿</span></div>
      <div class="stat-chip"><b>${plan.stockpileWords.toLocaleString()} 字</b><span>存稿字数${plan.avgWordsPerChapter ? `（平均 ${plan.avgWordsPerChapter.toLocaleString()} 字/章）` : ""}</span></div>
      <div class="stat-chip"><b>${plan.publishDaysCovered} 个发布日</b><span>存稿能撑</span></div>
      <div class="stat-chip"><b>${esc(plan.firstMissedPublishDate || "—")}</b><span>预计断更（首个无章可发的发布日）</span></div>
    </div>
    <p class="hint">${breakNote}</p>
    <p class="hint">补稿计划（7 天内达到目标存稿 ${planCfg.targetStockpile} 章，按平均 ${avgWords.toLocaleString()} 字/章估算）：${esc(catchUp.message)}${catchUp.tight ? ` <span class="badge plan-badge plan-danger">吃紧</span>` : ""}${planCfg.weekdays.length < 7 ? " 注：补稿估算按每天都发布计算，未扣除休息日，实际压力更小。" : ""}</p>
    <h4 class="outline-sub">发布记录</h4>
    <div class="stats-grid">
      <div class="stat-chip"><b>${streak.streak} 天</b><span>连续发布（今天或昨天发过才算在连）</span></div>
      <div class="stat-chip"><b>${streak.monthPublishDays} 天</b><span>本月发布天数</span></div>
      <div class="stat-chip"><b>${streak.last30PublishDays} / 30 天（${streak.publishRate30Percent}%）</b><span>近 30 天发布率</span></div>
      <div class="stat-chip"><b>${esc(lastText)}</b><span>距上次发布</span></div>
    </div>
    <div class="row wrap serial-record">
      <button class="btn small primary" id="btnPlanRecordToday" ${todayCount >= planCfg.dailyCount ? "disabled" : ""}>${todayCount > 0 ? `记录今日已发布（补到计划 ${planCfg.dailyCount} 章）` : `记录今日已发布（${planCfg.dailyCount} 章）`}</button>
      <span class="serial-today">今日已发布
        <button class="btn small ghost" id="btnPlanTodayMinus" aria-label="今日发布章数减一" ${todayCount <= 0 ? "disabled" : ""}>−</button>
        <b>${todayCount} 章</b>
        <button class="btn small ghost" id="btnPlanTodayPlus" aria-label="今日发布章数加一">＋</button>
      </span>
    </div>
    <p class="hint">发布记录只记日期与章数（手动记录，不会自动扣减存稿；发完的章节记得改状态或移出完成列表，存稿测算才准）。</p>
    <h4 class="outline-sub">未来 14 天安排</h4>
    <div class="serial-table-wrap">
      <table class="analysis-table serial-table">
        <thead><tr><th>日期</th><th>星期</th><th>发布章节</th><th>剩余存稿</th></tr></thead>
        <tbody>${plan.schedule.map((d, i) => `<tr${i === 0 ? ` class="serial-today-row"` : ""}>
          <td>${esc(d.date)}${i === 0 ? "（今天）" : ""}</td>
          <td>${esc(d.weekdayLabel)}</td>
          <td class="serial-titles">${!d.isPublishDay ? `<span class="hint">休息，不发布</span>`
            : d.titles.length ? esc(d.titles.join("、"))
            : `<span class="badge plan-badge plan-out">无章可发</span>`}</td>
          <td>${d.remainingStockpile} 章</td>
        </tr>`).join("")}</tbody>
      </table>
    </div>
    <div class="row wrap serial-ics">
      <button class="btn small ghost" id="btnExportPublishIcs">导出到日历 (.ics)</button>
      <span class="hint">把未来 14 天有存稿可发的发布日导出为日历文件，可导入系统日历提醒更新。</span>
    </div>`;
}
function bindSerialPlan() {
  const novel = activeNovel(); if (!novel) return;
  const savePlan = patch => {
    novel.publishPlan = { ...publishPlanOf(novel), ...patch };
    novel.updatedAt = Date.now();
    saveState(true); renderStats();
  };
  const daily = $("#planDailyCount");
  if (daily) daily.onchange = () => savePlan({ dailyCount: Number(daily.value) });
  const target = $("#planTarget");
  if (target) target.onchange = () => savePlan({ targetStockpile: Number(target.value) });
  $$("[data-plan-weekday]").forEach(box => box.onchange = () => {
    const weekdays = $$("[data-plan-weekday]").filter(b => b.checked).map(b => Number(b.dataset.planWeekday));
    if (!weekdays.length) { toast("至少保留一个发布日"); renderStats(); return; }
    savePlan({ weekdays });
  });
  const setTodayCount = (n, msg) => {
    const log = publishLogOf(novel);
    if (n <= 0) delete log[todayKey()]; else log[todayKey()] = Math.min(99, n);
    novel.publishLog = log;
    novel.updatedAt = Date.now();
    saveState(true); renderStats();
    if (msg) toast(msg);
  };
  const record = $("#btnPlanRecordToday");
  if (record) record.onclick = () => {
    const cfg = publishPlanOf(novel);
    setTodayCount(Math.max(publishLogOf(novel)[todayKey()] || 0, cfg.dailyCount),
      `已记录今日发布 ${cfg.dailyCount} 章`);
  };
  const minus = $("#btnPlanTodayMinus"), plus = $("#btnPlanTodayPlus");
  if (minus) minus.onclick = () => setTodayCount((publishLogOf(novel)[todayKey()] || 0) - 1);
  if (plus) plus.onclick = () => setTodayCount((publishLogOf(novel)[todayKey()] || 0) + 1);
  const icsBtn = $("#btnExportPublishIcs");
  if (icsBtn) icsBtn.onclick = () => {
    if (!publishPlanToIcs || !stockpilePlan) return toast("日历导出模块未加载，请刷新页面后重试");
    // 与 serialPlanHtml 同口径重算当前计划（设置变更都会重渲染，数据一致）
    const cfg = publishPlanOf(novel);
    const plan = stockpilePlan(novel.chapters || [], {
      dailyPublishCount: cfg.dailyCount,
      publishWeekdays: cfg.weekdays,
      startDate: todayKey(),
      scheduleDays: 14
    });
    const result = publishPlanToIcs(plan, novel.title || "未命名作品");
    if (!result.eventCount) {
      return toast("未来 14 天没有可发布的存稿章节，暂无可导出到日历的发布日（先把章节标为「完成」计入存稿）");
    }
    download(result.fileName, result.ics, "text/calendar;charset=utf-8");
    toast(`已导出 ${result.eventCount} 个发布日到日历文件，可导入系统日历`);
  };
}

function renderStats() {
  const novel = activeNovel(); if (!novel) return;
  const days = [...Array(14)].map((_, i) => {
    const d = new Date(); d.setDate(d.getDate() - (13 - i));
    const key = d.toLocaleDateString("sv-SE");
    return { label: `${d.getMonth() + 1}/${d.getDate()}`, words: state.daily[key] || 0 };
  });
  const max = Math.max(1, ...days.map(d => d.words));
  const goal = novel.dailyGoal || 2000;
  const streak = streakInfo ? streakInfo(state.daily, todayKey(), goal) : null;
  const streakDays = streak ? streak.currentStreak : 0;
  const reading = estimateReadingTime ? estimateReadingTime(liveNovelView(novel)) : null;
  const forecast = goalForecast && novel.targetWords > 0
    ? goalForecast(novelWords(novel), novel.targetWords, state.daily, todayKey()) : null;
  if (!statsCal) { const now = new Date(); statsCal = { year: now.getFullYear(), month: now.getMonth() + 1 }; }
  const cal = calendarMonth ? calendarMonth(state.daily, statsCal.year, statsCal.month, goal, todayKey()) : null;
  const chapter = activeChapter();
  const chapterAnalysis = analyzeText(chapter ? chapter.content : "");
  const bookAnalysis = analyzeText(liveChapters(novel).map(c => c.content || "").join("\n\n"));
  const pct = r => (r * 100).toFixed(1) + "%";
  const chapterContent = chapter ? chapter.content : "";
  const repeated = repeatedPhrases ? repeatedPhrases(chapterContent, { limit: 10 }) : [];
  const hints = readabilityHints ? readabilityHints(chapterContent) : [];
  const analysisRows = [
    ["段落数", chapterAnalysis.paragraphCount, bookAnalysis.paragraphCount],
    ["句子数", chapterAnalysis.sentenceCount, bookAnalysis.sentenceCount],
    ["平均句长（字）", chapterAnalysis.avgSentenceLength, bookAnalysis.avgSentenceLength],
    ["对话占比", pct(chapterAnalysis.dialogueRatio), pct(bookAnalysis.dialogueRatio)],
    ["最长段落（字）", chapterAnalysis.longestParagraph, bookAnalysis.longestParagraph]
  ];
  const evaluatedAchievements = evaluateAndPersistAchievements();
  const weekly = weeklyReport ? weeklyReport(state.daily, todayKey(), goal) : null;
  $("#statsBox").innerHTML = `
    <div class="stats-grid">
      <div class="stat-chip"><b>${novelWords(novel).toLocaleString()}</b><span>全书字数</span></div>
      <div class="stat-chip"><b>${liveChapters(novel).filter(c => c.status === "done").length}/${liveChapters(novel).length}</b><span>完成章节</span></div>
      <div class="stat-chip"><b>${esc((state.daily[todayKey()] || 0).toLocaleString())}</b><span>今日已写</span></div>
      <div class="stat-chip"><b>${streakDays} 天</b><span>当前连续写作</span></div>
      <div class="stat-chip"><b>${streak ? streak.longestStreak : 0} 天</b><span>最长连续</span></div>
      <div class="stat-chip"><b>${reading ? esc(reading.durationText) : "—"}</b><span>预计阅读时长（全书）</span></div>
    </div>
    ${streak ? `<table class="analysis-table">
      <thead><tr><th></th><th>总字数</th><th>日均</th><th>写作天数</th><th>达标天数</th></tr></thead>
      <tbody>
        <tr><td>近 7 天</td><td>${streak.last7.total.toLocaleString()}</td><td>${streak.last7.average}</td><td>${streak.last7.activeDays}</td><td>${streak.last7.goalDays}</td></tr>
        <tr><td>近 30 天</td><td>${streak.last30.total.toLocaleString()}</td><td>${streak.last30.average}</td><td>${streak.last30.activeDays}</td><td>${streak.last30.goalDays}</td></tr>
      </tbody></table>` : ""}
    ${achievementsHtml(evaluatedAchievements)}
    ${weeklyHtml(weekly)}
    ${reportHtml()}
    ${challengeHtml()}
    <h3>完稿预测</h3>
    ${forecast ? `
      <div class="progress forecast-bar"><i style="width:${Math.min(100, forecast.progressPercent || 0)}%"></i></div>
      <p class="hint">已写 ${forecast.novelWords.toLocaleString()} / 目标 ${forecast.targetWords.toLocaleString()} 字（${forecast.progressPercent}%）${forecast.done
        ? "，已达到目标 🎉"
        : `，还差 ${forecast.remainingWords.toLocaleString()} 字` + (forecast.finishDateKey
          ? `；按近 14 天日均 ${forecast.averagePerDay} 字，预计 <b>${forecast.finishDateKey}</b> 完稿（约 ${forecast.daysNeeded} 天）。`
          : "；近 14 天暂无写作记录，写几天后就能预测完稿日。")}</p>`
      : `<p class="hint">在「作品设置」里填上目标总字数，这里会按近 14 天日均预测完稿日期。</p>`}
    ${deadlineStatsHtml(novel)}
    ${serialPlanHtml(novel)}
    ${cal ? `<h3>写作日历</h3>
    <div class="row between cal-head">
      <button class="btn small ghost" id="btnCalPrev">‹ 上月</button>
      <b>${cal.year} 年 ${cal.month} 月</b>
      <button class="btn small ghost" id="btnCalNext">下月 ›</button>
    </div>
    <div class="cal-grid cal-dow"><span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span><span>日</span></div>
    ${cal.weeks.map(week => `<div class="cal-grid">${week.map(c =>
      `<div class="cal-cell lv${c.level}${c.inMonth ? "" : " out"}${c.isToday ? " today" : ""}" title="${c.dateKey}：${c.words.toLocaleString()} 字${c.goalMet ? "（达标）" : ""}">${c.day}</div>`).join("")}</div>`).join("")}
    <p class="hint">本月共写 ${(cal.totalWords || 0).toLocaleString()} 字 · 写作 ${cal.activeDays || 0} 天${cal.goalDays != null ? ` · 达标 ${cal.goalDays} 天` : ""}。颜色越深写得越多（按每日目标 ${esc(goal.toLocaleString())} 字分级）。</p>` : ""}
    <p class="hint">${state.settings.lastBackupAt ? `上次备份：${fmtDate(state.settings.lastBackupAt)}。` : "尚未导出过备份。"}稿件只存在本浏览器，记得定期导出 JSON。</p>
    <h3>近 14 天</h3>
    ${days.map(d => `<div class="bar-row"><span>${esc(d.label)}</span><span class="bar"><i style="width:${d.words / max * 100}%"></i></span><span>${esc(d.words)} 字</span></div>`).join("")}
    <h3>文本分析</h3>
    <table class="analysis-table">
      <thead><tr><th></th><th>本章</th><th>全书</th></tr></thead>
      <tbody>${analysisRows.map(([label, a, b]) => `<tr><td>${label}</td><td>${a}</td><td>${b}</td></tr>`).join("")}</tbody>
    </table>
    <p class="hint">对话占比按成对引号（“…”「…」）内文字占总字数计算；平均句长为总字数除以句子数。</p>
    <h3>本章重复短语 Top 10</h3>
    ${repeated.length
      ? `<div class="phrase-list">${repeated.map(r => `<span class="phrase-chip">${esc(r.phrase)} <b>×${r.count}</b></span>`).join("")}</div>
         <p class="hint">出现 3 次以上的 2–4 字短语，帮你发现口头禅式重复。</p>`
      : `<p class="hint">本章没有出现 3 次以上的重复短语。</p>`}
    <h3>本章可读性提示</h3>
    ${hints.length
      ? `<ul class="hint-list">${hints.map(h => `<li>${esc(h)}</li>`).join("")}</ul>`
      : `<p class="hint">暂无明显可读性问题（本章太短时不做判断）。</p>`}
    ${outlineCoverageHtml(novel)}
    ${dataHealthHtml()}`;
  const calPrev = $("#btnCalPrev"), calNext = $("#btnCalNext");
  if (calPrev) calPrev.onclick = () => {
    statsCal = statsCal.month === 1 ? { year: statsCal.year - 1, month: 12 } : { year: statsCal.year, month: statsCal.month - 1 };
    renderStats();
  };
  if (calNext) calNext.onclick = () => {
    statsCal = statsCal.month === 12 ? { year: statsCal.year + 1, month: 1 } : { year: statsCal.year, month: statsCal.month + 1 };
    renderStats();
  };
  bindGoalTools(weekly);
  bindReportTools();
  bindOutlineCoverage();
  bindDataHealth();
  bindSerialPlan();
}

/* ---------- 弹窗 ---------- */
function openModal(title, bodyHtml, buttons = []) {
  $("#modalTitle").textContent = title;
  $("#modalBody").innerHTML = bodyHtml;
  $("#modalFoot").innerHTML = "";
  buttons.forEach(btn => {
    const b = document.createElement("button");
    b.className = "btn " + (btn.primary ? "primary" : "ghost") + (btn.danger ? " danger" : "");
    b.textContent = btn.label; b.onclick = () => btn.onClick && btn.onClick();
    $("#modalFoot").appendChild(b);
  });
  $("#modalBackdrop").hidden = false;
  // 无障碍：打开弹窗聚焦首个输入（无输入则聚焦首个操作按钮，再无则关闭按钮）；
  // 个别弹窗随后用 setTimeout 聚焦更合适的字段，会自然覆盖这里。
  const firstInput = $("#modalBody").querySelector('input:not([type="hidden"]):not([type="file"]), select, textarea');
  const focusTarget = firstInput || $("#modalFoot").querySelector("button") || $("#modalClose");
  if (focusTarget && focusTarget.focus) focusTarget.focus();
}
function closeModal() { $("#modalBackdrop").hidden = true; }
function confirmModal(title, text, onOk) {
  openModal(title, `<p style="line-height:1.7">${esc(text)}</p>`, [
    { label: "取消", onClick: closeModal },
    { label: "确定", primary: true, danger: true, onClick: () => { closeModal(); onOk(); } }
  ]);
}
function novelForm(existing = null) {
  const n = existing || { title: "", genre: "", intro: "", status: "连载中", coverColor: "#7c4a2d", coverStyle: "classic", dailyGoal: 2000, targetWords: 0 };
  const palettes = coverPalettes ? coverPalettes() : [];
  // 新建时若用户没手动选过配色/封面色，保存时按类型 pickPaletteByGenre 自动配色；
  // 编辑已有作品默认视为已选，保留原 coverColor 不被类型推荐覆盖。
  let coverColorTouched = !!existing;
  openModal(existing ? "作品设置" : "新建作品", `
    <label>书名<input id="fTitle" value="${esc(n.title)}" placeholder="例如：长安夜行"></label>
    <div class="row">
      <label style="flex:1">作者（笔名，可选）<input id="fAuthor" value="${esc(n.author || "")}" placeholder="导出 EPUB/DOCX 与封面上的署名"></label>
      <label style="flex:1">类型<input id="fGenre" value="${esc(n.genre)}" placeholder="玄幻 / 都市 / 科幻 / 言情…"></label>
    </div>
    <label>简介<textarea id="fIntro" rows="4" placeholder="一句话钩子 + 主角处境 + 核心冲突">${esc(n.intro)}</textarea></label>
    <div class="row">
      <label style="flex:1">状态<select id="fStatus">${["构思中", "连载中", "已完结", "暂停"].map(s => `<option ${s === n.status ? "selected" : ""}>${s}</option>`).join("")}</select></label>
      <label style="flex:1">每日目标（字）<input id="fGoal" type="number" min="0" step="100" value="${esc(n.dailyGoal || 2000)}"></label>
      <label>封面色<input id="fColor" type="color" value="${esc(n.coverColor || "#7c4a2d")}" style="height:42px;padding:4px"></label>
    </div>
    <label>目标总字数（可选）<input id="fTargetWords" type="number" min="0" step="10000" value="${esc(n.targetWords || "")}" placeholder="例如 300000；留空则不做完稿预测"></label>
    <label>全书统一每章目标（可选）<input id="fDefaultChapterTarget" type="number" min="0" step="100" value="${esc(defaultChapterTargetOf(n) || "")}" placeholder="例如 2500；没有单独目标的章节都按这个算，留空不设"></label>
    <p class="hint">每章也可在写作台「本章目标」单独设目标（单独目标优先）；状态栏显示本章差额与进度条，未达标章节会进修订工作台遗留清单。</p>
    <label>截稿日（可选）<input id="fDeadline" type="date" value="${esc(n.deadlineDate || "")}"></label>
    <p class="hint">填了截稿日（配合目标总字数）后，书架卡片与统计页会显示剩余天数和每天至少要写的字数；清空日期即取消截稿计划。</p>
    <div class="cover-form">
      <div class="cover-preview" id="fCoverPreview" aria-label="封面预览"></div>
      <div class="cover-form-controls">
        <label>封面风格<select id="fCoverStyle">${COVER_STYLES.map(s => `<option value="${s.value}" ${s.value === coverStyleOf(n) ? "selected" : ""}>${s.label}</option>`).join("")}</select></label>
        <div class="cover-palette-label">封面配色${existing ? "" : "（未选时按类型自动推荐）"}</div>
        <div class="cover-palettes" id="fCoverPalettes" role="group" aria-label="封面配色">
          ${palettes.map(p => `<button type="button" class="palette-swatch" data-cover-palette="${esc(p.bg)}" title="${esc(p.name)} ${esc(p.bg)}" aria-label="配色 ${esc(p.name)}" aria-pressed="false"><span class="palette-dot" style="background:${esc(p.bg)};border-color:${esc(p.accent)}"></span><span class="palette-name">${esc(p.name)}</span></button>`).join("")}
        </div>
        <button type="button" class="btn small ghost" id="btnDownloadCover">下载封面 SVG</button>
        <p class="hint">封面由本地生成（书名/类型/简介/作者），下载后可用于发书平台或分享。</p>
      </div>
    </div>`, [
    { label: "取消", onClick: closeModal },
    { label: existing ? "保存" : "创建并开始写", primary: true, onClick: () => {
      const title = $("#fTitle").value.trim(); if (!title) return toast("请先填写书名");
      const genre = $("#fGenre").value.trim();
      let coverColor = $("#fColor").value;
      if (!existing && !coverColorTouched && pickPaletteByGenre) {
        const picked = pickPaletteByGenre(genre);
        if (picked && picked.bg) coverColor = picked.bg;
      }
      const author = $("#fAuthor") ? $("#fAuthor").value.trim() : "";
      const data = { title, genre, intro: $("#fIntro").value.trim(), status: $("#fStatus").value, dailyGoal: Math.max(0, Number($("#fGoal").value) || 0), targetWords: Math.max(0, Math.floor(Number($("#fTargetWords").value) || 0)), deadlineDate: $("#fDeadline") ? $("#fDeadline").value : "", coverColor, coverStyle: $("#fCoverStyle").value, updatedAt: Date.now() };
      if (author) data.author = author; // 空作者不写字段，旧数据形态不变；编辑时清空见下方 delete
      const defaultChapterTarget = $("#fDefaultChapterTarget")
        ? Math.max(0, Math.floor(Number($("#fDefaultChapterTarget").value) || 0)) : 0;
      if (defaultChapterTarget > 0) data.defaultChapterTarget = defaultChapterTarget;
      if (existing) {
        Object.assign(existing, data);
        if (!author) delete existing.author; // 清空作者即取消署名
        if (!defaultChapterTarget) delete existing.defaultChapterTarget; // 清空即取消统一目标
        saveState(true); closeModal(); render();
      }
      else {
        const novel = { id: uid(), ...data, createdAt: Date.now(), chapters: [newChapter(1)], notes: [], lastChapterId: null };
        novel.lastChapterId = novel.chapters[0].id;
        state.novels.unshift(novel); saveState(true); closeModal(); openNovel(novel.id);
      }
    } }
  ]);
  const formNovel = () => ({
    id: existing ? existing.id : "",
    title: $("#fTitle").value.trim() || "未命名",
    genre: $("#fGenre").value.trim(),
    intro: $("#fIntro").value.trim(),
    author: $("#fAuthor") ? $("#fAuthor").value.trim() : (existing ? existing.author : ""),
    coverColor: $("#fColor").value,
    coverStyle: $("#fCoverStyle").value
  });
  const syncCoverForm = () => {
    const current = ($("#fColor").value || "").toLowerCase();
    $$("[data-cover-palette]").forEach(b => {
      const selected = (b.dataset.coverPalette || "").toLowerCase() === current;
      b.classList.toggle("selected", selected);
      b.setAttribute("aria-pressed", String(selected));
    });
    const preview = $("#fCoverPreview");
    const svg = coverSvgFor(formNovel());
    if (preview) preview.innerHTML = svg && svgToDataUrl
      ? `<img class="cover-img" src="${esc(svgToDataUrl(svg))}" alt="封面预览">`
      : `<p class="hint">封面模块未加载，书架将显示纯色封面。</p>`;
  };
  $$("[data-cover-palette]").forEach(b => b.onclick = () => {
    coverColorTouched = true;
    $("#fColor").value = b.dataset.coverPalette;
    syncCoverForm();
  });
  $("#fColor").oninput = () => { coverColorTouched = true; syncCoverForm(); };
  $("#fCoverStyle").onchange = syncCoverForm;
  ["#fTitle", "#fIntro", "#fAuthor"].forEach(sel => { if ($(sel)) $(sel).oninput = syncCoverForm; });
  $("#fGenre").oninput = () => {
    // 新建且未手动选色时，类型变化即时预览推荐配色（保存时同样按类型落盘）
    if (!existing && !coverColorTouched && pickPaletteByGenre) {
      const picked = pickPaletteByGenre($("#fGenre").value.trim());
      if (picked && picked.bg) $("#fColor").value = picked.bg;
    }
    syncCoverForm();
  };
  $("#btnDownloadCover").onclick = () => {
    const draft = formNovel();
    const svg = coverSvgFor(draft);
    if (!svg) return toast("封面模块未加载，请刷新页面后重试");
    download(`${draft.title}-封面.svg`, svg, "image/svg+xml;charset=utf-8");
    toast("封面 SVG 已下载");
  };
  syncCoverForm();
  setTimeout(() => $("#fTitle").focus(), 50);
}
function noteForm(existing = null) {
  const novel = activeNovel(); if (!novel) return;
  const n = existing || { type: $("#noteFilter").value === "all" ? "人物" : $("#noteFilter").value, title: "", content: "" };
  openModal(existing ? "编辑设定卡" : "新建设定卡", `
    <label>类型<select id="nType">${NOTE_TYPES.map(t => `<option ${t === n.type ? "selected" : ""}>${t}</option>`).join("")}</select></label>
    <label>标题<input id="nTitle" value="${esc(n.title)}" placeholder="例如：主角 · 林晚"></label>
    <label>内容<textarea id="nContent" rows="8" placeholder="性格、关系、能力、禁忌、伏笔……">${esc(n.content)}</textarea></label>`, [
    { label: "取消", onClick: closeModal },
    { label: "保存", primary: true, onClick: () => {
      const title = $("#nTitle").value.trim(); if (!title) return toast("请填写标题");
      const data = { type: $("#nType").value, title, content: $("#nContent").value.trim(), updatedAt: Date.now() };
      if (existing) Object.assign(existing, data); else novel.notes.unshift({ id: uid(), ...data });
      novel.updatedAt = Date.now(); saveState(true); closeModal(); renderNotes();
    } }
  ]);
}
function settingsForm() {
  const s = state.settings, ai = state.ai;
  openModal("设置", `
    <h3>阅读与编辑</h3>
    <label>主题<select id="sTheme">
      <option value="paper" ${s.theme === "paper" ? "selected" : ""}>纸面</option>
      <option value="eye" ${s.theme === "eye" ? "selected" : ""}>护眼</option>
      <option value="night" ${s.theme === "night" ? "selected" : ""}>夜间</option>
      <option value="ocean" ${s.theme === "ocean" ? "selected" : ""}>深海蓝</option>
      <option value="sakura" ${s.theme === "sakura" ? "selected" : ""}>樱粉</option>
      <option value="ink" ${s.theme === "ink" ? "selected" : ""}>墨黑高对比</option></select></label>
    <label>字号 <span id="sFontVal">${esc(s.fontSize)}px</span><input id="sFont" type="range" min="15" max="26" step="1" value="${esc(s.fontSize)}"></label>
    <label>行距 <span id="sLineVal">${esc(s.lineHeight)}</span><input id="sLine" type="range" min="1.5" max="2.4" step="0.1" value="${esc(s.lineHeight)}"></label>
    <label class="row" style="font-weight:400"><input id="sIndent" type="checkbox" ${s.indent ? "checked" : ""} style="width:auto"> 段首缩进显示</label>
    <label class="row" style="font-weight:400"><input id="sSwipeChapter" type="checkbox" ${s.swipeChapter !== false ? "checked" : ""} style="width:auto"> 移动端边缘滑动切换章节（写作台左右边缘横滑）</label>
    <label class="row" style="font-weight:400"><input id="sParagraphFocus" type="checkbox" ${s.paragraphFocus ? "checked" : ""} style="width:auto"> 段落聚焦（只高亮光标所在段，其余淡化；Alt+F 开关）</label>
    <label class="row" style="font-weight:400"><input id="sTypewriterScroll" type="checkbox" ${s.typewriterScroll ? "checked" : ""} style="width:auto"> 打字机滚动（输入/移动光标时当前行保持编辑区中央；Alt+T 开关，可与段落聚焦同时开）</label>
    <h3 style="margin-top:24px">每日写作提醒</h3>
    <label class="row" style="font-weight:400"><input id="sReminderEnabled" type="checkbox" ${s.reminderEnabled ? "checked" : ""} style="width:auto"> 开启每日提醒（页面打开时检查）</label>
    <label>提醒时间<input id="sReminderTime" type="time" value="${esc(s.reminderTime || "21:00")}"></label>
    <p class="hint">到点后若今日字数还没达到当前作品的每日目标，会在页面内提醒一次（浏览器通知已授权时也会发通知）。页面关着时不会提醒。</p>
    <h3 style="margin-top:24px">键盘快捷键</h3>
    <div class="shortcut-list">
      <span><kbd>Ctrl/⌘ + S</kbd></span><span>保存</span>
      <span><kbd>Ctrl/⌘ + Z</kbd></span><span>撤销（编辑器内）</span>
      <span><kbd>Ctrl/⌘ + Shift + Z</kbd> / <kbd>Ctrl + Y</kbd></span><span>重做（编辑器内）</span>
      <span><kbd>Ctrl/⌘ + F</kbd></span><span>查找替换（写作台内）</span>
      <span><kbd>Ctrl/⌘ + Shift + F</kbd></span><span>全书搜索（多词/正则/设定卡）</span>
      <span><kbd>Alt + ↑ / ↓</kbd></span><span>上一章 / 下一章</span>
      <span><kbd>Alt + F</kbd></span><span>段落聚焦开关（只高亮光标所在段）</span>
      <span><kbd>Alt + T</kbd></span><span>打字机滚动开关（当前行保持编辑区中央）</span>
      <span><kbd>Ctrl/⌘ + Enter</kbd></span><span>写下一章（新建章节）</span>
      <span><kbd>Ctrl/⌘ + Shift + N</kbd></span><span>灵感速记（存为灵感设定卡）</span>
      <span><kbd>Esc</kbd></span><span>关闭弹窗 / 退出专注模式</span>
      <span>边缘横滑</span><span>移动端在写作台左右边缘横滑切换章节（可在上方关闭）</span>
    </div>
    <h3 style="margin-top:24px">多设备同步</h3>
    <p class="hint">导出/导入同步包文件，或经 WebDAV 在手机、平板、电脑间同步全部作品。同步包不含 API Key；WebDAV 密码只存本标签页 sessionStorage，绝不存 localStorage 明文。</p>
    <div class="row wrap"><button type="button" class="btn ghost" id="btnSettingsSync">⇅ 打开同步中心</button></div>
    <h3 style="margin-top:24px">AI 接口（免费预置，开箱可用）</h3>
    <p class="hint">三步启用免费 AI：①选一家免费服务商（自动填好地址和模型）②点「去申请免费 Key」注册并复制 Key ③粘贴到下方并点「测试连接」。API Key 只保存在你当前浏览器的 localStorage，不会写进代码或仓库；换设备需重新填写。也可以不用 AI，继续用「复制提示词」兜底。</p>
    <label>免费服务商预置<select id="aiPreset"><option value="">自定义（手动填写）</option>${(AI_PROVIDER_PRESETS || []).map(pr => `<option value="${esc(pr.id)}">${esc(pr.name)} · ${esc(pr.model)}</option>`).join("")}</select></label>
    <p class="hint" id="aiPresetNote">选一家预置会自动填 Base URL 与模型名，你只需粘贴自己的免费 Key。</p>
    <div class="row wrap"><a class="btn ghost" id="aiKeyLink" href="#" target="_blank" rel="noopener" hidden>去申请免费 Key ↗</a><button type="button" class="btn ghost" id="btnAiTest">测试连接</button></div>
    <p class="hint" id="aiTestStatus" aria-live="polite"></p>
    <label>Base URL<input id="aiBase" value="${esc(ai.baseUrl)}" placeholder="https://api.openai.com/v1"></label>
    <label>模型名<input id="aiModel" value="${esc(ai.model)}" placeholder="例如：gpt-4o-mini（以你的服务商为准）"></label>
    <label>API Key<input id="aiKey" type="password" value="${esc(ai.apiKey)}" placeholder="粘贴你申请到的免费 Key" autocomplete="off"></label>
    <h3 style="margin-top:24px">新手引导</h3>
    <div class="row wrap"><button type="button" class="btn ghost" id="btnReviewOnboarding">重看新手引导</button></div>`, [
    { label: "取消", onClick: closeModal },
    { label: "保存设置", primary: true, onClick: () => {
      state.settings = { ...state.settings, theme: $("#sTheme").value, fontSize: Number($("#sFont").value), lineHeight: Number($("#sLine").value), indent: $("#sIndent").checked, swipeChapter: $("#sSwipeChapter").checked,
        paragraphFocus: $("#sParagraphFocus").checked, typewriterScroll: $("#sTypewriterScroll").checked,
        reminderEnabled: $("#sReminderEnabled").checked,
        reminderTime: /^\d{1,2}:\d{2}$/.test($("#sReminderTime").value) ? $("#sReminderTime").value : "21:00" };
      // 用户主动开启提醒时才请求通知权限；拒绝也不影响页面内 toast 提醒
      if (state.settings.reminderEnabled && "Notification" in window && Notification.permission === "default") {
        Notification.requestPermission().catch(() => {});
      }
      state.ai = { baseUrl: $("#aiBase").value.trim().replace(/\/+$/, ""), model: $("#aiModel").value.trim(), apiKey: $("#aiKey").value.trim() };
      saveState(true); closeModal(); render(); toast("设置已保存"); checkReminder();
    } }
  ]);
  const syncBtn = $("#btnSettingsSync"); if (syncBtn) syncBtn.onclick = openSyncModal;
  const presetSel = $("#aiPreset");
  if (presetSel) presetSel.onchange = () => {
    const pr = (AI_PROVIDER_PRESETS || []).find(x => x.id === presetSel.value);
    const note = $("#aiPresetNote"), link = $("#aiKeyLink");
    if (!pr) { if (note) note.textContent = "自定义：手动填写 Base URL、模型名与 API Key。"; if (link) link.hidden = true; return; }
    $("#aiBase").value = pr.baseUrl; $("#aiModel").value = pr.model;
    if (note) note.textContent = pr.note + " 可选模型：" + (pr.models || [pr.model]).join("、") + "（模型名可改）。";
    if (link) { link.href = pr.keyUrl; link.hidden = false; }
    $("#aiKey").focus();
  };
  const testBtn = $("#btnAiTest");
  if (testBtn) testBtn.onclick = async () => {
    const status = $("#aiTestStatus");
    const cfg = { baseUrl: $("#aiBase").value.trim(), model: $("#aiModel").value.trim(), apiKey: $("#aiKey").value.trim() };
    if (!cfg.apiKey) { status.textContent = "请先粘贴 API Key 再测试（选预置后点「去申请免费 Key」）。"; return; }
    testBtn.disabled = true; status.textContent = "正在测试连接…";
    try {
      const req = buildAiTestRequest(cfg);
      const res = await fetch(req.url, req.options);
      // 部分服务商 HTTP 200 却带 error 体：不能报连接成功
      const testData = res.ok ? await res.clone().json().catch(() => null) : null;
      const apiError = testData && extractAiText ? extractAiText(testData).apiError : "";
      if (res.ok && apiError) { const c = classifyAiError({ message: apiError }); status.textContent = "❌ " + c.title + "：" + c.message + c.suggestion; }
      else if (res.ok) status.textContent = "✅ 连接成功，模型可用。点「保存设置」后即可在 AI 助手里生成。";
      else { const c = classifyAiError({ status: res.status, message: await res.text().catch(() => "") }); status.textContent = "❌ " + c.title + "：" + c.message + c.suggestion; }
    } catch (err) {
      const c = classifyAiError ? classifyAiError(err) : null;
      status.textContent = "❌ " + (c ? c.title + "：" + c.message + c.suggestion : (err && err.message) || err);
    } finally { testBtn.disabled = false; }
  };
  const reviewBtn = $("#btnReviewOnboarding");
  if (reviewBtn) reviewBtn.onclick = () => { closeModal(); showOnboarding(true); };
  $("#sFont").oninput = e => $("#sFontVal").textContent = e.target.value + "px";
  $("#sLine").oninput = e => $("#sLineVal").textContent = e.target.value;
}

/* ---------- 导入 / 导出 ---------- */
// data 可为文本、Uint8Array/ArrayBuffer（EPUB/DOCX）或现成的 Blob；
// 传 Blob 且未指定 type 时保留 Blob 自带类型，文本未指定 type 时默认纯文本。
function download(filename, data, type) {
// .txt 统一补 UTF-8 BOM + CRLF，防 Windows/投稿后台按 ANSI 解码乱码；
// JSON/Markdown/EPUB 等不碰（BOM 会让部分解析器报错）。
if (typeof data === "string" && /\.txt$/i.test(String(filename || "")) && prepareTxtDownload) {
data = prepareTxtDownload(data);
}
const blob = data instanceof Blob
? (type ? new Blob([data], { type }) : data)
: new Blob([data], { type: type || "text/plain;charset=utf-8" });
const a = document.createElement("a");
a.href = URL.createObjectURL(blob);
// 书名可能含 / \ : * ? " < > | 等非法文件名字符，统一清洗避免下载名被截断/改写
a.download = String(filename || "download").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").replace(/[. ]+$/, "") || "download";
a.click();
setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function exportNovel(kind) {
const novel = activeNovel(); if (!novel) return;
touchChapter();
const view = liveNovelView(novel); // 投稿/阅读导出只带未删章；JSON 备份是例外，整本带走含回收站
if (kind === "json") { download(`${novel.title}-备份.json`, JSON.stringify({ app: "mojian-novel-writer", version: 1, exportedAt: new Date().toISOString(), novels: [novel]}, null, 2), "application/json"); markBackedUp(); }
else if (kind === "md") download(`${novel.title}.md`, novelToText(view, true), "text/markdown;charset=utf-8");
else if (kind === "epub") download(`${novel.title}.epub`, buildEpub(view, { coverSvg: coverSvgFor(view) }), "application/epub+zip");
else if (kind === "docx") {
try {
if (!buildDocx) throw new Error("DOCX 模块未加载，请刷新页面后重试");
download(`${novel.title}.docx`, new Blob([buildDocx(view)], { type: DOCX_MIME }));
} catch (err) { toast(`DOCX 导出失败：${err && err.message ? err.message : err}`); return; }
}
else download(`${novel.title}.txt`, novelToText(view));
// 平铺 TXT/Markdown 不带卷名：本书有分卷时明示，避免静默丢结构还以为导全了
if ((kind === "txt" || kind === "md" || !kind) && volumesOf(novel).length) {
toast(`已平铺导出（不带卷名）；要带卷名请点「带分卷 ${kind === "md" ? "Markdown" : "TXT"}」`);
} else if (kind === "json" && trashedChapters(novel).length) {
toast(`JSON 备份已导出（含回收站 ${trashedChapters(novel).length} 章，恢复后仍在回收站）`);
} else toast("已导出");
}
function printNovel() {
  const novel = activeNovel(); if (!novel) return;
  if (!buildPrintableHtml) return toast("打印模块未加载，请刷新页面后重试");
  touchChapter();
  const url = URL.createObjectURL(new Blob([buildPrintableHtml(liveNovelView(novel))], { type: "text/html;charset=utf-8" }));
  const win = window.open(url, "_blank");
  if (!win) {
    URL.revokeObjectURL(url);
    return toast("打印窗口被浏览器拦截了，请允许本站弹窗后重试");
  }
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  toast("已打开打印稿，在新窗口点「打印 / 另存 PDF」");
}
function downloadShareCard() {
  const novel = activeNovel(); if (!novel) return;
  if (!buildShareCardData || !renderShareCardSvg) return toast("分享卡模块未加载，请刷新页面后重试");
  touchChapter();
  const streakDays = streakInfo ? streakInfo(state.daily, todayKey(), novel.dailyGoal || 2000).currentStreak : 0;
  const data = buildShareCardData(liveNovelView(novel), {
    totalWords: novelWords(novel),
    todayWords: state.daily[todayKey()] || 0,
    streakDays
  });
  download(`${novel.title}-分享卡.svg`, renderShareCardSvg(data), "image/svg+xml;charset=utf-8");
  toast("分享卡已下载");
}
// 导入共用：解析结果 → 新作品。author/tags/volumes 为兼容新增字段，有才存。
// 分卷还原：parsed.volumes=[{id,title,intro?}] + chapter.volumeId，卷 id 重生成
// 并同步映射章节归属（解析层的 volume-1 等临时 id 不落盘）；坏卷项丢弃、
// 指向不存在卷的 volumeId 不写入（按未分卷），无卷时不写 volumes 字段（旧数据形态不变）。
function createImportedNovel(parsed, fallbackTitle) {
  const title = ((parsed && parsed.title) || "").trim() || fallbackTitle || "导入的作品";
  const volumeIdMap = new Map();
  const volumes = [];
  if (parsed && Array.isArray(parsed.volumes)) {
    parsed.volumes.forEach(v => {
      if (!v || typeof v !== "object" || Array.isArray(v)) return;
      const volume = { id: uid(), title: (typeof v.title === "string" && v.title.trim()) || `第${volumes.length + 1}卷` };
      if (typeof v.intro === "string" && v.intro.trim()) volume.intro = v.intro.trim();
      if (v.id != null && !volumeIdMap.has(String(v.id))) volumeIdMap.set(String(v.id), volume.id);
      volumes.push(volume);
    });
  }
  const chapters = ((parsed && parsed.chapters) || []).map((c, i) => {
    const chapter = newChapter(i + 1, c.title, c.content || "");
    if (c && c.volumeId != null && volumeIdMap.has(String(c.volumeId))) {
      chapter.volumeId = volumeIdMap.get(String(c.volumeId));
    }
    return chapter;
  });
  const genre = ((parsed && parsed.genre) || "").trim();
  const novel = { id: uid(), title, genre, intro: ((parsed && parsed.intro) || "").trim(),
    status: "连载中", coverColor: (pickPaletteByGenre && pickPaletteByGenre(genre).bg) || "#5b5f97", coverStyle: "classic", dailyGoal: 2000, createdAt: Date.now(), updatedAt: Date.now(),
    chapters: chapters.length ? chapters : [newChapter(1)], notes: [], lastChapterId: null };
  if (volumes.length) novel.volumes = volumes;
  if (parsed && typeof parsed.author === "string" && parsed.author.trim()) novel.author = parsed.author.trim();
  if (parsed && Array.isArray(parsed.tags) && parsed.tags.length) novel.tags = parsed.tags.slice();
  novel.lastChapterId = novel.chapters[0].id;
  state.novels.unshift(novel); saveState(true); openNovel(novel.id);
  return novel;
}
// 导入成功提示的卷数后缀（无卷为空串，提示文案与旧版一致）
function importedVolumeSuffix(novel) {
  return novel && Array.isArray(novel.volumes) && novel.volumes.length ? `（${novel.volumes.length} 卷）` : "";
}
// 读文件字节并自动识别编码（UTF-8/UTF-16/GBK），解决中文 TXT 乱码；模块缺失时退回 file.text()
async function readFileTextAuto(file) {
  if (decodeTextBytes && file.arrayBuffer) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const hint = detectEncodingHint ? detectEncodingHint(bytes) : null;
    return { text: decodeTextBytes(bytes), encoding: hint ? hint.encoding : "" };
  }
  return { text: await file.text(), encoding: "" };
}
async function importTxtFile(file) {
  try {
    const { text, encoding } = await readFileTextAuto(file);
    const fallbackTitle = file.name.replace(/\.txt$/i, "") || "导入的作品";
    // 带卷切分（「第X卷 卷名」单独成行切卷）；旧缓存 core 无此函数时退回旧切章
    const parsed = splitChaptersWithVolumesCore
      ? { title: fallbackTitle, ...splitChaptersWithVolumesCore(text) }
      : { title: fallbackTitle, chapters: splitChaptersCore(text) };
    const novel = createImportedNovel(parsed, fallbackTitle);
    toast(`已导入《${novel.title}》，共 ${novel.chapters.length} 章${importedVolumeSuffix(novel)}${encoding && encoding !== "utf-8" ? `（识别编码 ${encoding.toUpperCase()}）` : ""}`);
  } catch (err) { toast(`TXT 导入失败：${err && err.message ? err.message : "文件无法读取"}`); }
}
async function importMarkdownFile(file) {
  try {
    if (!parseMarkdownNovel) throw new Error("导入模块未加载，请刷新页面后重试");
    const { text } = await readFileTextAuto(file);
    const fallbackTitle = file.name.replace(/\.(md|markdown)$/i, "") || "导入的作品";
    const novel = createImportedNovel(parseMarkdownNovel(text, fallbackTitle), fallbackTitle);
    toast(`已导入《${novel.title}》，共 ${novel.chapters.length} 章${importedVolumeSuffix(novel)}`);
  } catch (err) { toast(`Markdown 导入失败：${err && err.message ? err.message : "文件无法解析"}`); }
}
async function importHtmlFile(file) {
  try {
    if (!parseHtmlNovel) throw new Error("导入模块未加载，请刷新页面后重试");
    const { text } = await readFileTextAuto(file);
    const fallbackTitle = file.name.replace(/\.html?$/i, "") || "导入的作品";
    const novel = createImportedNovel(parseHtmlNovel(text, fallbackTitle), fallbackTitle);
    toast(`已导入《${novel.title}》，共 ${novel.chapters.length} 章${importedVolumeSuffix(novel)}`);
  } catch (err) { toast(`HTML 导入失败：${err && err.message ? err.message : "文件无法解析"}`); }
}
async function importDocxFile(file) {
try {
if (!parseDocx) throw new Error("DOCX 模块未加载，请刷新页面后重试");
const parsed = await parseDocx(await file.arrayBuffer());
const novel = createImportedNovel(parsed, file.name.replace(/\.docx$/i, "") || "导入的作品");
toast(`已导入《${novel.title}》，共 ${novel.chapters.length} 章${importedVolumeSuffix(novel)}`);
} catch (err) {
toast(`DOCX 导入失败：${err && err.message ? err.message : "文件无法解析，请确认是有效的 .docx 文档"}`);
}
}
async function importEpubFile(file) {
  try {
    if (!parseEpub) throw new Error("导入模块未加载，请刷新页面后重试");
    const parsed = await parseEpub(await file.arrayBuffer(), file.name.replace(/\.epub$/i, "") || "导入的作品");
    const novel = createImportedNovel(parsed, file.name.replace(/\.epub$/i, "") || "导入的作品");
    toast(`已导入《${novel.title}》，共 ${novel.chapters.length} 章${importedVolumeSuffix(novel)}`);
  } catch (err) { toast(`EPUB 导入失败：${err && err.message ? err.message : "文件无法解析，请确认是有效的 .epub 文档"}`); }
}
async function importJsonFile(file) {
try {
const data = JSON.parse(await file.text());
const novelsRaw = Array.isArray(data.novels)? data.novels: (Array.isArray(data)? data: null);
// 过滤 null/数字等坏条目，避免恢复中途抛错导致只导入一半
const novels = novelsRaw ? novelsRaw.filter(n => n && typeof n === "object" && !Array.isArray(n)) : null;
if (!novels || !novels.length) throw new Error("格式不对");
const backupInbox = Array.isArray(data.inbox)? data.inbox: [];
const backupTrashed = novels.reduce((s, n) => s + (Array.isArray(n.chapters) ? n.chapters.filter(c => c && typeof c === "object" && c.trashed).length : 0), 0);
confirmModal("恢复 JSON 备份", `备份里有 ${novels.length} 部作品${backupTrashed? `（含回收站 ${backupTrashed} 章，恢复后仍在回收站）`: ""}${backupInbox.length? `与 ${backupInbox.length} 条灵感收件箱速记`: ""}。恢复会把它们加入书架（同名作品不会覆盖现有稿件${backupInbox.length? "，速记并入现有收件箱、同条不重复": ""}）。`, () => {
novels.forEach(n => {
n.id = uid();
// 章节 id 全部重生成（避免与现有稿件撞号），同时记录旧→新映射，
// 供修订待办/正文批注的 chapterId 跟着指向恢复后的对应章；孤儿关联保留原值、仍按孤儿标注。
const chapterIdMap = new Map();
n.chapters = (Array.isArray(n.chapters) ? n.chapters : []).filter(c => c && typeof c === "object" && !Array.isArray(c)).map(c => {
  const newId = uid();
  if (c && c.id != null) chapterIdMap.set(String(c.id), newId);
  return { status: "draft", ...c, id: newId, snapshots: snapshotsOf(c) };
});
n.notes = (Array.isArray(n.notes) ? n.notes : []).filter(x => x && typeof x === "object" && !Array.isArray(x)).map(x => ({...x, id: uid()}));
// 修订待办随备份恢复：todo id 重生成、chapterId 按上表映射，清洗走 normalizeTodos；坏数据丢弃。
if (n.todos != null) {
  if (Array.isArray(n.todos)) {
    const remapped = n.todos.map(t => (t && typeof t === "object" && !Array.isArray(t))
      ? { ...t, id: uid(), chapterId: (t.chapterId != null && chapterIdMap.has(String(t.chapterId)))
          ? chapterIdMap.get(String(t.chapterId)) : (t.chapterId != null ? t.chapterId : null) }
      : t);
    n.todos = normalizeTodos ? normalizeTodos(remapped) : remapped;
  } else delete n.todos;
}
// 正文批注随备份恢复：与待办同口径，批注 id 重生成、chapterId 按上表映射，
// 清洗走 normalizeAnnotations；孤儿关联保留原值、坏数据丢弃，旧备份无此字段按 [] 看待。
if (n.annotations != null) {
  if (Array.isArray(n.annotations)) {
    const remapped = n.annotations.map(a => (a && typeof a === "object" && !Array.isArray(a))
      ? { ...a, id: uid(), chapterId: (a.chapterId != null && chapterIdMap.has(String(a.chapterId)))
          ? chapterIdMap.get(String(a.chapterId)) : (a.chapterId != null ? a.chapterId : null) }
      : a);
    n.annotations = normalizeAnnotations ? normalizeAnnotations(remapped) : remapped;
  } else delete n.annotations;
}
// 本章目标 chapter.targetWords 随章节展开原样恢复；全书统一目标与阅读书签随备份
// 恢复，书签 chapterId 按上表映射到恢复后的对应章（孤儿书签保留原值，打开阅读
// 时走失效回退横幅），坏数据丢弃。旧备份无此字段保持缺失（按未设/无书签看待）。
if (n.defaultChapterTarget != null) {
  const t = Math.floor(Number(n.defaultChapterTarget));
  if (Number.isFinite(t) && t > 0) n.defaultChapterTarget = t; else delete n.defaultChapterTarget;
}
if (n.readingBookmark != null) {
  const bm = sanitizeReadingBookmark(n.readingBookmark);
  if (bm) {
    n.readingBookmark = {
      ...bm,
      chapterId: chapterIdMap.has(String(bm.chapterId)) ? chapterIdMap.get(String(bm.chapterId)) : bm.chapterId
    };
  } else delete n.readingBookmark;
}
// 分卷随备份恢复：volumes 数组与 chapter.volumeId 原样保留（卷 id 不重生成，引用不断）；
// volumes 不是数组的坏数据丢弃，孤儿 volumeId 展示时按未分卷处理。
if (n.volumes != null && !Array.isArray(n.volumes)) delete n.volumes;
ensureLiveChapter(n);
n.lastChapterId = liveChapters(n)[0].id; n.updatedAt = Date.now();
state.novels.unshift(n);
});
if (backupInbox.length) state.inbox = mergeInboxLists(state.inbox, backupInbox);
state.activeNovelId = null; saveState(true); render(); toast("备份已恢复到书架");
});
} catch { toast("这个 JSON 文件无法识别，请确认是本软件导出的备份");}
}

/* ---------- 查找替换 ---------- */
function findReplaceModal() {
  const novel = activeNovel(); if (!novel) return;
  touchChapter(); // 先把编辑器最新内容同步进状态，计数才准
  openModal("查找替换", `
    <label>查找<input id="frFind" placeholder="要查找的文字（字面量匹配）"></label>
    <label>替换为<input id="frReplace" placeholder="替换成的文字（留空即删除）"></label>
    <div class="find-replace-scope" role="radiogroup" aria-label="替换范围">
      <label><input type="radio" name="frScope" value="chapter" checked> 本章</label>
      <label><input type="radio" name="frScope" value="book"> 全书（${liveChapters(novel).length} 章，不含回收站）</label>
    </div>
    <p class="hint" id="frCount">输入查找词后显示匹配数。只替换章节正文；替换前会自动给受影响章节存历史快照，可在「历史」里恢复。点「预览替换」可先看涉及章节、命中数与字数变化，预览不改稿。</p>
    <div id="frPreview" aria-live="polite"></div>`, [
    { label: "关闭", onClick: closeModal },
    { label: "预览替换", onClick: previewFindReplace },
    { label: "全部替换", primary: true, onClick: doFindReplace }
  ]);
  const updateCount = () => {
    const find = $("#frFind").value;
    const scope = document.querySelector('input[name="frScope"]:checked').value;
    const n = countMatches(liveChapters(novel), find, { scope, chapterId: state.activeChapterId });
    $("#frCount").textContent = !find
      ? "输入查找词后显示匹配数。只替换章节正文；替换前会自动给受影响章节存历史快照，可在「历史」里恢复。"
      : n ? `${scope === "book" ? "全书" : "本章"}共找到 ${n} 处匹配。替换前会自动给受影响章节存历史快照。`
      : `${scope === "book" ? "全书" : "本章"}没有找到匹配。`;
  };
  const clearPreview = () => { const box = $("#frPreview"); if (box) box.innerHTML = ""; };
  $("#frFind").oninput = () => { updateCount(); clearPreview(); };
  $("#frReplace").oninput = clearPreview; // 改了替换词旧预览作废，避免看错
  $$('input[name="frScope"]').forEach(r => r.onchange = () => { updateCount(); clearPreview(); });
  setTimeout(() => $("#frFind").focus(), 50);

  // 替换预览（search-tools replacePreview，只读统计）：确认后仍走下方原替换+快照流程
  function previewFindReplace() {
    const find = $("#frFind").value;
    if (!find) return toast("请先输入查找词");
    if (!replacePreview) return toast("搜索模块未加载，请刷新页面后重试");
    const scope = document.querySelector('input[name="frScope"]:checked').value;
    const replace = $("#frReplace").value;
    // 本章范围只喂当前章；全书喂完整章节数组（模块内部排除回收站）
    const chapters = scope === "book" ? (novel.chapters || []) : [activeChapter()].filter(Boolean);
    let preview;
    try { preview = replacePreview(chapters, find, replace, { contextLength: 24 }); }
    catch (err) { return toast("预览失败：" + (err && err.message ? err.message : err)); }
    const box = $("#frPreview"); if (!box) return;
    if (preview.error) {
      box.innerHTML = `<p class="hint search-error">${esc(preview.error)}，请检查查找词后重试。</p>`;
      return;
    }
    if (!preview.totalHits) {
      box.innerHTML = `<p class="hint">${scope === "book" ? "全书" : "本章"}没有找到「${esc(find)}」，无需替换。</p>`;
      return;
    }
    const totalDelta = preview.chapters.reduce((s, c) => s + (c.wordDelta || 0), 0);
    const deltaText = d => d > 0 ? `+${d}` : d < 0 ? `${d}` : "±0";
    const cap = 50;
    box.innerHTML = `<div class="fr-preview">
      <p class="hint">预览：将把「${esc(find)}」替换为「${esc(replace) || "（删除）"}」，涉及 ${preview.chapterCount} 章、共 ${preview.totalHits} 处，字数变化合计 ${deltaText(totalDelta)} 字${preview.truncated ? "（命中过多，统计已截断）" : ""}。预览不改稿，确认无误后点「全部替换」（替换前自动存快照）。</p>` +
      preview.chapters.slice(0, cap).map(c => `
      <div class="fr-preview-row">
        <div class="search-group-head"><b>${esc(c.chapterTitle || "未命名章节")}</b><span class="badge">${c.hits} 处</span><span class="badge">字数 ${deltaText(c.wordDelta || 0)}</span></div>
        <p class="fr-preview-sample">原：…${esc(String(c.sample.before || "").replace(/\s+/g, " "))}…</p>
        <p class="fr-preview-sample">新：…${esc(String(c.sample.after || "").replace(/\s+/g, " "))}…</p>
      </div>`).join("") +
      (preview.chapters.length > cap ? `<p class="hint">仅显示前 ${cap} 章，共涉及 ${preview.chapters.length} 章。</p>` : "") +
      `</div>`;
  }

  function doFindReplace() {
    const find = $("#frFind").value;
    if (!find) return toast("请先输入查找词");
    const scope = document.querySelector('input[name="frScope"]:checked').value;
    const live = liveChapters(novel);
    const result = findReplace(live, find, $("#frReplace").value, { scope, chapterId: state.activeChapterId });
    if (!result.count) return toast("没有找到匹配，未做替换");
    // 替换前给每个受影响章节存快照（当前章取编辑器最新内容）
    result.affectedIndexes.forEach(i => addSnapshot(live[i], true));
    result.affectedIndexes.forEach(i => {
      live[i].content = result.chapters[i].content;
      live[i].updatedAt = Date.now();
    });
    novel.updatedAt = Date.now();
    const chapter = activeChapter();
    if (chapter && result.affectedIndexes.includes(live.indexOf(chapter))) {
      $("#editor").value = chapter.content;
      pushUndo("replace");
    }
    // 替换造成的字数变化不计入今日写作量
    lastEditorWordCount = wordCount($("#editor").value);
    saveState(true); render(); updateCount(); clearPreview();
    toast(`已替换 ${result.count} 处（${result.affectedIndexes.length} 章），原稿已存历史快照`);
  }
}

/* ---------- 写作冲刺 / 番茄钟 ---------- */
const sprint = {
  durationMin: 25,
  remainingMs: 25 * 60 * 1000,
  endAt: null,
  timerId: null,
  running: false,
  started: false,
  startedAt: null,
  recorded: false,
  startWords: 0,
  titleFlashId: null
};
function sprintNewWords() {
  const novel = activeNovel();
  if (!sprint.started || !novel) return 0;
  return Math.max(0, novelWords(novel) - sprint.startWords);
}
function renderSprint() {
  const clock = $("#sprintClock"); if (!clock) return;
  const totalSec = Math.max(0, Math.ceil(sprint.remainingMs / 1000));
  clock.textContent = `${String(Math.floor(totalSec / 60)).padStart(2, "0")}:${String(totalSec % 60).padStart(2, "0")}`;
  const totalMs = sprint.durationMin * 60 * 1000;
  $("#sprintBar").style.width = (totalMs ? Math.min(100, (1 - sprint.remainingMs / totalMs) * 100) : 0) + "%";
  $("#sprintWords").textContent = sprintNewWords().toLocaleString();
  $("#sprintState").textContent = sprint.running ? "冲刺中" : sprint.started ? (sprint.remainingMs > 0 ? "已暂停" : "已完成") : "未开始";
  $("#btnSprintToggle").textContent = sprint.running ? "暂停" : sprint.started && sprint.remainingMs > 0 ? "继续冲刺" : "开始冲刺";
  $$("[data-sprint-min]").forEach(b => {
    b.classList.toggle("active", Number(b.dataset.sprintMin) === sprint.durationMin);
    b.disabled = sprint.running;
  });
}
function updateSprintWords() { if (sprint.started) renderSprint(); }
function stopSprintTimer() {
  clearInterval(sprint.timerId); sprint.timerId = null; sprint.running = false; sprint.endAt = null;
}
function resetSprint() {
  stopSprintTimer();
  sprint.started = false;
  sprint.startedAt = null;
  sprint.recorded = false;
  sprint.remainingMs = sprint.durationMin * 60 * 1000;
  sprint.startWords = 0;
  renderSprint();
}
function finishSprint() {
  stopSprintTimer();
  sprint.remainingMs = 0;
  const words = sprintNewWords();
  if (!sprint.recorded) {
    sprint.recorded = true;
    state.sprintSessions = [...(state.sprintSessions || []),
      { startedAt: sprint.startedAt || Date.now() - sprint.durationMin * 60000, minutes: sprint.durationMin, words }].slice(-100);
    saveState(true);
  }
  renderSprint(); renderSprintStats();
  toast(`冲刺完成！本轮新增 ${words.toLocaleString()} 字 🎉`);
  // 标题闪烁提醒（点回页面或 12 秒后恢复），不强制请求通知权限
  const originalTitle = sprint.titleFlashId ? "墨间 · 写小说" : document.title;
  let on = false;
  clearInterval(sprint.titleFlashId);
  sprint.titleFlashId = setInterval(() => {
    document.title = on ? originalTitle : `⏰ 冲刺完成 · 新增 ${words} 字`;
    on = !on;
  }, 800);
  const stopFlash = () => { clearInterval(sprint.titleFlashId); sprint.titleFlashId = null; document.title = originalTitle; };
  setTimeout(stopFlash, 12000);
  window.addEventListener("focus", stopFlash, { once: true });
  document.addEventListener("click", stopFlash, { once: true });
  // 仅当用户此前已授权通知时才发系统通知，绝不主动弹窗索取权限
  if ("Notification" in window && Notification.permission === "granted") {
    try { new Notification("墨间 · 冲刺完成", { body: `本轮新增 ${words} 字，休息一下吧。` }); } catch { /* 忽略 */ }
  }
}
function toggleSprint() {
  if (sprint.running) {
    sprint.remainingMs = Math.max(0, sprint.endAt - Date.now());
    stopSprintTimer(); renderSprint(); return;
  }
  const novel = activeNovel(); if (!novel) return;
  touchChapter();
  if (!sprint.started || sprint.remainingMs <= 0) {
    sprint.remainingMs = sprint.durationMin * 60 * 1000;
    sprint.startWords = novelWords(novel);
    sprint.started = true;
    sprint.startedAt = Date.now();
    sprint.recorded = false;
  }
  sprint.running = true;
  sprint.endAt = Date.now() + sprint.remainingMs;
  clearInterval(sprint.timerId);
  sprint.timerId = setInterval(() => {
    sprint.remainingMs = sprint.endAt - Date.now();
    if (sprint.remainingMs <= 0) finishSprint(); else renderSprint();
  }, 250);
  renderSprint();
  toast(`开始 ${sprint.durationMin} 分钟冲刺，专注写吧`);
}
function bindSprint() {
  $$("[data-sprint-min]").forEach(b => b.onclick = () => {
    if (sprint.running) return;
    sprint.durationMin = Number(b.dataset.sprintMin);
    resetSprint();
  });
  $("#btnSprintToggle").onclick = toggleSprint;
  $("#btnSprintReset").onclick = () => { resetSprint(); toast("冲刺已重置"); };
  renderSprint(); renderSprintStats();
}
function renderSprintStats() {
  const box = $("#sprintStatsBox"); if (!box) return;
  const sessions = state.sprintSessions || [];
  if (!sprintStats || !sessions.length) {
    box.innerHTML = `<p class="hint">还没有冲刺记录。完成一轮冲刺后，这里会汇总总场次、总时长与平均字速。</p>`;
    return;
  }
  const st = sprintStats(sessions);
  const recent = [...sessions].slice(-5).reverse();
  box.innerHTML = `
    <div class="stats-grid">
      <div class="stat-chip"><b>${st.count}</b><span>总场次</span></div>
      <div class="stat-chip"><b>${st.totalMinutes} 分钟</b><span>总时长</span></div>
      <div class="stat-chip"><b>${st.averageWordsPerMinute} 字/分</b><span>平均字速</span></div>
      <div class="stat-chip"><b>${st.best ? esc(st.best.words.toLocaleString()) + " 字" : "—"}</b><span>最佳单场${st.best ? `（${esc(st.best.minutes)} 分钟）` : ""}</span></div>
    </div>
    <p class="hint">累计冲刺产出 ${st.totalWords.toLocaleString()} 字${st.bestBySpeed ? `；最快一轮 ${st.bestBySpeed.wordsPerMinute} 字/分` : ""}。只保留最近 100 条记录。</p>
    <ul class="sprint-history">${recent.map(x =>
      `<li>${fmtDate(x.startedAt)} · ${esc(x.minutes)} 分钟 · ${Number(x.words || 0).toLocaleString()} 字</li>`).join("")}</ul>`;
}

/* ---------- 全书搜索（search-tools） ----------
   升级原「全文搜索」弹窗：多关键词全部词/任一词、正则、整词（英文）、
   搜标题/章纲摘要开关、结果按章分组高亮、同时搜设定卡。
   范围：有当前作品时默认搜当前作品，可切全部作品（书架打开时默认全部）。
   搜索历史存独立 localStorage key（mojian-search-history），不进主 state、
   不随作品备份/同步走；回收站章不搜（模块内部排除）。 */
const SEARCH_HISTORY_KEY = "mojian-search-history";
const SEARCH_FIELD_LABELS = { title: "标题", content: "正文", outline: "章纲", summary: "摘要", type: "类型" };
const SEARCH_HITS_PER_CHAPTER_SHOWN = 5;
const SEARCH_CHAPTERS_SHOWN = 50;
function loadSearchHistory() {
  try {
    const raw = localStorage.getItem(SEARCH_HISTORY_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.filter(x => typeof x === "string" && x.trim()).slice(0, 20) : [];
  } catch { return []; }
}
function saveSearchHistory(list) {
  try { localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(list)); } catch { /* 隐私模式等存不下时静默 */ }
}
function searchHighlightHtml(text, query, options) {
  const flat = String(text || "").replace(/\s+/g, " ");
  if (!highlightSegments) return esc(flat);
  try {
    return highlightSegments(flat, query, options)
      .map(seg => seg.hit ? `<mark class="worduse-mark">${esc(seg.text)}</mark>` : esc(seg.text)).join("");
  } catch { return esc(flat); }
}
function searchModal() {
  if (!searchBook || !searchNotes) return toast("搜索模块未加载，请刷新页面后重试");
  const current = activeNovel();
  if (current) touchChapter(); // 以编辑器最新正文/章纲为准
  let history = loadSearchHistory();
  openModal("全书搜索", `
    <input id="globalSearch" type="search" placeholder="输入关键词，空格分隔多个词…" aria-label="搜索关键词">
    <div class="search-opts">
      <label>范围
        <select id="searchScope" aria-label="搜索范围">
          ${current ? `<option value="current">当前作品《${esc(current.title || "未命名")}》</option>` : ""}
          <option value="all" ${current ? "" : "selected"}>全部作品</option>
        </select>
      </label>
      <label>多词模式
        <select id="searchMode" aria-label="多关键词模式">
          <option value="and">全部词（同一章都要出现）</option>
          <option value="or">任一词（出现一个即可）</option>
        </select>
      </label>
      <label class="search-check"><input type="checkbox" id="searchRegex"> 正则表达式</label>
      <label class="search-check"><input type="checkbox" id="searchWholeWord"> 整词（英文）</label>
      <label class="search-check"><input type="checkbox" id="searchTitle" checked> 搜标题</label>
      <label class="search-check"><input type="checkbox" id="searchOutline"> 搜章纲/摘要</label>
      <label class="search-check"><input type="checkbox" id="searchNotesOpt" checked> 搜设定卡</label>
    </div>
    <div id="searchHistoryBox"></div>
    <div id="searchResults" aria-live="polite"><p class="hint">输入关键词后自动搜索正文（回收站章不搜）。普通模式空格分隔多词；正则模式把整个输入当一个正则。点击命中跳到该章并选中命中处。</p></div>`,
    [{ label: "关闭", onClick: closeModal }]);
  const input = $("#globalSearch");
  let flatHits = []; // 渲染顺序的命中清单，点击按下标取（避免把文本塞进 DOM 属性）
  let flatNotes = [];
  let searchTimer = null, historyTimer = null;

  const renderHistory = () => {
    const box = $("#searchHistoryBox"); if (!box) return;
    if (!history.length) { box.innerHTML = ""; return; }
    box.innerHTML = `<div class="search-history"><span class="hint">最近搜索</span>` +
      history.map((q, i) => `<button class="character-chip search-history-chip" data-search-history="${i}" title="再次搜索「${esc(q)}」">${esc(q)}</button>`).join("") +
      `<button class="link-btn" id="btnClearSearchHistory">清空历史</button></div>`;
    $$("[data-search-history]", box).forEach(b => b.onclick = () => {
      input.value = history[Number(b.dataset.searchHistory)] || "";
      runSearch(true);
    });
    const clearBtn = $("#btnClearSearchHistory");
    if (clearBtn) clearBtn.onclick = () => {
      history = clearSearchHistory ? clearSearchHistory() : [];
      saveSearchHistory(history);
      renderHistory();
      toast("搜索历史已清空");
    };
  };
  const rememberQuery = q => {
    if (!q || !pushSearchHistory) return;
    // 记录前重读存储：上一个弹窗的延迟记录可能刚写入，避免内存旧值覆盖
    const next = pushSearchHistory(loadSearchHistory(), q, 20);
    if (JSON.stringify(next) !== JSON.stringify(history)) {
      history = next; saveSearchHistory(history); renderHistory();
    }
  };
  const readOptions = () => ({
    mode: $("#searchMode").value === "or" ? "or" : "and",
    regex: $("#searchRegex").checked,
    wholeWord: $("#searchWholeWord").checked,
    includeTitle: $("#searchTitle").checked,
    includeOutline: $("#searchOutline").checked,
    contextLength: 30,
    maxHitsPerChapter: 20,
    maxTotalHits: 300
  });
  const runSearch = (rememberNow) => {
    const box = $("#searchResults"); if (!box) return;
    const q = input.value.trim();
    flatHits = []; flatNotes = [];
    if (!q) {
      box.innerHTML = `<p class="hint">输入关键词后自动搜索正文（回收站章不搜）。普通模式空格分隔多词；正则模式把整个输入当一个正则。点击命中跳到该章并选中命中处。</p>`;
      return;
    }
    const options = readOptions();
    const scope = $("#searchScope").value;
    const novels = scope === "current" && current ? [current] : state.novels;
    if (!novels.length) {
      box.innerHTML = `<p class="hint">还没有作品，先建一本书再搜索。</p>`;
      return;
    }
    let totalHits = 0, totalChapters = 0, truncated = false, error = null;
    const bookGroups = [];
    for (const novel of novels) {
      let bookResult;
      try { bookResult = searchBook(novel.chapters || [], q, options); }
      catch (err) { error = err && err.message ? err.message : String(err); break; }
      if (bookResult && bookResult.error) { error = bookResult.error; break; }
      let noteResults = [];
      if ($("#searchNotesOpt").checked) {
        try { noteResults = searchNotes(novel.notes || [], q, options) || []; } catch { noteResults = []; }
      }
      if (bookResult.truncated) truncated = true;
      totalHits += bookResult.totalHits || 0;
      totalChapters += bookResult.chapterCount || 0;
      if (bookResult.results.length || noteResults.length)
        bookGroups.push({ novel, results: bookResult.results, noteResults });
    }
    if (error) {
      const friendly = error === "正则表达式无效"
        ? "正则表达式无效：请检查括号、方括号与量词是否配对（例如「(沈青」少了右括号），或关闭「正则表达式」按普通文字搜索。"
        : error === "正则表达式过长" ? "正则表达式过长，请缩短后再搜，或关闭「正则表达式」按普通文字搜索。"
        : error === "正则表达式过于复杂" ? "正则表达式过于复杂（可能导致卡死已被拦截），请简化写法，或关闭「正则表达式」按普通文字搜索。"
        : "搜索失败：" + error;
      box.innerHTML = `<p class="hint search-error">${esc(friendly)}</p>`;
      return;
    }
    // 输入停顿后才记历史，避免把打字中间过程记进去；点历史/回车立即记
    clearTimeout(historyTimer);
    if (rememberNow) rememberQuery(q);
    else historyTimer = setTimeout(() => rememberQuery(q), 900);
    const noteHitCount = bookGroups.reduce((s, g) => s + g.noteResults.reduce((a, n) => a + n.hits.length, 0), 0);
    if (!totalHits && !noteHitCount) {
      box.innerHTML = `<p class="hint">没有找到「${esc(q)}」${options.mode === "and" && !options.regex && q.includes(" ") ? "（全部词模式要求同一章出现每个词，可切「任一词」再试）" : ""}。回收站章节与未勾选的字段不参与搜索。</p>`;
      return;
    }
    let chaptersShown = 0;
    let html = `<p class="hint">共 ${totalHits} 处章节命中（${totalChapters} 章）${noteHitCount ? ` · 设定卡 ${noteHitCount} 处` : ""}${truncated ? " · 命中过多已截断显示，请缩小关键词或加多词限定" : ""}。点击命中跳章并选中。</p>`;
    for (const group of bookGroups) {
      if (novels.length > 1) html += `<h4 class="proof-group-head">《${esc(group.novel.title || "未命名")}》</h4>`;
      for (const result of group.results) {
        if (chaptersShown >= SEARCH_CHAPTERS_SHOWN) break;
        chaptersShown++;
        const chapter = (group.novel.chapters || [])[result.chapterIndex];
        html += `<div class="search-group"><div class="search-group-head"><b>${esc(result.chapterTitle || "未命名章节")}</b><span class="badge">${result.hits.length} 处</span></div>`;
        html += result.hits.slice(0, SEARCH_HITS_PER_CHAPTER_SHOWN).map(hit => {
          const idx = flatHits.length;
          flatHits.push({ novelId: group.novel.id, chapterId: chapter && chapter.id, hit });
          return `<button class="insight-item search-hit" data-search-hit="${idx}" aria-label="${esc(SEARCH_FIELD_LABELS[hit.field] || hit.field)}命中「${esc(hit.match)}」，点击跳到该章选中">
            <span class="badge">${esc(SEARCH_FIELD_LABELS[hit.field] || hit.field)}</span>
            <span class="insight-context">…${searchHighlightHtml((hit.before || "") + hit.match + (hit.after || ""), q, options)}…</span>
          </button>`;
        }).join("");
        if (result.hits.length > SEARCH_HITS_PER_CHAPTER_SHOWN)
          html += `<p class="hint">本章共 ${result.hits.length} 处，上方显示前 ${SEARCH_HITS_PER_CHAPTER_SHOWN} 处。</p>`;
        html += `</div>`;
      }
      if (group.noteResults.length) {
        html += `<h4 class="proof-group-head">设定卡（${group.noteResults.length} 张）</h4>`;
        html += group.noteResults.map(note => {
          const idx = flatNotes.length;
          flatNotes.push({ novelId: group.novel.id, noteId: note.noteId });
          const first = note.hits[0] || {};
          return `<button class="insight-item search-hit" data-search-note="${idx}" aria-label="设定卡「${esc(note.title || "未命名")}」命中 ${note.hits.length} 处，点击定位设定卡">
            <span class="badge">${esc(note.type || "设定")}</span> <b>${esc(note.title || "未命名")}</b> <span class="badge">${note.hits.length} 处</span>
            <span class="insight-context">…${searchHighlightHtml((first.before || "") + (first.match || "") + (first.after || ""), q, options)}…</span>
          </button>`;
        }).join("");
      }
    }
    if (totalChapters > chaptersShown)
      html += `<p class="hint">仅显示前 ${chaptersShown} 章的结果，共 ${totalChapters} 章有命中，请缩小关键词。</p>`;
    box.innerHTML = html;
    $$("[data-search-hit]", box).forEach(b => b.onclick = () => {
      const item = flatHits[Number(b.dataset.searchHit)]; if (!item) return;
      closeModal();
      openNovel(item.novelId, item.chapterId);
      const hit = item.hit;
      const selectRange = (el) => {
        if (!el) return;
        el.focus();
        try { el.setSelectionRange(hit.index, hit.index + hit.match.length); } catch { /* 选区钳制忽略 */ }
      };
      if (hit.field === "content") selectInEditor(hit.index, hit.index + hit.match.length);
      else if (hit.field === "title") selectRange($("#chapterTitle"));
      else if (hit.field === "outline" || hit.field === "summary") {
        const metaBox = $("#chapterMetaBox");
        if (metaBox) metaBox.open = true;
        selectRange(hit.field === "outline" ? $("#chapterOutline") : $("#chapterSummary"));
      }
    });
    $$("[data-search-note]", box).forEach(b => b.onclick = () => {
      const item = flatNotes[Number(b.dataset.searchNote)]; if (!item) return;
      closeModal();
      if (!activeNovel() || activeNovel().id !== item.novelId) openNovel(item.novelId);
      openCharacterNote(item.noteId);
    });
  };
  const scheduleSearch = () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => runSearch(false), 250);
  };
  input.oninput = scheduleSearch;
  input.addEventListener("keydown", e => {
    if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); runSearch(true); }
  });
  ["#searchScope", "#searchMode", "#searchRegex", "#searchWholeWord", "#searchTitle", "#searchOutline", "#searchNotesOpt"]
    .forEach(sel => { const el = $(sel); if (el) el.onchange = () => runSearch(false); });
  renderHistory();
  setTimeout(() => input.focus(), 50);
}

/* ---------- AI ---------- */
function aiConfigured() { return!!(state.ai.baseUrl && state.ai.model && state.ai.apiKey);}
function updateAiHint() {
const el = $("#aiConfigHint"); if (!el) return;
el.textContent = aiConfigured()
? `已配置模型 ${state.ai.model}。生成会参考本书简介与设定卡，结果由你决定是否采用。`
: "尚未配置 AI：点「配置 AI」→ 选一家免费服务商预置（自动填地址和模型）→ 点「去申请免费 Key」复制 Key 粘贴回来 → 测试连接保存。也可以先点「复制提示词」粘贴到任意 AI 工具使用。";
}
/* 文风样本：本章（编辑器最新正文）优先，不足时向前取最近章节补齐（只取未删章，
   回收站不进 AI 上下文）；总字数 < STYLE_SAMPLE_MIN_WORDS 时返回空，不附文风要求。 */
function styleSampleText() {
const novel = activeNovel(), chapter = activeChapter();
if (!novel || !chapter) return "";
const live = liveChapters(novel);
const idx = live.findIndex(c => c.id === chapter.id);
const parts = live.slice(Math.max(0, idx - 2), idx + 1)
  .map(c => c.id === chapter.id ? $("#editor").value : (c.content || ""));
const sample = parts.join("\n\n").slice(-6000);
return wordCount(sample) >= STYLE_SAMPLE_MIN_WORDS ? sample : "";
}
function withStylePrompt(prompt) {
if (!buildStylePrompt) return prompt;
const sample = styleSampleText();
const style = sample ? buildStylePrompt(sample) : "";
return style ? prompt + "\n\n" + style : prompt;
}
function buildAiPrompt() {
const novel = activeNovel(), chapter = activeChapter();
const mode = $("#aiMode").value, instruction = $("#aiInstruction").value.trim();
if (AI_CHECK_MODES.includes(mode) && buildAiCheckPrompt) {
touchChapter(); // 先同步编辑器最新正文，全书检查才准
const prompt = buildAiCheckPrompt(liveNovelView(novel), mode); // 回收站不进 AI 上下文
const todoCtx = aiTodoContext(novel);
const annotationCtx = aiAnnotationContext(novel);
return withStylePrompt([prompt, todoCtx, annotationCtx, instruction ? "【作者补充要求】\n" + instruction : ""].filter(Boolean).join("\n\n"));
}
if (AI_OUTLINE_SCOPES[mode] && buildOutlinePrompt) {
touchChapter(); // 大纲提示词要参考最近章节，先同步最新正文
const prompt = buildOutlinePrompt(liveNovelView(novel), AI_OUTLINE_SCOPES[mode]); // 回收站不进 AI 上下文
const todoCtx = aiTodoContext(novel);
const annotationCtx = aiAnnotationContext(novel);
return withStylePrompt([prompt, todoCtx, annotationCtx, instruction ? "【作者补充要求】\n" + instruction : ""].filter(Boolean).join("\n\n"));
}
const editor = $("#editor"), selected = editor.value.slice(editor.selectionStart, editor.selectionEnd).trim();
// 章末钩子 / 去 AI 腔（schedule-tools.js 提示词）：与全书模式一样走
// withStylePrompt 附文风要求、补充要求并入，结果插入/替换走现有按钮流程。
if (mode === "hook" && buildHookPrompt) {
const prompt = buildHookPrompt({
chapterTitle: chapter ? chapter.title : "",
chapterEnding: editor.value.slice(-800), // 只喂结尾约 800 字，钩子只依赖结尾
genre: novel.genre || ""
});
return withStylePrompt(instruction ? prompt + "\n\n【作者补充要求】\n" + instruction : prompt);
}
if (mode === "de-ai" && buildDeAiPrompt) {
const source = selected || editor.value.slice(0, 6000); // 无选中时喂本章全文（截断 6000 字）
const styleField = [novel.styleNote, novel.style, novel.writingStyle]
.find(v => typeof v === "string" && v.trim());
const styleNote = [
styleField ? "作者风格要求：" + styleField.trim() : "",
instruction ? "作者补充要求：" + instruction : ""
].filter(Boolean).join("\n");
return withStylePrompt(buildDeAiPrompt({ text: source, styleNote }));
}
const excerpt = (selected || editor.value.slice(-3000)).trim();
// 设定卡按置顶/与本章相关优先选取（新卡排最前，只取前 20 张会挤掉早期核心设定）
const notes = selectAiNotesContext
? selectAiNotesContext(novel.notes, { budgetChars: 4000, focusText: excerpt + "\n" + instruction + "\n" + (chapter ? chapter.title : "") })
: "";
const tasks = {
continue: "请紧接下文自然续写约 600-1000 字，保持人称、时态、人物性格与文风一致，不要复述已有内容，结尾留一个小钩子。",
expand: "请把下面这段扩写得更丰满：补动作、感官细节和心理活动，但不要改变事件走向与人物关系。",
polish: "请润色下面这段：删冗余、顺语序、增强画面感，保留原意与关键信息，只输出润色后的正文。",
outline: "请根据现有内容，为本章/下一章列一个可执行的场景大纲（目标、冲突、转折、结尾钩子），用编号列出。",
naming: "请根据作品与设定，给出 10 个贴合风格的名字（人物/地点/招式均可，如补充要求里指定了类别以它为准），每个名字附一句寓意。",
inspiration: "请给出 5 个可以立刻写进这本书的剧情灵感点子，每个说明冲突与爽点/泪点，避免老套路。",
hook: "请为本章结尾设计 3 个不同的章末钩子方案（类型彼此拉开），每个给出可直接接在结尾的文字示例、为什么有效、下一章如何承接与风险提示，最后给出推荐排序。",
"de-ai": "请把下面这段正文改写得更像真人作者手写，去除明显的 AI 腔：保留原意、情节、人物与视角，字数控制在原文 ±10%，只输出改写后的正文。"
};
return withStylePrompt([
"你是一位中文小说写作助手，只输出可直接采用的内容，不要解释你的思考过程。",
`作品：《${novel.title}》 类型：${novel.genre || "未分类"}`,
novel.intro? `简介：${novel.intro}`: "",
notes? `设定卡：\n${notes}`: "",
`当前章节：${chapter.title}`,
chapterMetaContext(novel, chapter),
aiTodoContext(novel),
aiAnnotationContext(novel),
`任务：${tasks[mode] || tasks.continue}`,
instruction? `补充要求：${instruction}`: "",
excerpt? `正文${selected? "（选中部分）": "（末尾节选）"}：\n${excerpt}`: "（本章暂无正文，请根据简介与设定发挥。）"
].filter(Boolean).join("\n\n"));
}
/* 当前提示词 token 粗估（按钮旁小字）：生成/复制/切模式/改补充要求/进编辑器时刷新。 */
function updateAiTokenEstimate(prompt) {
const el = $("#aiTokenEstimate"); if (!el) return;
if (!estimateTokens || !activeNovel()) { el.textContent = ""; return; }
try {
const text = typeof prompt === "string" ? prompt : buildAiPrompt();
el.textContent = `提示词约 ${estimateTokens(text).tokens.toLocaleString()} token（粗估）`;
} catch { el.textContent = ""; }
}

/* ---------- AI 提示词模板 ---------- */
let templateNovelId = null;
const templateVarCache = {}; // 变量名 -> 作者已填值，切模板/切书不丢
function templateKnownVars() {
const novel = activeNovel(), chapter = activeChapter();
if (!novel) return {};
const editor = $("#editor");
const selected = editor ? editor.value.slice(editor.selectionStart, editor.selectionEnd).trim() : "";
const notesOf = type => (novel.notes || []).filter(n => n.type === type);
const noteText = list => list.map(n => `${n.title}：${n.content}`).join("\n").slice(0, 600);
const characters = notesOf("人物");
const tail = chapter ? (editor && chapter.id === state.activeChapterId ? editor.value : chapter.content || "").slice(-600).trim() : "";
return {
"书名": novel.title || "", "作品名": novel.title || "",
"题材": novel.genre || "", "题材基调": novel.genre || "", "题材背景": novel.genre || "",
"简介": novel.intro || "", "核心卖点": novel.intro || "",
"主角设定": noteText(characters.slice(0, 2)),
"人物定位": characters.length ? characters[0].title : "",
"已知设定": noteText([...characters, ...notesOf("世界观")].slice(0, 6)),
"已有设定": noteText([...notesOf("世界观"), ...characters].slice(0, 6)),
"出场人物": characters.map(n => n.title).join("、"),
"字数": String(novel.dailyGoal > 0 ? novel.dailyGoal : 2000),
"章纲": chapter ? String(chapter.outline || "").slice(0, 500) : "",
"本章摘要": chapter ? String(chapter.summary || "").slice(0, 500) : "",
"摘要": chapter ? String(chapter.summary || "").slice(0, 500) : "",
"本章梗概": chapter ? (chapter.outline || chapter.title) : "", "本章情节": chapter ? chapter.title : "",
"当前情节": chapter ? chapter.title : "",
"上文结尾": tail,
"原文": selected || tail, "原对话": selected
};
}
function currentTemplate() {
const sel = $("#aiTemplateSelect");
return sel && getPromptTemplate ? getPromptTemplate(sel.value) : null;
}
function renderAiTemplateVars() {
const box = $("#aiTemplateVars"); if (!box) return;
const tpl = currentTemplate();
if (!tpl) { box.innerHTML = ""; const m = $("#aiTemplateMissing"); if (m) m.textContent = ""; return; }
const known = templateKnownVars();
const longVar = /设定|原文|对话|梗概|情节|心事|事件|事实|认知|底牌|处境|关系|立场|目标|计划|环境|走向|背景/;
box.innerHTML = tpl.variables.map(v => {
const value = v in templateVarCache ? templateVarCache[v] : (known[v] || "");
const field = longVar.test(v) || value.length > 40
  ? `<textarea rows="3" data-template-var="${esc(v)}" placeholder="填写「${esc(v)}」">${esc(value)}</textarea>`
  : `<input data-template-var="${esc(v)}" value="${esc(value)}" placeholder="填写「${esc(v)}」">`;
return `<label>${esc(v)}${field}</label>`;
}).join("");
$$("[data-template-var]", box).forEach(el => el.oninput = () => {
templateVarCache[el.dataset.templateVar] = el.value;
updateTemplateMissing();
});
updateTemplateMissing();
}
function renderCurrentTemplate() {
const tpl = currentTemplate();
if (!tpl || !renderTemplate) return null;
const vars = {};
// 空变量不传入：renderTemplate 把空字符串视为已填，省略后才会进 missing 并保留占位
$$("[data-template-var]", $("#aiTemplateVars")).forEach(el => { const v = el.value.trim(); if (v) vars[el.dataset.templateVar] = v; });
return renderTemplate(tpl, vars);
}
function updateTemplateMissing() {
const el = $("#aiTemplateMissing"); if (!el) return;
const rendered = renderCurrentTemplate();
if (!rendered) { el.textContent = ""; return; }
el.textContent = rendered.missing.length
  ? `还缺变量：${rendered.missing.join("、")}（未填的会保留 {{占位}}，建议补齐再用）`
  : "变量已填齐，可以渲染使用。";
}
function initAiTemplates() {
const sel = $("#aiTemplateSelect"); if (!sel) return;
if (!PROMPT_TEMPLATES || !PROMPT_TEMPLATES.length) {
sel.innerHTML = `<option value="">模板模块未加载</option>`; sel.disabled = true; return;
}
const categories = [];
PROMPT_TEMPLATES.forEach(t => { if (!categories.includes(t.category)) categories.push(t.category); });
sel.innerHTML = categories.map(cat =>
  `<optgroup label="${esc(cat)}">${PROMPT_TEMPLATES.filter(t => t.category === cat)
    .map(t => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join("")}</optgroup>`).join("");
sel.onchange = renderAiTemplateVars;
renderAiTemplateVars();
}
/* AI 结果框状态：生成失败/未配置引导文字不是正文，标记后拒绝插入与
   解析为新章，避免把报错文字插进稿子；用户手动改动结果框即解除标记
   （改过的内容视为用户自己的）。
   生成是异步的（最长 3 分钟），等待期间切书/切章是常事：结果绑定
   发起时的书/章并按书暂存，切到别的书结果框显示那本书自己的结果
   （没有则清空），切回来恢复——甲书的续写不会落进乙书结果框被误
   插入。暂存只在内存，不进本地数据。 */
const aiResultStash = {};
let aiResultOrigin = null; // 当前结果框内容的来源 {novelId,chapterId,novelTitle,chapterTitle}
let aiResultShownNovelId = null;
function currentAiOrigin() {
const novel = activeNovel(), chapter = activeChapter();
if (!novel) return null;
// 选区快照：润色/扩写类结果是拿这段原文生成的，替换时按快照核对
// 原处还在不在，防止生成等待期间选区移走后错删无关文字。
const editor = $("#editor");
const selStart = editor ? editor.selectionStart : 0, selEnd = editor ? editor.selectionEnd : 0;
return { novelId: novel.id, chapterId: chapter ? chapter.id : null,
  novelTitle: novel.title || "未命名", chapterTitle: chapter ? chapter.title : "",
  selection: selStart < selEnd ? { start: selStart, end: selEnd, text: editor.value.slice(selStart, selEnd) } : null };
}
function setAiResult(text, kind, origin) {
const org = origin || currentAiOrigin();
if (org && org.novelId) {
  if (!state.novels.some(n => n.id === org.novelId)) return; // 发起的书已删，结果丢弃
  aiResultStash[org.novelId] = { text, kind: kind || "ok", origin: org };
}
const active = activeNovel();
if (!org || (active && active.id === org.novelId)) {
  const el = $("#aiResult"); el.value = text; el.dataset.kind = kind || "ok";
  aiResultOrigin = org; aiResultShownNovelId = active ? active.id : null;
}
}
/* 切书时结果框换成本书暂存的结果（renderEditor 调用）；同书切章不换。 */
function syncAiResultForNovel(novel) {
if (!novel || aiResultShownNovelId === novel.id) return;
aiResultShownNovelId = novel.id;
const saved = aiResultStash[novel.id];
const el = $("#aiResult"); if (!el) return;
el.value = saved ? saved.text : "";
el.dataset.kind = saved ? saved.kind : "ok";
aiResultOrigin = saved ? saved.origin : null;
setAiResultStatus(""); // 状态行是上一本书的失败说明，切书不串
}
/* 插入/解析前核对来源：异书拦截（防串稿），同书异章插入需确认
   （解析为新章不落当前章，同书异章放行）。返回 true 表示已拦截/
   待确认，调用方直接 return。 */
function aiOriginGuard(action, onConfirm) {
const check = aiOriginCheck ? aiOriginCheck(aiResultOrigin, currentAiOrigin()) : "unbound";
if (check === "other-book") {
  toast(`这段结果是为《${aiResultOrigin.novelTitle}》生成的，不能插入当前作品。切回《${aiResultOrigin.novelTitle}》再用，或把结果改成你自己的文字`);
  return true;
}
if (check === "other-chapter" && action === "insert") {
  const chapter = activeChapter();
  confirmModal("结果来自另一章",
    `这段结果是为「${aiResultOrigin.chapterTitle || "另一章"}」生成的，当前章是「${chapter ? chapter.title : ""}」。确定要插入当前章吗？`,
    onConfirm);
  return true;
}
return false;
}
function aiResultBlocked() {
const kind = $("#aiResult").dataset.kind;
if (kind !== "error" && kind !== "guide") return false;
toast(kind === "error"
  ? "结果框里是生成失败的说明，不能插入正文。先重新生成，或把结果改成你自己的文字再插入"
  : "结果框里是未配置 AI 的引导说明，不能插入正文。先生成或粘贴一段结果");
return true;
}
/* AI 结果解析为新章：预览标题/字数确认后新建章节并打开，不覆盖本章。 */
function parseAiResultAsChapter() {
const novel = activeNovel(); if (!novel) return;
if (aiResultBlocked()) return;
if (aiOriginGuard("parse")) return;
const raw = $("#aiResult").value.trim();
if (!raw) return toast("先生成或粘贴一段 AI 结果");
const parsed = parseAiChapter ? parseAiChapter(raw) : { title: "", content: raw };
const title = (parsed.title || "").trim() || `第${liveChapters(novel).length + 1}章`;
const content = (parsed.content || "").trim();
if (!content) return toast("解析后没有正文，未新建章节");
openModal("解析为新章", `
<p style="line-height:1.7">将新建一章并打开（不覆盖当前章）：</p>
<p><b>${esc(title)}</b> · ${wordCount(content).toLocaleString()} 字</p>
<div class="clean-preview">${esc(content.slice(0, 300))}${content.length > 300 ? "…" : ""}</div>`, [
{ label: "取消", onClick: closeModal },
{ label: "新建并打开", primary: true, onClick: () => {
touchChapter(); // 先同步当前章，避免切章丢稿
const chapter = newChapter(liveChapters(novel).length + 1, title, content);
applyInheritedVolume(novel, chapter);
novel.chapters.push(chapter);
state.activeChapterId = chapter.id; novel.updatedAt = Date.now();
saveState(true); closeModal(); render(); $("#editor").focus();
toast(`已新建「${title}」`);
} }
]);
}
/* 三条真实生成路径（AI 助手/章节计划/AI 搭档）共用请求层：
   端点拼接容忍用户粘贴完整 /chat/completions 地址；带超时中断，
   服务商挂起时不再永远卡「生成中」；错误经 classifyAiError 人话化
   （与测试连接同口径，原文打码）；content 数组/只有思考过程/输出
   截断都明示，不崩溃、不把思考或半截冒充完整正文。 */
function aiFailureText(e) {
if (e && e.aiHuman) return e.message;
if (formatAiError) return formatAiError(e && e.aiStatus ? { status: e.aiStatus, message: e.aiRaw || "" } : e);
return (e && e.message) || String(e);
}
/* 有正文但不完整的统一提示（截断/内容过滤）：三处调用方共用，
   过滤后的半截不能提示成「生成完成」。完整时返回空字符串。 */
function aiIncompleteNote(out) {
if (!out) return "";
if (out.filtered) return "AI 输出被服务商内容过滤拦截，结果可能不完整，插入前请检查结尾；可弱化敏感描写后重试";
if (out.truncated) return "AI 输出达到长度上限被截断，结果可能不完整，插入前请检查结尾";
return "";
}
async function fetchAiChatText(body) {
const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
const timer = controller ? setTimeout(() => controller.abort(), AI_REQUEST_TIMEOUT_MS || 180000) : null;
try {
const url = aiChatUrl ? aiChatUrl(state.ai.baseUrl)
  : state.ai.baseUrl.replace(/\/+$/, "") + "/chat/completions";
const res = await fetch(url, {
method: "POST",
headers: { "Content-Type": "application/json", "Authorization": "Bearer " + state.ai.apiKey },
body: JSON.stringify(body),
signal: controller ? controller.signal : undefined
});
if (!res.ok) {
const err = new Error("接口调用失败");
err.aiStatus = res.status;
err.aiRaw = await res.text().catch(() => "");
throw err;
}
const data = await res.json().catch(() => null);
if (!data) { const err = new Error("接口返回的不是可识别的 JSON，可能是 Base URL 填错（填到了网页地址）。核对预置的 Base URL 后重试，或用「复制提示词」手动生成。"); err.aiHuman = true; throw err; }
const out = extractAiText ? extractAiText(data)
  : { text: ((data.choices?.[0]?.message?.content) || "").trim(), truncated: false, reasoningOnly: false, filtered: false, refusal: "", apiError: "" };
if (!out.text) {
// HTTP 200 带 error 体 / 模型拒绝 / 内容过滤 / 只有思考：分别说清，
// 不再笼统一句「没有返回文本」让用户猜是 Key 错还是被拦截。
let msg;
if (out.apiError) msg = formatAiError ? formatAiError({ message: out.apiError }) : "接口返回错误：" + out.apiError;
else if (out.refusal) msg = "模型拒绝了这次生成：" + String(out.refusal).slice(0, 200) + "。换个说法或弱化敏感描写后重试，或用「复制提示词」到 AI 工具里生成。";
else if (out.filtered) msg = "生成被服务商内容过滤拦截，没有返回正文。弱化敏感描写、换个说法后重试，或用「复制提示词」到 AI 工具里生成。";
else if (out.reasoningOnly) msg = "模型只返回了思考过程、没有正文（思考型模型常见）。换一个非思考模型，或重试一次；思考内容不会被当作正文插入。";
else msg = "接口没有返回文本。可能是模型名不对或内容被服务商拦截，核对配置后重试，或用「复制提示词」手动生成。";
const err = new Error(msg);
err.aiHuman = true; throw err;
}
return out;
} finally { if (timer) clearTimeout(timer); }
}
/* 结果框上方状态行：重新生成失败但保留了上一次好结果时，失败
   原因写这里明示（toast 太短装不下人话报错），不覆盖结果框。 */
function setAiResultStatus(text) {
const el = $("#aiResultStatus"); if (el) el.textContent = text || "";
}
/* 生成失败/未配置时落结果：已有可用结果（上次生成/粘贴/手改，
   含生成等待期间的手改，以最新暂存为准）不被失败说明覆盖，
   原因走状态行；无可用结果时按旧行为把说明写进结果框。 */
function applyAiFailureResult(prevResult, origin, text, kind) {
const latest = (origin && aiResultStash[origin.novelId]) || prevResult;
const decision = aiPreserveResultOnFailure
  ? aiPreserveResultOnFailure(latest, text, kind)
  : { text, kind, preserved: false };
if (!decision.preserved) { setAiResult(decision.text, decision.kind, origin); setAiResultStatus(""); return false; }
const onOriginBook = !origin || (activeNovel() && activeNovel().id === origin.novelId);
if (onOriginBook) setAiResultStatus(text + "（上一次结果已保留，未被覆盖）");
return true;
}
async function runAi() {
const origin = currentAiOrigin();
const prevResult = origin && aiResultStash[origin.novelId]
  ? { ...aiResultStash[origin.novelId] } : null;
const prompt = buildAiPrompt();
updateAiTokenEstimate(prompt);
if (!aiConfigured()) {
const kept = applyAiFailureResult(prevResult, origin,
  "尚未配置 AI 接口。你可以点「复制提示词」，粘贴到任意 AI 对话工具生成，再把结果粘回这里插入正文；或点「配置 AI」填入接口后直接生成。", "guide");
toast(kept ? "尚未配置 AI，上一次结果已保留" : "尚未配置 AI，已为你准备好提示词");
return;
}
const btn = $("#btnAiRun"); btn.disabled = true; btn.textContent = "生成中…";
try {
const out = await fetchAiChatText({ model: state.ai.model, messages: [{ role: "user", content: prompt }], temperature: 0.8 });
setAiResult(out.text, "ok", origin);
const switched = origin && (!activeNovel() || activeNovel().id !== origin.novelId);
if (!switched) setAiResultStatus("");
const incomplete = aiIncompleteNote(out);
toast(switched ? `《${origin.novelTitle}》的 AI 生成完成，切回该书可在结果框查看${incomplete ? "（" + incomplete + "）" : ""}`
  : incomplete || "AI 生成完成");
} catch (e) {
const kept = applyAiFailureResult(prevResult, origin,
  "生成失败：" + aiFailureText(e) + " 你仍可点「复制提示词」到 AI 工具里生成，再把结果粘回这里插入正文。", "error");
if (kept) toast("生成失败，上一次结果已保留");
} finally { btn.disabled = false; btn.textContent = "生成";}
}
function insertAiResult(where, confirmed, replaceConfirmed) {
if (aiResultBlocked()) return;
if (!confirmed && aiOriginGuard("insert", () => insertAiResult(where, true, replaceConfirmed))) return;
// 落正文前净化：代码围栏/前言客套/结尾说明不进稿子，标题列表保留
const rawText = $("#aiResult").value.trim();
const text = cleanAiInsertText ? cleanAiInsertText(rawText) : rawText;
if (!rawText) return toast("先生成或粘贴一段 AI 结果");
if (!text) return toast("结果里只有客套话、没有可插入的正文，未插入");
const editor = $("#editor");
let replacedOriginal = false;
if (where === "replace") {
// 结果是拿生成时选区原文生成的：原处原文还在就替换原处（选区
// 丢了/移走了也不错删当前选中的无关文字）；原处已变化先确认。
const target = aiReplaceTarget ? aiReplaceTarget(aiResultOrigin && aiResultOrigin.selection, editor.value, editor.selectionStart, editor.selectionEnd) : "unbound";
if (target === "changed" && !replaceConfirmed) {
if (editor.selectionEnd <= editor.selectionStart)
return toast("生成时选中的原文已变化，且当前没有选中文字，未替换。重新选中要替换的文字，或重新生成");
confirmModal("原选区文字已变化",
"这段 AI 结果是按生成时选中的原文生成的，但那段原文已经被修改或移动。确定要把当前选中的文字替换成这段结果吗？",
() => insertAiResult(where, true, true));
return;
}
if (target === "original") {
const sel = aiResultOrigin.selection;
replacedOriginal = !(editor.selectionStart === sel.start && editor.selectionEnd === sel.end);
editor.setRangeText(text, sel.start, sel.end, "end");
} else {
if (editor.selectionEnd <= editor.selectionStart)
return toast("先在正文里选中要替换的文字，再点「替换选中文字」");
editor.setRangeText(text, editor.selectionStart, editor.selectionEnd, "end");
}
} else if (where === "append") editor.value = editor.value.trim()
? editor.value.replace(/\s*$/, "") + "\n\n" + text + "\n"
: text + "\n";
else editor.setRangeText(text, editor.selectionStart, editor.selectionEnd, "end");
editor.focus(); pushUndo("ai-insert"); touchChapter();
toast(replacedOriginal ? "已替换生成时选中的原文"
: text !== rawText ? "已插入正文（已自动去掉代码围栏/客套话）" : "已插入正文");
}
async function copyText(text, msg) {
try { await navigator.clipboard.writeText(text); toast(msg);}
catch { toast("复制失败，请手动选中复制");}
}



/* ---------- AI 章节计划（plan-tools） ----------
三步弹窗：① 设置（章数/每章字数/起始章号/剧情方向）② 生成（已配置 AI 时走现有
OpenAI 兼容通道直接生成，未配置时明确引导去设置填 Key 或复制提示词到外部 AI；
也可直接粘贴外部 AI 的计划文本）③ 解析预览（勾选、行内改标题/章纲/目标字数，
warnings 与 validatePlan 校验提示明示）→ 确认弹窗（章数/起始章号/追加不覆盖）
→ planToChapters 批量追加到书末（outline/targetWords/status=draft 兼容字段），
可选 mergePlanIntoOutline 并入大纲设定卡（无则新建）。建章时按起始章号连续编号，
标题里的旧章号会被替换；只勾选子集时同样从起始章号连续排，不留空号。
提示词喂书名/类型/简介/世界观卡/人物卡/已有大纲卡/最近章节摘要，逐段截断；
回收站章节不进上下文。状态只存内存（按书隔离，换书重置），不新增持久化字段。 */
const planState = { novelId: null, items: [], warnings: [], settings: null,
  pasteText: "", mergeOutline: false, generating: false, token: 0, source: "" };
function planModuleReady() {
  return !!(buildChapterPlanPrompt && parseChapterPlan && planToChapters
    && allocateWords && validatePlan && mergePlanIntoOutline);
}
const planClip = (s, n) => { s = String(s || "").trim(); return s.length > n ? s.slice(0, n) + "…" : s; };
// 起始章号默认口径：现有未删章节标题里的最大章号 +1；标题都无章号时按未删章数 +1。
function planDefaultStart(novel) {
  const live = liveChapters(novel);
  const numbers = live.map(c => planChapterNumberOf ? planChapterNumberOf(c.title) : null)
    .filter(n => Number.isFinite(n) && n > 0);
  return numbers.length ? Math.max(...numbers) + 1 : live.length + 1;
}
function planDefaultSettings(novel) {
  return { chapterCount: 10, wordsPerChapter: 3000, startNumber: planDefaultStart(novel), direction: "" };
}
function planSettingsFromForm() {
  const prev = planState.settings || { chapterCount: 10, wordsPerChapter: 3000, startNumber: 1, direction: "" };
  const num = (id, fallback, min, max) => {
    const el = $(id); const v = el ? Math.floor(Number(el.value)) : NaN;
    return Number.isFinite(v) && v > 0 ? Math.min(max, Math.max(min, v)) : fallback;
  };
  const dirEl = $("#planDirection");
  planState.settings = {
    chapterCount: num("#planCount", prev.chapterCount, 1, 100),
    wordsPerChapter: num("#planWords", prev.wordsPerChapter, 100, 20000),
    startNumber: num("#planStart", prev.startNumber, 1, 99999),
    direction: dirEl ? dirEl.value.trim() : prev.direction
  };
  return planState.settings;
}
// 组装 buildChapterPlanPrompt 入参：全部取现有数据，逐段截断控制总长。
function planPromptInput(novel, settings) {
  const notes = Array.isArray(novel.notes) ? novel.notes : [];
  const notesOf = type => notes.filter(n => n && n.type === type);
  const worldSummary = planClip(notesOf("世界观").slice(0, 6)
    .map(n => `${n.title || "世界观"}：${planClip(n.content, 300)}`).join("\n"), 1500);
  const characters = notesOf("人物").slice(0, 12).map(n => {
    const name = parseCharacterName ? parseCharacterName(n.title) : String(n.title || "").trim();
    const m = String(n.content || "").match(/(?:身份|定位|角色|职业)\s*[:：]\s*([^\n]{1,40})/);
    return { name, role: m ? m[1].trim() : "" };
  }).filter(c => c.name);
  const outlineText = notesOf("大纲")
    .map(n => `${n.title || "大纲"}\n${String(n.content || "").trim()}`).join("\n\n").trim();
  // 已有大纲可能很长：取尾部（最近规划的章节）喂给 AI 承接，截断处有省略号标注。
  const existingOutline = outlineText.length > 2500 ? "…" + outlineText.slice(-2500) : outlineText;
  const live = liveChapters(novel);
  let recentSummaries = live.slice(-5)
    .map(c => ({ title: c.title || "未命名章节",
      summary: planClip(c.summary || c.outline, 200) }))
    .filter(s => s.summary);
  if (!recentSummaries.length && live.length) {
    // 没有任何章纲/摘要时，喂最后一章结尾节选（明确标注，不冒充摘要）帮 AI 承接。
    const last = live[live.length - 1];
    const tail = String(last.content || "").trim().slice(-200);
    if (tail) recentSummaries = [{ title: last.title || "未命名章节", summary: `（结尾节选）${tail}` }];
  }
  return {
    novelTitle: novel.title || "", genre: novel.genre || "",
    intro: planClip(novel.intro, 500), worldSummary, characters,
    existingOutline, recentSummaries,
    chapterCount: settings.chapterCount, wordsPerChapter: settings.wordsPerChapter,
    direction: settings.direction, startNumber: settings.startNumber
  };
}
function buildPlanPromptText() {
  const novel = activeNovel(); if (!novel || !planModuleReady()) return "";
  touchChapter(); // 同步编辑器最新标题/章纲/摘要，起始章号与最近摘要才准
  return buildChapterPlanPrompt(planPromptInput(novel, planSettingsFromForm()));
}
function planStatusHtml() {
  return aiConfigured()
    ? `已配置模型 ${esc(state.ai.model)}，点「用 AI 生成」会把书名、简介、世界观/人物/大纲设定卡与最近章节摘要（逐段截断，回收站章不带入）发给该接口。`
    : `尚未配置 AI 接口：点「去设置填 Key」填入 OpenAI 兼容服务的 Base URL、模型名和 API Key 后可直接生成；也可以点「复制提示词」粘贴到任意 AI 工具，再把结果粘到下方解析。`;
}
function openChapterPlanModal(preserve = false) {
  const novel = activeNovel(); if (!novel) return;
  if (!planModuleReady()) return toast("章节计划模块未加载，请刷新页面后重试");
  touchChapter();
  if (planState.novelId !== novel.id) {
    planState.novelId = novel.id; planState.items = []; planState.warnings = [];
    planState.pasteText = ""; planState.mergeOutline = false; planState.source = "";
    planState.settings = planDefaultSettings(novel); planState.token++;
  } else if (!preserve && !planState.items.length && !planState.pasteText.trim()) {
    planState.settings = planDefaultSettings(novel); // 无未完成计划时起始章号按当前目录重算
  }
  const s = planState.settings || planDefaultSettings(novel);
  planState.settings = s;
  const liveCount = liveChapters(novel).length;
  openModal("AI 章节计划", `
    <p class="hint">为《${esc(novel.title || "未命名")}》规划接下来的多章。当前有 ${liveCount} 章未删章节；起始章号默认取现有最大章号 +1（标题无章号时按未删章数 +1），可改。创建时按起始章号连续编号、追加到书末，不覆盖现有章节。</p>
    <h3>① 设置</h3>
    <div class="plan-settings">
      <label>计划章数<input id="planCount" type="number" min="1" max="100" step="1" value="${s.chapterCount}"></label>
      <label>每章目标字数<input id="planWords" type="number" min="100" max="20000" step="100" value="${s.wordsPerChapter}"></label>
      <label>起始章号<input id="planStart" type="number" min="1" step="1" value="${s.startNumber}"></label>
    </div>
    <label>剧情方向（可选）<textarea id="planDirection" rows="2" placeholder="例如：这一段主角要查清师门旧案，结尾揭露内奸身份；节奏先慢后快。">${esc(s.direction)}</textarea></label>
    <h3>② 生成计划</h3>
    <p class="hint" id="planStatus" aria-live="polite">${planStatusHtml()}</p>
    <div class="row wrap">
      <button type="button" class="btn primary" id="btnPlanAi">用 AI 生成</button>
      <button type="button" class="btn ghost" id="btnPlanCopyPrompt">复制提示词</button>
      <button type="button" class="btn ghost" id="btnPlanSettings">去设置填 Key</button>
    </div>
    <label>粘贴计划文本（外部 AI 的结果，或上方 AI 生成后自动填入）
      <textarea id="planPaste" rows="7" placeholder="每章一行，例如：&#10;第${s.startNumber}章 夜探王府 | 章纲：主角潜入王府查账，险些被发现，章末听见熟悉的声音 | 目标字数：${s.wordsPerChapter}&#10;也认 Markdown 标题、编号列表、中文数字章号等常见格式。">${esc(planState.pasteText)}</textarea></label>
    <div class="row wrap">
      <button type="button" class="btn ghost" id="btnPlanParse">解析预览</button>
    </div>
    <h3>③ 预览确认</h3>
    <div id="planPreview" aria-live="polite"></div>`,
    [{ label: "关闭", onClick: closeModal }]);
  $("#btnPlanAi").onclick = runPlanAi;
  $("#btnPlanCopyPrompt").onclick = () => {
    const prompt = buildPlanPromptText();
    if (!prompt) return toast("章节计划模块未加载，请刷新页面后重试");
    const st = planState.settings;
    copyText(prompt, `章节计划提示词已复制（规划 ${st.chapterCount} 章，从第${st.startNumber}章起），粘贴到任意 AI 工具即可`);
  };
  $("#btnPlanSettings").onclick = () => { planSettingsFromForm(); settingsForm(); };
  $("#btnPlanParse").onclick = () => {
    planState.pasteText = $("#planPaste").value;
    parsePlanText(planState.pasteText, "粘贴文本");
  };
  $("#planPaste").oninput = e => { planState.pasteText = e.target.value; };
  renderPlanPreview();
}
// 解析计划文本进预览（AI 生成与粘贴共用）；解析不到时 warnings 明示，不崩溃。
function parsePlanText(text, source) {
  const settings = planSettingsFromForm();
  let parsed;
  try {
    parsed = parseChapterPlan(String(text || ""), {
      startNumber: settings.startNumber, defaultTargetWords: settings.wordsPerChapter });
  } catch (err) {
    planState.items = []; planState.warnings = ["解析失败：" + (err && err.message ? err.message : err)];
    renderPlanPreview(); return;
  }
  planState.items = (parsed.items || []).map(it => ({ ...it, selected: true }));
  planState.warnings = (parsed.warnings || []).slice();
  planState.source = source || "";
  if (planState.items.length && planState.items.length !== settings.chapterCount)
    planState.warnings.push(`解析到 ${planState.items.length} 章，与设置的计划章数 ${settings.chapterCount} 章不一致（可勾选子集创建，或调整设置后重新生成）。`);
  renderPlanPreview();
  toast(planState.items.length
    ? `已解析 ${planState.items.length} 章计划，请在预览里勾选确认`
    : "未解析到章节计划，请检查文本格式");
  const box = $("#planPreview"); if (box) box.scrollIntoView({ block: "nearest" });
}
// 已勾选项按起始章号连续编号后的最终形态（校验/建章/并入大纲共用同一口径）。
function planFinalItems() {
  const settings = planState.settings || { startNumber: 1, wordsPerChapter: 3000 };
  return planState.items.filter(it => it.selected).map((it, i) => ({
    number: settings.startNumber + i,
    title: String(it.title || "").trim(),
    outline: String(it.outline || "").trim(),
    targetWords: Number(it.targetWords) > 0 ? Math.floor(Number(it.targetWords)) : settings.wordsPerChapter
  }));
}
function planIssuesHtml() {
  const finalItems = planFinalItems();
  const settings = planState.settings || {};
  let html = `<p class="hint">共解析 ${planState.items.length} 章，已勾选 ${finalItems.length} 章`
    + (finalItems.length ? `，将从第${finalItems[0].number}章连续创建到第${finalItems[finalItems.length - 1].number}章` : "")
    + `，目标字数合计 ${esc(finalItems.reduce((sum, it) => sum + it.targetWords, 0).toLocaleString())} 字。标题里的旧章号建章时会被替换为新章号。</p>`;
  const warnings = planState.warnings || [];
  let issues = [];
  if (finalItems.length && validatePlan) {
    try { issues = validatePlan(finalItems).issues || []; } catch { issues = []; }
  }
  if (warnings.length || issues.length) {
    const lines = [...warnings, ...issues.map(x => x.message)];
    html += `<div class="plan-warnings" role="note"><b>解析与校验提示（${lines.length}，不阻止创建，请核对）</b>`
      + lines.slice(0, 50).map(w => `<p class="hint">⚠ ${esc(w)}</p>`).join("")
      + (lines.length > 50 ? `<p class="hint">仅显示前 50 条，共 ${lines.length} 条。</p>` : "") + `</div>`;
  } else if (finalItems.length) {
    html += `<div class="proof-ok">✅ 校验通过：标题不重复、章纲与目标字数都在合理范围。</div>`;
  }
  return html;
}
function renderPlanPreview() {
  const box = $("#planPreview"); if (!box) return;
  if (!planState.items.length) {
    box.innerHTML = (planState.warnings.length
      ? `<div class="plan-warnings" role="note">${planState.warnings.map(w => `<p class="hint">⚠ ${esc(w)}</p>`).join("")}</div>` : "")
      + `<p class="hint">尚未解析。点「用 AI 生成」，或把外部 AI 的计划文本粘到上方后点「解析预览」。</p>`;
    return;
  }
  const settings = planState.settings || { startNumber: 1, wordsPerChapter: 3000, chapterCount: planState.items.length };
  let selectedSeq = 0;
  const itemsHtml = planState.items.map((it, i) => {
    const finalNumber = it.selected ? settings.startNumber + (selectedSeq++) : null;
    return `<div class="plan-item${it.selected ? "" : " plan-item-off"}">
      <label class="plan-check"><input type="checkbox" data-plan-check="${i}" ${it.selected ? "checked" : ""}
        aria-label="勾选第 ${i + 1} 项 ${esc(it.title || "")}"> <span class="badge">${finalNumber ? `第${finalNumber}章` : "不创建"}</span></label>
      <div class="plan-fields">
        <input data-plan-title="${i}" value="${esc(it.title || "")}" aria-label="第 ${i + 1} 项标题" placeholder="章节标题">
        <textarea data-plan-outline="${i}" rows="2" aria-label="第 ${i + 1} 项章纲" placeholder="章纲：冲突 / 转折 / 章末钩子">${esc(it.outline || "")}</textarea>
        <label class="plan-target">目标字数<input data-plan-target="${i}" type="number" min="100" step="100"
          value="${Number(it.targetWords) > 0 ? Math.floor(Number(it.targetWords)) : settings.wordsPerChapter}" aria-label="第 ${i + 1} 项目标字数"></label>
      </div>
    </div>`;
  }).join("");
  box.innerHTML = `
    <div id="planIssues">${planIssuesHtml()}</div>
    <div class="row wrap plan-tools">
      <button type="button" class="btn small ghost" id="btnPlanSelectAll">全选</button>
      <button type="button" class="btn small ghost" id="btnPlanSelectNone">全不选</button>
      <label class="plan-alloc">总目标字数<input id="planTotalWords" type="number" min="100" step="100"
        value="${settings.chapterCount * settings.wordsPerChapter}"></label>
      <button type="button" class="btn small ghost" id="btnPlanAllocate" title="按各章章纲长短把总目标字数分配到已勾选章节">按章纲分配</button>
    </div>
    <div class="plan-list">${itemsHtml}</div>
    <label class="row plan-merge"><input type="checkbox" id="planMergeOutline" ${planState.mergeOutline ? "checked" : ""}>
      同时并入大纲设定卡（追加到已有「大纲」卡末尾，没有则新建一张）</label>
    <div class="row wrap">
      <button type="button" class="btn primary" id="btnPlanCreate">批量创建章节</button>
    </div>`;
  const refreshIssues = () => { const el = $("#planIssues"); if (el) el.innerHTML = planIssuesHtml(); };
  $$("[data-plan-check]", box).forEach(el => el.onchange = () => {
    planState.items[Number(el.dataset.planCheck)].selected = el.checked;
    renderPlanPreview(); // 勾选变化会影响最终章号，整表重渲染
  });
  $$("[data-plan-title]", box).forEach(el => el.oninput = () => {
    planState.items[Number(el.dataset.planTitle)].title = el.value; refreshIssues();
  });
  $$("[data-plan-outline]", box).forEach(el => el.oninput = () => {
    planState.items[Number(el.dataset.planOutline)].outline = el.value; refreshIssues();
  });
  $$("[data-plan-target]", box).forEach(el => el.oninput = () => {
    const v = Math.floor(Number(el.value));
    planState.items[Number(el.dataset.planTarget)].targetWords = Number.isFinite(v) && v > 0 ? v : null;
    refreshIssues();
  });
  $("#btnPlanSelectAll").onclick = () => { planState.items.forEach(it => it.selected = true); renderPlanPreview(); };
  $("#btnPlanSelectNone").onclick = () => { planState.items.forEach(it => it.selected = false); renderPlanPreview(); };
  $("#btnPlanAllocate").onclick = () => {
    const total = Math.floor(Number($("#planTotalWords").value));
    const selectedIdx = planState.items.map((it, i) => it.selected ? i : -1).filter(i => i >= 0);
    if (!selectedIdx.length) return toast("先勾选要分配字数的章节");
    if (!Number.isFinite(total) || total <= 0) return toast("请填写有效的总目标字数");
    const allocated = allocateWords(selectedIdx.map(i => planState.items[i]), total);
    selectedIdx.forEach((itemIdx, k) => { planState.items[itemIdx].targetWords = allocated[k].targetWords; });
    renderPlanPreview();
    toast(`已把 ${total.toLocaleString()} 字按章纲长短分配到 ${selectedIdx.length} 章`);
  };
  $("#planMergeOutline").onchange = e => { planState.mergeOutline = e.target.checked; };
  $("#btnPlanCreate").onclick = confirmCreatePlanChapters;
}
async function runPlanAi() {
  const novel = activeNovel(); if (!novel || planState.generating) return;
  const status = $("#planStatus");
  if (!aiConfigured()) {
    if (status) status.innerHTML = `尚未配置 AI 接口，无法直接生成。请点「去设置填 Key」填入 Base URL、模型名和 API Key（只保存在本浏览器），或点「复制提示词」到任意 AI 工具生成后，把结果粘到下方点「解析预览」。`;
    toast("尚未配置 AI 接口：可去设置填 Key，或复制提示词到外部 AI");
    const paste = $("#planPaste"); if (paste) paste.focus();
    return;
  }
  const prompt = buildPlanPromptText();
  const btn = $("#btnPlanAi");
  const token = ++planState.token;
  // 生成等待期间作者可能粘贴/手改计划草稿，快照后返回时比对，
  // 迟到的生成结果不静默冲掉等待期间的修改。
  const draftBefore = { pasteText: planState.pasteText,
    items: planState.items.map(it => ({ ...it })) };
  planState.generating = true;
  if (btn) { btn.disabled = true; btn.textContent = "生成中…"; }
  if (status) status.textContent = `正在用 ${state.ai.model} 生成章节计划…`;
  try {
    const out = await fetchAiChatText({ model: state.ai.model, messages: [{ role: "user", content: prompt }], temperature: 0.8 });
    const text = out.text;
    if (token !== planState.token || !activeNovel() || activeNovel().id !== novel.id) {
      toast(`已切书，《${novel.title || "未命名"}》的 AI 章节计划已丢弃，未填入当前作品`);
      return;
    }
    const applyGenerated = () => {
      planState.pasteText = text;
      const paste = $("#planPaste"); if (paste) paste.value = text;
      const st = $("#planStatus"); if (st) st.innerHTML = planStatusHtml();
      parsePlanText(text, "AI 生成");
      const incomplete = aiIncompleteNote(out);
      if (incomplete) toast(incomplete.replace("插入前请检查结尾", "计划可能不完整，请核对章数"));
    };
    const draftNow = { pasteText: planState.pasteText, items: planState.items };
    if (planDraftChangedDuringGeneration
      && planDraftChangedDuringGeneration(draftBefore, draftNow)) {
      openModal("计划草稿已被修改",
        `<p style="line-height:1.7">AI 生成期间，你粘贴或修改了计划草稿（标题/章纲/勾选等）。`
        + `新生成的计划还没有填入，<b>你的修改完好无损</b>。要用新生成的结果替换当前草稿吗？</p>`,
        [{ label: "保留我的修改", primary: true, onClick: () => {
            openChapterPlanModal(true);
            toast("已保留你的计划修改，新生成结果未填入");
          } },
         { label: "用新生成替换", onClick: () => { openChapterPlanModal(true); applyGenerated(); } }]);
      return;
    }
    applyGenerated();
  } catch (e) {
    if (status) status.textContent = "生成失败：" + aiFailureText(e)
      + " 你仍可点「复制提示词」到 AI 工具里生成，再粘回来解析。";
    toast("AI 生成失败，可复制提示词到外部 AI 兜底");
  } finally {
    planState.generating = false;
    const b = $("#btnPlanAi"); if (b) { b.disabled = false; b.textContent = "用 AI 生成"; }
  }
}
// 防误操作确认：显示将创建几章、起始/结束章号、追加不覆盖、是否并入大纲。
function confirmCreatePlanChapters() {
  const novel = activeNovel(); if (!novel) return;
  planSettingsFromForm();
  const mergeEl = $("#planMergeOutline");
  if (mergeEl) planState.mergeOutline = mergeEl.checked;
  const finalItems = planFinalItems();
  if (!finalItems.length) return toast("先勾选至少一章再创建");
  const first = finalItems[0].number, last = finalItems[finalItems.length - 1].number;
  const drafts = planToChapters(finalItems, { renumber: true, startNumber: first });
  openModal("确认批量创建章节", `
    <p style="line-height:1.7">将创建 <b>${finalItems.length} 章</b>，从<b>第${first}章</b>连续编号到<b>第${last}章</b>，
    追加到《${esc(novel.title || "未命名")}》现有章节末尾（<b>不覆盖、不删除</b>任何现有章节），
    新章为草稿状态，正文为空，章纲与目标字数按预览写入。</p>
    ${planState.mergeOutline ? `<p style="line-height:1.7">同时把这 ${finalItems.length} 章并入大纲设定卡（追加到已有「大纲」卡末尾，没有则新建）。</p>` : ""}
    <div class="clean-preview">${drafts.slice(0, 20).map(d => esc(d.title)).join("\n")}${drafts.length > 20 ? `\n…共 ${drafts.length} 章` : ""}</div>`, [
    { label: "返回预览", onClick: () => openChapterPlanModal(true) },
    { label: `确认创建 ${finalItems.length} 章`, primary: true, onClick: () => createPlanChapters(finalItems) }
  ]);
}
function createPlanChapters(finalItems) {
  const novel = activeNovel();
  if (!novel || planState.novelId !== novel.id) return toast("作品已切换，未创建章节，请重新打开章节计划");
  touchChapter(); // 先同步当前章，避免切到新章时丢稿
  const first = finalItems[0].number;
  const drafts = planToChapters(finalItems, { renumber: true, startNumber: first, idGen: () => uid() });
  const now = Date.now();
  const chapters = drafts.map(d => ({
    id: d.id || uid(), title: d.title, content: "", status: "draft",
    outline: d.outline || "", summary: "",
    targetWords: Number(d.targetWords) > 0 ? Math.floor(Number(d.targetWords))
      : (planState.settings ? planState.settings.wordsPerChapter : 3000),
    updatedAt: now, snapshots: []
  }));
  if (!Array.isArray(novel.chapters)) novel.chapters = [];
  chapters.forEach(c => applyInheritedVolume(novel, c)); // 批量新章同归最后一章所在卷
  novel.chapters.push(...chapters); // 追加到书末（回收站章不影响未删章顺序）
  let mergedNote = "";
  if (planState.mergeOutline) {
    if (!Array.isArray(novel.notes)) novel.notes = [];
    const outlineNotes = novel.notes.filter(n => n && n.type === "大纲");
    const target = outlineNotes.find(n => n.pinned) || outlineNotes[0] || null;
    const mergeItems = drafts.map((d, i) => ({ number: first + i, title: d.title, outline: d.outline || "" }));
    if (target) {
      target.content = mergePlanIntoOutline(target.content || "", mergeItems, { startNumber: first });
      target.updatedAt = now;
      mergedNote = `，已并入大纲卡「${target.title || "大纲"}」`;
    } else {
      novel.notes.unshift({ id: uid(), type: "大纲", title: "全书大纲",
        content: mergePlanIntoOutline("", mergeItems, { startNumber: first }), updatedAt: now });
      mergedNote = "，已新建大纲设定卡「全书大纲」";
    }
  }
  novel.updatedAt = now;
  state.activeChapterId = chapters[0].id;
  planState.items = []; planState.warnings = []; planState.pasteText = ""; planState.mergeOutline = false;
  saveState(true); closeModal(); render();
  document.body.classList.remove("show-chapters", "show-tools");
  const editor = $("#editor"); if (editor) editor.focus();
  toast(`已创建 ${chapters.length} 章（第${first}–${first + chapters.length - 1}章）${mergedNote}，已打开第一新章`);
}

/* ---------- AI 对话搭档（chat-tools） ----------
对话按书保存在 state.conversations[novelId]（serializeConversation 的字符串，
兼容新增字段，旧数据无此字段时默认 {}）。本地持久化只保留最近 50 条消息，
本次会话内内存里保留全部；超过 50 条时统计小字会提示刷新后更早消息不保留。
请求用 buildChatRequest 组装（system 带简介/设定卡/最近未删章节，回收站不带入），
fetch 走与 runAi 相同的 OpenAI 兼容接口；未配置时不发请求，可复制完整提示词兜底。 */
const CHAT_PERSIST_LIMIT = 50;
const CHAT_CONTEXT_TOKEN_LIMIT = 8000;
const chatState = { novelId: null, conv: null, sending: false, suggestions: [], lastDropped: 0, lastEstimatedTokens: 0, generation: 0};
function chatModuleReady() {
return!!(createConversation && addMessage && serializeConversation && parseConversation && buildChatRequest && extractSuggestions && conversationStats);
}
function getConversation(novel) {
if (!novel ||!chatModuleReady()) return null;
if (chatState.novelId === novel.id && chatState.conv) return chatState.conv;
let conv = null;
const raw = state.conversations && state.conversations[novel.id];
if (typeof raw === "string" && raw) {
conv = parseConversation(raw);
if (conv && conv.novelId!== novel.id) conv = null; // 串书的存档不采用
}
if (!conv) conv = createConversation(novel.id);
chatState.novelId = novel.id; chatState.conv = conv;
chatState.lastDropped = 0; chatState.lastEstimatedTokens = 0;
return conv;
}
function persistConversation(novel, convOverride) {
const conv = convOverride || chatState.conv;
if (!novel ||!conv) return;
if (!convOverride && chatState.novelId!== novel.id) return;
if (conv.novelId && conv.novelId!== novel.id) return; // 串书对话不落盘
if (!state.conversations || typeof state.conversations!== "object") state.conversations = {};
// 只持久化最近 50 条（seq 原样保留，恢复后新消息 id 不撞车）
const toStore = conv.messages.length > CHAT_PERSIST_LIMIT
? {...conv, messages: conv.messages.slice(-CHAT_PERSIST_LIMIT)}: conv;
const serialized = serializeConversation(toStore);
if (serialized) state.conversations[novel.id] = serialized;
saveState(true);
}
function chatSuggestionSaved(novel, sug) {
return (novel.notes || []).some(n => n.type === sug.type && n.title === sug.title);
}
function renderChat() {
const box = $("#chatMessages"); if (!box) return;
const novel = activeNovel();
const hint = $("#chatConfigHint"), statsEl = $("#chatStats");
if (!novel) { box.innerHTML = ""; if (statsEl) statsEl.textContent = ""; return;}
if (!chatModuleReady()) {
box.innerHTML = `<p class="hint">对话模块未加载，请刷新页面后重试。</p>`;
if (hint) hint.textContent = ""; if (statsEl) statsEl.textContent = "";
return;
}
const conv = getConversation(novel);
if (hint) hint.textContent = aiConfigured()
? `已配置模型 ${state.ai.model}。对话会参考本书简介、设定卡与最近章节（回收站章节不带入）。`
: "尚未配置 AI 接口：点「配置 AI」填入 OpenAI 兼容服务的 Base URL、模型名和 API Key 后可直接对话；也可以先发消息存入对话，再点「复制完整提示词」粘贴到任意 AI 工具。";
chatState.suggestions = [];
if (!conv.messages.length) {
box.innerHTML = `<p class="hint">还没有对话。问问 AI 搭档：剧情怎么推进、人物动机是否成立、伏笔何时回收……</p>`;
} else {
box.innerHTML = conv.messages.map(m => {
const roleLabel = m.role === "user"? "你": m.role === "assistant"? "AI 搭档": "系统";
let sugHtml = "";
if (m.role === "assistant") {
const sugs = extractSuggestions(m.content) || [];
if (sugs.length) {
sugHtml = `<div class="chat-suggestions"><span class="hint">可存为设定卡：</span>` + sugs.map(sug => {
const type = NOTE_TYPES.includes(sug.type)? sug.type: "灵感"; // 伏笔等已知类型原样保留
const idx = chatState.suggestions.length;
chatState.suggestions.push({ type, title: sug.title, content: sug.content});
const saved = chatSuggestionSaved(novel, { type, title: sug.title});
return `<div class="chat-suggestion">
<span class="badge">${esc(type)}</span><b>${esc(sug.title)}</b>
<span class="insight-context">${esc(sug.content)}</span>
<button class="btn small ghost" data-chat-save="${idx}" ${saved? "disabled": ""}>${saved? "已存设定卡": "存为设定卡"}</button>
</div>`;
}).join("") + `</div>`;
}
}
return `<div class="chat-msg chat-${esc(m.role)}">
<span class="chat-role">${roleLabel}</span>
<div class="chat-bubble">${esc(m.content)}</div>
${sugHtml}
</div>`;
}).join("");
$$("[data-chat-save]", box).forEach(b => b.onclick = () => saveChatSuggestion(Number(b.dataset.chatSave)));
}
const stats = conversationStats(conv);
if (statsEl) {
const parts = [`共 ${stats.rounds} 轮（已回复 ${stats.completedRounds} 轮）· ${stats.messageCount} 条消息 · 对话约 ${stats.estimatedTokens.toLocaleString()} token（粗估）`];
if (chatState.lastEstimatedTokens) parts.push(`本次请求约 ${chatState.lastEstimatedTokens.toLocaleString()} token`);
if (chatState.lastDropped > 0) parts.push(`请求已裁剪最早 ${chatState.lastDropped} 条历史以适配上下文`);
if (conv.messages.length > CHAT_PERSIST_LIMIT) parts.push(`本地仅保存最近 ${CHAT_PERSIST_LIMIT} 条消息，刷新后更早的 ${conv.messages.length - CHAT_PERSIST_LIMIT} 条不保留`);
statsEl.textContent = parts.join(" · ");
}
box.scrollTop = box.scrollHeight;
}
function saveChatSuggestion(index) {
const novel = activeNovel(); if (!novel) return;
const sug = chatState.suggestions[index]; if (!sug) return;
if (!Array.isArray(novel.notes)) novel.notes = [];
if (chatSuggestionSaved(novel, sug)) { toast(`设定卡里已有「${sug.title}」，未重复添加`); renderChat(); return;}
novel.notes.unshift({ id: uid(), type: sug.type, title: sug.title, content: sug.content, updatedAt: Date.now()});
novel.updatedAt = Date.now(); saveState(true); renderNotes(); renderChat();
toast(`已存为${sug.type}设定卡「${sug.title}」`);
}
/* 完整提示词文本：system + 全部历史拼成可粘贴文本（复制时不裁剪历史）。
输入框里有未发送内容时，把它作为最后一句作者消息一并拼入（不写入对话）。 */
function buildChatPromptText() {
const novel = activeNovel(); if (!novel ||!chatModuleReady()) return "";
touchChapter(); // 同步编辑器最新正文，system 里的最近章节才准
let conv = getConversation(novel);
const pending = $("#chatInput")? $("#chatInput").value.trim(): "";
if (pending) {
const clone = parseConversation(serializeConversation(conv));
if (clone) { addMessage(clone, "user", pending); conv = clone;}
}
const req = buildChatRequest(conv, liveNovelView(novel), {
model: state.ai.model || undefined, temperature: 0.8,
contextTokenLimit: 1000000 // 复制兜底要完整历史，不按请求预算裁剪
});
const labels = { system: "系统提示词：", user: "作者", assistant: "AI 搭档"};
return req.body.messages.map(m => m.role === "system"? `${labels.system}\n${m.content}`: `${labels[m.role] || m.role}：${m.content}`).join("\n\n");
}
async function sendChatMessage() {
const novel = activeNovel(); if (!novel || chatState.sending) return;
if (!chatModuleReady()) return toast("对话模块未加载，请刷新页面后重试");
const input = $("#chatInput");
const text = input? input.value.trim(): "";
if (!text) return toast("先写一句想问 AI 搭档的话");
const conv = getConversation(novel);
if (!addMessage(conv, "user", text)) return toast("消息发送失败，请重试");
if (input) input.value = "";
persistConversation(novel);
touchChapter(); // 同步最新正文进 system 上下文（回收站章由 liveNovelView 排除）
const req = buildChatRequest(conv, liveNovelView(novel), {
model: state.ai.model || undefined, temperature: 0.8,
contextTokenLimit: CHAT_CONTEXT_TOKEN_LIMIT
});
chatState.lastEstimatedTokens = req.estimatedTokens;
chatState.lastDropped = req.droppedCount;
renderChat();
if (!aiConfigured()) {
toast("尚未配置 AI 接口：消息已存入对话，可点「复制完整提示词」到任意 AI 工具继续");
return;
}
const btn = $("#btnChatSend");
const generation = chatState.generation;
chatState.sending = true;
if (btn) { btn.disabled = true; btn.textContent = "等待回复…";}
try {
const out = await fetchAiChatText(req.body);
if (generation !== chatState.generation) { toast("对话已清空，AI 搭档的这条回复已丢弃"); return; }
if (!state.novels.some(n => n.id === novel.id)) return; // 发起的书已删
addMessage(conv, "assistant", out.text);
persistConversation(novel, conv); // 生成中切了书也按发起书落盘，不丢回复
const switched = !activeNovel() || activeNovel().id !== novel.id;
const incomplete = aiIncompleteNote(out);
toast(switched ? `《${novel.title || "未命名"}》的 AI 搭档已回复，切回该书查看${incomplete ? "（" + incomplete + "）" : ""}`
  : incomplete ? "AI 搭档已回复（" + incomplete + "）" : "AI 搭档已回复");
} catch (e) {
toast("对话失败：" + aiFailureText(e) + "（你的消息已保留，可检查配置后重新发送或复制提示词兜底）");
} finally {
chatState.sending = false;
if (btn) { btn.disabled = false; btn.textContent = "发送";}
renderChat();
}
}
function clearChat() {
const novel = activeNovel(); if (!novel ||!chatModuleReady()) return;
confirmModal("清空对话", "将清空本书的 AI 对话记录（设定卡与正文不受影响），无法恢复。确定清空吗？", () => {
chatState.generation++; // 生成中的回复作废，不复活已清对话
chatState.novelId = novel.id;
chatState.conv = createConversation(novel.id);
chatState.lastDropped = 0; chatState.lastEstimatedTokens = 0;
if (state.conversations) delete state.conversations[novel.id];
saveState(true); renderChat(); toast("对话已清空");
});
}

/* ---------- 设定卡模板（world-tools） ---------- */
function initNoteTemplates() {
const sel = $("#noteTemplateSelect"); if (!sel) return;
if (!SETTING_TEMPLATES ||!SETTING_TEMPLATES.length) {
sel.innerHTML = `<option value="">模板模块未加载</option>`; sel.disabled = true; return;
}
sel.innerHTML = `<option value="">选择模板（共 ${SETTING_TEMPLATES.length} 个）…</option>` +
SETTING_TEMPLATES.map(t => `<option value="${esc(t.id)}">${esc(t.name)}（${esc(t.type)}卡）</option>`).join("");
sel.onchange = () => {
const id = sel.value;
sel.value = ""; // 复位，方便再次选同一模板
if (id) templateNoteForm(id);
};
}
function templateNoteForm(templateId) {
const novel = activeNovel(); if (!novel) return;
const tpl = (SETTING_TEMPLATES || []).find(t => t.id === templateId);
if (!tpl ||!renderSettingTemplate) return toast("模板模块未加载，请刷新页面后重试");
const fieldsHtml = tpl.fields.map(f => {
const isTitle = f.key === "name" || f.key === "title";
const control = isTitle
? `<input data-template-field="${esc(f.key)}" placeholder="${esc(f.placeholder || "")}">`
: `<textarea rows="2" data-template-field="${esc(f.key)}" placeholder="${esc(f.placeholder || "")}"></textarea>`;
return `<label>${esc(f.label)}${isTitle? "（必填，将作为卡片标题）": ""}${control}</label>`;
}).join("");
openModal(`按模板新建 · ${tpl.name}`, `
<p class="hint">保存为「${esc(tpl.type)}」设定卡；未填字段会保留「（待填写）」骨架，之后可在设定卡里继续补。</p>
${fieldsHtml}`, [
{ label: "取消", onClick: closeModal},
{ label: "保存为设定卡", primary: true, onClick: () => {
const values = {};
$$("[data-template-field]", $("#modalBody")).forEach(el => { values[el.dataset.templateField] = el.value.trim();});
const titleField = tpl.fields.find(f => f.key === "name" || f.key === "title");
if (titleField &&!values[titleField.key]) return toast(`请先填写「${titleField.label}」`);
const card = renderSettingTemplate(tpl.id, values);
if (!card) return toast("模板渲染失败，请重试");
if (!Array.isArray(novel.notes)) novel.notes = [];
novel.notes.unshift({ id: uid(), type: card.type, title: card.title, content: card.content, updatedAt: Date.now()});
novel.updatedAt = Date.now(); saveState(true); closeModal();
const filter = $("#noteFilter"); if (filter) filter.value = card.type; // 切到该类型让新卡立刻可见
renderNotes();
toast(`已按「${tpl.name}」模板存为${card.type}设定卡「${card.title}」`);
}}
]);
}

/* ---------- 灵感抽卡（world-tools） ---------- */
const inspirationState = { novelId: null, cards: []};
function resetInspiration() {
inspirationState.novelId = null; inspirationState.cards = [];
const box = $("#inspirationResults");
if (box) box.innerHTML = `<p class="hint">点「灵感抽卡」抽六张灵感卡。</p>`;
const btn = $("#btnInspirationDraw");
if (btn) btn.textContent = "🎴 灵感抽卡";
}
function inspirationSaved(novel, card) {
return (novel.notes || []).some(n => n.type === "灵感" && typeof n.content === "string" && n.content.includes(card.text));
}
function drawInspiration() {
const novel = activeNovel(); if (!novel) return;
if (!inspirationCards) return toast("灵感抽卡模块未加载，请刷新页面后重试");
inspirationState.novelId = novel.id;
inspirationState.cards = inspirationCards(Date.now()) || [];
renderInspiration();
const btn = $("#btnInspirationDraw");
if (btn) btn.textContent = "🎴 换一抽";
}
function renderInspiration() {
const box = $("#inspirationResults"); if (!box) return;
const novel = activeNovel(); if (!novel) return;
if (!inspirationState.cards.length) { box.innerHTML = `<p class="hint">点「灵感抽卡」抽六张灵感卡。</p>`; return;}
box.innerHTML = inspirationState.cards.map((card, i) => {
const saved = inspirationSaved(novel, card);
return `<div class="inspiration-card">
<span class="badge">${esc(card.category)}</span>
<p>${esc(card.text)}</p>
<button class="btn small ghost" data-inspiration-save="${i}" ${saved? "disabled": ""}>${saved? "已存灵感卡": "存为灵感卡"}</button>
</div>`;
}).join("");
$$("[data-inspiration-save]", box).forEach(b => b.onclick = () => saveInspirationCard(Number(b.dataset.inspirationSave)));
}
function saveInspirationCard(index) {
const novel = activeNovel(); if (!novel) return;
const card = inspirationState.cards[index]; if (!card) return;
if (!Array.isArray(novel.notes)) novel.notes = [];
if (inspirationSaved(novel, card)) { toast("这张灵感已经存过了，未重复添加"); renderInspiration(); return;}
const title = `${card.category}：${card.text.slice(0, 18)}${card.text.length > 18? "…": ""}`;
novel.notes.unshift({ id: uid(), type: "灵感", title, content: `${card.text}\n（灵感抽卡 · ${card.category}）`, updatedAt: Date.now()});
novel.updatedAt = Date.now(); saveState(true); renderNotes(); renderInspiration();
toast(`已存为灵感设定卡「${title}」`);
}

/* ---------- 世界观洞察（world-tools）：人物卡完整度 / 力量体系 / 地理图 ---------- */
function gotoTemplate(templateId) {
const tabBtn = $("#tabbtn-notes");
if (tabBtn) activateTab(tabBtn);
templateNoteForm(templateId);
}
function bindGotoTemplate(root) {
$$("[data-goto-template]", root).forEach(b => b.onclick = () => gotoTemplate(b.dataset.gotoTemplate));
}
function renderInsightCharacterSheets(novel) {
const box = $("#insightCharacterSheets"); if (!box) return;
if (!characterSheetCheck) { box.innerHTML = `<p class="hint">世界观模块未加载，请刷新页面后重试。</p>`; return;}
const cards = (novel.notes || []).filter(n => n.type === "人物");
if (!cards.length) {
box.innerHTML = `<p class="hint">还没有人物设定卡。用人物小传模板建一张，这里会按 12 项检查完整度。</p>
<button class="btn small ghost" data-goto-template="character-bio">按「人物小传」模板新建</button>`;
bindGotoTemplate(box); return;
}
const cap = 50;
box.innerHTML = cards.slice(0, cap).map(card => {
const r = characterSheetCheck(card);
return `<div class="insight-item outline-static sheet-item">
<div class="row between"><b>${esc(card.title || "未命名人物")}</b><span class="badge ${r.score >= 75? "done": r.score >= 40? "": "warn"}">${r.score} 分</span></div>
<div class="progress sheet-progress"><i style="width:${r.score}%"></i></div>
<span class="insight-meta">${r.missing.length? `还缺：${esc(r.missing.join("、"))}`: "12 项齐全"}（已填 ${r.present.length}/${r.total}）</span>
</div>`;
}).join("") + (cards.length > cap? `<p class="hint">共 ${cards.length} 张人物卡，只显示前 ${cap} 张。</p>`: "");
}
function parsePowerLadder(novel) {
// 自动从世界观卡解析阶梯：标题含力量/境界/等级/修炼/修为/体系，或正文有「等级划分」行
const cards = (novel.notes || []).filter(n => n.type === "世界观" &&
(/力量|境界|等级|修炼|修为|体系/.test(n.title || "") || /等级划分|境界划分/.test(n.content || "")));
for (const card of cards) {
const content = card.content || "";
const line = content.split(/\r\n|\r|\n/).filter(l => /等级|境界|划分/.test(l) && /[、，,→]/.test(l))[0];
let ladder = powerSystemLadder(line? line.replace(/^[^：:]*[：:]/, ""): content);
if (!ladder || ladder.length < 2) ladder = powerSystemLadder(content);
if (ladder && ladder.length >= 2) return { card, ladder};
}
return { card: cards[0] || null, ladder: []};
}
function renderInsightPower(novel) {
const box = $("#insightPower"); if (!box) return;
if (!powerSystemLadder ||!checkPowerConsistency) { box.innerHTML = `<p class="hint">世界观模块未加载，请刷新页面后重试。</p>`; return;}
const { card, ladder} = parsePowerLadder(novel);
if (!card) {
box.innerHTML = `<p class="hint">还没有力量体系卡。先按「力量体系」模板建一张世界观卡，在「等级划分」里由低到高列全等级（如：练气、筑基、金丹、元婴），这里就会自动解析阶梯并检查正文境界是否越级 / 倒退。</p>
<button class="btn small ghost" data-goto-template="power-system">按「力量体系」模板新建</button>`;
bindGotoTemplate(box); return;
}
if (ladder.length < 2) {
box.innerHTML = `<p class="hint">已找到力量卡「${esc(card.title || "未命名")}」，但没能从中解析出至少两级阶梯。请在卡里用一行列全等级，如「等级划分：练气、筑基、金丹、元婴」（顿号 / 逗号 / → 分隔均可），刷新洞察后重试。</p>`;
return;
}
const result = checkPowerConsistency(liveNovelView(novel), ladder); // 回收站章不扫
const kindLabels = { "level-skip": "疑似越级", "level-regression": "疑似倒退", "card-mismatch": "与人物卡不一致"};
let html = `<p class="hint">阶梯（自「${esc(card.title || "力量体系")}」卡解析，请确认顺序无误）：${ladder.map(l => esc(l.name)).join(" → ")}</p>
<p class="hint">正文共提及等级词 ${result.mentions.length} 次，提示 ${result.issues.length} 条。${esc(result.disclaimer || "启发式检查，结果需人工确认。")}</p>`;
(result.warnings || []).forEach(w => { html += `<p class="hint">⚠ ${esc(w)}</p>`;});
if (!result.issues.length) {
html += `<div class="proof-ok">未发现疑似越级 / 倒退 / 与人物卡不一致的境界提及（启发式检查，仍建议人工通读确认）。</div>`;
} else {
const cap = 50;
html += result.issues.slice(0, cap).map(issue => `
<button class="insight-item" data-insight-chapter="${issue.chapterIndex}">
<span class="badge warn">${esc(kindLabels[issue.kind] || issue.kind)}</span>
<span class="badge">${esc(issue.chapterTitle)}</span>
<span class="insight-context">${esc(issue.message)}</span>
${issue.evidence? `<span class="insight-meta">原文片段：${esc(issue.evidence)} · 需人工确认，点击跳章</span>`: `<span class="insight-meta">需人工确认，点击跳章</span>`}
</button>`).join("");
if (result.issues.length > cap) html += `<p class="hint">共 ${result.issues.length} 条提示，只显示前 ${cap} 条。</p>`;
}
box.innerHTML = html;
bindInsightJumps(box);
}
function renderInsightGeography(novel) {
const box = $("#insightGeography"); if (!box) return;
if (!geographyGraph) { box.innerHTML = `<p class="hint">世界观模块未加载，请刷新页面后重试。</p>`; return;}
const graph = geographyGraph(novel.notes || []);
if (!graph.nodes.length) {
box.innerHTML = `<p class="hint">还没有世界观卡。用「地理城池」模板建几张地点卡，并在内容里提及其他地点（如「北去三百里是临渊城」），这里就会画出地理关系图。</p>
<button class="btn small ghost" data-goto-template="geography">按「地理城池」模板新建</button>`;
bindGotoTemplate(box); return;
}
const nodes = [...graph.nodes].sort((a, b) => b.mentionCount - a.mentionCount).slice(0, 16);
const names = new Set(nodes.map(n => n.name));
const edges = graph.edges.filter(e => names.has(e.source) && names.has(e.target));
let html = "";
if (edges.length) {
const W = 320, H = 280, cx = W / 2, cy = H / 2, R = Math.min(W, H) / 2 - 46;
const maxMentions = Math.max(1,...nodes.map(n => n.mentionCount));
const maxWeight = Math.max(1,...edges.map(e => e.weight));
const pos = new Map(nodes.map((n, i) => {
const angle = nodes.length === 1? 0: (i / nodes.length) * Math.PI * 2 - Math.PI / 2;
return [n.name, {
x: nodes.length === 1? cx: cx + R * Math.cos(angle),
y: nodes.length === 1? cy: cy + R * Math.sin(angle),
r: 12 + 10 * Math.sqrt(n.mentionCount / maxMentions)
}];
}));
const edgeSvg = edges.map(e => {
const a = pos.get(e.source), b = pos.get(e.target);
const w = (1 + 4 * (e.weight / maxWeight)).toFixed(1);
// 线段两端各缩进节点半径，箭头不被圆盖住
const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
const x1 = a.x + dx / len * a.r, y1 = a.y + dy / len * a.r;
const x2 = b.x - dx / len * (b.r + 4), y2 = b.y - dy / len * (b.r + 4);
return `<line class="graph-edge" x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke-width="${w}" marker-end="url(#geoArrow)"><title>${esc(e.source)} 提及 ${esc(e.target)} ${e.count} 次</title></line>`;
}).join("");
const nodeSvg = nodes.map(n => {
const p = pos.get(n.name);
const label = n.name.length > 6? n.name.slice(0, 6) + "…": n.name;
return `<g><title>${esc(n.title || n.name)}：被其他卡提及 ${n.mentionCount} 次</title>
<circle class="graph-node" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${p.r.toFixed(1)}"></circle>
<text class="graph-label" x="${p.x.toFixed(1)}" y="${(p.y + p.r + 14).toFixed(1)}" text-anchor="middle">${esc(label)}</text></g>`;
}).join("");
html += `<svg class="relation-graph" viewBox="0 0 ${W} ${H}" role="img" aria-label="地理关系图">
<defs><marker id="geoArrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" class="graph-arrow"></path></marker></defs>
${edgeSvg}${nodeSvg}</svg>
<p class="hint">圆越大被提及越多，箭头指向被提及的地点。${graph.nodes.length > 16? `共 ${graph.nodes.length} 个地点，只画被提及最多的 16 个。`: ""}</p>`;
} else {
html += `<p class="hint">已有 ${graph.nodes.length} 个地点（${esc(nodes.map(n => n.name).join("、"))}），但卡片内容里还没互相提及，暂无连线。在地点卡里写清与周边地点的方位距离，这里就会连起来。</p>`;
}
if (graph.edges.length) {
const cap = 20;
html += graph.edges.slice(0, cap).map(e =>
`<div class="insight-item outline-static"><b>${esc(e.source)}</b> → <b>${esc(e.target)}</b><span class="insight-meta">在「${esc(e.source)}」卡中提及 ${e.count} 次</span></div>`).join("");
if (graph.edges.length > cap) html += `<p class="hint">共 ${graph.edges.length} 条地理关系，只列提及最多的 ${cap} 条。</p>`;
}
box.innerHTML = html;
}
function renderWorldInsight(novel) {
// 三个区块各自容错，任一失败不拖垮整个洞察页
[["#insightCharacterSheets", renderInsightCharacterSheets],
["#insightPower", renderInsightPower],
["#insightGeography", renderInsightGeography]].forEach(([sel, fn]) => {
try { fn(novel);} catch (err) {
const box = $(sel);
if (box) box.innerHTML = `<p class="hint">计算失败：${esc(err && err.message? err.message: err)}</p>`;
}
});
if (inspirationState.novelId && inspirationState.novelId!== novel.id) resetInspiration();
}

/* ---------- 洞察（人物 / 关系图 / 时间线 / 伏笔） ---------- */
// 大书性能上限：时间线最多取 200 条、伏笔候选最多 80 条参与回收匹配，
// 列表默认只渲染前 30 条，点「展开」再显示其余。
const insightExpanded = { timeline: false, foreshadow: false };
const INSIGHT_LIST_PAGE = 30;

function jumpToChapterIndex(index) {
  const novel = activeNovel(); if (!novel) return;
  const chapter = liveChapters(novel)[index]; if (!chapter) return;
  touchChapter();
  state.activeChapterId = chapter.id; saveState(true); render();
  document.body.classList.remove("show-tools", "show-chapters");
  $("#editor").focus();
}
function bindInsightJumps(root) {
  $$("[data-insight-chapter]", root).forEach(b => b.onclick = () => jumpToChapterIndex(Number(b.dataset.insightChapter)));
}

/* ---------- 全书健康检查 / 章节编号 / 待补清单 / 整书复制 / 截稿计划 / 本章人物 ----------
   health-tools 与 chapter-tools 均为纯函数：chapterIndex 是 novel.chapters 原始下标
   （回收站章在模块内部排除），所以一律传整本 novel，跳转时按原始下标取章并校验未删。 */
const HEALTH_SEVERITIES = [
  { key: "high", label: "高", desc: "建议优先处理（空章、近似重复等）" },
  { key: "medium", label: "中", desc: "多半是笔误或结构问题" },
  { key: "low", label: "低", desc: "风格提示，可按需忽略" }
];
const HEALTH_KIND_LABELS = {
  "near-duplicate": "近似重复", "name-typo": "疑似人名错字",
  "never-appeared": "人物未登场", "dormant-character": "人物久未出场",
  "empty-chapter": "空章", "too-long": "章节过长", "too-short": "章节过短",
  "pace-drop": "节奏变短", "pace-surge": "节奏变长", "flat-ending": "章末平淡"
};
const HEALTH_GROUP_CAP = 100; // 每组最多渲染条数，防大书问题过多卡顿
const healthState = { novelId: null, result: null };
function resetHealth() {
  healthState.novelId = null; healthState.result = null;
  const box = $("#healthResults");
  if (box) box.innerHTML = `<p class="hint">尚未扫描。点「扫描全书健康」检查全部未删章节。</p>`;
}
function runHealthCheck() {
  const novel = activeNovel(); if (!novel) return;
  if (!healthCheck) return toast("健康检查模块未加载，请刷新页面后重试");
  touchChapter(); // 以编辑器最新正文为准
  let result;
  try { result = healthCheck(novel); } // 整本传入：模块内部排除回收站，chapterIndex 为原始下标
  catch (err) { return toast("健康检查失败：" + (err && err.message ? err.message : err)); }
  healthState.novelId = novel.id;
  healthState.result = result;
  renderHealthResults();
  const n = result && result.summary ? result.summary.issueCount : 0;
  toast(n ? `健康检查完成：健康分 ${result.summary.score}，共 ${n} 处问题` : "健康检查完成：未发现问题");
}
function renderHealthResults() {
  const box = $("#healthResults"); if (!box) return;
  const result = healthState.result;
  if (!result) { resetHealth(); return; }
  const summary = result.summary || {};
  const issues = result.issues || [];
  const by = summary.bySeverity || { high: 0, medium: 0, low: 0 };
  const score = summary.score != null ? summary.score : 100;
  const scoreClass = score >= 85 ? "health-good" : score >= 60 ? "health-warn" : "health-bad";
  let html = `<div class="stats-grid health-summary">
      <div class="stat-chip health-score ${scoreClass}"><b>${score}</b><span>健康分（粗略参考）</span></div>
      <div class="stat-chip"><b>${summary.issueCount != null ? summary.issueCount : issues.length}</b><span>问题总数</span></div>
      <div class="stat-chip"><b>${by.high || 0} / ${by.medium || 0} / ${by.low || 0}</b><span>高 / 中 / 低</span></div>
      <div class="stat-chip"><b>${summary.chapterCount || 0}</b><span>扫描章节（不含回收站 ${summary.trashedCount || 0} 章）</span></div>
    </div>`;
  // 章末钩子统计占比
  const hook = summary.hookStats || { total: 0, counts: {}, ratios: {}, emptyChapters: 0 };
  const hookLabels = HOOK_LABELS || { question: "问句", dialogue: "对话", suspense: "悬念", flat: "平淡收束" };
  html += `<h4 class="proof-group-head">章末钩子（共 ${hook.total || 0} 章有正文${hook.emptyChapters ? `，空章 ${hook.emptyChapters} 章不计` : ""}）</h4>`;
  if (hook.total) {
    html += ["question", "dialogue", "suspense", "flat"].map(kind => {
      const count = (hook.counts && hook.counts[kind]) || 0;
      const pct = Math.round(((hook.ratios && hook.ratios[kind]) || 0) * 100);
      return `<div class="bar-row hook-row"><span>${esc(hookLabels[kind] || kind)}</span><span class="bar"><i style="width:${pct}%"></i></span><span>${count} 章 · ${pct}%</span></div>`;
    }).join("");
    html += `<p class="hint">问句/对话/悬念收束更容易留住读者；平淡收束占比过高时可考虑在章末留钩子。分类为启发式估计。</p>`;
  } else {
    html += `<p class="hint">还没有带正文的章节，写几章后再看章末钩子占比。</p>`;
  }
  if (!issues.length) {
    html += `<div class="proof-ok">🎉 全书未发现健康问题。继续保持，改稿后可再扫一遍。</div>`;
    box.innerHTML = html;
    return;
  }
  for (const sev of HEALTH_SEVERITIES) {
    const group = issues.map((issue, idx) => ({ issue, idx })).filter(x => x.issue.severity === sev.key);
    if (!group.length) continue;
    html += `<h4 class="proof-group-head">${sev.label}严重程度（${group.length}）<span class="hint"> · ${sev.desc}</span></h4>`;
    html += group.slice(0, HEALTH_GROUP_CAP).map(({ issue, idx }) => {
      const kindLabel = HEALTH_KIND_LABELS[issue.kind] || issue.kind || "问题";
      const inner = `<span class="badge sev-${sev.key}">${sev.label}</span>
        <span class="badge">${esc(kindLabel)}</span>
        <b>${esc(issue.message || "健康问题")}</b>
        ${issue.excerpt ? `<span class="insight-context">${esc(issue.excerpt)}</span>` : ""}`;
      // chapterIndex 为原始下标；null 表示全书级问题（如人物未登场），不可跳章
      return issue.chapterIndex != null
        ? `<button class="insight-item" data-health-issue="${idx}" aria-label="健康问题，${sev.label}严重程度，${esc(kindLabel)}，${esc(issue.message || "")}，点击跳到该章">${inner}</button>`
        : `<div class="insight-item outline-static">${inner}</div>`;
    }).join("");
    if (group.length > HEALTH_GROUP_CAP)
      html += `<p class="hint">本组仅显示前 ${HEALTH_GROUP_CAP} 条，共 ${group.length} 条；处理完一批后重新扫描即可看到其余。</p>`;
  }
  box.innerHTML = html;
  $$("[data-health-issue]", box).forEach(b => b.onclick = () => {
    const issue = healthState.result && healthState.result.issues[Number(b.dataset.healthIssue)];
    if (issue) jumpToOriginalChapterIndex(issue.chapterIndex);
  });
}
// 按 novel.chapters 原始下标跳章（健康/待补共用）：校验仍存在且未进回收站。
function jumpToOriginalChapterIndex(index) {
  const novel = activeNovel(); if (!novel) return null;
  const chapter = (novel.chapters || [])[index];
  if (!chapter || isTrashed(chapter)) { toast("该章节已不在书中（可能已移入回收站），请重新扫描"); return null; }
  touchChapter();
  state.activeChapterId = chapter.id; saveState(true); render();
  document.body.classList.remove("show-tools", "show-chapters");
  syncToggleExpanded();
  $("#editor").focus();
  return chapter;
}
function selectInEditor(start, end) {
  const editor = $("#editor"); if (!editor) return;
  editor.focus();
  const s = Math.max(0, Math.min(Number(start) || 0, editor.value.length));
  const e = Math.max(s, Math.min(Number(end) || s, editor.value.length));
  if (editor.setSelectionRange) editor.setSelectionRange(s, e);
  const scroll = () => {
    const totalLines = Math.max(1, editor.value.split("\n").length);
    const line = editor.value.slice(0, s).split("\n").length - 1;
    if (editor.scrollHeight) editor.scrollTop = Math.max(0, (line / totalLines) * editor.scrollHeight - (editor.clientHeight || 0) / 2);
  };
  scroll();
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(scroll);
}

/* ---------- 章节自动编号 ---------- */
function renumberModal() {
  const novel = activeNovel(); if (!novel) return;
  if (!renumberChapters || !applyRenumber) return toast("章节工具模块未加载，请刷新页面后重试");
  touchChapter(); // 先同步当前章标题，预览才准
  let preview = [];
  openModal("章节自动编号", `
    <p style="line-height:1.7">按目录顺序重排章号，副标题保留（如「第5章 开端」→「第一章 开端」）。回收站章节不参与编号、位置保持不变；预览确认后才应用。</p>
    <div class="row wrap">
      <label class="name-opt">编号风格
        <select id="renumberStyle" aria-label="编号风格">
          <option value="arabic">阿拉伯数字（第1章）</option>
          <option value="chinese">中文数字（第一章）</option>
        </select>
      </label>
      <label class="name-opt">起始章号
        <input id="renumberStart" type="number" min="1" step="1" value="1">
      </label>
      <label class="row" style="font-weight:400;margin:0"><input id="renumberSkipSpecial" type="checkbox" checked style="width:auto"> 跳过特殊章（序章/楔子/番外/后记等，不占号）</label>
    </div>
    <div id="renumberPreview" aria-live="polite"></div>`, [
    { label: "取消", onClick: closeModal },
    { label: "确认应用编号", primary: true, onClick: applyRenumberPreview }
  ]);
  function computePreview() {
    const style = $("#renumberStyle") ? $("#renumberStyle").value : "arabic";
    const start = Math.max(1, Math.floor(Number($("#renumberStart") && $("#renumberStart").value) || 1));
    const skipSpecial = !$("#renumberSkipSpecial") || $("#renumberSkipSpecial").checked;
    // 传完整章节数组：回收站章在预览中标记 skipped，applyRenumber 按位置写回、位置不变
    preview = renumberChapters(novel.chapters || [], { style, start, skipSpecial });
    const changed = preview.filter(x => x.changed).length;
    const skipped = preview.filter(x => x.skipped).length;
    const cap = 500;
    const rows = preview.slice(0, cap).map((entry, i) => {
      const chapter = (novel.chapters || [])[i];
      const trashed = isTrashed(chapter);
      const note = trashed ? `<span class="badge warn">回收站 · 不改</span>`
        : entry.skipped ? `<span class="badge">特殊章 · 跳过</span>`
        : entry.changed ? `<span class="badge done">将改名</span>` : `<span class="badge">不变</span>`;
      return `<div class="renumber-row${entry.changed ? " renumber-changed" : ""}">
        <span class="renumber-old">${esc(entry.oldTitle || "（无标题）")}</span>
        <span class="renumber-arrow" aria-hidden="true">→</span>
        <span class="renumber-new">${esc(entry.newTitle || "（无标题）")}</span>
        ${note}
      </div>`;
    }).join("");
    const box = $("#renumberPreview");
    if (box) box.innerHTML = `
      <p class="hint">共 ${preview.length} 章（含回收站）：将改名 ${changed} 章，跳过 ${skipped} 章，其余不变。</p>
      <div class="renumber-list">${rows || `<p class="hint">还没有章节。</p>`}</div>
      ${preview.length > cap ? `<p class="hint">章节较多，预览仅显示前 ${cap} 章；确认应用时按完整预览处理全部 ${preview.length} 章。</p>` : ""}`;
  }
  function applyRenumberPreview() {
    if (!preview.length) computePreview();
    const changed = preview.filter(x => x.changed).length;
    if (!changed) return toast("按当前设置没有需要改名的章节，未做修改");
    // applyRenumber 返回新数组（同序、回收站章原样），直接替换；当前章 id 不变
    novel.chapters = applyRenumber(novel.chapters || [], preview);
    novel.updatedAt = Date.now();
    saveState(true); closeModal(); render();
    toast(`章节编号已更新：改名 ${changed} 章（回收站章位置与标题未动）`);
  }
  ["#renumberStyle", "#renumberStart", "#renumberSkipSpecial"].forEach(sel => {
    const el = $(sel); if (el) { el.onchange = computePreview; el.oninput = computePreview; }
  });
  computePreview();
}

/* ---------- 待补清单 ---------- */
const MARKER_KIND_LABELS = {
  bracket: "括号标记", paren: "括号标记", todo: "TODO", "todo-word": "待补词",
  omit: "此处省略", question: "疑问", placeholder: "占位符"
};
const markerState = { novelId: null, items: [] };
function scanCurrentMarkers() {
  const novel = activeNovel();
  if (!novel || !scanMarkers) return [];
  try { return scanMarkers(novel) || []; } // 整本传入：内部排除回收站，chapterIndex 为原始下标
  catch { return []; }
}
function updateMarkerBadge() {
  const badge = $("#markerBadge"); if (!badge) return;
  const novel = activeNovel();
  if (!novel || !scanMarkers) { badge.hidden = true; return; }
  const items = scanCurrentMarkers();
  markerState.novelId = novel.id; markerState.items = items;
  badge.textContent = String(items.length);
  badge.hidden = items.length === 0;
  const btn = $("#btnMarkers");
  if (btn) btn.title = items.length
    ? `全书有 ${items.length} 处待补标记，点击查看清单并跳章定位（回收站章不扫）`
    : "扫描全书 TODO/待补/待定等标记，点击跳章定位（回收站章不扫）";
}
function markersModal() {
  const novel = activeNovel(); if (!novel) return;
  if (!scanMarkers) return toast("章节工具模块未加载，请刷新页面后重试");
  touchChapter(); // 以编辑器最新正文为准
  const items = scanCurrentMarkers();
  markerState.novelId = novel.id; markerState.items = items;
  updateMarkerBadge();
  const cap = 200;
  const body = items.length ? `
    <p class="hint">共 ${items.length} 处待补标记（TODO / 待补 / 待定 / XXX / ??? 等，回收站章不扫）。点击一条跳到对应章并选中标记处。</p>
    <div class="marker-list">${items.slice(0, cap).map((item, idx) => `
      <button class="insight-item" data-marker="${idx}" aria-label="待补标记 ${esc(item.marker)}，${esc(item.chapterTitle || "未命名章节")}，点击跳到该处">
        <span class="badge warn">${esc(item.marker)}</span>
        <span class="badge">${esc(MARKER_KIND_LABELS[item.kind] || item.kind || "标记")}</span>
        <b>${esc(item.chapterTitle || "未命名章节")}</b>
        <span class="insight-context">${esc(item.excerpt || "")}</span>
      </button>`).join("")}</div>
    ${items.length > cap ? `<p class="hint">仅显示前 ${cap} 条，共 ${items.length} 条；处理完一批后重新打开清单即可看到其余。</p>` : ""}`
    : `<p class="hint">🎉 全书没有待补标记。写作时写下 TODO、待补、待定、XXX、??? 等标记，这里会自动汇总。</p>`;
  openModal(`待补清单 (${items.length})`, body, [{ label: "关闭", primary: true, onClick: closeModal }]);
  $$("[data-marker]").forEach(b => b.onclick = () => {
    const item = markerState.items[Number(b.dataset.marker)];
    if (!item) return;
    closeModal();
    // chapterIndex 为原始下标；先按 id 复核，防止扫描后章节被删/改序导致错位
    const chapter = (novel.chapters || [])[item.chapterIndex];
    if (!chapter || isTrashed(chapter) || (item.chapterId != null && chapter.id !== item.chapterId))
      return toast("该章节已变化，请重新打开待补清单扫描");
    if (jumpToOriginalChapterIndex(item.chapterIndex))
      selectInEditor(item.index, item.index + String(item.marker || "").length);
  });
}

/* ---------- 修订工作台 / 本章字数目标（workbench-tools） ----------
   工作台聚合九类遗留事项（待办/批注/正文标记/空章/过短章/目标未达/伏笔久未
   回收/缺章纲/缺摘要），模块内部排除回收站章、chapterIndex 为原始下标，传整本
   novel；目标未达口径与状态栏一致（本章 targetWords 优先、全书统一目标兜底）。
   只读扫描不改稿；点击有章节的事项按原始下标 + 章节 id 复核后跳章处理，
   待办/批注跳其关联章，孤儿关联与伏笔（无关联章）只列出不跳。状态只存内存、
   按书隔离，切书自动重置。 */
const workbenchState = { novelId: null, result: null, filter: "all", visibleItems: [] };
const WORKBENCH_SEVERITIES = [
  { key: "high", label: "高", desc: "建议先处理" },
  { key: "medium", label: "中", desc: "多半影响成稿质量" },
  { key: "low", label: "低", desc: "收尾时补齐即可" }
];
const WORKBENCH_GROUP_CAP = 100; // 每组最多渲染条数，防大书遗留过多卡顿（复制清单为全量）
function computeWorkbench(novel) {
  if (!novel || !revisionWorkbench) return null;
  try {
    return revisionWorkbench(novel, {
      defaultTargetWords: defaultChapterTargetOf(novel), maxItems: 2000
    });
  } catch { return null; }
}
function updateWorkbenchBadge() {
  const badge = $("#workbenchBadge"); if (!badge) return;
  const novel = activeNovel();
  if (!novel || !revisionWorkbench) { badge.hidden = true; return; }
  if (workbenchState.novelId && workbenchState.novelId !== novel.id) {
    workbenchState.novelId = null; workbenchState.result = null;
    workbenchState.filter = "all"; workbenchState.visibleItems = [];
  }
  const result = computeWorkbench(novel);
  const total = result && result.summary ? result.summary.total : 0;
  workbenchState.novelId = novel.id; workbenchState.result = result;
  badge.textContent = String(total);
  badge.hidden = total === 0;
  const btn = $("#btnWorkbench");
  if (btn) btn.title = total
    ? `修订工作台：共 ${total} 项遗留事项（高 ${result.summary.bySeverity.high} · 中 ${result.summary.bySeverity.medium} · 低 ${result.summary.bySeverity.low}），点击按严重度查看并跳章处理`
    : "修订工作台：聚合待办、批注、正文标记、空章、过短章、目标未达、伏笔、缺章纲与缺摘要，当前无遗留事项";
}
function workbenchModal() {
  const novel = activeNovel(); if (!novel) return;
  if (!revisionWorkbench || !workbenchText) return toast("工作台模块未加载，请刷新页面后重试");
  touchChapter(); // 以编辑器最新正文/章纲/摘要为准
  workbenchState.novelId = novel.id;
  workbenchState.filter = "all";
  workbenchState.result = computeWorkbench(novel);
  updateWorkbenchBadge();
  const total = workbenchState.result ? workbenchState.result.summary.total : 0;
  openModal(`修订工作台 (${total})`, `<div id="workbenchPanel"></div>`,
    [{ label: "关闭", primary: true, onClick: closeModal }]);
  renderWorkbenchPanel();
}
function renderWorkbenchPanel() {
  const box = $("#workbenchPanel"); if (!box) return;
  const novel = state.novels.find(n => n.id === workbenchState.novelId) || null;
  if (!novel) { box.innerHTML = `<p class="hint">作品已切换，请关闭后重新打开修订工作台。</p>`; return; }
  const result = workbenchState.result;
  if (!result) { box.innerHTML = `<p class="hint">扫描失败，请关闭后重试。</p>`; return; }
  const summary = result.summary || { total: 0, byKind: {}, bySeverity: { high: 0, medium: 0, low: 0 }, chapterCount: 0 };
  const kindLabels = WORKBENCH_KIND_LABELS || {};
  const kinds = WORKBENCH_KINDS || Object.keys(summary.byKind || {});
  const filter = workbenchState.filter || "all";
  const visible = (result.items || []).filter(it => filter === "all" || it.kind === filter);
  workbenchState.visibleItems = visible;
  const filterOptions = [`<option value="all" ${filter === "all" ? "selected" : ""}>全部类别（${summary.total}）</option>`]
    .concat(kinds.map(k => `<option value="${esc(k)}" ${filter === k ? "selected" : ""}>${esc(kindLabels[k] || k)}（${(summary.byKind || {})[k] || 0}）</option>`))
    .join("");
  let html = `<div class="stats-grid workbench-summary">
      <div class="stat-chip"><b>${summary.total}</b><span>遗留总数</span></div>
      <div class="stat-chip"><b>${summary.bySeverity.high || 0} / ${summary.bySeverity.medium || 0} / ${summary.bySeverity.low || 0}</b><span>高 / 中 / 低</span></div>
      <div class="stat-chip"><b>${summary.chapterCount || 0}</b><span>扫描章节（不含回收站）</span></div>
    </div>
    <p class="hint">纯本地扫描，只报告不改稿：过短章按少于 500 字计，目标未达按本章目标（无则全书统一目标）计，伏笔按标题关键词在最近 20 章正文是否出现启发式判断、需人工确认。点击带章节的事项跳到该章处理（待办/批注跳其关联章）。</p>
    ${(result.hints || []).map(h => `<p class="hint">${esc(h)}</p>`).join("")}
    <div class="row wrap workbench-tools-row">
      <label class="workbench-filter">类别筛选
        <select id="workbenchFilter" aria-label="按类别筛选遗留事项">${filterOptions}</select>
      </label>
      <button type="button" class="btn small ghost" id="btnWorkbenchCopy">${filter === "all" ? "复制清单" : "复制清单（当前筛选）"}</button>
      <button type="button" class="btn small ghost" id="btnWorkbenchRefresh">重新扫描</button>
    </div>`;
  if (!summary.total) {
    html += `<div class="proof-ok">🎉 太好了，暂无遗留事项：没有未完成待办、未解决批注与正文标记，也没有空章、过短章、目标未达、久未回收伏笔或缺章纲/摘要。继续安心往下写，改稿后再打开这里复查。</div>`;
  } else if (!visible.length) {
    html += `<p class="hint">该类别当前没有遗留事项，换个类别或选「全部类别」看看其余 ${summary.total} 项。</p>`;
  } else {
    for (const sev of WORKBENCH_SEVERITIES) {
      const group = visible.map((item, idx) => ({ item, idx })).filter(x => x.item.severity === sev.key);
      if (!group.length) continue;
      html += `<h4 class="proof-group-head">${sev.label}优先级（${group.length}）<span class="hint"> · ${sev.desc}</span></h4>`;
      html += group.slice(0, WORKBENCH_GROUP_CAP).map(({ item, idx }) => {
        const kindLabel = item.kindLabel || kindLabels[item.kind] || item.kind || "事项";
        const showChapter = item.chapterTitle && !String(item.title || "").endsWith("：" + item.chapterTitle);
        const inner = `<span class="badge sev-${sev.key}">${sev.label}</span>
          <span class="badge">${esc(kindLabel)}</span>
          <b>${esc(item.title || kindLabel)}</b>
          ${showChapter ? `<span class="badge">${esc(item.chapterTitle)}</span>` : ""}
          ${item.detail ? `<span class="insight-context">${esc(item.detail)}</span>` : ""}`;
        return item.chapterIndex != null
          ? `<button class="insight-item workbench-item" data-workbench-item="${idx}" aria-label="${esc(kindLabel)}，${sev.label}优先级，${esc(item.title || "")}，点击跳到该章处理">${inner}</button>`
          : `<div class="insight-item outline-static workbench-item">${inner}</div>`;
      }).join("");
      if (group.length > WORKBENCH_GROUP_CAP)
        html += `<p class="hint">本组仅显示前 ${WORKBENCH_GROUP_CAP} 条，共 ${group.length} 条；「复制清单」为全量，处理完一批后重新扫描即可看到其余。</p>`;
    }
    if (result.truncated)
      html += `<p class="hint">遗留事项共 ${result.totalItems} 项，清单最多列前 ${(result.items || []).length} 项；处理一批后重新扫描可看其余。</p>`;
  }
  box.innerHTML = html;
  const filterEl = $("#workbenchFilter");
  if (filterEl) filterEl.onchange = () => { workbenchState.filter = filterEl.value; renderWorkbenchPanel(); };
  const copyBtn = $("#btnWorkbenchCopy");
  if (copyBtn) copyBtn.onclick = () => {
    const payload = filter === "all" ? result
      : { items: visible, totalItems: visible.length, truncated: false };
    copyText(workbenchText(payload, novel.title),
      filter === "all" ? "修订工作台清单已复制" : "当前筛选的修订清单已复制");
  };
  const refreshBtn = $("#btnWorkbenchRefresh");
  if (refreshBtn) refreshBtn.onclick = () => {
    touchChapter();
    workbenchState.result = computeWorkbench(novel);
    updateWorkbenchBadge();
    renderWorkbenchPanel();
    toast("已重新扫描遗留事项");
  };
  $$("[data-workbench-item]", box).forEach(b => b.onclick = () => {
    const item = workbenchState.visibleItems[Number(b.dataset.workbenchItem)];
    if (!item || item.chapterIndex == null) return;
    const chapter = (novel.chapters || [])[item.chapterIndex];
    if (!chapter || isTrashed(chapter)
      || (item.chapterId != null && String(chapter.id) !== String(item.chapterId)))
      return toast("该章节已变化，请重新打开修订工作台扫描");
    closeModal();
    jumpToOriginalChapterIndex(item.chapterIndex);
  });
}
/* 本章字数目标设置：本章目标存 chapter.targetWords、全书统一目标存
   novel.defaultChapterTarget，均为兼容字段（旧数据缺失按未设）；留空清除。
   状态栏差额/进度条与修订工作台「目标未达」共用同一口径（本章优先）。 */
function chapterGoalModal() {
  const novel = activeNovel(), chapter = activeChapter();
  if (!novel || !chapter) return;
  touchChapter(); // 先同步正文，当前进度才准
  const goal = chapterGoalOf(novel, chapter);
  const novelId = novel.id, chapterId = chapter.id;
  const ownTarget = Math.floor(Number(chapter.targetWords)) > 0 ? Math.floor(Number(chapter.targetWords)) : "";
  const defaultTarget = defaultChapterTargetOf(novel) || "";
  const progressLine = goal.target
    ? `本章已写 ${goal.words.toLocaleString()} / 目标 ${goal.target.toLocaleString()} 字（${goal.percent}%）${goal.reached ? "，已达标 🎉" : `，还差 ${goal.remaining.toLocaleString()} 字`}。`
    : `本章已写 ${goal.words.toLocaleString()} 字，尚未设置字数目标。`;
  openModal("本章字数目标", `
    <p style="line-height:1.7">${esc(progressLine)}</p>
    <label>本章目标字数（可选）<input id="goalChapterTarget" type="number" min="0" step="100" value="${esc(ownTarget)}" placeholder="例如 3000；留空则用全书统一目标"></label>
    <label>全书统一每章目标（可选）<input id="goalDefaultTarget" type="number" min="0" step="100" value="${esc(defaultTarget)}" placeholder="例如 2500；没有单独目标的章节都按这个算"></label>
    <p class="hint">本章目标优先于全书统一目标；两者都留空即不做目标提醒。设置后写作台状态栏显示差额与进度条，修订工作台会把未达标章节列入遗留事项。目标随 JSON 备份、复制整书与同步包一起走；全书统一目标也可在「作品设置」里改。</p>`, [
    { label: "取消", onClick: closeModal },
    { label: "保存目标", primary: true, onClick: () => {
      const parseTarget = (sel, label) => {
        const raw = ($(sel) ? $(sel).value : "").trim();
        if (!raw) return 0;
        const n = Number(raw);
        if (!Number.isFinite(n) || n < 0 || n > 10000000 || Math.floor(n) !== n) {
          toast(`${label}请填 0–10000000 的整数（留空清除）`);
          return null;
        }
        return n;
      };
      const chapterTarget = parseTarget("#goalChapterTarget", "本章目标");
      if (chapterTarget === null) return;
      const bookTarget = parseTarget("#goalDefaultTarget", "全书统一目标");
      if (bookTarget === null) return;
      const targetNovel = state.novels.find(n => n.id === novelId);
      const targetChapter = targetNovel && (targetNovel.chapters || []).find(c => c.id === chapterId);
      if (!targetNovel || !targetChapter) return toast("作品或章节已切换，未保存目标");
      if (chapterTarget > 0) targetChapter.targetWords = chapterTarget;
      else delete targetChapter.targetWords;
      if (bookTarget > 0) targetNovel.defaultChapterTarget = bookTarget;
      else delete targetNovel.defaultChapterTarget;
      targetNovel.updatedAt = Date.now();
      saveState(true); closeModal();
      updateWordCount(); updateWorkbenchBadge();
      toast(chapterTarget || bookTarget ? "字数目标已保存，状态栏差额与工作台已同步" : "字数目标已清除");
    } }
  ]);
}

/* ---------- 修订待办与金句卡片（todo-tools） ----------
待办存兼容字段 novel.todos（旧数据缺失按 []，只在用户增删改时把清洗结果写回）；
展示排序走 sortTodos、筛选走 filterTodos、进度走 todoStats（传完整章节数组判孤儿）。
金句卡走 buildQuoteCardSvg（1080x1350），预览直接渲染 SVG，PNG 用 canvas 转换。 */
const todoUiState = { novelId: null, filter: "all", editingId: null, importDrafts: null,
form: { text: "", priority: "normal", chapterId: null, tag: ""}};
function todoToolsReady() {
return!!(normalizeTodos && addTodo && toggleTodo && updateTodo && removeTodo &&
clearDoneTodos && sortTodos && filterTodos && todoStats && extractTodosFromMarkers);
}
function todosOf(novel) {
if (!novel) return [];
if (normalizeTodos) { try { return normalizeTodos(novel.todos);} catch { return [];}}
return Array.isArray(novel.todos)? novel.todos: [];
}
function updateTodoBadge() {
const badge = $("#todoBadge"); if (!badge) return;
const novel = activeNovel();
const open = novel? todosOf(novel).filter(t =>!t.done).length: 0;
badge.textContent = String(open);
badge.hidden = open === 0;
const btn = $("#btnTodos");
if (btn) btn.title = open
? `有 ${open} 条未完成修订待办，点击查看 / 新增 / 从正文标记导入`
: "修订待办：记录不写进正文的修订任务，可关联章节、设优先级，也可从正文标记导入";
}
// AI 上下文：附高优先级未完成待办（最多 5 条，sortTodos 顺序）；无则返回空串不占提示词。
function aiTodoContext(novel) {
if (!novel ||!sortTodos) return "";
let list = [];
try { list = sortTodos(todosOf(novel)).filter(t =>!t.done && t.priority === "high").slice(0, 5);}
catch { return "";}
if (!list.length) return "";
const chapterTitle = id => {
const c = (novel.chapters || []).find(x => x && x.id === id &&!isTrashed(x));
return c? `（关联章节：${c.title || "未命名章节"}）`: "";
};
return "作者的修订待办（高优先级未完成，仅供参考，不要在正文中提及）：\n" +
list.map(t => `- ${t.text}${t.chapterId? chapterTitle(t.chapterId): ""}`).join("\n");
}
function todoChapterOptionsHtml(novel, selectedId) {
const live = liveChapters(novel);
let html = `<option value="" ${!selectedId? "selected": ""}>不关联章节</option>`;
// 关联的章已删/进回收站时保留一个占位选项，编辑保存不会悄悄丢关联
if (selectedId &&!live.some(c => c.id === selectedId)) {
const gone = (novel.chapters || []).find(c => c && c.id === selectedId);
html += `<option value="${esc(selectedId)}" selected>${gone? "（关联章节在回收站，保留关联）": "（关联章节已删除，保留关联）"}</option>`;
}
html += live.map(c => `<option value="${esc(c.id)}" ${c.id === selectedId? "selected": ""}>${esc(c.title || "未命名章节")}</option>`).join("");
return html;
}
function todoPriorityOptionsHtml(selected) {
const labels = TODO_PRIORITY_LABELS || { high: "高", normal: "普通", low: "低"};
return ["high", "normal", "low"].map(p =>
`<option value="${p}" ${p === selected? "selected": ""}>${esc(labels[p] || p)}优先级</option>`).join("");
}
function captureTodoForm() {
const text = $("#todoNewText"); if (!text) return;
todoUiState.form = {
text: text.value,
priority: $("#todoNewPriority")? $("#todoNewPriority").value: "normal",
chapterId: $("#todoNewChapter") && $("#todoNewChapter").value? $("#todoNewChapter").value: null,
tag: $("#todoNewTag")? $("#todoNewTag").value: ""
};
}
function todoModal() {
const novel = activeNovel(); if (!novel) return;
if (!todoToolsReady()) return toast("待办模块未加载，请刷新页面后重试");
touchChapter(); // 标记导入与关联当前章都以编辑器最新内容为准
todoUiState.novelId = novel.id;
todoUiState.editingId = null;
todoUiState.importDrafts = null;
const chapter = activeChapter();
todoUiState.form = { text: "", priority: "normal", chapterId: chapter? chapter.id: null, tag: ""};
openModal("修订待办", `<div id="todoPanel"></div>`, [{ label: "关闭", primary: true, onClick: closeModal}]);
renderTodoPanel();
const input = $("#todoNewText"); if (input && input.focus) input.focus();
}
function todoPanelNovel() {
return state.novels.find(n => n.id === todoUiState.novelId) || null;
}
function applyTodoResult(novel, result, message) {
if (!result ||!result.report ||!result.report.ok) {
toast((result && result.report && result.report.message) || "待办操作失败，未做修改");
return false;
}
novel.todos = result.todos;
novel.updatedAt = Date.now();
saveState(true);
updateTodoBadge();
renderTodoPanel();
if (message) toast(message);
return true;
}
function renderTodoPanel() {
const box = $("#todoPanel"); if (!box) return;
const novel = todoPanelNovel();
if (!novel) { box.innerHTML = `<p class="hint">作品已切换，请关闭后重新打开修订待办。</p>`; return;}
const todos = todosOf(novel);
const stats = todoStats(todos, novel.chapters || []);
const labels = TODO_PRIORITY_LABELS || { high: "高", normal: "普通", low: "低"};
const form = todoUiState.form;
const visible = sortTodos(filterTodos(todos, { status: todoUiState.filter}));
const cap = 500;
const chapterOf = id => (novel.chapters || []).find(c => c && c.id === id) || null;

const itemHtml = t => {
if (todoUiState.editingId === t.id) {
return `<div class="todo-item todo-editing" data-todo-row="${esc(t.id)}">
<label>待办内容<input id="todoEditText" value="${esc(t.text)}"></label>
<div class="todo-form-grid">
<label>优先级<select id="todoEditPriority">${todoPriorityOptionsHtml(t.priority)}</select></label>
<label>关联章节<select id="todoEditChapter">${todoChapterOptionsHtml(novel, t.chapterId)}</select></label>
<label>标签（可选）<input id="todoEditTag" value="${esc(t.tag || "")}" placeholder="如：伏笔 / 人设"></label>
</div>
<div class="row wrap">
<button class="btn small primary" data-todo-save="${esc(t.id)}">保存</button>
<button class="btn small ghost" data-todo-cancel-edit>取消</button>
</div>
</div>`;
}
const linked = t.chapterId? chapterOf(t.chapterId): null;
const chapterLine =!t.chapterId? `<span class="todo-chapter-none">未关联章节</span>`
: linked &&!isTrashed(linked)
? `<button class="link-btn todo-jump" data-todo-jump="${esc(linked.id)}" title="跳到关联章节">📖 ${esc(linked.title || "未命名章节")}</button>`
: `<span class="badge warn">${linked? "关联章节在回收站": "关联章节已删除"}（孤儿待办）</span>`;
return `<div class="todo-item ${t.done? "todo-done": ""}" data-todo-row="${esc(t.id)}">
<label class="todo-check"><input type="checkbox" data-todo-toggle="${esc(t.id)}" ${t.done? "checked": ""}
aria-label="${t.done? "取消完成": "标记完成"}：${esc(t.text)}"></label>
<div class="todo-main">
<div class="todo-text">${esc(t.text)}</div>
<div class="todo-meta">
<span class="badge todo-pri-${esc(t.priority)}">${esc(labels[t.priority] || t.priority)}优先级</span>
${t.tag? `<span class="badge">#${esc(t.tag)}</span>`: ""}
${chapterLine}
<span class="todo-date">${t.done && t.doneAt? "完成于 " + esc(fmtDate(t.doneAt)): "创建于 " + esc(fmtDate(t.createdAt))}</span>
</div>
</div>
<div class="todo-actions">
<button class="btn small ghost" data-todo-edit="${esc(t.id)}">编辑</button>
<button class="btn small ghost danger" data-todo-remove="${esc(t.id)}">删除</button>
</div>
</div>`;
};

let importHtml = "";
if (todoUiState.importDrafts) {
const drafts = todoUiState.importDrafts;
importHtml = `<div class="todo-import">
<h3 class="todo-subhead">从正文标记导入（预览）</h3>
${drafts.length? `
<p class="hint">扫描到 ${drafts.length} 条新标记草案（TODO / 待补 / 待定等，回收站章不扫；与现有待办同章同文的已自动排除）。勾选后加入，标记原文不会被修改。</p>
<div class="todo-draft-list">${drafts.map((d, i) => `
<label class="todo-draft"><input type="checkbox" data-todo-draft="${i}" checked>
<span class="todo-draft-main"><span class="todo-text">${esc(d.text)}</span>
<span class="todo-meta"><span class="badge todo-pri-${esc(d.priority)}">${esc(labels[d.priority] || d.priority)}优先级</span>
<span class="badge">${esc(d.marker || "标记")}</span>
<span>${esc(d.chapterTitle || "未命名章节")}</span></span></span></label>`).join("")}
</div>
<div class="row wrap">
<button class="btn small ghost" id="btnTodoDraftAll">全选</button>
<button class="btn small ghost" id="btnTodoDraftNone">全不选</button>
<button class="btn small primary" id="btnTodoDraftAdd">加入所选待办</button>
<button class="btn small ghost" id="btnTodoDraftCancel">取消导入</button>
</div>`
: `<p class="hint">没有发现新的标记草案：正文里没有 TODO / 待补等标记，或都已在待办列表里（同章同文去重）。</p>
<div class="row wrap"><button class="btn small ghost" id="btnTodoDraftCancel">收起</button></div>`}
</div>`;
}

box.innerHTML = `
<p class="hint">修订待办是不写进正文的修订任务，按本书保存（随 JSON 备份、同步包与复制整书一起走）。未完成在前、高优先级优先。</p>
<div class="todo-progress">
<div class="row between"><span>完成进度</span><span id="todoProgressText">已完成 ${stats.done} / ${stats.total} · ${stats.completionPercent}%${stats.open? `（未完成 ${stats.open}，其中高优先级 ${stats.openByPriority.high}）`: ""}</span></div>
<div class="progress"><i id="todoProgressBar" style="width:${stats.completionPercent}%"></i></div>
${stats.orphanCount? `<p class="hint">有 ${stats.orphanCount} 条孤儿待办（关联章节已删除或在回收站），可在编辑里改关联或取消关联。</p>`: ""}
${stats.oldestOpen && stats.oldestOpen.days > 0? `<p class="hint">最久未完成：「${esc(stats.oldestOpen.todo.text)}」，已欠 ${stats.oldestOpen.days} 天。</p>`: ""}
</div>
<div class="todo-add">
<label>新增待办<input id="todoNewText" value="${esc(form.text)}" placeholder="如：第三章结尾补一个钩子（回车添加）"></label>
<div class="todo-form-grid">
<label>优先级<select id="todoNewPriority">${todoPriorityOptionsHtml(form.priority)}</select></label>
<label>关联章节<select id="todoNewChapter">${todoChapterOptionsHtml(novel, form.chapterId)}</select></label>
<label>标签（可选）<input id="todoNewTag" value="${esc(form.tag)}" placeholder="如：伏笔 / 人设"></label>
</div>
<div class="row wrap">
<button class="btn small primary" id="btnTodoAdd">添加待办</button>
<button class="btn small ghost" id="btnTodoImport">从正文标记导入</button>
</div>
</div>
${importHtml}
<div class="row wrap todo-filter" role="group" aria-label="按状态筛选待办">
${[["all", `全部 ${stats.total}`], ["open", `未完成 ${stats.open}`], ["done", `已完成 ${stats.done}`]].map(([v, label]) =>
`<button class="btn small ${todoUiState.filter === v? "primary": "ghost"}" data-todo-filter="${v}" aria-pressed="${todoUiState.filter === v}">${label}</button>`).join("")}
<span class="spacer"></span>
<button class="btn small ghost danger" id="btnTodoClearDone" ${stats.done? "": "disabled"}>清除已完成（${stats.done}）</button>
</div>
<div class="todo-list" id="todoList">
${visible.length? visible.slice(0, cap).map(itemHtml).join("")
: `<p class="hint">${stats.total? "当前筛选下没有待办，换个状态看看。": "还没有待办。在上方添加一条，或点「从正文标记导入」把正文里的 TODO / 待补汇总进来。"}</p>`}
${visible.length > cap? `<p class="hint">仅显示前 ${cap} 条，共 ${visible.length} 条；完成或清除一批后其余会自动出现。</p>`: ""}
</div>`;
bindTodoPanel(novel);
}
function bindTodoPanel(novel) {
const box = $("#todoPanel"); if (!box) return;
const addBtn = $("#btnTodoAdd");
if (addBtn) addBtn.onclick = () => {
captureTodoForm();
const f = todoUiState.form;
if (!f.text.trim()) return toast("请先填写待办内容");
const result = addTodo(todosOf(novel), { text: f.text, priority: f.priority, chapterId: f.chapterId, tag: f.tag});
if (applyTodoResult(novel, result, result.report && result.report.message)) {
todoUiState.form = { text: "", priority: f.priority, chapterId: f.chapterId, tag: ""};
renderTodoPanel();
const input = $("#todoNewText"); if (input && input.focus) input.focus();
}
};
const textInput = $("#todoNewText");
if (textInput) textInput.onkeydown = e => {
if (e.key === "Enter" &&!e.isComposing) { e.preventDefault(); if (addBtn) addBtn.onclick();}
};
const importBtn = $("#btnTodoImport");
if (importBtn) importBtn.onclick = () => {
captureTodoForm();
touchChapter(); // 以编辑器最新正文为准扫描
try {
todoUiState.importDrafts = extractTodosFromMarkers(novel.chapters || [],
{ existingTodos: todosOf(novel), limit: 500}) || [];
} catch (err) {
return toast("标记扫描失败：" + (err && err.message? err.message: err));
}
renderTodoPanel();
};
const draftCancel = $("#btnTodoDraftCancel");
if (draftCancel) draftCancel.onclick = () => { captureTodoForm(); todoUiState.importDrafts = null; renderTodoPanel();};
const draftAll = $("#btnTodoDraftAll"), draftNone = $("#btnTodoDraftNone");
if (draftAll) draftAll.onclick = () => $$("[data-todo-draft]", box).forEach(c => { c.checked = true;});
if (draftNone) draftNone.onclick = () => $$("[data-todo-draft]", box).forEach(c => { c.checked = false;});
const draftAdd = $("#btnTodoDraftAdd");
if (draftAdd) draftAdd.onclick = () => {
captureTodoForm();
const drafts = todoUiState.importDrafts || [];
const picked = $$("[data-todo-draft]", box).filter(c => c.checked)
.map(c => drafts[Number(c.dataset.todoDraft)]).filter(Boolean);
if (!picked.length) return toast("请先勾选要加入的草案");
let list = todosOf(novel), added = 0;
picked.forEach(d => {
const r = addTodo(list, { text: d.text, priority: d.priority, chapterId: d.chapterId});
if (r.report && r.report.ok) { list = r.todos; added++;}
});
todoUiState.importDrafts = null;
applyTodoResult(novel, { todos: list, report: { ok: true}},
added? `已从正文标记加入 ${added} 条待办`: "没有可加入的草案");
};
$$("[data-todo-filter]", box).forEach(b => b.onclick = () => {
captureTodoForm();
todoUiState.filter = b.dataset.todoFilter;
todoUiState.editingId = null;
renderTodoPanel();
});
const clearBtn = $("#btnTodoClearDone");
if (clearBtn) clearBtn.onclick = () => {
captureTodoForm();
const doneCount = todosOf(novel).filter(t => t.done).length;
if (!doneCount) return;
confirmModal("清除已完成待办", `将删除 ${doneCount} 条已完成的修订待办，无法恢复（未完成的不受影响）。`, () => {
const fresh = todoPanelNovel(); if (!fresh) return;
const result = clearDoneTodos(todosOf(fresh));
if (result.report && result.report.ok) {
fresh.todos = result.todos; fresh.updatedAt = Date.now();
saveState(true); updateTodoBadge();
}
todoModal(); // 回到待办弹窗（保留当前筛选）
toast(result.report? result.report.message: "已清除");
});
};
$$("[data-todo-toggle]", box).forEach(c => c.onchange = () => {
captureTodoForm();
applyTodoResult(novel, toggleTodo(todosOf(novel), c.dataset.todoToggle));
});
$$("[data-todo-edit]", box).forEach(b => b.onclick = () => {
captureTodoForm();
todoUiState.editingId = b.dataset.todoEdit;
renderTodoPanel();
const input = $("#todoEditText"); if (input && input.focus) input.focus();
});
$$("[data-todo-cancel-edit]", box).forEach(b => b.onclick = () => {
captureTodoForm();
todoUiState.editingId = null;
renderTodoPanel();
});
$$("[data-todo-save]", box).forEach(b => b.onclick = () => {
captureTodoForm();
const patch = {
text: $("#todoEditText")? $("#todoEditText").value: "",
priority: $("#todoEditPriority")? $("#todoEditPriority").value: "normal",
chapterId: $("#todoEditChapter") && $("#todoEditChapter").value? $("#todoEditChapter").value: null,
tag: $("#todoEditTag")? $("#todoEditTag").value: ""
};
if (!patch.text.trim()) return toast("待办内容不能为空");
const result = updateTodo(todosOf(novel), b.dataset.todoSave, patch);
if (result.report && result.report.ok) todoUiState.editingId = null;
applyTodoResult(novel, result, result.report && result.report.message);
});
$$("[data-todo-remove]", box).forEach(b => b.onclick = () => {
captureTodoForm();
if (todoUiState.editingId === b.dataset.todoRemove) todoUiState.editingId = null;
applyTodoResult(novel, removeTodo(todosOf(novel), b.dataset.todoRemove),
"待办已删除");
});
$$("[data-todo-jump]", box).forEach(b => b.onclick = () => {
const index = (novel.chapters || []).findIndex(c => c && c.id === b.dataset.todoJump);
if (index < 0 || isTrashed(novel.chapters[index]))
return toast("关联章节已不在书中（可能已移入回收站），请编辑该待办改关联");
closeModal();
jumpToOriginalChapterIndex(index);
});
}

/* ---------- 金句卡片 ---------- */
function quoteCardModal() {
const novel = activeNovel(); if (!novel) return;
if (!buildQuoteCardSvg) return toast("金句卡模块未加载，请刷新页面后重试");
const editor = $("#editor");
const selected = editor? editor.value.slice(editor.selectionStart, editor.selectionEnd).trim(): "";
const themes = QUOTE_CARD_THEMES || { paper: { label: "宣纸"}, night: { label: "夜幕"}, sakura: { label: "樱粉"}, ink: { label: "水墨"}};
openModal("金句卡片", `
<p class="hint">把一句台词或描写做成 1080×1350 竖版卡片（适合社交分享）。默认填入编辑器选中文字，可改文案、书名、作者与主题，预览实时更新。</p>
<label>金句文本<textarea id="quoteText" rows="4" placeholder="输入或粘贴一句想分享的话…">${esc(selected)}</textarea></label>
<div class="todo-form-grid">
<label>书名<input id="quoteBook" value="${esc(novel.title || "")}"></label>
<label>作者<input id="quoteAuthor" value="${esc(novel.author || "")}" placeholder="可选"></label>
</div>
<div class="quote-themes" role="radiogroup" aria-label="金句卡主题">
${Object.keys(themes).map((key, i) => `<label class="quote-theme"><input type="radio" name="quoteTheme" value="${esc(key)}" ${i === 0? "checked": ""}> ${esc(themes[key].label || key)}</label>`).join("")}
</div>
<div class="quote-preview" id="quotePreview" aria-label="金句卡片预览"></div>
<div class="row wrap">
<button class="btn small primary" id="btnQuoteDownloadPng">下载 PNG（1080×1350）</button>
<button class="btn small ghost" id="btnQuoteDownloadSvg">下载 SVG</button>
</div>
<p class="hint">PNG 由浏览器把 SVG 转成图片（字体用本机通用衬线字体族，效果以预览为准）；转换失败时会自动改为下载 SVG 并说明。</p>`,
[{ label: "关闭", primary: true, onClick: closeModal}]);
const currentSvg = () => {
const themeEl = $$('input[name="quoteTheme"]').find(r => r.checked);
return buildQuoteCardSvg({
text: $("#quoteText")? $("#quoteText").value: "",
bookTitle: $("#quoteBook")? $("#quoteBook").value.trim(): "",
author: $("#quoteAuthor")? $("#quoteAuthor").value.trim(): "",
theme: themeEl? themeEl.value: "paper"
});
};
const refreshPreview = () => {
const box = $("#quotePreview"); if (!box) return;
try { box.innerHTML = currentSvg();}
catch { box.innerHTML = `<p class="hint">预览生成失败，请改一下文案再试。</p>`;}
};
["#quoteText", "#quoteBook", "#quoteAuthor"].forEach(sel => {
const el = $(sel); if (el) el.oninput = refreshPreview;
});
$$('input[name="quoteTheme"]').forEach(r => r.onchange = refreshPreview);
const fileBase = () => {
const book = ($("#quoteBook")? $("#quoteBook").value.trim(): "").replace(/[\\/:*?"<>|]/g, "");
return book? `《${book}》金句卡`: "金句卡";
};
const svgBtn = $("#btnQuoteDownloadSvg");
if (svgBtn) svgBtn.onclick = () => {
if (!$("#quoteText").value.trim()) return toast("请先填写金句文本");
download(fileBase() + ".svg", currentSvg(), "image/svg+xml;charset=utf-8");
toast("金句卡 SVG 已下载");
};
const pngBtn = $("#btnQuoteDownloadPng");
if (pngBtn) pngBtn.onclick = () => {
if (!$("#quoteText").value.trim()) return toast("请先填写金句文本");
downloadQuoteCardPng(currentSvg(), fileBase() + ".png", fileBase() + ".svg");
};
refreshPreview();
}
// SVG -> PNG：Blob URL + Image + canvas 1080x1350；任一步失败降级下载 SVG 并 toast 说明。
function downloadQuoteCardPng(svg, pngName, svgName) {
const fallback = reason => {
download(svgName, svg, "image/svg+xml;charset=utf-8");
toast(`PNG 转换失败（${reason}），已改为下载 SVG，可用浏览器或图片工具打开转换`);
};
let url = null;
try {
url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml;charset=utf-8"}));
const img = new Image();
img.onload = () => {
try {
const canvas = document.createElement("canvas");
canvas.width = 1080; canvas.height = 1350;
const ctx = canvas.getContext("2d");
if (!ctx) throw new Error("浏览器不支持 canvas");
ctx.drawImage(img, 0, 0, 1080, 1350);
if (canvas.toBlob) {
canvas.toBlob(blob => {
URL.revokeObjectURL(url);
if (!blob) return fallback("图片编码失败");
download(pngName, blob);
toast("金句卡 PNG 已下载（1080×1350）");
}, "image/png");
} else if (canvas.toDataURL) {
const dataUrl = canvas.toDataURL("image/png");
URL.revokeObjectURL(url);
const a = document.createElement("a");
a.href = dataUrl; a.download = pngName; a.click();
toast("金句卡 PNG 已下载（1080×1350）");
} else {
URL.revokeObjectURL(url);
fallback("浏览器不支持导出图片");
}
} catch (err) {
URL.revokeObjectURL(url);
fallback(err && err.message? err.message: "未知错误");
}
};
img.onerror = () => { URL.revokeObjectURL(url); fallback("SVG 图片加载失败");};
img.src = url;
} catch (err) {
if (url) URL.revokeObjectURL(url);
fallback(err && err.message? err.message: "未知错误");
}
}

/* ---------- 正文批注 / 章节模板库 / 设定集导出（annotation-tools） ----------
批注存兼容字段 novel.annotations（旧数据缺失按 []，只在用户增删改时把清洗结果写回）；
展示排序走 sortAnnotations（传完整章节数组按书序）、筛选走 filterAnnotations、
进度走 annotationStats（传完整章节数组判孤儿），点击批注跳章后用 locateQuote
在编辑器里选中摘录（精确优先、空白差异容忍；原文已改找不到时只跳章并说明）。
章节模板插入走编辑器现有输入流程（setRangeText + pushUndo + touchChapter，
与 AI 插入同口径），插入前确认、插入后可一步撤销；打开弹窗时记住光标/选区，
确认插入时按该位置插入（有选中文字会被替换，确认文案会说明）。
设定集导出走 exportSettingsMarkdown/Text，无可导出设定卡时 toast 说明不下载空文件。 */
const annotationUiState = { novelId: null, filter: "all", editingId: null,
form: { quote: "", comment: "", chapterId: null}};
function annotationToolsReady() {
return!!(normalizeAnnotations && addAnnotation && toggleAnnotation && updateAnnotation &&
removeAnnotation && clearResolvedAnnotations && sortAnnotations && filterAnnotations &&
annotationStats && locateQuote);
}
function annotationsOf(novel) {
if (!novel) return [];
if (normalizeAnnotations) { try { return normalizeAnnotations(novel.annotations);} catch { return [];}}
return Array.isArray(novel.annotations)? novel.annotations: [];
}
function updateAnnotationBadge() {
const badge = $("#annotationBadge"); if (!badge) return;
const novel = activeNovel();
const open = novel? annotationsOf(novel).filter(a =>!a.resolved).length: 0;
badge.textContent = String(open);
badge.hidden = open === 0;
const btn = $("#btnAnnotations");
if (btn) btn.title = open
? `有 ${open} 条未解决正文批注，点击查看 / 新增 / 跳章定位摘录`
: "正文批注：选中正文写批注意见，点批注跳章并定位摘录；未解决数显示在徽标上";
}
// AI 上下文：附未解决批注（最多 5 条，sortAnnotations 书序）；无则返回空串不占提示词。
// 与修订待办同处组装（通用模式 + 全书检查/大纲；章末钩子/去 AI 腔不附，与待办一致）。
function aiAnnotationContext(novel) {
if (!novel ||!sortAnnotations) return "";
let list = [];
try {
list = sortAnnotations(annotationsOf(novel), novel.chapters || [])
.filter(a =>!a.resolved).slice(0, 5);
} catch { return "";}
if (!list.length) return "";
const chapterTitle = id => {
const c = (novel.chapters || []).find(x => x && x.id === id &&!isTrashed(x));
return c? `（关联章节：${c.title || "未命名章节"}）`: "";
};
const clip = (text, max) => text.length > max? text.slice(0, max) + "…": text;
return "作者的正文批注（未解决，仅供参考，不要在正文中提及）：\n" +
list.map(a => {
const parts = [];
if (a.quote) parts.push(`摘录「${clip(a.quote, 120)}」`);
if (a.comment) parts.push(`意见：${clip(a.comment, 300)}`);
return `- ${parts.join("；")}${a.chapterId? chapterTitle(a.chapterId): ""}`;
}).join("\n");
}
function captureAnnotationForm() {
const quote = $("#annotationNewQuote"); if (!quote) return;
annotationUiState.form = {
quote: quote.value,
comment: $("#annotationNewComment")? $("#annotationNewComment").value: "",
chapterId: $("#annotationNewChapter") && $("#annotationNewChapter").value
? $("#annotationNewChapter").value: null
};
}
// keepForm=true 时保留当前表单草稿与筛选（清除已解决确认后回到弹窗用）
function annotationModal(keepForm) {
const novel = activeNovel(); if (!novel) return;
if (!annotationToolsReady()) return toast("批注模块未加载，请刷新页面后重试");
touchChapter(); // 关联当前章与选中摘录都以编辑器最新内容为准
if (!keepForm || annotationUiState.novelId!== novel.id) {
const editor = $("#editor");
const selected = editor
? editor.value.slice(editor.selectionStart, editor.selectionEnd).trim(): "";
const chapter = activeChapter();
annotationUiState.form = {
quote: selected.slice(0, ANNOTATION_QUOTE_MAX || 200),
comment: "",
chapterId: chapter? chapter.id: null
};
annotationUiState.editingId = null;
}
annotationUiState.novelId = novel.id;
openModal("正文批注", `<div id="annotationPanel"></div>`,
[{ label: "关闭", primary: true, onClick: closeModal}]);
renderAnnotationPanel();
const input = $("#annotationNewComment");
if (input && input.focus) input.focus();
}
function annotationPanelNovel() {
return state.novels.find(n => n.id === annotationUiState.novelId) || null;
}
function applyAnnotationResult(novel, result, message) {
if (!result ||!result.report ||!result.report.ok) {
toast((result && result.report && result.report.message) || "批注操作失败，未做修改");
return false;
}
novel.annotations = result.annotations;
novel.updatedAt = Date.now();
saveState(true);
updateAnnotationBadge();
renderAnnotationPanel();
if (message) toast(message);
return true;
}
function renderAnnotationPanel() {
const box = $("#annotationPanel"); if (!box) return;
const novel = annotationPanelNovel();
if (!novel) { box.innerHTML = `<p class="hint">作品已切换，请关闭后重新打开正文批注。</p>`; return;}
const annotations = annotationsOf(novel);
const stats = annotationStats(annotations, novel.chapters || []);
const form = annotationUiState.form;
const visible = sortAnnotations(
filterAnnotations(annotations, { status: annotationUiState.filter}), novel.chapters || []);
const cap = 500;
const chapterOf = id => (novel.chapters || []).find(c => c && c.id === id) || null;

const itemHtml = a => {
if (annotationUiState.editingId === a.id) {
return `<div class="todo-item annotation-item annotation-editing" data-annotation-row="${esc(a.id)}">
<div class="annotation-edit-fields">
<label>原文摘录（可选，最多 ${ANNOTATION_QUOTE_MAX || 200} 字）<textarea id="annotationEditQuote" rows="2" maxlength="${ANNOTATION_QUOTE_MAX || 200}" placeholder="批注针对的原文片段，留空表示整章意见">${esc(a.quote)}</textarea></label>
<label>批注意见<textarea id="annotationEditComment" rows="2" maxlength="${ANNOTATION_COMMENT_MAX || 1000}" placeholder="如：这里动机不够，先埋一个伏笔">${esc(a.comment)}</textarea></label>
<label>关联章节<select id="annotationEditChapter">${todoChapterOptionsHtml(novel, a.chapterId)}</select></label>
<div class="row wrap">
<button class="btn small primary" data-annotation-save="${esc(a.id)}">保存</button>
<button class="btn small ghost" data-annotation-cancel-edit>取消</button>
</div>
</div>
</div>`;
}
const linked = a.chapterId? chapterOf(a.chapterId): null;
const chapterLine =!a.chapterId? `<span class="todo-chapter-none">未关联章节</span>`
: linked &&!isTrashed(linked)
? `<span class="annotation-chapter">📖 ${esc(linked.title || "未命名章节")}</span>`
: `<span class="badge warn">${linked? "关联章节在回收站": "关联章节已删除"}（孤儿批注）</span>`;
const mainInner = `
${a.quote? `<blockquote class="annotation-quote">「${esc(a.quote)}」</blockquote>`: ""}
${a.comment? `<div class="todo-text annotation-comment">${esc(a.comment)}</div>`: ""}
<div class="todo-meta">
<span class="badge ${a.resolved? "annotation-resolved": "annotation-open"}">${a.resolved? "已解决": "未解决"}</span>
${chapterLine}
<span class="todo-date">${a.resolved && a.resolvedAt? "解决于 " + esc(fmtDate(a.resolvedAt)): "创建于 " + esc(fmtDate(a.createdAt))}</span>
</div>`;
const jumpTitle =!a.chapterId? "未关联章节，点此说明"
: linked &&!isTrashed(linked)? "点击跳到关联章节并定位摘录": "关联章节已不在书中，点此说明";
return `<div class="todo-item annotation-item ${a.resolved? "todo-done annotation-done": ""}" data-annotation-row="${esc(a.id)}">
<label class="todo-check"><input type="checkbox" data-annotation-toggle="${esc(a.id)}" ${a.resolved? "checked": ""}
aria-label="${a.resolved? "取消解决": "标记解决"}：${esc(a.comment || a.quote)}"></label>
<button type="button" class="todo-main annotation-jump" data-annotation-jump="${esc(a.id)}" title="${jumpTitle}">${mainInner}</button>
<div class="todo-actions">
<button class="btn small ghost" data-annotation-edit="${esc(a.id)}">编辑</button>
<button class="btn small ghost danger" data-annotation-remove="${esc(a.id)}">删除</button>
</div>
</div>`;
};

box.innerHTML = `
<p class="hint">正文批注针对具体原文片段写意见，按本书保存（随 JSON 备份、同步包与复制整书一起走）。未解决在前、按章节顺序排列；点击一条批注跳到关联章节并选中摘录，原文改过找不到时会说明。摘录默认取打开弹窗时编辑器选中的文字，也可只写意见（整章批注）或只留摘录。</p>
<div class="todo-progress">
<div class="row between"><span>解决进度</span><span id="annotationProgressText">已解决 ${stats.resolved} / ${stats.total} · ${stats.resolutionPercent}%${stats.open? `（未解决 ${stats.open}）`: ""}</span></div>
<div class="progress"><i id="annotationProgressBar" style="width:${stats.resolutionPercent}%"></i></div>
${stats.orphanCount? `<p class="hint">有 ${stats.orphanCount} 条孤儿批注（关联章节已删除或在回收站），可在编辑里改关联或取消关联。</p>`: ""}
</div>
<div class="todo-add">
<label>原文摘录（可选，最多 ${ANNOTATION_QUOTE_MAX || 200} 字）<textarea id="annotationNewQuote" rows="2" maxlength="${ANNOTATION_QUOTE_MAX || 200}" placeholder="选中正文打开批注会自动填入；也可手动粘贴，留空表示整章意见">${esc(form.quote)}</textarea></label>
<label>批注意见<textarea id="annotationNewComment" rows="2" maxlength="${ANNOTATION_COMMENT_MAX || 1000}" placeholder="如：这段对话太直白，改成试探">${esc(form.comment)}</textarea></label>
<div class="todo-form-grid annotation-form-grid">
<label>关联章节<select id="annotationNewChapter">${todoChapterOptionsHtml(novel, form.chapterId)}</select></label>
</div>
<div class="row wrap">
<button class="btn small primary" id="btnAnnotationAdd">添加批注</button>
</div>
</div>
<div class="row wrap todo-filter" role="group" aria-label="按状态筛选批注">
${[["all", `全部 ${stats.total}`], ["open", `未解决 ${stats.open}`], ["resolved", `已解决 ${stats.resolved}`]].map(([v, label]) =>
`<button class="btn small ${annotationUiState.filter === v? "primary": "ghost"}" data-annotation-filter="${v}" aria-pressed="${annotationUiState.filter === v}">${label}</button>`).join("")}
<span class="spacer"></span>
<button class="btn small ghost danger" id="btnAnnotationClearResolved" ${stats.resolved? "": "disabled"}>清除已解决（${stats.resolved}）</button>
</div>
<div class="todo-list" id="annotationList">
${visible.length? visible.slice(0, cap).map(itemHtml).join("")
: `<p class="hint">${stats.total? "当前筛选下没有批注，换个状态看看。": "还没有批注。选中一段正文点「正文批注」，或在上方直接写一条整章意见。"}</p>`}
${visible.length > cap? `<p class="hint">仅显示前 ${cap} 条，共 ${visible.length} 条；解决或清除一批后其余会自动出现。</p>`: ""}
</div>`;
bindAnnotationPanel(novel);
}
function bindAnnotationPanel(novel) {
const box = $("#annotationPanel"); if (!box) return;
const addBtn = $("#btnAnnotationAdd");
if (addBtn) addBtn.onclick = () => {
captureAnnotationForm();
const f = annotationUiState.form;
if (!f.quote.trim() &&!f.comment.trim()) return toast("摘录与意见不能同时为空，请至少填一项");
const result = addAnnotation(annotationsOf(novel),
{ quote: f.quote, comment: f.comment, chapterId: f.chapterId});
if (applyAnnotationResult(novel, result, result.report && result.report.message)) {
annotationUiState.form = { quote: "", comment: "", chapterId: f.chapterId};
renderAnnotationPanel();
const input = $("#annotationNewComment");
if (input && input.focus) input.focus();
}
};
$$("[data-annotation-filter]", box).forEach(b => b.onclick = () => {
captureAnnotationForm();
annotationUiState.filter = b.dataset.annotationFilter;
annotationUiState.editingId = null;
renderAnnotationPanel();
});
const clearBtn = $("#btnAnnotationClearResolved");
if (clearBtn) clearBtn.onclick = () => {
captureAnnotationForm();
const resolvedCount = annotationsOf(novel).filter(a => a.resolved).length;
if (!resolvedCount) return;
confirmModal("清除已解决批注", `将删除 ${resolvedCount} 条已解决的正文批注，无法恢复（未解决的不受影响）。`, () => {
const fresh = annotationPanelNovel(); if (!fresh) return;
const result = clearResolvedAnnotations(annotationsOf(fresh));
if (result.report && result.report.ok) {
fresh.annotations = result.annotations; fresh.updatedAt = Date.now();
saveState(true); updateAnnotationBadge();
}
annotationModal(true); // 回到批注弹窗（保留当前筛选与表单草稿）
toast(result.report? result.report.message: "已清除");
});
};
$$("[data-annotation-toggle]", box).forEach(c => c.onchange = () => {
captureAnnotationForm();
applyAnnotationResult(novel, toggleAnnotation(annotationsOf(novel), c.dataset.annotationToggle));
});
$$("[data-annotation-edit]", box).forEach(b => b.onclick = () => {
captureAnnotationForm();
annotationUiState.editingId = b.dataset.annotationEdit;
renderAnnotationPanel();
const input = $("#annotationEditComment");
if (input && input.focus) input.focus();
});
$$("[data-annotation-cancel-edit]", box).forEach(b => b.onclick = () => {
captureAnnotationForm();
annotationUiState.editingId = null;
renderAnnotationPanel();
});
$$("[data-annotation-save]", box).forEach(b => b.onclick = () => {
captureAnnotationForm();
const patch = {
quote: $("#annotationEditQuote")? $("#annotationEditQuote").value: "",
comment: $("#annotationEditComment")? $("#annotationEditComment").value: "",
chapterId: $("#annotationEditChapter") && $("#annotationEditChapter").value
? $("#annotationEditChapter").value: null
};
if (!patch.quote.trim() &&!patch.comment.trim())
return toast("摘录与意见不能同时为空，未做修改");
const result = updateAnnotation(annotationsOf(novel), b.dataset.annotationSave, patch);
if (result.report && result.report.ok) annotationUiState.editingId = null;
applyAnnotationResult(novel, result, result.report && result.report.message);
});
$$("[data-annotation-remove]", box).forEach(b => b.onclick = () => {
captureAnnotationForm();
if (annotationUiState.editingId === b.dataset.annotationRemove) annotationUiState.editingId = null;
applyAnnotationResult(novel, removeAnnotation(annotationsOf(novel), b.dataset.annotationRemove),
"批注已删除");
});
$$("[data-annotation-jump]", box).forEach(b => b.onclick = () => {
const annotation = annotationsOf(novel).find(a => a.id === b.dataset.annotationJump);
if (!annotation) return toast("该批注已不存在，请重新打开正文批注");
if (!annotation.chapterId)
return toast("这条批注未关联章节，可在编辑里选择关联章节后再定位");
const index = (novel.chapters || []).findIndex(c => c && c.id === annotation.chapterId);
if (index < 0 || isTrashed(novel.chapters[index]))
return toast("关联章节已不在书中（可能已移入回收站），请编辑该批注改关联");
closeModal();
const chapter = jumpToOriginalChapterIndex(index);
if (!chapter) return;
if (!annotation.quote) return toast(`已跳到《${chapter.title || "未命名章节"}》（整章批注，无摘录可定位）`);
const hit = locateQuote($("#editor").value, annotation.quote);
if (hit && hit.found) selectInEditor(hit.index, hit.endIndex);
else toast("原文摘录未找到（可能已被改动），已跳到该章，请手动查找或更新批注摘录");
});
}

/* ---------- 章节模板库 ---------- */
const chapterTemplateUiState = { novelId: null, chapterId: null, chapterTitle: "",
selectionStart: 0, selectionEnd: 0,
vars: { "主角": "", "对手": "", "配角": "", "地点": ""}};
function chapterTemplateModal() {
const novel = activeNovel(); if (!novel) return;
if (!CHAPTER_TEMPLATES ||!templateInsertText)
return toast("章节模板模块未加载，请刷新页面后重试");
touchChapter(); // 插入位置以编辑器最新内容与光标为准
const chapter = activeChapter();
const editor = $("#editor");
chapterTemplateUiState.novelId = novel.id;
chapterTemplateUiState.chapterId = chapter? chapter.id: null;
chapterTemplateUiState.chapterTitle = chapter? (chapter.title || "未命名章节"): "";
chapterTemplateUiState.selectionStart = editor? editor.selectionStart: 0;
chapterTemplateUiState.selectionEnd = editor? editor.selectionEnd: 0;
const vars = chapterTemplateUiState.vars;
const selectedCount = Math.max(0,
chapterTemplateUiState.selectionEnd - chapterTemplateUiState.selectionStart);
openModal("章节模板库", `
<p class="hint">8 套章节节拍骨架，插入到当前章《${esc(chapterTemplateUiState.chapterTitle)}》的光标处${selectedCount? `（当前选中 ${selectedCount} 字，插入会替换选中文字）`: ""}。插入前会确认，插入后可用撤销（Ctrl/⌘+Z）一步恢复。骨架里的是节拍提示，写完删掉；{主角} 等占位填了就替换、没填保留方便手改。</p>
<div class="todo-form-grid chapter-template-vars">
${["主角", "对手", "配角", "地点"].map(name =>
`<label>${name}（可选）<input data-template-var-name="${name}" value="${esc(vars[name] || "")}" placeholder="填入后替换 {${name}}"></label>`).join("")}
</div>
<div class="chapter-template-list">
${CHAPTER_TEMPLATES.map(t => `
<article class="chapter-template-item">
<div class="row wrap">
<b>${esc(t.name)}</b><span class="badge">${esc(t.scene)}</span>
<span class="spacer"></span>
<button class="btn small primary" data-template-insert="${esc(t.id)}">插入本章光标处</button>
<button class="btn small ghost" data-template-copy="${esc(t.id)}">复制模板</button>
</div>
<p class="hint chapter-template-desc">${esc(t.description)}</p>
<ol class="chapter-template-beats">${(t.beats || []).map(beat => `<li>${esc(beat)}</li>`).join("")}</ol>
</article>`).join("")}
</div>`,
[{ label: "关闭", primary: true, onClick: closeModal}]);
const captureVars = () => {
$$("[data-template-var-name]").forEach(el => {
chapterTemplateUiState.vars[el.dataset.templateVarName] = el.value;
});
return {...chapterTemplateUiState.vars};
};
$$("[data-template-var-name]").forEach(el => el.oninput = captureVars);
$$("[data-template-copy]").forEach(b => b.onclick = () => {
const tpl = CHAPTER_TEMPLATES.find(t => t.id === b.dataset.templateCopy);
if (!tpl) return;
copyText(templateInsertText(tpl, captureVars()), `已复制「${tpl.name}」模板骨架`);
});
$$("[data-template-insert]").forEach(b => b.onclick = () => {
const tpl = CHAPTER_TEMPLATES.find(t => t.id === b.dataset.templateInsert);
if (!tpl) return;
const text = templateInsertText(tpl, captureVars());
if (!text) return toast("模板内容为空，未插入");
const selCount = Math.max(0,
chapterTemplateUiState.selectionEnd - chapterTemplateUiState.selectionStart);
openModal(`插入章节模板「${tpl.name}」`, `
<p style="line-height:1.7">将把「${esc(tpl.name)}」骨架（约 ${text.length.toLocaleString()} 字）插入《${esc(chapterTemplateUiState.chapterTitle)}》的光标处${selCount? `，并替换当前选中的 ${selCount} 字`: ""}。插入后可用撤销（Ctrl/⌘+Z）一步恢复，确定插入吗？</p>`,
[
{ label: "返回模板库", onClick: () => chapterTemplateModal()},
{ label: "确定插入", primary: true, onClick: () => insertChapterTemplate(tpl, text)}
]);
});
}
function insertChapterTemplate(tpl, text) {
const novel = activeNovel(), chapter = activeChapter();
if (!novel ||!chapter || novel.id!== chapterTemplateUiState.novelId ||
chapter.id!== chapterTemplateUiState.chapterId) {
closeModal();
return toast("当前章节已变化，未插入；请回到原章节重新打开章节模板库");
}
const editor = $("#editor");
const start = Math.max(0, Math.min(chapterTemplateUiState.selectionStart, editor.value.length));
const end = Math.max(start, Math.min(chapterTemplateUiState.selectionEnd, editor.value.length));
editor.focus();
// 与 AI 插入同流程：setRangeText 替换选区/插入光标处，再 pushUndo 入撤销栈、touchChapter 落盘
editor.setRangeText(text, start, end, "end");
pushUndo("chapter-template");
touchChapter();
closeModal();
editor.focus();
toast(`已插入「${tpl.name}」模板骨架（可撤销），把提示逐段换成正文即可`);
}

/* ---------- 设定集导出 ---------- */
function exportSettingsFile(kind) {
const novel = activeNovel(); if (!novel) return;
const build = kind === "md"? exportSettingsMarkdown: exportSettingsText;
if (!build) return toast("设定集导出模块未加载，请刷新页面后重试");
let result;
try { result = build(novel);}
catch (err) { return toast("设定集导出失败：" + (err && err.message? err.message: err));}
if (!result ||!result.cardCount)
return toast("本书还没有可导出的设定卡（标题与正文都为空的卡不计），先新建几张再导出，未下载空文件");
download(result.fileName, kind === "md"? result.markdown: result.text,
kind === "md"? "text/markdown;charset=utf-8": "text/plain;charset=utf-8");
toast(`设定集已导出（${result.cardCount} 张设定卡）`);
}

/* ---------- 整书复制 / 截稿计划 ---------- */
function duplicateNovel(id) {
  const source = state.novels.find(n => n.id === id); if (!source) return;
  if (!duplicateNovelData) return toast("章节工具模块未加载，请刷新页面后重试");
  let copy;
  try { copy = duplicateNovelData(source, () => uid()); }
  catch (err) { return toast("复制失败：" + (err && err.message ? err.message : err)); }
  if (!copy) return toast("复制失败：作品数据不完整");
  if (!Array.isArray(copy.chapters)) copy.chapters = [];
  if (!Array.isArray(copy.notes)) copy.notes = [];
  // 分卷：volumes 随深拷贝带过来且卷 id 已重生成，但 duplicateNovelData 不修复
  // chapter.volumeId 引用，这里按卷序把旧卷 id 映射到副本的新卷 id；
  // 指向不存在卷的孤儿 volumeId 在副本里清掉（原作不动）。
  if (Array.isArray(source.volumes) && Array.isArray(copy.volumes)) {
    const volumeIdMap = new Map();
    source.volumes.forEach((v, i) => {
      if (v && v.id != null && copy.volumes[i] && copy.volumes[i].id != null && !volumeIdMap.has(String(v.id))) {
        volumeIdMap.set(String(v.id), copy.volumes[i].id);
      }
    });
    copy.chapters.forEach(c => {
      if (!c || c.volumeId == null || c.volumeId === "") return;
      if (volumeIdMap.has(String(c.volumeId))) c.volumeId = volumeIdMap.get(String(c.volumeId));
      else delete c.volumeId;
    });
  } else if (copy.volumes != null && !Array.isArray(copy.volumes)) {
    delete copy.volumes; // 坏数据不带进副本，章节 volumeId 分组时按未分卷处理
  }
  // 修订待办：duplicateNovelData 深拷贝带 todos，且通用 id 重生成会一并重生成
  // todo.id、把 todo.chapterId 映射到副本的新章节 id（孤儿关联保留原值）；
  // 这里只再清洗一遍（坏数据丢弃），不改变映射结果。
  if (copy.todos != null && !Array.isArray(copy.todos)) delete copy.todos;
  else if (Array.isArray(copy.todos) && normalizeTodos) copy.todos = normalizeTodos(copy.todos);
  // 正文批注同理：duplicateNovelData 深拷贝带 annotations，通用 id 重生成会一并
  // 重生成批注 id、把 chapterId 映射到副本的新章节 id（孤儿关联保留原值）；
  // 这里只再清洗一遍（坏数据丢弃），不改变映射结果。
  if (copy.annotations != null && !Array.isArray(copy.annotations)) delete copy.annotations;
  else if (Array.isArray(copy.annotations) && normalizeAnnotations) copy.annotations = normalizeAnnotations(copy.annotations);
  // 本章目标 chapter.targetWords 与全书统一目标随深拷贝带过来；阅读书签同理，
  // 且 duplicateNovelData 的通用引用修复会把 readingBookmark.chapterId 映射到
  // 副本的新章节 id（孤儿书签保留原值）。这里只清洗坏数据，不改变映射结果。
  if (copy.defaultChapterTarget != null && !defaultChapterTargetOf(copy)) delete copy.defaultChapterTarget;
  if (copy.readingBookmark != null) {
    const bm = sanitizeReadingBookmark(copy.readingBookmark);
    if (bm) copy.readingBookmark = bm; else delete copy.readingBookmark;
  }
  const at = state.novels.indexOf(source);
  state.novels.splice(at + 1, 0, copy); // 副本紧跟原作（排序为最近更新时因 updatedAt 最新排最前）
  saveState(true); renderShelf();
  toast(`已复制整书：《${copy.title}》（章节、设定卡、修订待办、正文批注、字数目标、阅读书签与回收站一并复制，id 已重新生成）`);
}
function deadlinePlanOf(novel) {
  if (!deadlinePlan || !novel) return null;
  try { return deadlinePlan(novel, todayKey()); } // 模块内部排除回收站章字数
  catch { return null; }
}
function deadlineLineHtml(novel) {
  const plan = deadlinePlanOf(novel);
  if (!plan || !plan.hasDeadline) return "";
  let daysText;
  if (plan.status === "done") daysText = "已达标 🎉";
  else if (plan.daysRemaining < 0) daysText = `已逾期 ${Math.abs(plan.daysRemaining)} 天`;
  else if (plan.daysRemaining === 0) daysText = "今天截稿";
  else daysText = `剩 ${plan.daysRemaining} 天`;
  const dailyText = plan.wordsPerDay != null && plan.status !== "done"
    ? ` · 每天至少 ${plan.wordsPerDay.toLocaleString()} 字`
    : (plan.targetWords > 0 ? "" : " · 未设目标字数");
  return `<div class="deadline-line deadline-${esc(plan.status)}" title="${esc(plan.message || "")}">⏰ 截稿 ${esc(plan.deadlineDate)} · ${daysText}${dailyText} · ${esc(plan.statusText || "")}</div>`;
}
function deadlineStatsHtml(novel) {
  const plan = deadlinePlanOf(novel);
  if (!plan) return "";
  if (!plan.hasDeadline)
    return `<h3>截稿计划</h3><p class="hint">在「作品设置」里填上截稿日（配合目标总字数），这里会算剩余天数与每天至少要写的字数，书架卡片也会同步显示。</p>`;
  const daysText = plan.status === "done" ? "已达标"
    : plan.daysRemaining < 0 ? `逾期 ${Math.abs(plan.daysRemaining)} 天`
    : plan.daysRemaining === 0 ? "今天截稿" : `${plan.daysRemaining} 天`;
  return `<h3>截稿计划</h3>
    <div class="stats-grid deadline-stats">
      <div class="stat-chip"><b>${esc(plan.deadlineDate)}</b><span>截稿日</span></div>
      <div class="stat-chip"><b>${daysText}</b><span>剩余时间</span></div>
      <div class="stat-chip"><b>${plan.wordsPerDay != null ? plan.wordsPerDay.toLocaleString() + " 字" : "—"}</b><span>每天至少要写</span></div>
      <div class="stat-chip deadline-chip-${esc(plan.status)}"><b>${esc(plan.statusText || "")}</b><span>状态（还差 ${plan.remainingWords.toLocaleString()} 字）</span></div>
    </div>
    <p class="hint">${esc(plan.message || "")}</p>`;
}

/* ---------- 本章出场 / 提及词条（rhythm-tools chapterMentions） ----------
   与原「本章出场人物」合并为一条：chapterMentions 覆盖全部设定类型 + 别名归一
   （标题「沈青/阿青」、卡内「别名：…」一行都计入主词条），人物只出现一次不重复；
   类型用色点 + 小字标注。模块缺失时回退原 extractCharacterMentions 人物条。 */
let writingExtrasTimer = null;
function scheduleWritingExtras() {
  // 输入时防抖刷新提及条、待补徽标与工作台遗留总数，避免逐字扫描全书
  clearTimeout(writingExtrasTimer);
  writingExtrasTimer = setTimeout(() => { renderChapterCharacters(); updateMarkerBadge(); updateWorkbenchBadge(); }, 800);
}
const MENTION_TYPE_CLASS = { "人物": "person", "世界观": "world", "大纲": "outline", "灵感": "idea", "伏笔": "foreshadow" };
function renderChapterCharacters() {
  const box = $("#chapterCharacters"); if (!box) return;
  const novel = activeNovel(), chapter = activeChapter();
  if (!novel || !chapter) { box.innerHTML = ""; return; }
  const content = $("#editor") && chapter.id === state.activeChapterId ? $("#editor").value : (chapter.content || "");
  const notes = novel.notes || [];
  if (chapterMentions) {
    let mentions = [];
    try { mentions = chapterMentions(content, notes, { limit: 20 }) || []; } catch { mentions = []; }
    if (!notes.length) {
      box.innerHTML = `<span class="chapter-characters-label">本章提及</span><span class="hint">还没有设定卡，建卡后这里会显示本章出现的人物、地点、势力等词条。</span>`;
      return;
    }
    if (!mentions.length) {
      box.innerHTML = `<span class="chapter-characters-label">本章提及</span><span class="hint">本章暂未提及已建卡的词条（标题写词条名，卡内「别名：…」一行可登记别名）。</span>`;
      return;
    }
    box.innerHTML = `<span class="chapter-characters-label">本章提及</span>` +
      mentions.map(m => {
        const aliasHint = m.matchedNames && m.matchedNames.length > 1
          ? `（含别名 ${m.matchedNames.filter(n => n !== m.name).join("、")}）` : "";
        return `<button class="character-chip mention-chip" data-char-note="${esc(m.noteId || "")}" title="打开「${esc(m.name)}」的${esc(m.type || "设定")}卡${esc(aliasHint)}"><i class="mention-dot mention-${MENTION_TYPE_CLASS[m.type] || "other"}" aria-hidden="true"></i>${esc(m.name)} <b>×${m.count}</b><small>${esc(m.type || "设定")}</small></button>`;
      }).join("") +
      (mentions.length >= 20 ? `<span class="hint">仅显示提及最多的 20 个词条</span>` : "");
    $$("[data-char-note]", box).forEach(b => b.onclick = () => openCharacterNote(b.dataset.charNote));
    return;
  }
  // 回退：节奏模块未加载时沿用原人物条（只统计人物卡）
  if (!extractCharacterMentions) { box.innerHTML = ""; return; }
  let mentions = [];
  try {
    mentions = extractCharacterMentions({ notes, chapters: [{ title: chapter.title, content }] }) || [];
  } catch { mentions = []; }
  const present = mentions.filter(m => m.total > 0);
  if (!mentions.length) {
    box.innerHTML = `<span class="chapter-characters-label">本章出场</span><span class="hint">还没有人物设定卡，建卡后这里会显示本章出场人物。</span>`;
    return;
  }
  if (!present.length) {
    box.innerHTML = `<span class="chapter-characters-label">本章出场</span><span class="hint">本章暂未提及已建卡的人物。</span>`;
    return;
  }
  const cap = 12;
  box.innerHTML = `<span class="chapter-characters-label">本章出场</span>` +
    present.slice(0, cap).map(m => {
      const noteId = m.noteId || (m.noteIds && m.noteIds[0]) || "";
      return `<button class="character-chip" data-char-note="${esc(noteId)}" title="打开「${esc(m.name)}」的设定卡">${esc(m.name)} <b>×${m.total}</b></button>`;
    }).join("") +
    (present.length > cap ? `<span class="hint">等 ${present.length} 人</span>` : "");
  $$("[data-char-note]", box).forEach(b => b.onclick = () => openCharacterNote(b.dataset.charNote));
}
function openCharacterNote(noteId) {
  const novel = activeNovel(); if (!novel || !noteId) return;
  const note = (novel.notes || []).find(n => n.id === noteId);
  if (!note) return toast("这张设定卡已不存在");
  highlightedNoteId = note.id;
  const filter = $("#noteFilter");
  // 切到该类型保证卡片可见；类型不在筛选选项里（如自定义类型）时切「全部」
  if (filter) filter.value = NOTE_TYPES.includes(note.type) ? note.type : "all";
  renderNotes();
  const tabBtn = $("#tabbtn-notes");
  if (tabBtn) activateTab(tabBtn);
  document.body.classList.add("show-tools"); // 移动端打开工具抽屉
  syncToggleExpanded();
  const card = $$("[data-note-card]").find(el => el.dataset.noteCard === note.id);
  if (card && card.scrollIntoView) card.scrollIntoView({ block: "center", behavior: "smooth" });
}

/* ---------- 本地校对（proofread-tools） ----------
   传 liveNovelView 扫描：chapterIndex 是未删章数组下标，扫描时同步保存
   下标→章节 id 映射，点击问题按 id 跳章（章节被删/改序后仍能定位或提示重扫）。 */
const PROOF_SEVERITIES = [
  { key: "high", label: "高", desc: "建议优先处理（占位符、待补充等）" },
  { key: "medium", label: "中", desc: "多半是笔误或结构问题" },
  { key: "low", label: "低", desc: "风格提示，可按需忽略" }
];
const PROOF_GROUP_CAP = 100; // 每组最多渲染条数，防大书问题过多卡顿
const proofreadState = { novelId: null, issues: null, chapterIds: [], filter: "all" };
function resetProofread() {
  proofreadState.novelId = null; proofreadState.issues = null; proofreadState.chapterIds = [];
  const box = $("#proofreadResults");
  if (box) box.innerHTML = `<p class="hint">尚未扫描。点「扫描全书校对」检查全部未删章节。</p>`;
}
function runProofread() {
  const novel = activeNovel(); if (!novel) return;
  if (!proofreadNovel) return toast("校对模块未加载，请刷新页面后重试");
  touchChapter(); // 以编辑器最新正文为准
  const view = liveNovelView(novel); // 回收站章节不扫描
  let issues;
  try { issues = proofreadNovel(view) || []; }
  catch (err) { return toast("校对失败：" + (err && err.message ? err.message : err)); }
  proofreadState.novelId = novel.id;
  proofreadState.issues = issues;
  proofreadState.chapterIds = view.chapters.map(c => c.id);
  const filterEl = $("#proofreadFilter");
  proofreadState.filter = filterEl ? filterEl.value : "all";
  renderProofreadResults();
  toast(issues.length ? `校对完成：共 ${issues.length} 处问题` : "校对完成：未发现问题");
}
function renderProofreadResults() {
  const box = $("#proofreadResults"); if (!box) return;
  const issues = proofreadState.issues;
  if (!issues) { resetProofread(); return; }
  const summary = summarizeIssues ? summarizeIssues(issues)
    : { total: issues.length, bySeverity: { high: 0, medium: 0, low: 0 } };
  if (!summarizeIssues) issues.forEach(i => { if (summary.bySeverity[i.severity] != null) summary.bySeverity[i.severity]++; });
  const by = summary.bySeverity || { high: 0, medium: 0, low: 0 };
  let html = `<div class="stats-grid proof-summary">
      <div class="stat-chip"><b>${summary.total}</b><span>问题总数</span></div>
      <div class="stat-chip"><b>${by.high || 0}</b><span>高</span></div>
      <div class="stat-chip"><b>${by.medium || 0}</b><span>中</span></div>
      <div class="stat-chip"><b>${by.low || 0}</b><span>低</span></div>
    </div>`;
  if (!summary.total) {
    html += `<div class="proof-ok">🎉 太好了，全书未发现校对问题。继续保持，改稿后可再扫一遍。</div>`;
    box.innerHTML = html;
    return;
  }
  const filter = proofreadState.filter || "all";
  const visible = PROOF_SEVERITIES.filter(s => filter === "all" || filter === s.key);
  let shownAny = false;
  for (const sev of visible) {
    const group = issues.map((issue, idx) => ({ issue, idx })).filter(x => x.issue.severity === sev.key);
    if (!group.length) continue;
    shownAny = true;
    html += `<h4 class="proof-group-head">${sev.label}严重程度（${group.length}）<span class="hint"> · ${sev.desc}</span></h4>`;
    html += group.slice(0, PROOF_GROUP_CAP).map(({ issue, idx }) => `
      <button class="insight-item" data-proof-issue="${idx}" aria-label="校对问题，${sev.label}严重程度，${esc(issue.chapterTitle || "未命名章节")}，${esc(issue.message || "")}，点击跳到该处">
        <span class="badge sev-${sev.key}">${sev.label}</span>
        <span class="badge">${esc(issue.chapterTitle || "未命名章节")}</span>
        <b>${esc(issue.message || "校对问题")}</b>
        ${issue.excerpt ? `<span class="insight-context">${esc(issue.excerpt)}</span>` : ""}
        ${issue.suggestion ? `<span class="insight-meta">建议：${esc(issue.suggestion)}</span>` : ""}
      </button>`).join("");
    if (group.length > PROOF_GROUP_CAP)
      html += `<p class="hint">本组仅显示前 ${PROOF_GROUP_CAP} 条，共 ${group.length} 条；处理完一批后重新扫描即可看到其余。</p>`;
  }
  if (!shownAny) html += `<p class="hint">当前过滤下没有问题，换个严重程度看看。</p>`;
  box.innerHTML = html;
  $$("[data-proof-issue]", box).forEach(b => b.onclick = () => {
    const issue = proofreadState.issues && proofreadState.issues[Number(b.dataset.proofIssue)];
    if (issue) jumpToProofreadIssue(issue);
  });
}
function jumpToProofreadIssue(issue) {
  const novel = activeNovel(); if (!novel || !issue) return;
  // chapterIndex 是扫描时未删章数组下标，先映射回章节 id 再确认仍为未删章
  const chapterId = proofreadState.chapterIds[issue.chapterIndex];
  const chapter = liveChapters(novel).find(c => c.id === chapterId);
  if (!chapter) return toast("该章节已不在书中（可能已移入回收站），请重新扫描");
  touchChapter();
  state.activeChapterId = chapter.id; saveState(true); render();
  document.body.classList.remove("show-tools", "show-chapters");
  syncToggleExpanded();
  const editor = $("#editor");
  editor.focus();
  const start = Math.max(0, Math.min(Number(issue.index) || 0, editor.value.length));
  const end = Math.max(start, Math.min(start + (Number(issue.length) || 0), editor.value.length));
  if (editor.setSelectionRange) editor.setSelectionRange(start, end);
  // 把选中处滚到编辑器可视区中部（按行比例估算，textarea 无原生 scrollIntoView 定位）
  const scrollToIssue = () => {
    const totalLines = Math.max(1, editor.value.split("\n").length);
    const line = editor.value.slice(0, start).split("\n").length - 1;
    if (editor.scrollHeight) editor.scrollTop = Math.max(0, (line / totalLines) * editor.scrollHeight - (editor.clientHeight || 0) / 2);
  };
  scrollToIssue();
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(scrollToIssue);
}

/* ---------- 用词检查（worduse-tools） ----------
   与本地校对分工：校对查标点/重复等形式问题，这里查错别字与重复用词。
   传完整章节数组扫描：模块内部排除回收站，typos.hits[].chapterIndex 为
   novel.chapters 原始下标（标题+正文都查），扫描时同步保存下标→章节 id 映射，
   点击/修正按 id 复核，章节被删/改序后提示重扫而不是改错章。
   一键修正绝不静默改稿：先弹窗确认将改处数，确认后逐章存历史快照再替换
   （与查找替换同一套 addSnapshot 机制），回收站章不改；修正后自动重扫刷新。 */
const WORDUSE_TYPO_CAP = 100; // 错别字列表最多渲染条数（按章汇总条），防大书卡顿
const WORDUSE_LEVEL_CLASS = { "泛滥": "flood", "过多": "excessive", "偏多": "high", "正常": "normal" };
const worduseState = { novelId: null, report: null, chapterIds: [], scanning: false, token: 0 };
function resetWorduse() {
  worduseState.novelId = null; worduseState.report = null; worduseState.chapterIds = [];
  worduseState.scanning = false; worduseState.token++; // 作废进行中的扫描回调
  const btn = $("#btnWorduse");
  if (btn) { btn.disabled = false; btn.textContent = "扫描全书"; }
  const box = $("#worduseResults");
  if (box) box.innerHTML = `<p class="hint">尚未扫描。点「扫描全书」检查全部未删章节的用词。</p>`;
}
function runWorduse(opts = {}) {
  const novel = activeNovel(); if (!novel) return;
  if (!worduseReport) return toast("用词检查模块未加载，请刷新页面后重试");
  if (worduseState.scanning) return; // 扫描中防重复点（按钮同时禁用）
  touchChapter(); // 以编辑器最新正文为准
  const btn = $("#btnWorduse");
  const token = ++worduseState.token;
  worduseState.scanning = true;
  if (btn) { btn.disabled = true; btn.textContent = "扫描中…"; }
  // 延后一帧执行：让「扫描中」状态先绘制出来，大书扫描也不冻住点击反馈
  setTimeout(() => {
    if (token !== worduseState.token) return; // 已被切书重置作废
    worduseState.scanning = false;
    if (btn) { btn.disabled = false; btn.textContent = "扫描全书"; }
    const current = activeNovel();
    if (!current || current.id !== novel.id) { resetWorduse(); return; }
    let report;
    try { report = worduseReport(novel.chapters || []); } // 整表传入：内部排除回收站，下标为原始下标
    catch (err) { return toast("用词检查失败：" + (err && err.message ? err.message : err)); }
    worduseState.novelId = novel.id;
    worduseState.report = report;
    worduseState.chapterIds = (novel.chapters || []).map(c => c && c.id);
    renderWorduseResults();
    if (!opts.silent) {
      const n = report && report.typos ? report.typos.totalHits : 0;
      toast(n ? `用词检查完成：发现 ${n} 处疑似错别字` : "用词检查完成：未发现词典内的常见错别字");
    }
  }, 0);
}
function worduseDuration(minutes) {
  return formatWorduseDuration ? formatWorduseDuration(minutes) : `约 ${Math.round(Number(minutes) || 0)} 分钟`;
}
function worduseTyposHtml(report) {
  const typos = report.typos || { hits: [], totalHits: 0, totalKinds: 0 };
  const hits = typos.hits || [];
  let html = `<h4 class="proof-group-head">错别字（共 ${typos.totalHits || 0} 处 · ${typos.totalKinds || 0} 种）</h4>`;
  if (!hits.length) {
    html += `<div class="proof-ok">🎉 未发现词典内的常见错别字（词典为常见易错词，未收录的错字仍需人工通读）。</div>`;
    return html;
  }
  const totals = new Map(); // 每种错词的全书总处数（全书修正按钮标注用）
  hits.forEach(h => totals.set(h.wrong, (totals.get(h.wrong) || 0) + (h.count || 0)));
  html += hits.slice(0, WORDUSE_TYPO_CAP).map((hit, idx) => {
    const contexts = Array.isArray(hit.contexts) ? hit.contexts : [];
    const contextHtml = contexts.map(c =>
      `<span class="insight-context">…${esc(c.before || "")}<mark class="worduse-mark">${esc(c.match || hit.wrong)}</mark>${esc(c.after || "")}…</span>`).join("");
    return `<div class="worduse-typo">
      <button class="worduse-typo-main" data-worduse-jump="${idx}" aria-label="错别字「${esc(hit.wrong)}」应为「${esc(hit.right)}」，${esc(hit.chapterTitle || "未命名章节")}，本章 ${hit.count} 处，点击跳到该章并选中错词">
        <span class="badge warn">错别字</span>
        <b class="worduse-wrong">${esc(hit.wrong)}</b> <span aria-hidden="true">→</span> <b class="worduse-right">${esc(hit.right)}</b>
        <span class="badge">${esc(hit.chapterTitle || "未命名章节")}</span>
        <span class="badge">本章 ${hit.count} 处</span>
        ${contextHtml}
        ${hit.count > contexts.length ? `<span class="insight-meta">本章共 ${hit.count} 处，上方显示前 ${contexts.length} 处上下文。</span>` : ""}
      </button>
      <div class="row wrap worduse-actions">
        <button class="btn small ghost" data-worduse-fix-one="${idx}">一键修正本处</button>
        <button class="btn small ghost" data-worduse-fix-all="${idx}">全书修正该词（共 ${totals.get(hit.wrong) || hit.count} 处）</button>
      </div>
    </div>`;
  }).join("");
  if (hits.length > WORDUSE_TYPO_CAP)
    html += `<p class="hint">错别字按章汇总共 ${hits.length} 条（${typos.totalHits} 处），仅显示前 ${WORDUSE_TYPO_CAP} 条；修正一批后重新扫描即可看到其余。</p>`;
  return html;
}
function renderWorduseResults() {
  const box = $("#worduseResults"); if (!box) return;
  const report = worduseState.report;
  const novel = activeNovel();
  if (!report || !novel || worduseState.novelId !== novel.id) { resetWorduse(); return; }
  const typos = report.typos || { hits: [], totalHits: 0, totalKinds: 0 };
  // 无正文：空状态，不显示高频/口头禅/时长的假数据；标题里的错别字仍可处理
  if (!report.totalWords) {
    box.innerHTML = `<div class="proof-ok">暂无正文，先写一章再来看用词报告。高频词组、口头禅密度与阅读时长需有正文后才能统计。</div>`
      + ((typos.hits || []).length ? `<p class="hint">不过章节标题里发现了疑似错别字，可先修正：</p>` + worduseTyposHtml(report) : "");
    bindWorduseActions(box);
    return;
  }
  const reading = report.readingTime || {};
  let html = `<div class="stats-grid worduse-summary">
      <div class="stat-chip"><b>${(report.totalWords || 0).toLocaleString()}</b><span>全书字数（正文）</span></div>
      <div class="stat-chip"><b>${typos.totalHits || 0}</b><span>疑似错别字（处）</span></div>
      <div class="stat-chip"><b>${typos.totalKinds || 0}</b><span>错别字种类</span></div>
      <div class="stat-chip"><b>${report.chapterCount || 0}</b><span>扫描章节（不含回收站）</span></div>
    </div>`;
  if (Array.isArray(report.hints) && report.hints.length)
    html += `<div class="worduse-hints">${report.hints.map(h => `<p class="hint">${esc(h)}</p>`).join("")}</div>`;
  html += worduseTyposHtml(report);
  // 高频词组榜
  const phrases = report.frequentPhrases || [];
  html += `<h4 class="proof-group-head">高频词组（2~4 字，出现 5 次以上）</h4>`;
  if (phrases.length) {
    html += `<p class="hint">点击词组可在全书正文中搜索定位，看看是不是重复用词。</p>
      <div class="phrase-list">${phrases.map((p, idx) => `
        <button class="phrase-chip worduse-chip" data-worduse-phrase="${idx}" title="在全书正文中搜索「${esc(p.phrase)}」" aria-label="高频词组「${esc(p.phrase)}」，全书 ${p.count} 次，分布 ${p.chapterCount} 章，点击搜索定位">${esc(p.phrase)} <b>×${p.count}</b> <small>· ${p.chapterCount} 章 · 每万字 ${p.per10k}</small></button>`).join("")}</div>`;
  } else {
    html += `<p class="hint">${report.totalWords < 100
      ? "正文不足 100 字，暂不统计高频词组（样本太少密度无意义），多写一些再扫。"
      : "没有出现 5 次以上的 2~4 字词组，重复用词不明显。"}</p>`;
  }
  // 口头禅密度榜：偏多及以上全显示，正常只显示密度最高的 5 个，其余折叠说明
  const catchphrases = report.catchphrases || [];
  html += `<h4 class="proof-group-head">口头禅密度（每万字次数）</h4>`;
  if (catchphrases.length) {
    const elevated = catchphrases.filter(c => c.level !== "正常");
    const normal = catchphrases.filter(c => c.level === "正常");
    const shown = [...elevated, ...normal.slice(0, 5)];
    html += shown.map(c => `
      <div class="worduse-catch-row">
        <b>${esc(c.word)}</b>
        <span>${c.count} 次 · 每万字 ${c.per10k}</span>
        <span class="badge worduse-level-${WORDUSE_LEVEL_CLASS[c.level] || "normal"}">${esc(c.level)}</span>
      </div>`).join("");
    html += `<p class="hint">分级：每万字 &lt;2 正常、2~5 偏多、5~10 过多、&gt;10 泛滥。${normal.length > 5
      ? `只显示偏多及以上与密度最高的 5 个正常词，其余 ${normal.length - 5} 个正常词未显示。`
      : "偏多及以上与正常词均已显示。"}</p>`;
  } else {
    html += `<p class="hint">未检出内置口头禅词表中的词。</p>`;
  }
  // 阅读时长
  html += `<h4 class="proof-group-head">阅读时长</h4>
    <div class="stats-grid worduse-summary">
      <div class="stat-chip"><b>${esc(worduseDuration(reading.silentMinutes))}</b><span>全书默读预计</span></div>
      <div class="stat-chip"><b>${esc(worduseDuration(reading.aloudMinutes))}</b><span>全书朗读预计</span></div>
      <div class="stat-chip"><b>${Math.round(reading.avgChapterWords || 0).toLocaleString()}</b><span>平均每章字数</span></div>
      <div class="stat-chip"><b>${esc(worduseDuration(reading.avgChapterSilentMinutes))}</b><span>平均每章默读</span></div>
    </div>
    <p class="hint">平均每章朗读${esc(worduseDuration(reading.avgChapterAloudMinutes))}；按默读 ${reading.silentPerMinute || 400} 字/分钟、朗读 ${reading.aloudPerMinute || 240} 字/分钟估算（共 ${reading.chapterCount || 0} 章，不含回收站）。</p>`;
  box.innerHTML = html;
  bindWorduseActions(box);
}
function bindWorduseActions(box) {
  const hitOf = b => {
    const hits = worduseState.report && worduseState.report.typos ? worduseState.report.typos.hits : [];
    return hits[Number(b.dataset.worduseJump != null ? b.dataset.worduseJump
      : b.dataset.worduseFixOne != null ? b.dataset.worduseFixOne : b.dataset.worduseFixAll)];
  };
  $$("[data-worduse-jump]", box).forEach(b => b.onclick = () => { const h = hitOf(b); if (h) jumpToWorduseHit(h); });
  $$("[data-worduse-fix-one]", box).forEach(b => b.onclick = () => { const h = hitOf(b); if (h) fixWorduseOne(h); });
  $$("[data-worduse-fix-all]", box).forEach(b => b.onclick = () => { const h = hitOf(b); if (h) fixWorduseAll(h); });
  $$("[data-worduse-phrase]", box).forEach(b => b.onclick = () => {
    const list = worduseState.report ? worduseState.report.frequentPhrases || [] : [];
    const p = list[Number(b.dataset.wordusePhrase)];
    if (p) wordusePhraseModal(p.phrase);
  });
}
// 按原始下标 + 章节 id 复核命中章节（扫描后被删/改序则返回 null，提示重扫）
function worduseChapterForHit(hit) {
  const novel = activeNovel();
  if (!novel || !hit || worduseState.novelId !== novel.id) return null;
  const chapter = (novel.chapters || [])[hit.chapterIndex];
  if (!chapter || isTrashed(chapter) || worduseState.chapterIds[hit.chapterIndex] !== chapter.id) return null;
  return { novel, chapter };
}
function countLiteral(text, needle) {
  if (!text || !needle) return 0;
  return String(text).split(needle).length - 1;
}
function jumpToWorduseHit(hit) {
  touchChapter(); // 当前章若是目标章，先同步编辑器最新正文再定位
  const found = worduseChapterForHit(hit);
  if (!found) return toast("该章节已变化（可能已移入回收站），请重新扫描");
  const { chapter } = found;
  const contentAt = String(chapter.content || "").indexOf(hit.wrong);
  const titleAt = String(chapter.title || "").indexOf(hit.wrong);
  if (!jumpToOriginalChapterIndex(hit.chapterIndex)) return;
  if (contentAt >= 0) {
    selectInEditor(contentAt, contentAt + hit.wrong.length); // 正文优先定位选中
  } else if (titleAt >= 0) {
    const titleEl = $("#chapterTitle"); // 只在标题里：选中标题中的错词
    if (titleEl) {
      titleEl.focus();
      if (titleEl.setSelectionRange) titleEl.setSelectionRange(titleAt, titleAt + hit.wrong.length);
    }
  } else {
    toast("该处错词已不在文中（可能已改过），请重新扫描");
  }
}
// 修正后同步编辑器/标题输入与字数基线（修正不计今日写作量），再保存重渲染并静默重扫
function afterWorduseFix(novel, activeContentChanged, message) {
  const chapter = activeChapter();
  if (chapter) {
    if ($("#editor")) $("#editor").value = chapter.content || "";
    if ($("#chapterTitle")) $("#chapterTitle").value = chapter.title || "";
    lastEditorWordCount = wordCount($("#editor") ? $("#editor").value : "");
    if (activeContentChanged) pushUndo("replace"); // 当前章正文修正可一步撤销
  }
  novel.updatedAt = Date.now();
  saveState(true); render();
  toast(message);
  runWorduse({ silent: true }); // 刷新扫描结果，避免对着旧命中重复修正
}
function fixWorduseOne(hit) {
  touchChapter();
  const found = worduseChapterForHit(hit);
  if (!found) return toast("该章节已变化（可能已移入回收站），请重新扫描");
  const { novel, chapter } = found;
  const inContent = countLiteral(chapter.content, hit.wrong);
  const inTitle = countLiteral(chapter.title, hit.wrong);
  if (!inContent && !inTitle) { toast("该处错词已不在文中（可能已改过），正在重新扫描"); runWorduse({ silent: true }); return; }
  const where = inContent ? "正文中" : "标题中"; // 与跳章定位一致：正文优先
  const bookTotal = liveChapters(novel).reduce((s, c) =>
    s + countLiteral(c.title, hit.wrong) + countLiteral(c.content, hit.wrong), 0);
  confirmModal("修正错别字",
    `将把「${chapter.title || "未命名章节"}」${where}的第一处「${hit.wrong}」改为「${hit.right}」（本章共 ${inContent + inTitle} 处，全书共 ${bookTotal} 处，其余不动）。修正前会自动为本章存历史快照，可在「历史」里恢复。确定修正吗？`,
    () => {
      touchChapter();
      const again = worduseChapterForHit(hit); // 确认期间数据若变化，重新复核再改
      if (!again) return toast("该章节已变化，未做修正，请重新扫描");
      const ch = again.chapter;
      const contentAt = String(ch.content || "").indexOf(hit.wrong);
      const titleAt = String(ch.title || "").indexOf(hit.wrong);
      if (contentAt < 0 && titleAt < 0) return toast("该处错词已不在文中，未做修正");
      addSnapshot(ch, true); // 先存快照（当前章取编辑器最新正文），再替换
      let activeContentChanged = false;
      if (contentAt >= 0) {
        ch.content = String(ch.content).slice(0, contentAt) + hit.right + String(ch.content).slice(contentAt + hit.wrong.length);
        activeContentChanged = ch.id === state.activeChapterId;
      } else {
        ch.title = String(ch.title).slice(0, titleAt) + hit.right + String(ch.title).slice(titleAt + hit.wrong.length);
      }
      ch.updatedAt = Date.now();
      afterWorduseFix(again.novel, activeContentChanged,
        `已修正 1 处：「${hit.wrong}」→「${hit.right}」（原稿已存历史快照）`);
    });
}
function fixWorduseAll(hit) {
  touchChapter();
  const novel = activeNovel();
  if (!novel || worduseState.novelId !== novel.id) return toast("作品已切换，请重新扫描");
  const planOf = () => liveChapters(novel).map(chapter => ({
    chapter,
    inTitle: countLiteral(chapter.title, hit.wrong),
    inContent: countLiteral(chapter.content, hit.wrong)
  })).filter(x => x.inTitle + x.inContent > 0);
  const plan = planOf();
  const total = plan.reduce((s, x) => s + x.inTitle + x.inContent, 0);
  if (!total) { toast("全书已找不到该错词（可能已改过），正在重新扫描"); runWorduse({ silent: true }); return; }
  const titleTotal = plan.reduce((s, x) => s + x.inTitle, 0);
  confirmModal("全书修正错别字",
    `将把全书 ${total} 处「${hit.wrong}」全部改为「${hit.right}」（涉及 ${plan.length} 章：标题 ${titleTotal} 处、正文 ${total - titleTotal} 处；回收站章节不改）。修正前会为每个受影响章节存历史快照，可在「历史」里恢复。确定修正吗？`,
    () => {
      touchChapter();
      if (!activeNovel() || activeNovel().id !== novel.id) return toast("作品已切换，未做修正");
      const fresh = planOf(); // 以确认时的最新正文为准重新计数
      const freshTotal = fresh.reduce((s, x) => s + x.inTitle + x.inContent, 0);
      if (!freshTotal) return toast("全书已找不到该错词，未做修正");
      fresh.forEach(x => addSnapshot(x.chapter, true)); // 先逐章存快照，再统一替换
      let activeContentChanged = false;
      fresh.forEach(x => {
        if (x.inTitle) x.chapter.title = String(x.chapter.title).split(hit.wrong).join(hit.right);
        if (x.inContent) {
          x.chapter.content = String(x.chapter.content).split(hit.wrong).join(hit.right);
          if (x.chapter.id === state.activeChapterId) activeContentChanged = true;
        }
        x.chapter.updatedAt = Date.now();
      });
      afterWorduseFix(novel, activeContentChanged,
        `已全书修正 ${freshTotal} 处「${hit.wrong}」→「${hit.right}」（${fresh.length} 章，原稿已存历史快照）`);
    });
}
// 高频词组全书搜索：按章列出正文命中（与词组统计口径一致，只查正文），点击跳章选中
function wordusePhraseModal(phrase) {
  const novel = activeNovel(); if (!novel || !phrase) return;
  touchChapter();
  const rows = [];
  (novel.chapters || []).forEach((chapter, index) => {
    if (!chapter || isTrashed(chapter)) return;
    const content = String(chapter.content || "");
    const count = countLiteral(content, phrase);
    if (!count) return;
    const at = content.indexOf(phrase);
    rows.push({
      index, chapterId: chapter.id, title: chapter.title || "未命名章节", count, at,
      before: content.slice(Math.max(0, at - 30), at).replace(/\s+/g, " "),
      after: content.slice(at + phrase.length, at + phrase.length + 50).replace(/\s+/g, " ")
    });
  });
  const total = rows.reduce((s, r) => s + r.count, 0);
  const cap = 100;
  const body = rows.length ? `
    <p class="hint">「${esc(phrase)}」在全书正文中共出现 ${total} 次，分布 ${rows.length} 章（回收站章不搜）。点击一章跳过去并选中首次出现处。</p>
    <div class="marker-list">${rows.slice(0, cap).map((r, i) => `
      <button class="insight-item" data-worduse-phrase-chapter="${i}" aria-label="「${esc(phrase)}」在${esc(r.title)}出现 ${r.count} 次，点击跳到该章">
        <span class="badge">${r.count} 次</span> <b>${esc(r.title)}</b>
        <span class="insight-context">…${esc(r.before)}<mark class="worduse-mark">${esc(phrase)}</mark>${esc(r.after)}…</span>
      </button>`).join("")}</div>
    ${rows.length > cap ? `<p class="hint">仅显示前 ${cap} 章，共 ${rows.length} 章。</p>` : ""}`
    : `<p class="hint">全书正文中没有找到「${esc(phrase)}」（可能已改过），请重新扫描。</p>`;
  openModal(`全书搜索「${phrase}」`, body, [
    { label: "复制词组", onClick: () => copyText(phrase, "已复制：" + phrase) },
    { label: "关闭", primary: true, onClick: closeModal }
  ]);
  $$("[data-worduse-phrase-chapter]").forEach(b => b.onclick = () => {
    const r = rows[Number(b.dataset.wordusePhraseChapter)]; if (!r) return;
    closeModal();
    const chapter = (novel.chapters || [])[r.index];
    if (!chapter || isTrashed(chapter) || chapter.id !== r.chapterId)
      return toast("该章节已变化，请重新扫描");
    if (jumpToOriginalChapterIndex(r.index)) {
      const at = String(chapter.content || "").indexOf(phrase);
      if (at >= 0) selectInEditor(at, at + phrase.length);
    }
  });
}

/* ---------- 叙事体检（narrative-tools） ----------
   与健康检查/用词检查分工：这里查叙事结构——视角漂移（剔除对话后按人称判定）、
   场景切分（分隔行识别）、章节标题编号。传完整章节数组扫描：模块内部排除回收站，
   各 issue/drift 的 chapterIndex 为 novel.chapters 原始下标，扫描时同步保存下标→章节 id
   映射，点击按 id 复核，章节被删/改序后提示重扫。只读扫描，绝不自动改稿；
   标题问题不提供自动修正，批量重排章号引导用目录「章节编号」（预览确认后应用）。 */
const NARRATIVE_LIST_CAP = 50; // 漂移/场景每组/标题列表最多渲染条数，防大书卡顿（均标注总数）
const NARRATIVE_SEVERITIES = [
  { key: "high", label: "高", desc: "建议优先处理" },
  { key: "medium", label: "中", desc: "多半影响阅读节奏" },
  { key: "low", label: "低", desc: "风格提示，可按需忽略" }
];
const NARRATIVE_SCENE_LABELS = {
  "long-chapter-no-separator": "无分隔超长章",
  "long-scene": "超长场景",
  "fragment-scene": "碎片场景"
};
const NARRATIVE_TITLE_LABELS = {
  "duplicate-title": "标题重复",
  "duplicate-number": "章号重复",
  "out-of-order": "章号倒序",
  "number-gap": "章号跳号",
  "unnumbered": "缺章号",
  "invalid-number": "章号异常",
  "empty-title": "空标题",
  "title-too-long": "标题过长",
  "title-format": "标题格式"
};
const narrativeState = { novelId: null, report: null, chapterIds: [], scanning: false, token: 0 };
function resetNarrative() {
  narrativeState.novelId = null; narrativeState.report = null; narrativeState.chapterIds = [];
  narrativeState.scanning = false; narrativeState.token++; // 作废进行中的扫描回调
  const btn = $("#btnNarrative");
  if (btn) { btn.disabled = false; btn.textContent = "扫描全书"; }
  const box = $("#narrativeResults");
  if (box) box.innerHTML = `<p class="hint">尚未扫描。点「扫描全书」检查全部未删章节的视角、场景与标题。</p>`;
}
function runNarrative() {
  const novel = activeNovel(); if (!novel) return;
  if (!narrativeReport) return toast("叙事体检模块未加载，请刷新页面后重试");
  if (narrativeState.scanning) return; // 扫描中防重复点（按钮同时禁用）
  touchChapter(); // 以编辑器最新正文为准
  const btn = $("#btnNarrative");
  const token = ++narrativeState.token;
  narrativeState.scanning = true;
  if (btn) { btn.disabled = true; btn.textContent = "扫描中…"; }
  // 延后一帧执行：让「扫描中」状态先绘制出来，大书扫描也不冻住点击反馈
  setTimeout(() => {
    if (token !== narrativeState.token) return; // 已被切书重置作废
    narrativeState.scanning = false;
    if (btn) { btn.disabled = false; btn.textContent = "扫描全书"; }
    const current = activeNovel();
    if (!current || current.id !== novel.id) { resetNarrative(); return; }
    let report;
    try { report = narrativeReport(novel.chapters || []); } // 整表传入：内部排除回收站，下标为原始下标
    catch (err) { return toast("叙事体检失败：" + (err && err.message ? err.message : err)); }
    narrativeState.novelId = novel.id;
    narrativeState.report = report;
    narrativeState.chapterIds = (novel.chapters || []).map(c => c && c.id);
    renderNarrativeResults();
    const n = report && report.summary ? report.summary.issueCount : 0;
    toast(n ? `叙事体检完成：共 ${n} 处问题（视角漂移/场景/标题）` : "叙事体检完成：未发现明显问题");
  }, 0);
}
function narrativePovLabel(pov) {
  return (NARRATIVE_POV_LABELS && NARRATIVE_POV_LABELS[pov]) || pov || "无法判定";
}
function narrativePovHtml(pov) {
  const summary = pov.summary || {};
  const byPov = summary.byPov || {};
  let html = `<h4 class="proof-group-head">叙事视角</h4>`;
  if (pov.mainPov) {
    html += `<p class="narrative-pov-row">全书主视角 <span class="badge narrative-main">${esc(narrativePovLabel(pov.mainPov))}</span>
      <span class="badge">第一人称 ${byPov.first || 0} 章</span>
      <span class="badge">第三人称 ${byPov.third || 0} 章</span>
      <span class="badge">视角混杂 ${byPov.mixed || 0} 章</span>
      <span class="badge">无法判定 ${byPov.unknown || 0} 章</span></p>`;
  } else if (!summary.eligibleCount) {
    // 短书/信号太弱：如实说明，不给假主视角
    html += `<p class="hint">暂无法判定全书主视角：各章正文较短（单章不足 200 字不参与判定）或叙述人称信号太弱，多写几章后再扫。当前分布：第一人称 ${byPov.first || 0} 章、第三人称 ${byPov.third || 0} 章、视角混杂 ${byPov.mixed || 0} 章、无法判定 ${byPov.unknown || 0} 章。</p>`;
  } else {
    html += `<p class="hint">暂无法判定全书主视角：各章视角分布接近（第一人称 ${byPov.first || 0} 章、第三人称 ${byPov.third || 0} 章、视角混杂 ${byPov.mixed || 0} 章、无法判定 ${byPov.unknown || 0} 章），若非多视角写法建议检查人称使用。</p>`;
  }
  if (summary.skippedCount)
    html += `<p class="hint">其中 ${summary.skippedCount} 章正文不足 200 字，未参与视角判定（对话已剔除，只看叙述文本）。</p>`;
  const drift = pov.driftChapters || [];
  if (drift.length) {
    html += drift.slice(0, NARRATIVE_LIST_CAP).map(d => `
      <button class="insight-item narrative-item" data-narrative-jump="${d.chapterIndex}" aria-label="视角漂移，${esc(d.chapterTitle || "未命名章节")}判定为${esc(narrativePovLabel(d.pov))}，与全书主视角${esc(narrativePovLabel(pov.mainPov))}不一致，点击跳到该章">
        <span class="badge warn">视角漂移</span>
        <b>${esc(d.chapterTitle || "未命名章节")}</b>
        <span class="badge">${esc(narrativePovLabel(d.pov))}</span>
        <span class="insight-meta">叙述文本中「我」类 ${d.firstCount || 0} 处 ·「他/她/它」类 ${d.thirdCount || 0} 处${d.secondCount ? ` ·「你」类 ${d.secondCount} 处` : ""} · 本章 ${(d.words || 0).toLocaleString()} 字</span>
      </button>`).join("");
    if (drift.length > NARRATIVE_LIST_CAP)
      html += `<p class="hint">视角漂移共 ${drift.length} 章，仅显示前 ${NARRATIVE_LIST_CAP} 章；处理一批后重新扫描即可看到其余。</p>`;
  } else if (pov.mainPov === "first" || pov.mainPov === "third") {
    html += `<div class="proof-ok">🎉 未发现视角漂移：可判定章节的叙事视角与全书主视角（${esc(narrativePovLabel(pov.mainPov))}）一致。</div>`;
  } else if (pov.mainPov === "mixed") {
    html += `<p class="hint">全书以视角混杂为主（疑似多视角或人称混用），不按单一主视角报漂移；若非有意多视角，建议逐章统一人称。</p>`;
  }
  return html;
}
function narrativeSceneHtml(scene) {
  const summary = scene.summary || {};
  const issues = scene.issues || [];
  let html = `<h4 class="proof-group-head">场景切分</h4>
    <div class="stats-grid narrative-summary">
      <div class="stat-chip"><b>${summary.totalScenes || 0}</b><span>全书场景总数</span></div>
      <div class="stat-chip"><b>${Math.round(summary.avgSceneWords || 0).toLocaleString()}</b><span>平均场景字数</span></div>
      <div class="stat-chip"><b>${(summary.longestSceneWords || 0).toLocaleString()}</b><span>最长场景字数</span></div>
      <div class="stat-chip"><b>${summary.separatorCount || 0}</b><span>场景分隔行</span></div>
    </div>`;
  if (!issues.length) {
    html += `<div class="proof-ok">🎉 场景切分未发现问题：没有无分隔超长章、超长场景或碎片场景。</div>`;
    return html;
  }
  for (const sev of NARRATIVE_SEVERITIES) {
    const group = issues.filter(i => i.severity === sev.key);
    if (!group.length) continue;
    html += `<h4 class="proof-group-head">${sev.label}严重程度（${group.length}）<span class="hint"> · ${sev.desc}</span></h4>`;
    html += group.slice(0, NARRATIVE_LIST_CAP).map(issue => `
      <button class="insight-item narrative-item" data-narrative-jump="${issue.chapterIndex}" aria-label="场景问题，${sev.label}严重程度，${esc(NARRATIVE_SCENE_LABELS[issue.type] || issue.type)}，${esc(issue.message || "")}，点击跳到该章">
        <span class="badge sev-${sev.key}">${sev.label}</span>
        <span class="badge">${esc(NARRATIVE_SCENE_LABELS[issue.type] || issue.type || "场景问题")}</span>
        <b>${esc(issue.chapterTitle || "未命名章节")}</b>
        <span class="insight-context">${esc(issue.message || "")}</span>
      </button>`).join("");
    if (group.length > NARRATIVE_LIST_CAP)
      html += `<p class="hint">本组场景问题共 ${group.length} 条，仅显示前 ${NARRATIVE_LIST_CAP} 条；处理一批后重新扫描即可看到其余。</p>`;
  }
  return html;
}
function narrativeTitleHtml(title) {
  const issues = title.issues || [];
  const missing = title.missingNumbers || [];
  let html = `<h4 class="proof-group-head">章节标题</h4>
    <p class="hint">编号章 ${title.numberedCount || 0} 章 · 特殊章（序章/番外等）${title.specialCount || 0} 章 · 最大章号 ${title.maxChapterNumber != null ? title.maxChapterNumber : "暂无"}${missing.length ? ` · 缺号 ${missing.length} 个` : ""}。标题问题只报告、不自动修正；批量重排章号可用目录下方的「🔢 章节编号」（预览确认后才应用）。</p>`;
  if (!issues.length) {
    html += `<div class="proof-ok">🎉 章节标题未发现问题：无重复、跳号、倒序、缺号或空标题。</div>`;
    return html;
  }
  html += issues.slice(0, NARRATIVE_LIST_CAP).map(issue => {
    const label = NARRATIVE_TITLE_LABELS[issue.type] || issue.type || "标题问题";
    const sev = NARRATIVE_SEVERITIES.find(s => s.key === issue.severity) || NARRATIVE_SEVERITIES[2];
    let extra = "";
    if (issue.type === "number-gap" && missing.length) {
      const shown = missing.slice(0, 50);
      extra = `<span class="insight-meta">缺失章号：${shown.join("、")}${missing.length > shown.length ? ` 等共 ${missing.length} 个` : ""}（无对应章节可跳，请核对目录是否漏章）</span>`;
    }
    const inner = `<span class="badge sev-${sev.key}">${sev.label}</span>
        <span class="badge">${esc(label)}</span>
        <b>${esc(issue.chapterTitle || (issue.chapterIndex != null ? "未命名章节" : "全书"))}</b>
        <span class="insight-context">${esc(issue.message || "")}</span>${extra}`;
    // 跳号是全书级问题（无 chapterIndex），只展示缺号清单不可点；其余点击跳章
    return issue.chapterIndex != null
      ? `<button class="insight-item narrative-item" data-narrative-jump="${issue.chapterIndex}" aria-label="标题问题，${sev.label}严重程度，${esc(label)}，${esc(issue.message || "")}，点击跳到该章">${inner}</button>`
      : `<div class="insight-item narrative-item outline-static">${inner}</div>`;
  }).join("");
  if (issues.length > NARRATIVE_LIST_CAP)
    html += `<p class="hint">标题问题共 ${issues.length} 条，仅显示前 ${NARRATIVE_LIST_CAP} 条；处理一批后重新扫描即可看到其余。</p>`;
  return html;
}
function renderNarrativeResults() {
  const box = $("#narrativeResults"); if (!box) return;
  const report = narrativeState.report;
  const novel = activeNovel();
  if (!report || !novel || narrativeState.novelId !== novel.id) { resetNarrative(); return; }
  const summary = report.summary || {};
  // 空书：无未删章节，不显示任何统计假数据
  if (!summary.chapterCount) {
    box.innerHTML = `<div class="proof-ok">暂无未删章节，先写一章再来做叙事体检。视角、场景与标题检查都需要有章节后才能进行。</div>`;
    return;
  }
  const pov = report.pov || {}, scene = report.scene || {}, title = report.title || {};
  const totalWords = (pov.summary && pov.summary.totalWords) || 0;
  let html = `<div class="stats-grid narrative-summary">
      <div class="stat-chip"><b>${summary.chapterCount || 0}</b><span>扫描章节（不含回收站）</span></div>
      <div class="stat-chip"><b>${esc(summary.mainPov ? narrativePovLabel(summary.mainPov) : "无法判定")}</b><span>全书主视角</span></div>
      <div class="stat-chip"><b>${summary.driftCount || 0}</b><span>视角漂移章</span></div>
      <div class="stat-chip"><b>${summary.issueCount || 0}</b><span>问题总数（漂移+场景+标题）</span></div>
    </div>`;
  if (Array.isArray(report.hints) && report.hints.length)
    html += `<div class="narrative-hints">${report.hints.map(h => `<p class="hint">${esc(h)}</p>`).join("")}</div>`;
  if (!totalWords) {
    // 无正文：视角/场景无从判定，不显示假数据；标题问题是真实数据，仍列出
    html += `<div class="proof-ok">暂无正文，先写一章再看视角与场景报告。下方仅列出章节标题的检查结果。</div>`;
    html += narrativeTitleHtml(title);
  } else {
    html += narrativePovHtml(pov);
    html += narrativeSceneHtml(scene);
    html += narrativeTitleHtml(title);
  }
  box.innerHTML = html;
  bindNarrativeActions(box);
}
function bindNarrativeActions(box) {
  $$("[data-narrative-jump]", box).forEach(b => b.onclick = () => jumpToNarrativeChapter(Number(b.dataset.narrativeJump)));
}
// 按原始下标 + 章节 id 复核后跳章（扫描后被删/改序则提示重扫，绝不跳错章）
function jumpToNarrativeChapter(index) {
  const novel = activeNovel();
  if (!novel || narrativeState.novelId !== novel.id) return toast("作品已切换，请重新扫描");
  const chapter = (novel.chapters || [])[index];
  if (!chapter || isTrashed(chapter) || narrativeState.chapterIds[index] !== chapter.id)
    return toast("该章节已变化（可能已移入回收站），请重新扫描");
  jumpToOriginalChapterIndex(index);
}

/* ---------- 开头钩子 / 情绪曲线 / 章纲落实（storycheck-tools） ----------
   叙事体检区的三个新子区块，与视角/场景/标题并列，独立按钮触发一次扫描出三项结果。
   传完整章节数组：模块内部排除回收站，chapterIndex 为原始下标，扫描时同步保存
   下标→章节 id 映射，点击按 id 复核跳章。启发式估算（开头分类/情绪词典密度/
   章纲关键词命中），文案明示仅供参考；只读扫描，绝不改稿。 */
const STORYCHECK_LIST_CAP = 50; // 各列表最多渲染条数，防大书卡顿（均标注总数）
const STORYCHECK_OPENING_ORDER = ["dialogue", "question", "action", "memory", "scenery", "plain"];
const STORYCHECK_EMOTIONS = [
  { key: "joy", label: "喜悦" }, { key: "warmth", label: "温情" },
  { key: "anger", label: "愤怒" }, { key: "sorrow", label: "悲伤" },
  { key: "fear", label: "恐惧" }, { key: "surprise", label: "惊讶" },
  { key: "none", label: "无明显情绪" }
];
const storycheckState = { novelId: null, report: null, chapterIds: [], scanning: false, token: 0 };
function resetStorycheck() {
  storycheckState.novelId = null; storycheckState.report = null; storycheckState.chapterIds = [];
  storycheckState.scanning = false; storycheckState.token++; // 作废进行中的扫描回调
  const btn = $("#btnStorycheck");
  if (btn) { btn.disabled = false; btn.textContent = "扫描开头 / 情绪 / 章纲"; }
  const box = $("#storycheckResults");
  if (box) box.innerHTML = `<p class="hint">尚未扫描。点「扫描开头 / 情绪 / 章纲」检查全部未删章节的开头钩子、情绪曲线与章纲落实（启发式估算，仅供参考）。</p>`;
}
function runStorycheck() {
  const novel = activeNovel(); if (!novel) return;
  if (!storycheckReport) return toast("开头/情绪/章纲模块未加载，请刷新页面后重试");
  if (storycheckState.scanning) return; // 扫描中防重复点（按钮同时禁用）
  touchChapter(); // 以编辑器最新正文与章纲为准
  const btn = $("#btnStorycheck");
  const token = ++storycheckState.token;
  storycheckState.scanning = true;
  if (btn) { btn.disabled = true; btn.textContent = "扫描中…"; }
  // 延后一帧执行：让「扫描中」状态先绘制出来，大书扫描也不冻住点击反馈
  setTimeout(() => {
    if (token !== storycheckState.token) return; // 已被切书重置作废
    storycheckState.scanning = false;
    if (btn) { btn.disabled = false; btn.textContent = "扫描开头 / 情绪 / 章纲"; }
    const current = activeNovel();
    if (!current || current.id !== novel.id) { resetStorycheck(); return; }
    let report;
    try { report = storycheckReport(novel.chapters || []); } // 整表传入：内部排除回收站，下标为原始下标
    catch (err) { return toast("开头/情绪/章纲扫描失败：" + (err && err.message ? err.message : err)); }
    storycheckState.novelId = novel.id;
    storycheckState.report = report;
    storycheckState.chapterIds = (novel.chapters || []).map(c => c && c.id);
    renderStorycheckResults();
    const n = report && report.summary ? report.summary.issueCount : 0;
    toast(n ? `扫描完成：共 ${n} 处提醒（开头/情绪/章纲，仅供参考）` : "扫描完成：开头、情绪与章纲未发现明显问题");
  }, 0);
}
function storycheckOpeningLabel(type) {
  return (STORYCHECK_OPENING_LABELS && STORYCHECK_OPENING_LABELS[type]) || type || "平铺直叙";
}
function storycheckEmotionLabel(key) {
  return (STORYCHECK_EMOTION_LABELS && STORYCHECK_EMOTION_LABELS[key]) || key || "无明显情绪";
}
function storycheckCapNote(total, what) {
  return total > STORYCHECK_LIST_CAP
    ? `<p class="hint">${what}共 ${total} 条，仅显示前 ${STORYCHECK_LIST_CAP} 条；处理一批后重新扫描即可看到其余。</p>` : "";
}
function storycheckOpeningHtml(opening) {
  const rows = opening.chapters || [];
  const dist = opening.distribution || {};
  const issues = opening.issues || [];
  const slow = issues.filter(i => i.type === "slow-opening");
  const runs = issues.filter(i => i.type === "same-opening-run");
  let html = `<h4 class="proof-group-head">开头钩子</h4>
    <p class="narrative-pov-row">${STORYCHECK_OPENING_ORDER.map(t =>
      `<span class="badge">${esc(storycheckOpeningLabel(t))} ${dist[t] || 0} 章</span>`).join("")}</p>`;
  if (slow.length) {
    html += `<p class="hint">慢热开头 ${slow.length} 章（景物/平铺开头且第一句对话出现太晚，或景物开头全章无对话），点击跳章：</p>`;
    html += slow.slice(0, STORYCHECK_LIST_CAP).map(issue => `
      <button class="insight-item narrative-item" data-storycheck-jump="${issue.chapterIndex}" aria-label="慢热开头，${esc(issue.chapterTitle || "未命名章节")}，${esc(storycheckOpeningLabel(issue.openingType))}，${issue.firstDialogueAt == null ? "全章无对话" : "第一句对话在第 " + issue.firstDialogueAt + " 字处"}，点击跳到该章">
        <span class="badge warn">慢热开头</span>
        <b>${esc(issue.chapterTitle || "未命名章节")}</b>
        <span class="badge">${esc(storycheckOpeningLabel(issue.openingType))}</span>
        <span class="insight-meta">${issue.firstDialogueAt == null ? "全章无对话" : `第一句对话在第 ${issue.firstDialogueAt} 字处`}</span>
        <span class="insight-context">${esc(issue.message || "")}</span>
      </button>`).join("");
    html += storycheckCapNote(slow.length, "慢热开头");
  }
  if (runs.length) {
    html += runs.slice(0, STORYCHECK_LIST_CAP).map(issue => `
      <button class="insight-item narrative-item" data-storycheck-jump="${issue.fromIndex != null ? issue.fromIndex : issue.chapterIndex}" aria-label="连续同型开头，点击跳到区间首章">
        <span class="badge warn">同型连排</span>
        <span class="badge">${esc(storycheckOpeningLabel(issue.openingType))} × ${issue.length || 0} 章</span>
        <span class="insight-context">${esc(issue.message || "")}</span>
      </button>`).join("");
    html += storycheckCapNote(runs.length, "同型连排");
  }
  if (!slow.length && !runs.length)
    html += `<div class="proof-ok">🎉 开头钩子未发现明显问题：没有慢热开头，也没有连续同型开章。</div>`;
  // 逐章开头类型：默认折叠，展开后点击任一章跳章；上限渲染防大书卡顿
  html += `<details class="storycheck-details"><summary>逐章开头类型（共 ${rows.length} 章${rows.length > STORYCHECK_LIST_CAP ? `，仅显示前 ${STORYCHECK_LIST_CAP} 章` : ""}，点击跳章）</summary>` +
    rows.slice(0, STORYCHECK_LIST_CAP).map(row => `
      <button class="insight-item narrative-item" data-storycheck-jump="${row.chapterIndex}" aria-label="${esc(row.chapterTitle || "未命名章节")}，${esc(row.typeLabel || storycheckOpeningLabel(row.type))}，点击跳到该章">
        <span class="badge">${esc(row.typeLabel || storycheckOpeningLabel(row.type))}</span>
        <b>${esc(row.chapterTitle || "未命名章节")}</b>
        <span class="insight-meta">${row.firstDialogueAt == null ? "全章无对话" : `第一句对话在第 ${row.firstDialogueAt} 字处`} · 本章 ${(row.words || 0).toLocaleString()} 字</span>
        ${row.openingPreview ? `<span class="insight-context">${esc(row.openingPreview)}</span>` : ""}
      </button>`).join("") +
    `</details>`;
  return html;
}
function storycheckEmotionHtml(emotion) {
  const rows = emotion.chapters || [];
  const dist = emotion.distribution || {};
  const issues = emotion.issues || [];
  let html = `<h4 class="proof-group-head">情绪曲线</h4>
    <p class="hint">按六类情绪词典在每章的密度估算主导情绪与强度（0–100），仅供参考：反讽、克制写法或词典外表达可能判不准。柱子悬停看章名/情绪/强度，点击跳章；情绪平淡只判 500 字以上的章节。</p>
    <div class="rhythm-legend" aria-hidden="true">${STORYCHECK_EMOTIONS.map(e =>
      `<span><i class="rhythm-swatch storycheck-emotion-${e.key}"></i>${e.label} ${dist[e.key] || 0} 章</span>`).join("")}</div>`;
  // 逐章情绪条：章多时容器横向滚动，页面本身不溢出
  html += `<div class="rhythm-scroll"><div class="rhythm-bars" role="group" aria-label="逐章情绪条，点击跳到该章">` +
    rows.map((row, i) => {
      const key = STORYCHECK_EMOTIONS.some(e => e.key === row.dominant) ? row.dominant : "none";
      const title = row.chapterTitle || "未命名章节";
      const height = Math.max(4, Math.min(100, row.intensity || 0));
      return `<button class="rhythm-bar" data-storycheck-jump="${row.chapterIndex}" title="${esc(title)} · ${esc(row.dominantLabel || storycheckEmotionLabel(key))} · 强度 ${row.intensity || 0} · ${(row.words || 0).toLocaleString()} 字，点击跳章" aria-label="第 ${i + 1} 章 ${esc(title)}，主导情绪${esc(row.dominantLabel || storycheckEmotionLabel(key))}，强度 ${row.intensity || 0}，点击跳到该章"><span class="rhythm-bar-track"><i class="rhythm-fill storycheck-emotion-${key}" style="height:${height}%"></i></span><span class="rhythm-bar-score">${row.intensity || 0}</span><span class="rhythm-bar-no">${i + 1}</span></button>`;
    }).join("") +
    `</div></div>`;
  if (rows.length > 24)
    html += `<p class="hint">共 ${rows.length} 章，情绪条可横向滑动查看；柱下数字为强度与未删章序号。</p>`;
  if (!issues.length) {
    html += `<div class="proof-ok">🎉 情绪分布未发现明显问题：没有情绪平淡章，也没有连续多章同一主导情绪。</div>`;
  } else {
    html += `<p class="hint">情绪提醒 ${issues.length} 条，点击跳章：</p>`;
    html += issues.slice(0, STORYCHECK_LIST_CAP).map(issue => `
      <button class="insight-item narrative-item" data-storycheck-jump="${issue.type === "same-emotion-run" && issue.fromIndex != null ? issue.fromIndex : issue.chapterIndex}" aria-label="${issue.type === "flat-emotion" ? "情绪平淡" : "情绪单调连排"}，点击跳到该章">
        <span class="badge warn">${issue.type === "flat-emotion" ? "情绪平淡" : "单调连排"}</span>
        ${issue.type === "flat-emotion"
          ? `<b>${esc(issue.chapterTitle || "未命名章节")}</b><span class="insight-meta">情绪词总密度 ${issue.totalDensity != null ? issue.totalDensity : 0}/千字 · 本章 ${(issue.words || 0).toLocaleString()} 字</span>`
          : `<span class="badge">${esc(storycheckEmotionLabel(issue.dominant))} × ${issue.length || 0} 章</span>`}
        <span class="insight-context">${esc(issue.message || "")}</span>
      </button>`).join("");
    html += storycheckCapNote(issues.length, "情绪提醒");
  }
  return html;
}
function storycheckOutlineHtml(outline) {
  const summary = outline.summary || {};
  const rows = outline.chapters || [];
  const byIndex = new Map(rows.map(r => [r.chapterIndex, r]));
  const coverage = Math.round((summary.outlineCoverage || 0) * 100);
  const avg = summary.avgFulfillment != null ? Math.round(summary.avgFulfillment * 100) + "%" : "暂无";
  let html = `<h4 class="proof-group-head">章纲落实</h4>
    <div class="stats-grid narrative-summary">
      <div class="stat-chip"><b>${coverage}%</b><span>章纲覆盖率（${summary.outlineChapters || 0}/${summary.totalChapters || 0} 章）</span></div>
      <div class="stat-chip"><b>${avg}</b><span>平均落实度（已判定 ${summary.judgedChapters || 0} 章）</span></div>
      <div class="stat-chip"><b>${(summary.lowFulfillmentChapters || []).length} 章</b><span>低落实章（低于五成）</span></div>
      <div class="stat-chip"><b>${(summary.unwrittenChapters || []).length} 章</b><span>有章纲未写正文</span></div>
    </div>
    <p class="hint">落实度按章纲要点的关键词在正文中是否出现估算，仅供参考：换说法写了但关键词没命中可能被低估，改纲后请同步章纲再扫。</p>`;
  if (!summary.outlineChapters) {
    html += `<div class="proof-ok">本书还没有章纲，章纲落实无从判定。写前列要点更容易把控节奏与伏笔：在写作台展开「本章章纲 / 摘要」逐章填写，或到 AI 助手用「AI 章节计划」批量生成带章纲的草稿章，填好后再扫这里。</div>`;
    return html;
  }
  const low = summary.lowFulfillmentChapters || [];
  if (low.length) {
    html += `<p class="hint">低落实章 ${low.length} 章，点击跳章核对未落实要点：</p>`;
    html += low.slice(0, STORYCHECK_LIST_CAP).map(item => {
      const row = byIndex.get(item.chapterIndex) || {};
      const unfulfilled = (row.points || []).filter(p => !p.fulfilled);
      const shown = unfulfilled.slice(0, 5);
      const pointsHtml = shown.length
        ? `<span class="storycheck-points">${shown.map(p =>
            `<span class="storycheck-point">未落实：${esc(p.text || "")}${(p.missingKeywords || []).length ? `（缺失关键词：${esc(p.missingKeywords.join("、"))}）` : ""}</span>`).join("")}${unfulfilled.length > shown.length ? `<span class="storycheck-point">…另有 ${unfulfilled.length - shown.length} 个未落实要点</span>` : ""}</span>`
        : "";
      return `
      <button class="insight-item narrative-item" data-storycheck-jump="${item.chapterIndex}" aria-label="章纲低落实，${esc(item.chapterTitle || "未命名章节")}，落实度 ${Math.round((item.fulfillmentRate || 0) * 100)}%，点击跳到该章">
        <span class="badge warn">落实度 ${Math.round((item.fulfillmentRate || 0) * 100)}%</span>
        <b>${esc(item.chapterTitle || "未命名章节")}</b>
        ${pointsHtml}
      </button>`;
    }).join("");
    html += storycheckCapNote(low.length, "低落实章");
  }
  const unwritten = summary.unwrittenChapters || [];
  if (unwritten.length) {
    html += `<p class="hint">有章纲未写正文 ${unwritten.length} 章（正文不足 100 字），点「去写」跳到该章按要点展开：</p>`;
    html += unwritten.slice(0, STORYCHECK_LIST_CAP).map(item => {
      const row = byIndex.get(item.chapterIndex) || {};
      const pointCount = (row.points || []).length;
      return `
      <button class="insight-item narrative-item" data-storycheck-jump="${item.chapterIndex}" aria-label="有章纲未写正文，${esc(item.chapterTitle || "未命名章节")}，点击去写该章">
        <span class="badge narrative-main">去写</span>
        <b>${esc(item.chapterTitle || "未命名章节")}</b>
        <span class="insight-meta">正文 ${(item.words || 0).toLocaleString()} 字${pointCount ? ` · 章纲 ${pointCount} 个要点` : ""}</span>
      </button>`;
    }).join("");
    html += storycheckCapNote(unwritten.length, "未写章");
  }
  if (!low.length && !unwritten.length) {
    html += summary.judgedChapters
      ? `<div class="proof-ok">🎉 章纲落实未发现明显问题：已判定章节落实度均达五成以上，也没有列了章纲却未写的章。</div>`
      : `<p class="hint">已有章纲，但暂无可判定章节：章纲太短提不出要点，或正文还没写够。把章纲写成具体要点（如「沈青潜入藏经阁偷残卷」）后再扫。</p>`;
  }
  return html;
}
function renderStorycheckResults() {
  const box = $("#storycheckResults"); if (!box) return;
  const report = storycheckState.report;
  const novel = activeNovel();
  if (!report || !novel || storycheckState.novelId !== novel.id) { resetStorycheck(); return; }
  const summary = report.summary || {};
  // 空书：无未删章节，不显示任何统计假数据
  if (!summary.chapterCount) {
    box.innerHTML = `<div class="proof-ok">暂无未删章节，先写一章再来查开头钩子、情绪曲线与章纲落实。</div>`;
    return;
  }
  const opening = report.opening || {}, emotion = report.emotion || {}, outline = report.outline || {};
  const totalWords = (opening.chapters || []).reduce((s, r) => s + (r.words || 0), 0);
  let html = `<div class="stats-grid narrative-summary">
      <div class="stat-chip"><b>${summary.chapterCount || 0}</b><span>扫描章节（不含回收站）</span></div>
      <div class="stat-chip"><b>${summary.slowOpeningCount || 0} 章</b><span>慢热开头</span></div>
      <div class="stat-chip"><b>${summary.flatEmotionCount || 0} 章</b><span>情绪平淡章</span></div>
      <div class="stat-chip"><b>${summary.issueCount || 0}</b><span>提醒总数（开头+情绪+章纲）</span></div>
    </div>`;
  if (Array.isArray(report.hints) && report.hints.length)
    html += `<div class="narrative-hints">${report.hints.map(h => `<p class="hint">${esc(h)}</p>`).join("")}</div>`;
  if (!totalWords) {
    // 无正文：开头/情绪无从判定，不显示假分布；章纲落实（未写清单/引导）是真实数据，仍列出
    html += `<div class="proof-ok">暂无正文，先写一章再看开头钩子与情绪曲线。下方仅列出章纲落实的检查结果。</div>`;
    html += storycheckOutlineHtml(outline);
  } else {
    html += storycheckOpeningHtml(opening);
    html += storycheckEmotionHtml(emotion);
    html += storycheckOutlineHtml(outline);
  }
  box.innerHTML = html;
  $$("[data-storycheck-jump]", box).forEach(b => b.onclick = () => jumpToStorycheckChapter(Number(b.dataset.storycheckJump)));
}
// 按原始下标 + 章节 id 复核后跳章（扫描后被删/改序则提示重扫，绝不跳错章）
function jumpToStorycheckChapter(index) {
  const novel = activeNovel();
  if (!novel || storycheckState.novelId !== novel.id) return toast("作品已切换，请重新扫描");
  const chapter = (novel.chapters || [])[index];
  if (!chapter || isTrashed(chapter) || storycheckState.chapterIds[index] !== chapter.id)
    return toast("该章节已变化（可能已移入回收站），请重新扫描");
  jumpToOriginalChapterIndex(index);
}

/* ---------- 人物出场矩阵 / 章节字数体检（cast-tools） ----------
   洞察页合并区块：一次扫描同时算出场矩阵与字数体检，两项结果各带「复制报告」。
   传完整章节数组 + 设定卡：模块内部排除回收站，chapterIndex 为原始下标，
   扫描时同步保存下标→章节 id 映射，点击格子/柱子/清单按 id 复核跳章。
   提及只数正文（含别名归一）；只读扫描，绝不改稿；切书自动重置。 */
const CAST_LIST_CAP = 50; // 人物列表 / 异常清单最多渲染条数（均标注总数）
const CAST_GRID_ROW_CAP = 30; // 逐章出场格子最多渲染人数（按出场率取前 N 并标注）
const CAST_GRID_COL_CAP = 160; // 格子条最多渲染章数（取前 N 章并标注，防大书卡顿）
const CAST_BAR_CAP = 300; // 字数柱最多渲染章数（取前 N 章并标注）
const castState = { novelId: null, matrix: null, wordStats: null, chapterIds: [], scanning: false, token: 0 };
function resetCast() {
  castState.novelId = null; castState.matrix = null; castState.wordStats = null;
  castState.chapterIds = []; castState.scanning = false; castState.token++; // 作废进行中的扫描回调
  const btn = $("#btnCastScan");
  if (btn) { btn.disabled = false; btn.textContent = "扫描出场与字数"; }
  const box = $("#castResults");
  if (box) box.innerHTML = `<p class="hint">尚未扫描。点「扫描出场与字数」看人物出场矩阵与章节字数体检。</p>`;
}
function runCastScan() {
  const novel = activeNovel(); if (!novel) return;
  if (!castMatrix || !chapterWordStats) return toast("出场矩阵/字数体检模块未加载，请刷新页面后重试");
  if (castState.scanning) return; // 扫描中防重复点（按钮同时禁用）
  touchChapter(); // 以编辑器最新正文为准
  const btn = $("#btnCastScan");
  const token = ++castState.token;
  castState.scanning = true;
  if (btn) { btn.disabled = true; btn.textContent = "扫描中…"; }
  // 延后一帧执行：让「扫描中」状态先绘制出来，大书扫描也不冻住点击反馈
  setTimeout(() => {
    if (token !== castState.token) return; // 已被切书重置作废
    castState.scanning = false;
    if (btn) { btn.disabled = false; btn.textContent = "扫描出场与字数"; }
    const current = activeNovel();
    if (!current || current.id !== novel.id) { resetCast(); return; }
    let matrix, wordStats;
    try {
      // 整表传入：内部排除回收站，下标为原始下标；fullMatrix 让逐章格子含缺席章
      matrix = castMatrix(novel.chapters || [], novel.notes || [], { fullMatrix: true });
      wordStats = chapterWordStats(novel.chapters || []);
    } catch (err) { return toast("出场/字数扫描失败：" + (err && err.message ? err.message : err)); }
    castState.novelId = novel.id;
    castState.matrix = matrix;
    castState.wordStats = wordStats;
    castState.chapterIds = (novel.chapters || []).map(c => c && c.id);
    renderCastResults();
    const gone = matrix && matrix.summary ? matrix.summary.disappearingCount : 0;
    const never = matrix && matrix.summary ? matrix.summary.neverAppearedCount : 0;
    const odd = wordStats
      ? (wordStats.emptyChapters || []).length + (wordStats.shortChapters || []).length
        + (wordStats.longChapters || []).length : 0;
    toast(gone || never || odd
      ? `扫描完成：消失提醒 ${gone} 人、从未出场 ${never} 人、字数异常/空章 ${odd} 章`
      : "扫描完成：人物出场与章节字数未发现明显问题");
  }, 0);
}
function castPct(rate) {
  const p = Math.round((Number(rate) || 0) * 1000) / 10;
  return (p % 1 === 0 ? String(Math.round(p)) : String(p)) + "%";
}
function castCapNote(total, cap, what) {
  return total > cap
    ? `<p class="hint">${what}共 ${total} 条，仅显示前 ${cap} 条；完整名单见「复制报告」。</p>` : "";
}
function castChapterRef(index, title) {
  return index == null ? "未出场"
    : `第${index + 1}章${title ? `《${esc(title)}》` : ""}`;
}
function castMatrixHtml(matrix, novel) {
  const characters = (matrix && matrix.characters) || [];
  const summary = (matrix && matrix.summary) || {};
  const total = (matrix && matrix.totalChapters) || 0;
  let html = `<div class="row between cast-subhead"><h4 class="proof-group-head">人物出场矩阵</h4>
    <button class="btn small ghost" id="btnCopyCastReport">复制报告</button></div>`;
  if (!characters.length) {
    html += `<div class="proof-ok">还没有人物设定卡，出场矩阵无从统计。到设定卡页新建类型为「人物」的卡片，标题写人名（别名可写成「沈青/阿青」，或在卡内加一行「别名：晚晚、小晚」），再回来扫描即可看到每人的出场率、缺席与同场搭档。</div>`;
    return html;
  }
  html += `<div class="stats-grid narrative-summary">
      <div class="stat-chip"><b>${summary.characterCount || characters.length}</b><span>人物设定卡</span></div>
      <div class="stat-chip"><b>${total}</b><span>扫描章节（不含回收站）</span></div>
      <div class="stat-chip"><b>${summary.appearedCount || 0}</b><span>已出场人物</span></div>
      <div class="stat-chip"><b>${(summary.disappearingCount || 0) + (summary.neverAppearedCount || 0)}</b><span>消失提醒 / 从未出场</span></div>
    </div>`;
  // 消失提醒：曾经出场但已连续多章缺席，醒目列出并可跳到其上次出场章
  const disappearing = summary.disappearing || [];
  if (disappearing.length) {
    html += `<div class="cast-alert" role="alert"><b>⚠ 消失提醒（${disappearing.length} 人已连续 ${summary.absentThreshold || 10} 章以上未出场）</b>` +
      disappearing.slice(0, CAST_LIST_CAP).map(d => `
      <button class="insight-item narrative-item" data-cast-jump="${d.lastChapterIndex}" aria-label="${esc(d.name || "")}已缺席 ${d.absentChapters || 0} 章，点击跳到上次出场章">
        <span class="badge warn">缺席 ${d.absentChapters || 0} 章</span>
        <b>${esc(d.name || "")}</b>
        <span class="insight-context">${esc(d.message || "")}点击跳到上次出场章。</span>
      </button>`).join("") +
      castCapNote(disappearing.length, CAST_LIST_CAP, "消失提醒") + `</div>`;
  }
  // 从未出场：有设定卡但正文从未登场
  const never = summary.neverAppeared || [];
  if (never.length) {
    html += `<div class="cast-never"><b>从未出场（${never.length} 人有设定卡但正文未登场）</b>
      <p class="narrative-pov-row">${never.slice(0, CAST_LIST_CAP).map(name =>
        `<span class="badge warn">${esc(name)}</span>`).join("")}</p>` +
      castCapNote(never.length, CAST_LIST_CAP, "从未出场名单") +
      `<p class="hint">确认是还没写到、已改名（改名后请同步设定卡标题或登记别名），还是可以删掉的废卡。</p></div>`;
  }
  // 人物列表：出场率条 + 提及/首现/最近/缺席/搭档
  html += characters.slice(0, CAST_LIST_CAP).map(c => {
    const rate = Math.max(0, Math.min(100, (Number(c.presenceRate) || 0) * 100));
    const aliases = (c.aliases || []).length ? `（别名：${esc(c.aliases.join("、"))}）` : "";
    const longest = c.longestAbsence && c.longestAbsence.length
      ? ` · 最长缺席 ${c.longestAbsence.length} 章` : "";
    const partners = (c.partners || []).length
      ? c.partners.map(p => `${esc(p.name)}（${p.coChapters || 0}章）`).join("、")
      : "无同场搭档";
    return `<div class="cast-person">
      <div class="cast-person-head"><b>${esc(c.name || "未命名")}</b><span class="cast-alias">${aliases}</span>
        <span class="badge${c.chaptersPresent ? "" : " warn"}">出场率 ${castPct(c.presenceRate)}（${c.chaptersPresent || 0}/${total}章）</span></div>
      <div class="progress cast-rate" role="img" aria-label="${esc(c.name || "")}出场率 ${castPct(c.presenceRate)}"><i style="width:${rate}%"></i></div>
      <span class="insight-meta">提及 ${c.totalMentions || 0} 次 · 首现 ${castChapterRef(c.firstChapterIndex, c.firstChapterTitle)} · 最近 ${castChapterRef(c.lastChapterIndex, c.lastChapterTitle)} · 缺席 ${c.absentChapters || 0} 章${longest}</span>
      <span class="insight-meta">同场搭档：${partners}</span>
    </div>`;
  }).join("");
  html += castCapNote(characters.length, CAST_LIST_CAP, "人物");
  // 逐章出场格子条：每人一行，格子深浅按本章提及数，点击跳章；容器横向滚动
  const cols = (characters[0].perChapter || []).slice(0, CAST_GRID_COL_CAP);
  const rows = characters.slice(0, CAST_GRID_ROW_CAP);
  if (cols.length) {
    const titleOf = index => {
      const ch = (novel.chapters || [])[index];
      return (ch && ch.title) || `第${index + 1}章`;
    };
    html += `<p class="hint">逐章出场格子（每行一人、每格一章，颜色越深本章提及越多，空格为未出场；悬停看章名与提及数，点击跳章，格子条可横向滑动）：</p>
    <div class="cast-grid-scroll"><div class="cast-grid" role="group" aria-label="逐章出场格子，点击跳到该章">` +
      rows.map(c => {
        const byIndex = new Map((c.perChapter || []).map(p => [p.chapterIndex, p.count]));
        return `<div class="cast-grid-row"><span class="cast-grid-name" title="${esc(c.name || "")}">${esc(c.name || "")}</span>` +
          cols.map(col => {
            const count = byIndex.get(col.chapterIndex) || 0;
            const level = count === 0 ? 0 : count === 1 ? 1 : count <= 3 ? 2 : count <= 6 ? 3 : 4;
            const title = titleOf(col.chapterIndex);
            return `<button class="cast-cell cast-cell-${level}" data-cast-jump="${col.chapterIndex}" title="${esc(c.name || "")} · ${esc(title)} · 提及 ${count} 次，点击跳章" aria-label="${esc(c.name || "")}在${esc(title)}提及 ${count} 次，点击跳到该章"></button>`;
          }).join("") + `</div>`;
      }).join("") + `</div></div>`;
    if (characters.length > CAST_GRID_ROW_CAP || total > CAST_GRID_COL_CAP)
      html += `<p class="hint">格子条仅显示出场率靠前的 ${rows.length} 人 × 前 ${cols.length} 章（共 ${characters.length} 人 × ${total} 章），防大书卡顿；上方人物列表与复制报告为全量数据。</p>`;
  }
  return html;
}
const CAST_WORD_STATUS = {
  empty: { label: "空章", cls: "cast-word-empty" },
  short: { label: "异常短", cls: "cast-word-short" },
  long: { label: "异常长", cls: "cast-word-long" },
  normal: { label: "正常", cls: "cast-word-normal" }
};
function castWordListHtml(label, list, median) {
  if (!list.length) return "";
  return `<p class="hint">${label} ${list.length} 章，点击跳章：</p>` +
    list.slice(0, CAST_LIST_CAP).map(c => `
      <button class="insight-item narrative-item" data-cast-jump="${c.chapterIndex}" aria-label="${label}，${esc(c.chapterTitle || "未命名章节")}，${c.words || 0} 字，点击跳到该章">
        <span class="badge warn">${label}</span>
        <b>${esc(c.chapterTitle || "未命名章节")}</b>
        <span class="insight-meta">${(c.words || 0).toLocaleString()} 字${median ? ` · 为中位数 ${median.toLocaleString()} 字的 ${Math.round((c.words || 0) / median * 100)}%` : ""}</span>
      </button>`).join("") +
    castCapNote(list.length, CAST_LIST_CAP, label);
}
function castWordStatsHtml(result) {
  const stats = (result && result.stats) || {};
  let html = `<div class="row between cast-subhead"><h4 class="proof-group-head">章节字数体检</h4>
    <button class="btn small ghost" id="btnCopyWordStatsReport">复制报告</button></div>`;
  if (!stats.chapterCount) {
    html += `<div class="proof-ok">暂无未删章节，先写一章再来做字数体检。</div>`;
    return html;
  }
  const brief = b => b
    ? `第${b.chapterIndex + 1}章《${esc(b.chapterTitle || "未命名章节")}》${(b.words || 0).toLocaleString()} 字` : "无";
  html += `<div class="stats-grid narrative-summary">
      <div class="stat-chip"><b>${(stats.medianWords || 0).toLocaleString()}</b><span>中位数字数/章</span></div>
      <div class="stat-chip"><b>${Math.round(stats.averageWords || 0).toLocaleString()}</b><span>平均字数/章（共 ${stats.chapterCount} 章）</span></div>
      <div class="stat-chip"><b>${(stats.totalWords || 0).toLocaleString()}</b><span>总字数（不含回收站）</span></div>
      <div class="stat-chip"><b>${Math.round(stats.standardDeviation || 0).toLocaleString()}</b><span>字数标准差</span></div>
    </div>
    <p class="hint">最短：${brief(stats.shortest)}；最长：${brief(stats.longest)}。异常短 = 不足中位数一半，异常长 = 超过中位数 1.8 倍，空章单列。</p>`;
  // 逐章字数柱状图：高度按全书最长章归一，异常/空章着色，点击跳章
  const rows = result.chapters || [];
  const shown = rows.slice(0, CAST_BAR_CAP);
  const maxWords = Math.max(1, stats.maxWords || 0);
  html += `<div class="rhythm-legend" aria-hidden="true">${Object.values(CAST_WORD_STATUS).map(s =>
      `<span><i class="rhythm-swatch ${s.cls}"></i>${s.label}</span>`).join("")}</div>
    <div class="rhythm-scroll"><div class="rhythm-bars" role="group" aria-label="逐章字数柱状图，点击跳到该章">` +
    shown.map((row, i) => {
      const st = CAST_WORD_STATUS[row.status] || CAST_WORD_STATUS.normal;
      const height = Math.max(3, Math.round((row.words || 0) / maxWords * 100));
      const title = row.chapterTitle || "未命名章节";
      return `<button class="rhythm-bar" data-cast-jump="${row.chapterIndex}" title="${esc(title)} · ${(row.words || 0).toLocaleString()} 字 · ${st.label}，点击跳章" aria-label="第 ${i + 1} 章 ${esc(title)}，${row.words || 0} 字，${st.label}，点击跳到该章"><span class="rhythm-bar-track"><i class="rhythm-fill ${st.cls}" style="height:${height}%"></i></span><span class="rhythm-bar-score">${row.words >= 1000 ? (row.words / 1000).toFixed(1) + "k" : row.words || 0}</span><span class="rhythm-bar-no">${i + 1}</span></button>`;
    }).join("") + `</div></div>`;
  if (rows.length > CAST_BAR_CAP)
    html += `<p class="hint">柱状图仅显示前 ${CAST_BAR_CAP} 章（共 ${rows.length} 章），防大书卡顿；下方异常清单与复制报告为全量数据。</p>`;
  else if (rows.length > 24)
    html += `<p class="hint">共 ${rows.length} 章，柱状图可横向滑动查看；柱下数字为字数（k = 千字）与未删章序号。</p>`;
  // 字数分布条
  const dist = result.distribution || [];
  if (dist.length) {
    const maxCount = Math.max(1, ...dist.map(d => d.count || 0));
    html += `<h4 class="proof-group-head">字数分布</h4>` + dist.map(d => `
      <div class="cast-dist-row"><span class="cast-dist-label">${esc(d.label)} 字</span>
        <span class="cast-dist-track"><i style="width:${Math.round((d.count || 0) / maxCount * 100)}%"></i></span>
        <span class="cast-dist-count">${d.count || 0} 章（${castPct(d.ratio)}）</span></div>`).join("");
  }
  // 异常与空章清单 + 连续短章区间
  const median = stats.medianWords || 0;
  html += castWordListHtml("空章", result.emptyChapters || [], median);
  html += castWordListHtml("异常短章", result.shortChapters || [], median);
  html += castWordListHtml("异常长章", result.longChapters || [], median);
  const runs = result.shortRuns || [];
  if (runs.length) {
    html += `<p class="hint">连续短章区间 ${runs.length} 段，点击跳到区间首章：</p>` +
      runs.slice(0, CAST_LIST_CAP).map(run => `
      <button class="insight-item narrative-item" data-cast-jump="${run.fromIndex}" aria-label="连续短章区间，点击跳到区间首章">
        <span class="badge warn">连续 ${run.length || 0} 章偏短</span>
        <span class="insight-context">${esc(run.message || "")}</span>
      </button>`).join("") +
      castCapNote(runs.length, CAST_LIST_CAP, "连续短章区间");
  }
  if (!(result.emptyChapters || []).length && !(result.shortChapters || []).length
    && !(result.longChapters || []).length && !runs.length)
    html += `<div class="proof-ok">🎉 章节字数整体较均衡：没有空章、异常长短章或连续短章。</div>`;
  // 趋势结论 + hints
  if (result.trend) {
    const t = result.trend;
    html += `<div class="narrative-hints"><p class="hint"><b>趋势：</b>前半书平均 ${Math.round(t.firstHalfAverageWords || 0).toLocaleString()} 字/章（${t.firstHalfChapters || 0} 章），后半书平均 ${Math.round(t.secondHalfAverageWords || 0).toLocaleString()} 字/章（${t.secondHalfChapters || 0} 章）${t.changeRate == null ? "" : `，变化 ${t.changeRate >= 0 ? "+" : ""}${Math.round(t.changeRate * 100)}%`}。${esc(t.conclusion || "")}</p></div>`;
  }
  if (Array.isArray(result.hints) && result.hints.length)
    html += `<div class="narrative-hints">${result.hints.map(h => `<p class="hint">${esc(h)}</p>`).join("")}</div>`;
  return html;
}
function renderCastResults() {
  const box = $("#castResults"); if (!box) return;
  const novel = activeNovel();
  if (!castState.matrix || !novel || castState.novelId !== novel.id) { resetCast(); return; }
  const total = castState.matrix.totalChapters || 0;
  if (!total) {
    // 空书：无未删章节，两项都显示空状态，不显示任何统计假数据
    box.innerHTML = `<div class="proof-ok">暂无未删章节，先写一章再来看人物出场矩阵与章节字数体检。</div>`;
    return;
  }
  box.innerHTML = castMatrixHtml(castState.matrix, novel) + castWordStatsHtml(castState.wordStats);
  $$("[data-cast-jump]", box).forEach(b => b.onclick = () => jumpToCastChapter(Number(b.dataset.castJump)));
  const copyCast = $("#btnCopyCastReport");
  if (copyCast) copyCast.onclick = () => {
    if (!castMatrixText) return toast("出场矩阵模块未加载，请刷新页面后重试");
    copyText(castMatrixText(castState.matrix, novel.title || ""), "出场矩阵报告已复制");
  };
  const copyWords = $("#btnCopyWordStatsReport");
  if (copyWords) copyWords.onclick = () => {
    if (!chapterWordStatsText) return toast("字数体检模块未加载，请刷新页面后重试");
    copyText(chapterWordStatsText(castState.wordStats, novel.title || ""), "字数体检报告已复制");
  };
}
// 按原始下标 + 章节 id 复核后跳章（扫描后被删/改序则提示重扫，绝不跳错章）
function jumpToCastChapter(index) {
  const novel = activeNovel();
  if (!novel || castState.novelId !== novel.id) return toast("作品已切换，请重新扫描");
  const chapter = (novel.chapters || [])[index];
  if (!chapter || isTrashed(chapter) || castState.chapterIds[index] !== chapter.id)
    return toast("该章节已变化（可能已移入回收站），请重新扫描");
  jumpToOriginalChapterIndex(index);
}

/* ---------- 句段体检 / 章节衔接（sentence-tools） ----------
   洞察页合并区块：一次扫描同时算句段分布与逐对章节衔接，两项各带「复制报告」。
   传完整章节数组（衔接另传设定卡）：模块内部排除回收站、空章在衔接中跳过，
   chapterIndex/fromIndex/toIndex 为原始下标，扫描时保存下标→章节 id 映射，
   点击问题/去上章/去下章按 id 复核跳章，问题另在编辑器选中该句/该段。
   启发式结果仅供参考；只读扫描，绝不改稿；切书自动重置。 */
const SENTENCE_ISSUE_CAP = 100; // 句段问题最多渲染条数（标注总数与 truncated）
const SEAM_CAP = 100; // 衔接对最多渲染对数（标注总数，复制报告为全量）
const SENTENCE_ISSUE_TYPES = [
  { key: "long-sentence", label: "超长句" },
  { key: "comma-run", label: "逗号连排" },
  { key: "long-paragraph", label: "超长段" },
  { key: "short-sentence-run", label: "连续短句" },
  { key: "short-paragraph-run", label: "连续短段" }
];
const SENTENCE_SEV_LABELS = { high: "高", medium: "中", low: "低" };
const sentenceState = {
  novelId: null, stats: null, seams: null, chapterIds: [],
  scanning: false, token: 0, filter: "all", seamOnlyIssues: false
};
function resetSentence() {
  sentenceState.novelId = null; sentenceState.stats = null; sentenceState.seams = null;
  sentenceState.chapterIds = []; sentenceState.scanning = false; sentenceState.token++; // 作废进行中的扫描回调
  sentenceState.filter = "all"; sentenceState.seamOnlyIssues = false;
  const btn = $("#btnSentenceScan");
  if (btn) { btn.disabled = false; btn.textContent = "扫描句段与衔接"; }
  const filter = $("#sentenceIssueFilter");
  if (filter) { filter.value = "all"; updateSentenceFilterOptions(null); }
  const only = $("#seamOnlyIssues");
  if (only) only.checked = false;
  const box = $("#sentenceResults");
  if (box) box.innerHTML = `<p class="hint">尚未扫描。点「扫描句段与衔接」看句长/段长分布、句段问题与逐对章节衔接。</p>`;
}
// 筛选下拉的选项文案带上各类计数（未扫描/重置时恢复纯类型名）
function updateSentenceFilterOptions(stats) {
  const filter = $("#sentenceIssueFilter"); if (!filter || !filter.options) return;
  const byType = (stats && stats.summary && stats.summary.byType) || null;
  const total = stats ? (stats.totalIssues != null ? stats.totalIssues
    : (stats.summary && stats.summary.issueCount) || 0) : null;
  for (const opt of filter.options) {
    if (opt.value === "all") opt.textContent = total == null ? "全部" : `全部（${total}）`;
    else {
      const t = SENTENCE_ISSUE_TYPES.find(x => x.key === opt.value);
      const label = t ? t.label : opt.value;
      opt.textContent = byType ? `${label}（${byType[opt.value] || 0}）` : label;
    }
  }
}
function runSentenceScan() {
  const novel = activeNovel(); if (!novel) return;
  if (!sentenceStats || !chapterSeams) return toast("句段体检/章节衔接模块未加载，请刷新页面后重试");
  if (sentenceState.scanning) return; // 扫描中防重复点（按钮同时禁用）
  touchChapter(); // 以编辑器最新正文为准
  const btn = $("#btnSentenceScan");
  const token = ++sentenceState.token;
  sentenceState.scanning = true;
  if (btn) { btn.disabled = true; btn.textContent = "扫描中…"; }
  // 延后一帧执行：让「扫描中」状态先绘制出来，大书扫描也不冻住点击反馈
  setTimeout(() => {
    if (token !== sentenceState.token) return; // 已被切书重置作废
    sentenceState.scanning = false;
    if (btn) { btn.disabled = false; btn.textContent = "扫描句段与衔接"; }
    const current = activeNovel();
    if (!current || current.id !== novel.id) { resetSentence(); return; }
    let stats, seams;
    try {
      // 整表传入：内部排除回收站，下标为原始下标；设定卡供人物断档判定
      stats = sentenceStats(novel.chapters || []);
      seams = chapterSeams(novel.chapters || [], novel.notes || []);
    } catch (err) { return toast("句段/衔接扫描失败：" + (err && err.message ? err.message : err)); }
    sentenceState.novelId = novel.id;
    sentenceState.stats = stats;
    sentenceState.seams = seams;
    sentenceState.chapterIds = (novel.chapters || []).map(c => c && c.id);
    updateSentenceFilterOptions(stats);
    renderSentenceResults();
    const issueTotal = stats.totalIssues != null ? stats.totalIssues
      : (stats.summary && stats.summary.issueCount) || 0;
    const seamBad = (seams.summary && seams.summary.seamsWithIssues) || 0;
    toast(issueTotal || seamBad
      ? `扫描完成：句段问题 ${issueTotal} 条，有问题的衔接 ${seamBad} 处`
      : "扫描完成：句段节奏与章节衔接未发现明显问题");
  }, 0);
}
function sentenceDistHtml(title, buckets, unit) {
  const list = Array.isArray(buckets) ? buckets : [];
  if (!list.length) return "";
  const maxCount = Math.max(1, ...list.map(b => b.count || 0));
  return `<h4 class="proof-group-head">${title}</h4>` + list.map(b => `
      <div class="cast-dist-row"><span class="cast-dist-label">${esc(b.label || "")}</span>
        <span class="cast-dist-track"><i style="width:${Math.round((b.count || 0) / maxCount * 100)}%"></i></span>
        <span class="cast-dist-count">${b.count || 0} ${unit}（${castPct(b.ratio)}）</span></div>`).join("");
}
function sentenceStatsHtml(stats) {
  const summary = (stats && stats.summary) || {};
  let html = `<div class="row between cast-subhead"><h4 class="proof-group-head">句段体检</h4>
    <button class="btn small ghost" id="btnCopySentenceReport">复制报告</button></div>`;
  if (!summary.sentenceCount) {
    // 空书/全是空章：不显示分布假数据
    html += `<div class="proof-ok">暂无可统计的正文（章节为空或都在回收站），先写几章再来看句段分布。</div>`;
    if (Array.isArray(stats.hints) && stats.hints.length)
      html += `<div class="narrative-hints">${stats.hints.map(h => `<p class="hint">${esc(h)}</p>`).join("")}</div>`;
    return html;
  }
  const bySev = summary.bySeverity || {};
  const totalIssues = stats.totalIssues != null ? stats.totalIssues : summary.issueCount || 0;
  html += `<div class="stats-grid narrative-summary">
      <div class="stat-chip"><b>${summary.averageSentenceWords || 0} 字</b><span>平均句长（共 ${(summary.sentenceCount || 0).toLocaleString()} 句）</span></div>
      <div class="stat-chip"><b>${summary.medianSentenceWords || 0} 字</b><span>句长中位数（最长 ${summary.maxSentenceWords || 0} 字）</span></div>
      <div class="stat-chip"><b>${summary.averageParagraphWords || 0} 字</b><span>平均段长（共 ${(summary.paragraphCount || 0).toLocaleString()} 段）</span></div>
      <div class="stat-chip"><b>${summary.medianParagraphWords || 0} 字</b><span>段长中位数（最长 ${summary.maxParagraphWords || 0} 字）</span></div>
    </div>
    <p class="hint">扫描 ${summary.chapterCount || 0} 章（空章 ${summary.emptyChapterCount || 0} 章、回收站 ${summary.trashedChapterCount || 0} 章不计），总字数 ${(summary.totalWords || 0).toLocaleString()} 字；句段问题共 ${totalIssues} 条（高 ${bySev.high || 0} / 中 ${bySev.medium || 0} / 低 ${bySev.low || 0}）。分布条长度按各桶最大值归一，括号内为占全部句子/段落的比例。</p>`;
  html += sentenceDistHtml("句长分布", stats.sentenceDistribution, "句");
  html += sentenceDistHtml("段长分布", stats.paragraphDistribution, "段");
  if (Array.isArray(stats.hints) && stats.hints.length)
    html += `<div class="narrative-hints">${stats.hints.map(h => `<p class="hint">${esc(h)}</p>`).join("")}</div>`;
  // 问题列表：按类型筛选（筛选控件在区块顶部），渲染上限并标注总数/truncated
  const issues = Array.isArray(stats.issues) ? stats.issues : [];
  const filter = sentenceState.filter || "all";
  const filtered = issues.map((issue, idx) => ({ issue, idx }))
    .filter(x => filter === "all" || x.issue.type === filter);
  const filterLabel = filter === "all" ? "全部类型"
    : (SENTENCE_ISSUE_TYPES.find(t => t.key === filter) || {}).label || filter;
  html += `<h4 class="proof-group-head">句段问题（${esc(filterLabel)} ${filtered.length} 条${filter === "all" ? "" : ` / 共 ${totalIssues} 条`}，点击跳章并选中该处）</h4>`;
  if (!filtered.length) {
    html += `<div class="proof-ok">${totalIssues
      ? `「${esc(filterLabel)}」下没有问题，换个类型或选「全部」看看其余 ${totalIssues} 条。`
      : "🎉 未发现超长句、逗号连排、超长段与连续短句/短段，句段节奏健康。"}</div>`;
  } else {
    html += filtered.slice(0, SENTENCE_ISSUE_CAP).map(({ issue, idx }) => {
      const sev = SENTENCE_SEV_LABELS[issue.severity] ? issue.severity : "low";
      return `
      <button class="insight-item narrative-item" data-sentence-issue="${idx}" aria-label="句段问题，${esc(issue.label || issue.type || "")}，${esc(issue.chapterTitle || "未命名章节")}，点击跳到该章并选中该处">
        <span class="badge sev-${sev}">${SENTENCE_SEV_LABELS[sev]}</span>
        <span class="badge">${esc(issue.label || issue.type || "问题")}</span>
        <b>${esc(issue.chapterTitle || "未命名章节")}</b>
        <span class="insight-meta">${esc(issue.message || "")}</span>
        ${issue.excerpt ? `<span class="insight-context">${esc(issue.excerpt)}</span>` : ""}
        ${issue.suggestion ? `<span class="insight-meta">建议：${esc(issue.suggestion)}</span>` : ""}
      </button>`;
    }).join("");
    if (filtered.length > SENTENCE_ISSUE_CAP)
      html += `<p class="hint">当前筛选共 ${filtered.length} 条，仅显示前 ${SENTENCE_ISSUE_CAP} 条，防大书卡顿；处理一批后重新扫描即可看到其余。</p>`;
  }
  if (stats.truncated || summary.truncated)
    html += `<p class="hint">问题共 ${totalIssues} 条，扫描结果已截断（truncated），上方列表与复制报告只含前 ${issues.length} 条；处理一批后重新扫描可看其余。</p>`;
  return html;
}
function sentenceSeamsHtml(result) {
  const summary = (result && result.summary) || {};
  const seams = Array.isArray(result && result.seams) ? result.seams : [];
  let html = `<div class="row between cast-subhead"><h4 class="proof-group-head">章节衔接</h4>
    <button class="btn small ghost" id="btnCopySeamReport">复制报告</button></div>`;
  if (!seams.length) {
    // 空书/单章/只剩一章有正文：衔接需要至少两章有正文
    html += `<div class="proof-ok">章节衔接需要至少两章有正文才能逐对检查（空章与回收站章节已跳过${summary.emptyChapterCount ? `，本次跳过空章 ${summary.emptyChapterCount} 个` : ""}）。再写一章后重新扫描即可看上章结尾与下章开头的衔接。</div>`;
    if (Array.isArray(result.hints) && result.hints.length)
      html += `<div class="narrative-hints">${result.hints.map(h => `<p class="hint">${esc(h)}</p>`).join("")}</div>`;
    return html;
  }
  html += `<div class="stats-grid narrative-summary">
      <div class="stat-chip"><b>${summary.seamCount || seams.length}</b><span>检查衔接（处）</span></div>
      <div class="stat-chip"><b>${summary.seamsWithIssues || 0}</b><span>有问题的衔接</span></div>
      <div class="stat-chip"><b>${summary.issueCount || 0}</b><span>衔接问题（条）</span></div>
      <div class="stat-chip"><b>${summary.nonEmptyChapterCount || 0}</b><span>有正文章节（跳过空章 ${summary.emptyChapterCount || 0}）</span></div>
    </div>`;
  if (Array.isArray(result.hints) && result.hints.length)
    html += `<div class="narrative-hints">${result.hints.map(h => `<p class="hint">${esc(h)}</p>`).join("")}</div>`;
  const shown = sentenceState.seamOnlyIssues
    ? seams.filter(s => (s.issues || []).length) : seams;
  if (!shown.length) {
    html += `<div class="proof-ok">🎉 共 ${seams.length} 处衔接均无问题。取消勾选「只看有问题的衔接」可逐对查看上章结尾与下章开头对照。</div>`;
    return html;
  }
  html += shown.slice(0, SEAM_CAP).map(seam => {
    const issues = Array.isArray(seam.issues) ? seam.issues : [];
    const badges = issues.length
      ? issues.map(i => {
          const sev = SENTENCE_SEV_LABELS[i.severity] ? i.severity : "low";
          return `<span class="badge sev-${sev}">${esc(i.label || i.type || "问题")}</span>`;
        }).join("")
      : `<span class="badge done">衔接正常</span>`;
    return `<div class="sentence-seam">
      <div class="sentence-seam-head"><b>《${esc(seam.fromTitle || "未命名章节")}》→《${esc(seam.toTitle || "未命名章节")}》</b>${badges}</div>
      <div class="sentence-previews">
        <div class="sentence-preview"><span>上章结尾</span><p>${esc(seam.tailPreview || "（无）")}</p></div>
        <div class="sentence-preview"><span>下章开头</span><p>${esc(seam.headPreview || "（无）")}</p></div>
      </div>
      ${issues.map(i => `<p class="sentence-seam-issue"><span class="badge sev-${SENTENCE_SEV_LABELS[i.severity] ? i.severity : "low"}">${SENTENCE_SEV_LABELS[i.severity] || "低"}</span> <b>${esc(i.label || i.type || "问题")}</b> ${esc(i.message || "")}${i.suggestion ? `<span class="insight-meta">建议：${esc(i.suggestion)}</span>` : ""}</p>`).join("")}
      <div class="row wrap sentence-seam-actions">
        <button class="btn small ghost" data-seam-jump="${seam.fromIndex}">去上章</button>
        <button class="btn small ghost" data-seam-jump="${seam.toIndex}">去下章</button>
      </div>
    </div>`;
  }).join("");
  if (shown.length > SEAM_CAP)
    html += `<p class="hint">衔接共 ${shown.length} 处${sentenceState.seamOnlyIssues ? "（仅有问题的）" : ""}，仅显示前 ${SEAM_CAP} 处，防大书卡顿；完整逐对清单见「复制报告」。</p>`;
  return html;
}
function renderSentenceResults() {
  const box = $("#sentenceResults"); if (!box) return;
  const novel = activeNovel();
  if (!sentenceState.stats || !sentenceState.seams || !novel || sentenceState.novelId !== novel.id) {
    resetSentence(); return;
  }
  box.innerHTML = sentenceStatsHtml(sentenceState.stats) + sentenceSeamsHtml(sentenceState.seams);
  $$("[data-sentence-issue]", box).forEach(b => b.onclick = () => jumpToSentenceIssue(Number(b.dataset.sentenceIssue)));
  $$("[data-seam-jump]", box).forEach(b => b.onclick = () => jumpToSeamChapter(Number(b.dataset.seamJump)));
  const copySentence = $("#btnCopySentenceReport");
  if (copySentence) copySentence.onclick = () => {
    if (!sentenceReportText) return toast("句段体检模块未加载，请刷新页面后重试");
    copyText(sentenceReportText(sentenceState.stats,
      novel.title ? `《${novel.title}》句段体检报告` : ""), "句段体检报告已复制");
  };
  const copySeam = $("#btnCopySeamReport");
  if (copySeam) copySeam.onclick = () => {
    if (!seamReportText) return toast("章节衔接模块未加载，请刷新页面后重试");
    copyText(seamReportText(sentenceState.seams,
      novel.title ? `《${novel.title}》章节衔接报告` : ""), "章节衔接报告已复制");
  };
}
// 按原始下标 + 章节 id 复核后跳章（扫描后被删/改序则提示重扫，绝不跳错章）
function sentenceChapterAt(index) {
  const novel = activeNovel();
  if (!novel || sentenceState.novelId !== novel.id) { toast("作品已切换，请重新扫描"); return null; }
  const chapter = (novel.chapters || [])[index];
  if (!chapter || isTrashed(chapter) || sentenceState.chapterIds[index] !== chapter.id) {
    toast("该章节已变化（可能已移入回收站），请重新扫描"); return null;
  }
  return chapter;
}
function jumpToSentenceIssue(idx) {
  const issue = sentenceState.stats && (sentenceState.stats.issues || [])[idx];
  if (!issue) return;
  if (!sentenceChapterAt(issue.chapterIndex)) return;
  if (!jumpToOriginalChapterIndex(issue.chapterIndex)) return;
  // 选中整句/整段：优先模块给的精确 endOffset，缺失时按 offset + 摘录长度
  const start = Number(issue.offset) || 0;
  const end = Number(issue.endOffset) > start
    ? Number(issue.endOffset) : start + String(issue.excerpt || "").length;
  selectInEditor(start, end);
}
function jumpToSeamChapter(index) {
  if (!sentenceChapterAt(index)) return;
  jumpToOriginalChapterIndex(index);
}

/* ---------- 节奏曲线（rhythm-tools） ----------
   rhythmCurve 传完整章节数组：模块内部排除回收站，chapterIndex 为原始下标，
   扫描时同步保存下标→章节 id 映射，点击柱子/问题按 id 复核跳章。
   紧张度为本地启发式估算，只报告不改稿；切书自动重置。 */
const RHYTHM_LEVELS = [
  { key: "calm", label: "平缓", range: "<30" },
  { key: "push", label: "推进", range: "30–54" },
  { key: "tense", label: "紧张", range: "55–74" },
  { key: "climax", label: "高潮", range: "≥75" }
];
const RHYTHM_LEVEL_KEY = { "平缓": "calm", "推进": "push", "紧张": "tense", "高潮": "climax" };
const RHYTHM_ISSUE_LABELS = {
  "calm-run": "连续平缓", "climax-run": "高潮连发",
  "no-tension-recent": "最近无紧张章", "slow-opening": "慢热开篇"
};
const rhythmState = { novelId: null, result: null, chapterIds: [], scanning: false, token: 0 };
function resetRhythm() {
  rhythmState.novelId = null; rhythmState.result = null; rhythmState.chapterIds = [];
  rhythmState.scanning = false; rhythmState.token++; // 作废进行中的扫描回调
  const btn = $("#btnRhythm");
  if (btn) { btn.disabled = false; btn.textContent = "扫描节奏"; }
  const box = $("#rhythmResults");
  if (box) box.innerHTML = `<p class="hint">尚未扫描。点「扫描节奏」看全书逐章紧张度曲线。</p>`;
}
function runRhythm() {
  const novel = activeNovel(); if (!novel) return;
  if (!rhythmCurve) return toast("节奏模块未加载，请刷新页面后重试");
  if (rhythmState.scanning) return; // 扫描中防重复点（按钮同时禁用）
  touchChapter(); // 以编辑器最新正文为准
  const btn = $("#btnRhythm");
  const token = ++rhythmState.token;
  rhythmState.scanning = true;
  if (btn) { btn.disabled = true; btn.textContent = "扫描中…"; }
  // 延后一帧执行：让「扫描中」状态先绘制出来，大书扫描也不冻住点击反馈
  setTimeout(() => {
    if (token !== rhythmState.token) return; // 已被切书重置作废
    rhythmState.scanning = false;
    if (btn) { btn.disabled = false; btn.textContent = "扫描节奏"; }
    const current = activeNovel();
    if (!current || current.id !== novel.id) { resetRhythm(); return; }
    let result;
    try { result = rhythmCurve(novel.chapters || []); } // 整表传入：内部排除回收站，下标为原始下标
    catch (err) { return toast("节奏扫描失败：" + (err && err.message ? err.message : err)); }
    rhythmState.novelId = novel.id;
    rhythmState.result = result;
    rhythmState.chapterIds = (novel.chapters || []).map(c => c && c.id);
    renderRhythmResults();
    const n = result && result.issues ? result.issues.length : 0;
    toast(n ? `节奏扫描完成：${n} 处节奏提醒` : "节奏扫描完成：未发现明显节奏问题");
  }, 0);
}
function rhythmJump(index) {
  const novel = activeNovel(); if (!novel) return;
  const chapter = (novel.chapters || [])[index];
  if (!chapter || isTrashed(chapter) || chapter.id !== rhythmState.chapterIds[index])
    return toast("该章节已变化，请重新扫描节奏");
  jumpToOriginalChapterIndex(index);
}
function renderRhythmResults() {
  const box = $("#rhythmResults"); if (!box) return;
  const result = rhythmState.result;
  if (!result) { resetRhythm(); return; }
  const series = result.chapters || [];
  const summary = result.summary || {};
  const issues = result.issues || [];
  const totalWords = series.reduce((s, c) => s + (c.words || 0), 0);
  if (!series.length || !totalWords) {
    box.innerHTML = `<p class="hint">本书还没有可分析的正文（未删章节 ${series.length} 章、正文 0 字）。写几章后再扫，节奏曲线会逐章画出来。</p>`;
    return;
  }
  const peak = summary.peak || null;
  const peakChapter = peak ? series.find(c => c.chapterIndex === peak.chapterIndex) : null;
  let html = `<div class="stats-grid rhythm-summary">
      <div class="stat-chip"><b>${summary.avgScore != null ? summary.avgScore : 0}</b><span>平均紧张度（${summary.totalChapters || series.length} 章）</span></div>
      <div class="stat-chip"><b>${peak ? peak.score : "—"}</b><span>峰值${peakChapter ? ` · ${esc(peakChapter.chapterTitle || "未命名章节")}` : ""}</span></div>
      <div class="stat-chip"><b>${summary.calmCount || 0} 章</b><span>平缓章</span></div>
      <div class="stat-chip"><b>${summary.climaxCount || 0} 章</b><span>高潮章</span></div>
    </div>`;
  html += `<div class="rhythm-legend" aria-hidden="true">` +
    RHYTHM_LEVELS.map(l => `<span><i class="rhythm-swatch rhythm-${l.key}"></i>${l.label} ${l.range}</span>`).join("") +
    `</div>`;
  // 逐章柱状条：章多时容器横向滚动，页面本身不溢出；悬停/聚焦看章名分数，点击跳章
  html += `<div class="rhythm-scroll"><div class="rhythm-bars" role="group" aria-label="逐章紧张度柱状图，点击柱子跳到该章">` +
    series.map((c, i) => {
      const key = RHYTHM_LEVEL_KEY[c.level] || "calm";
      const title = c.chapterTitle || "未命名章节";
      const height = Math.max(4, Math.min(100, c.score || 0));
      return `<button class="rhythm-bar" data-rhythm-chapter="${c.chapterIndex}" title="${esc(title)} · 紧张度 ${c.score}（${esc(c.level)}）· ${(c.words || 0).toLocaleString()} 字，点击跳章" aria-label="第 ${i + 1} 章 ${esc(title)}，紧张度 ${c.score}，${esc(c.level)}，点击跳到该章"><span class="rhythm-bar-track"><i class="rhythm-fill rhythm-${key}" style="height:${height}%"></i></span><span class="rhythm-bar-score">${c.score}</span><span class="rhythm-bar-no">${i + 1}</span></button>`;
    }).join("") +
    `</div></div>`;
  if (series.length > 24)
    html += `<p class="hint">共 ${series.length} 章，柱状图可横向滑动查看；柱下数字为紧张度与未删章序号。</p>`;
  if (!issues.length) {
    html += `<div class="proof-ok">节奏分布没有明显问题：没有连续平缓/高潮连发，最近章节也有紧张章撑着。改稿后可再扫一遍。</div>`;
  } else {
    html += `<h4 class="proof-group-head">节奏提醒（${issues.length}）<span class="hint"> · 点击跳到区间首章</span></h4>`;
    html += issues.map((issue, idx) => `
      <button class="insight-item rhythm-issue" data-rhythm-issue="${idx}" aria-label="${esc(RHYTHM_ISSUE_LABELS[issue.type] || "节奏提醒")}，点击跳到区间首章">
        <span class="badge warn">${esc(RHYTHM_ISSUE_LABELS[issue.type] || "节奏提醒")}</span>
        <span class="insight-context">${esc(issue.message || "")}</span>
      </button>`).join("");
  }
  box.innerHTML = html;
  $$("[data-rhythm-chapter]", box).forEach(b => b.onclick = () => rhythmJump(Number(b.dataset.rhythmChapter)));
  $$("[data-rhythm-issue]", box).forEach(b => b.onclick = () => {
    const issue = issues[Number(b.dataset.rhythmIssue)];
    if (issue) rhythmJump(issue.fromIndex != null ? issue.fromIndex : issue.chapterIndex);
  });
}

/* ---------- 本地起名（name-tools） ----------
   生成函数同 seed 同结果，UI 每次传 Date.now() 变化种子实现「换一批」。
   结果存内存数组，点击复制 / 存卡按下标取，避免把文本塞进 DOM 属性。 */
const NAME_STYLE_LABELS = { modern: "现代", ancient: "古风", xianxia: "仙侠", wuxia: "武侠" };
const NAME_ITEM_LABELS = { weapon: "武器", skill: "功法", pill: "丹药", treasure: "法宝" };
const nameState = { type: "person", results: [], prefillNovelId: null };
function syncNameTypeOpts() {
  const type = $("#nameType") ? $("#nameType").value : "person";
  const show = (id, on) => { const el = $(id); if (el) el.hidden = !on; };
  show("#namePersonOpts", type === "person");
  show("#namePlaceOpts", type === "place");
  show("#nameItemOpts", type === "item");
  show("#nameBookOpts", type === "book");
  if (type === "book") prefillNameBookOpts();
}
/* 书名预填：类型按作品 genre 匹配（genre 是自由文本，含关键词即可），
   genre 认不出时把 genre 原文当关键词；每部作品只预填一次，不覆盖用户改动。 */
function prefillNameBookOpts() {
  const novel = activeNovel(); if (!novel) return;
  if (nameState.prefillNovelId === novel.id) return;
  nameState.prefillNovelId = novel.id;
  const genreText = String(novel.genre || "").trim();
  const genreMap = [["仙侠", "xianxia"], ["武侠", "wuxia"], ["都市", "urban"], ["言情", "romance"], ["科幻", "scifi"], ["玄幻", "fantasy"], ["历史", "history"], ["悬疑", "mystery"]];
  const hit = genreMap.find(([label]) => genreText.includes(label));
  const genreEl = $("#nameBookGenre"), kwEl = $("#nameBookKeywords");
  if (genreEl) genreEl.value = hit ? hit[1] : "any";
  if (kwEl) kwEl.value = hit ? "" : genreText.slice(0, 12);
}
function generateNames() {
  const box = $("#nameResults"); if (!box) return;
  const type = $("#nameType").value;
  const seed = Date.now(); // 变化种子：每点一次换一批
  const count = 12;
  let results = [];
  try {
    if (type === "person") {
      if (!generatePersonNames) return toast("起名模块未加载，请刷新页面后重试");
      results = generatePersonNames({ count, seed, gender: $("#nameGender").value, style: $("#namePersonStyle").value, surname: $("#nameSurname").value.trim() || undefined });
    } else if (type === "place") {
      if (!generatePlaceNames) return toast("起名模块未加载，请刷新页面后重试");
      results = generatePlaceNames({ count, seed, style: $("#namePlaceStyle").value });
    } else if (type === "item") {
      if (!generateItemNames) return toast("起名模块未加载，请刷新页面后重试");
      results = generateItemNames({ count, seed, kind: $("#nameItemKind").value });
    } else {
      if (!generateBookTitles) return toast("起名模块未加载，请刷新页面后重试");
      const keywords = $("#nameBookKeywords").value.split(/[\s,，、;；]+/).map(s => s.trim()).filter(Boolean);
      results = generateBookTitles({ count, seed, genre: $("#nameBookGenre").value, keywords });
    }
  } catch (err) { return toast("起名失败：" + (err && err.message ? err.message : err)); }
  nameState.type = type;
  nameState.results = results;
  renderNameResults();
}
function nameResultView(type, r) {
  // 返回 { main, copyText, meta, noteType, noteTitle, noteContent }；书名 noteType 为 null（只复制）
  if (type === "person") {
    const score = nameScore ? nameScore(r.name) : null;
    const genderLabel = r.gender === "female" ? "女" : "男";
    const styleLabel = NAME_STYLE_LABELS[r.style] || r.style;
    return {
      main: r.name, copyText: r.name,
      meta: `${genderLabel} · ${styleLabel}${r.meaningHint ? " · " + r.meaningHint : ""}${score ? ` · 顺口度 ${score.score}` : ""}${score && score.warnings.length ? "（" + score.warnings.join("；") + "）" : ""}`,
      noteType: "人物", noteTitle: r.name,
      noteContent: [`性别：${genderLabel}`, `风格：${styleLabel}`, r.meaningHint ? `字义：${r.meaningHint}` : "", score ? `顺口度粗评：${score.score}${score.warnings.length ? "（" + score.warnings.join("；") + "）" : ""}` : "", "（本地起名器生成，可继续补充性格、关系、能力……）"].filter(Boolean).join("\n")
    };
  }
  if (type === "place") {
    const styleLabel = NAME_STYLE_LABELS[r.style] || r.style;
    return {
      main: r.name, copyText: r.name,
      meta: `${r.kind} · ${styleLabel}`,
      noteType: "世界观", noteTitle: r.name,
      noteContent: [`地点类型：${r.kind}`, `风格：${styleLabel}`, "（本地起名器生成，可继续补充位置、势力、风物……）"].join("\n")
    };
  }
  if (type === "item") {
    const kindLabel = NAME_ITEM_LABELS[r.kind] || r.kind;
    return {
      main: r.displayName || r.name, copyText: r.displayName || r.name,
      meta: `${kindLabel} · 品阶 ${r.grade}`,
      noteType: "世界观", noteTitle: r.name,
      noteContent: [`类别：${kindLabel}`, `品阶：${r.grade}`, `全称：${r.displayName || r.name}`, "（本地起名器生成，可继续补充来历、功效、限制……）"].join("\n")
    };
  }
  return {
    main: r.title, copyText: r.title,
    meta: `${r.genreLabel || ""} · ${r.formLabel || ""}`,
    noteType: null, noteTitle: r.title, noteContent: ""
  };
}
function renderNameResults() {
  const box = $("#nameResults"); if (!box) return;
  const { type, results } = nameState;
  if (!results.length) { box.innerHTML = `<p class="hint">没有生成结果，再点一次「换一批」试试。</p>`; return; }
  box.innerHTML = results.map((r, i) => {
    const v = nameResultView(type, r);
    return `<div class="name-result">
      <button class="name-main" data-name-copy="${i}" title="点击复制" aria-label="复制「${esc(v.copyText)}」">
        <b>${esc(v.main)}</b>
        <span class="insight-meta">${esc(v.meta)}</span>
      </button>
      ${v.noteType ? `<button class="btn small ghost" data-name-save="${i}">存为设定卡</button>` : `<button class="btn small ghost" data-name-copy="${i}">复制书名</button>`}
    </div>`;
  }).join("");
  $$("[data-name-copy]", box).forEach(b => b.onclick = () => {
    const r = nameState.results[Number(b.dataset.nameCopy)]; if (!r) return;
    copyText(nameResultView(nameState.type, r).copyText, "已复制：" + nameResultView(nameState.type, r).copyText);
  });
  $$("[data-name-save]", box).forEach(b => b.onclick = () => saveNameAsNote(Number(b.dataset.nameSave)));
}
function saveNameAsNote(index) {
  const novel = activeNovel(); if (!novel) return;
  const r = nameState.results[index]; if (!r) return;
  const v = nameResultView(nameState.type, r);
  if (!v.noteType) return copyText(v.copyText, "已复制：" + v.copyText);
  if (!Array.isArray(novel.notes)) novel.notes = [];
  if (novel.notes.some(n => n.type === v.noteType && n.title === v.noteTitle))
    return toast(`设定卡里已有「${v.noteTitle}」，未重复添加`);
  novel.notes.unshift({ id: uid(), type: v.noteType, title: v.noteTitle, content: v.noteContent, updatedAt: Date.now() });
  novel.updatedAt = Date.now(); saveState(true); renderNotes();
  toast(`已存为${v.noteType}设定卡「${v.noteTitle}」`);
}

/* ---------- 发布助手（publish-tools） ----------
   当前章 = 未删的活动章；体检传 liveNovelView，回收站章节不参与。
   拆分份 / 简介版本存内存数组，复制按钮按下标取文本。 */
const publishState = { parts: [], intro: null };
function publishOpts() {
  return {
    platform: $("#publishPlatform") ? $("#publishPlatform").value : "generic",
    authorNote: $("#publishAuthorNote") ? $("#publishAuthorNote").value : ""
  };
}
function renderPublish() {
  const novel = activeNovel(); if (!novel) return;
  const preview = $("#publishPreview"); if (!preview) return;
  if (!formatChapterForPublish || !splitChapterForPublish || !publishChecklist || !updateScheduleStats || !introVariants) {
    preview.value = "";
    const list = $("#publishChecklist");
    if (list) list.innerHTML = `<p class="hint">发布模块未加载，请刷新页面后重试。</p>`;
    return;
  }
  touchChapter(); // 以编辑器最新正文为准（renderInsight 已调过，重复调用无副作用）
  const chapter = activeChapter();
  const opts = publishOpts();
  try {
    preview.value = chapter ? formatChapterForPublish(chapter, opts) : "";
    renderPublishSplit(chapter, opts);
    renderPublishChecklist(novel, chapter);
    renderPublishSchedule(novel);
    renderPublishIntro(novel);
  } catch (err) {
    const list = $("#publishChecklist");
    if (list) list.innerHTML = `<p class="hint">发布助手计算失败：${esc(err && err.message ? err.message : err)}</p>`;
  }
}
function renderPublishSplit(chapter, opts) {
  const box = $("#publishSplit"); if (!box) return;
  const parts = chapter ? splitChapterForPublish(chapter, 2000) : [];
  publishState.parts = parts;
  if (!parts.length) { box.innerHTML = `<p class="hint">暂无章节。</p>`; return; }
  const head = parts.length === 1
    ? `<p class="hint">本章 ${parts[0].words.toLocaleString()} 字，未超过 2000 字，无需拆分（仍可逐份复制）。</p>`
    : `<p class="hint">本章可拆为 ${parts.length} 份发布（作者的话只附在最后一份）：</p>`;
  box.innerHTML = head + parts.map((p, i) => `
    <div class="name-result">
      <div class="name-main-static"><b>${esc(p.title)}</b><span class="insight-meta">${p.words.toLocaleString()} 字</span></div>
      <button class="btn small ghost" data-publish-part="${i}">复制这一份</button>
    </div>`).join("");
  $$("[data-publish-part]", box).forEach(b => b.onclick = () => {
    const i = Number(b.dataset.publishPart);
    const part = publishState.parts[i]; if (!part) return;
    const isLast = i === publishState.parts.length - 1;
    const text = formatChapterForPublish(part, { platform: opts.platform, authorNote: isLast ? opts.authorNote : "" });
    copyText(text, `已复制第 ${i + 1} 份「${part.title}」`);
  });
}
const PUBLISH_LEVELS = { ok: { label: "通过", cls: "pub-ok" }, warn: { label: "注意", cls: "pub-warn" }, error: { label: "问题", cls: "pub-error" } };
function renderPublishChecklist(novel, chapter) {
  const box = $("#publishChecklist"); if (!box) return;
  const items = publishChecklist(liveNovelView(novel), chapter) || [];
  box.innerHTML = items.map(it => {
    const lv = PUBLISH_LEVELS[it.level] || PUBLISH_LEVELS.warn;
    return `<div class="publish-check ${lv.cls}">
      <span class="badge ${lv.cls}">${lv.label}</span>
      <span><b>${esc(it.item)}</b><span class="insight-context">${esc(it.detail)}</span></span>
    </div>`;
  }).join("") || `<p class="hint">暂无体检结果。</p>`;
}
function renderPublishSchedule(novel) {
  const box = $("#publishSchedule"); if (!box) return;
  const goal = novel.dailyGoal > 0 ? novel.dailyGoal : 2000;
  const s = updateScheduleStats(state.daily, todayKey(), goal);
  const breakText = s.breakDays == null ? "暂无记录" : s.breakDays === 0 ? "未断更" : `断更 ${s.breakDays} 天`;
  const lastText = s.lastUpdateKey ? `${s.lastUpdateKey}${s.daysSinceLastUpdate === 0 ? "（今天）" : s.daysSinceLastUpdate === 1 ? "（昨天）" : `（${s.daysSinceLastUpdate} 天前）`}` : "从未更新";
  const month = s.month || { totalWords: 0, activeDays: 0, goalDays: null, updateRate: 0 };
  box.innerHTML = `<div class="stats-grid publish-stats">
      <div class="stat-chip"><b>${esc(breakText)}</b><span>断更情况</span></div>
      <div class="stat-chip"><b>${(s.todayWords || 0).toLocaleString()}</b><span>今日字数</span></div>
      <div class="stat-chip"><b>${s.last7.activeDays} / 7 天</b><span>近 7 天更新（共 ${s.last7.totalWords.toLocaleString()} 字）</span></div>
      <div class="stat-chip"><b>${month.totalWords.toLocaleString()}</b><span>本月更新字数</span></div>
    </div>
    <p class="hint">上次更新：${esc(lastText)} · 本月更新 ${month.activeDays} 天（更新率 ${month.updateRate}%）${month.goalDays != null ? ` · 达标 ${month.goalDays} 天` : ""} · 每日目标 ${goal.toLocaleString()} 字。字数按本浏览器写作记录统计。</p>`;
}
function renderPublishIntro(novel) {
  const box = $("#publishIntro"); if (!box) return;
  const variants = introVariants(novel.intro || "");
  publishState.intro = variants;
  if (!variants.long) { box.innerHTML = `<p class="hint">作品简介为空，先在作品设置里补一句钩子 + 主角处境 + 核心冲突，这里会自动生成三版本。</p>`; return; }
  const rows = [
    ["oneLiner", "一句话版（≤30 字）", variants.oneLiner],
    ["short", "短版（≤100 字）", variants.short],
    ["long", "完整版", variants.long],
    ["hook", "首句钩子", variants.hook]
  ];
  box.innerHTML = rows.map(([key, label, text]) => `
    <div class="name-result">
      <div class="name-main-static"><b>${label}</b><span class="insight-context">${esc(text)}</span></div>
      <button class="btn small ghost" data-intro-copy="${key}">复制</button>
    </div>`).join("");
  $$("[data-intro-copy]", box).forEach(b => b.onclick = () => {
    const text = publishState.intro && publishState.intro[b.dataset.introCopy];
    if (text) copyText(text, "已复制简介版本");
  });
}

function renderInsight() {
  const novel = activeNovel(); if (!novel) return;
  touchChapter(); // 以编辑器最新正文为准
  syncSensitiveWordsInput();
  syncNameTypeOpts();
  try { renderPublish(); } catch (err) {
    const box = $("#publishChecklist");
    if (box) box.innerHTML = `<p class="hint">发布助手计算失败：${esc(err && err.message ? err.message : err)}</p>`;
  }
  try { renderInsightOutline(novel); } catch (err) {
    const box = $("#insightOutline");
    if (box) box.innerHTML = `<p class="hint">大纲分析失败：${esc(err && err.message ? err.message : err)}</p>`;
  }
  renderWorldInsight(novel);
  try { renderInsightDialogues(novel); } catch (err) {
    const box = $("#insightDialogues");
    if (box) box.innerHTML = `<p class="hint">人物对话集计算失败：${esc(err && err.message ? err.message : err)}</p>`;
  }
  if (!extractCharacterMentions) {
    $("#insightCharacters").innerHTML = `<p class="hint">洞察模块未加载，请刷新页面后重试。</p>`;
    return;
  }
  try {
    renderInsightCharacters(novel);
    renderInsightGraph(novel);
    renderInsightTimeline(novel);
    renderInsightForeshadow(novel);
  } catch (err) {
    $("#insightCharacters").innerHTML = `<p class="hint">洞察计算失败：${esc(err && err.message ? err.message : err)}</p>`;
  }
}

/* 大纲区块：覆盖率（对照大纲设定卡）/ 每章目标欠字排行 / 本章场景卡。
   一律传 liveNovelView，回收站章节不计入统计与排行。 */
function renderInsightOutline(novel) {
  const box = $("#insightOutline"); if (!box) return;
  if (!outlineCoverage || !chapterTargets || !sceneCardsFromChapter) {
    box.innerHTML = `<p class="hint">大纲模块未加载，请刷新页面后重试。</p>`;
    return;
  }
  const view = liveNovelView(novel);
  const cov = outlineCoverage(view);
  const target = novel.dailyGoal > 0 ? novel.dailyGoal : 2000;
  const targets = chapterTargets(view, target);
  const chapter = activeChapter();
  const scenes = chapter ? sceneCardsFromChapter(chapter) : [];
  const pct = r => Math.round(r * 1000) / 10 + "%";
  const listCap = 30;
  let html = "";
  if (!cov.totalOutline) {
    html += `<p class="hint">还没有可对照的大纲。在「设定卡」页新建类型为「大纲」的卡片，每行写一章，如「第一章 夜行：主角出发」，这里就会统计已完成 / 草稿 / 未写与覆盖率。也可以用 AI 助手的「生成大纲（全书）」先起草一份。</p>`;
  } else {
    html += `<div class="stats-grid outline-stats">
      <div class="stat-chip"><b>${pct(cov.coverageRate)}</b><span>大纲覆盖率</span></div>
      <div class="stat-chip"><b>${cov.doneCount}</b><span>已完成</span></div>
      <div class="stat-chip"><b>${cov.draftCount}</b><span>草稿中</span></div>
      <div class="stat-chip"><b>${cov.missingCount}</b><span>未写</span></div>
    </div>
    <div class="progress outline-progress"><i style="width:${Math.min(100, cov.coverageRate * 100)}%"></i></div>
    <p class="hint">大纲共 ${cov.totalOutline} 章，完成率 ${pct(cov.doneRate)}。</p>`;
    if (cov.missing.length) {
      html += `<h4 class="outline-sub">未写清单（${cov.missing.length}）</h4>` +
        cov.missing.slice(0, listCap).map(e => `<div class="insight-item outline-static"><b>${esc(e.title)}</b>${e.summary ? `<span class="insight-context">${esc(e.summary)}</span>` : ""}</div>`).join("") +
        (cov.missing.length > listCap ? `<p class="hint">仅显示前 ${listCap} 条，共 ${cov.missing.length} 条未写。</p>` : "");
    }
    if (cov.extraChapters.length) {
      html += `<h4 class="outline-sub">大纲外额外章节（${cov.extraChapters.length}，点击跳章）</h4>` +
        cov.extraChapters.slice(0, listCap).map(c => `<button class="insight-item" data-insight-chapter="${c.index}"><b>${esc(c.title || "未命名章节")}</b> <span class="badge ${c.status === "done" ? "done" : ""}">${c.status === "done" ? "完成" : "草稿"}</span><span class="insight-meta">${c.words.toLocaleString()} 字</span></button>`).join("") +
        (cov.extraChapters.length > listCap ? `<p class="hint">仅显示前 ${listCap} 章，共 ${cov.extraChapters.length} 章。</p>` : "");
    }
  }
  html += `<h4 class="outline-sub">每章字数目标</h4>
    <p class="hint">按每章 ${targets.target.toLocaleString()} 字（作品每日目标，未设则 2000）：达标 ${targets.metCount}/${targets.totalChapters} 章（${pct(targets.metRate)}），平均 ${targets.averageWords.toLocaleString()} 字/章，全书${targets.totalDiff >= 0 ? "超出" : "还差"} ${Math.abs(targets.totalDiff).toLocaleString()} 字。</p>`;
  if (targets.shortfallRanking.length) {
    html += targets.shortfallRanking.slice(0, 10).map(c => `<button class="insight-item" data-insight-chapter="${c.index}"><b>${esc(c.title || "未命名章节")}</b> <span class="badge warn">欠 ${c.shortfall.toLocaleString()} 字</span><span class="insight-meta">${c.words.toLocaleString()} / ${c.target.toLocaleString()} 字（${pct(c.ratio)}）</span></button>`).join("") +
      (targets.shortfallRanking.length > 10 ? `<p class="hint">欠字排行仅显示前 10 章，共 ${targets.shortfallRanking.length} 章未达标。</p>` : "");
  } else if (targets.totalChapters) {
    html += `<p class="hint">全部章节都已达到每章目标。</p>`;
  }
  html += `<h4 class="outline-sub">本章场景卡${chapter ? `（${esc(chapter.title || "未命名章节")}）` : ""}</h4>`;
  if (!scenes.length) {
    html += `<p class="hint">本章暂无正文，写下内容后这里会按分隔行 / 场景标题 / 时间地点行切出场景卡。</p>`;
  } else {
    html += scenes.map(sc => `<div class="insight-item outline-static"><b>${esc(sc.heading)}</b> <span class="badge">${sc.words.toLocaleString()} 字</span> <span class="badge">对话 ${pct(sc.dialogueRatio)}</span>${sc.preview ? `<span class="insight-context">${esc(sc.preview)}</span>` : ""}</div>`).join("");
  }
  box.innerHTML = html;
  bindInsightJumps(box);
}

/* 人物对话集（schedule-tools.js extractDialogues / dialogueStats）：
   人物名取类型为「人物」（兼容「角色」）的设定卡标题，经 parseCharacterName
   清洗（如「主角 · 林晚」→「林晚」）；卡内「别名：晚晚、小晚」一行登记别名。
   传完整章节数组，模块内部排除回收站章，chapterIndex 为原始下标，
   渲染样本时换算成未删章下标再走 bindInsightJumps 跳章。 */
const dialogueState = { novelId: null, expanded: new Set() };
function dialogueCharactersOf(novel) {
  const byName = new Map();
  const skipped = [];
  (novel.notes || []).filter(n => n && (n.type === "人物" || n.type === "角色")).forEach(note => {
    const name = parseCharacterName ? parseCharacterName(note.title) : String(note.title || "").trim();
    if (!name) { skipped.push(note.title || "无标题"); return; }
    const aliases = [];
    const m = String(note.content || "").match(/^(?:别名|绰号|称呼|昵称)\s*[:：]\s*(.+)$/m);
    if (m) m[1].split(/[、，,／/\s]+/).map(s => s.trim()).filter(s => s && s !== name && s.length <= 12)
      .slice(0, 8).forEach(a => { if (!aliases.includes(a)) aliases.push(a); });
    if (byName.has(name)) {
      aliases.forEach(a => { if (!byName.get(name).aliases.includes(a)) byName.get(name).aliases.push(a); });
    } else byName.set(name, { name, aliases });
  });
  return { characters: [...byName.values()], skipped };
}
function renderInsightDialogues(novel) {
  const box = $("#insightDialogues"); if (!box) return;
  if (!extractDialogues || !dialogueStats) {
    box.innerHTML = `<p class="hint">对话集模块未加载，请刷新页面后重试。</p>`;
    return;
  }
  if (dialogueState.novelId !== novel.id) {
    dialogueState.novelId = novel.id;
    dialogueState.expanded = new Set();
  }
  const { characters, skipped } = dialogueCharactersOf(novel);
  if (!characters.length) {
    box.innerHTML = `<p class="hint">还没有可识别的人物。去「设定卡」页新建类型为「人物」的卡片（标题写人名，如「主角 · 林晚」；卡内加一行「别名：晚晚」可登记别名），这里就会按人物汇总全书台词。${skipped.length ? `现有 ${skipped.length} 张人物卡没能识别出人名（${skipped.map(t => `「${esc(t)}」`).join("、")}），把标题改成「主角 · 名字」这类格式即可。` : ""}</p>`;
    return;
  }
  const extracted = extractDialogues(novel.chapters || [], characters, { sampleLimit: 20 });
  const stats = dialogueStats(novel.chapters || [], characters);
  const live = liveChapters(novel);
  const liveIndexOf = origIndex => {
    const ch = (novel.chapters || [])[origIndex];
    return ch ? live.indexOf(ch) : -1;
  };
  const clip = (s, n) => { s = String(s || ""); return s.length > n ? s.slice(0, n) + "…" : s; };
  const groupByName = new Map(extracted.groups.map(g => [g.name, g]));
  const rows = stats.characters.slice(0, 50).map(c => ({
    name: c.name, count: c.count, totalChars: c.totalChars, avgLength: c.avgLength,
    mentionCount: c.mentionCount, longest: c.longest,
    samples: (groupByName.get(c.name) || {}).samples || []
  }));
  const unattributed = groupByName.get("未归属");
  if (unattributed && unattributed.count > 0) {
    rows.push({
      name: "未归属", count: unattributed.count, totalChars: unattributed.totalChars,
      avgLength: unattributed.avgLength, mentionCount: null, longest: null,
      samples: unattributed.samples || []
    });
  }
  let html = `<div class="stats-grid">
      <div class="stat-chip"><b>${stats.dialoguePercent}%</b><span>对话占比（对话 ${stats.totalDialogueChars.toLocaleString()} / 正文 ${stats.totalContentChars.toLocaleString()} 字）</span></div>
      <div class="stat-chip"><b>${stats.totalDialogues} 句</b><span>全书台词</span></div>
      <div class="stat-chip"><b>${stats.unattributedCount} 句</b><span>未归属台词</span></div>
      <div class="stat-chip"><b>${characters.length} 位</b><span>人物设定卡</span></div>
    </div>`;
  if (!stats.totalDialogues) {
    html += `<p class="hint">正文中还没识别到对话（成对引号「…」「“…”」内的文字）。写下人物对白后这里会自动汇总。</p>`;
  }
  html += rows.map((r, i) => {
    const expanded = dialogueState.expanded.has(r.name);
    const samplesHtml = expanded && r.samples.length
      ? `<div class="dialogue-samples">${r.samples.map(s => {
          const li = liveIndexOf(s.chapterIndex);
          return li >= 0
            ? `<button class="insight-item" data-insight-chapter="${li}"><span class="badge">${esc(s.chapterTitle)}</span><span class="insight-context">「${esc(clip(s.text, 200))}」</span></button>`
            : `<div class="insight-item outline-static"><span class="badge">${esc(s.chapterTitle)}</span><span class="insight-context">「${esc(clip(s.text, 200))}」</span></div>`;
        }).join("")}${r.count > r.samples.length ? `<p class="hint">仅显示最近 ${r.samples.length} 句，共 ${r.count} 句；点击样本跳到对应章。</p>` : `<p class="hint">点击样本跳到对应章。</p>`}</div>`
      : "";
    return `<div class="dialogue-person">
      <button class="insight-item dialogue-head" data-dialogue-toggle="${i}" aria-expanded="${expanded}">
        <b>${esc(r.name)}</b>
        <span class="badge ${r.count ? "done" : "warn"}">${r.count} 句台词</span>
        <span class="insight-meta">总字数 ${r.totalChars.toLocaleString()} · 平均句长 ${r.avgLength} 字${r.mentionCount != null ? ` · 正文提及 ${r.mentionCount} 次` : ""}${r.count ? ` · 点击${expanded ? "收起" : "展开"}台词样本` : ""}</span>
        ${r.longest ? `<span class="insight-context">最长台词（${r.longest.chars} 字，${esc(r.longest.chapterTitle)}）：「${esc(clip(r.longest.text, 120))}」</span>` : ""}
      </button>
      ${samplesHtml}
    </div>`;
  }).join("");
  if (stats.characters.length > 50) html += `<p class="hint">共 ${stats.characters.length} 位人物，只显示台词最多的 50 位。</p>`;
  if (stats.silentCharacters.length) {
    html += `<p class="hint">只出场不说话（正文提及但没有归属台词）：${stats.silentCharacters.map(n => `<span class="badge warn">${esc(n)}</span>`).join(" ")}。可能是还没给台词，也可能是台词没被归属到他/她。</p>`;
  }
  const neverMentioned = stats.characters.filter(c => !c.mentioned).map(c => c.name);
  if (neverMentioned.length) {
    html += `<p class="hint">尚未在正文中出现：${neverMentioned.map(n => esc(n)).join("、")}。</p>`;
  }
  if (skipped.length) {
    html += `<p class="hint">以下人物卡没能识别出人名，未计入对话集：${skipped.map(t => `「${esc(t)}」`).join("、")}。把标题改成「主角 · 名字」这类格式即可识别。</p>`;
  }
  box.innerHTML = html;
  $$("[data-dialogue-toggle]", box).forEach(b => b.onclick = () => {
    const row = rows[Number(b.dataset.dialogueToggle)];
    if (!row || !row.count) return;
    if (dialogueState.expanded.has(row.name)) dialogueState.expanded.delete(row.name);
    else dialogueState.expanded.add(row.name);
    renderInsightDialogues(novel);
  });
  bindInsightJumps(box);
}

function renderInsightCharacters(novel) {
  const mentions = extractCharacterMentions(liveNovelView(novel));
  const skipped = mentions.skipped || [];
  let html = "";
  if (!mentions.length && !skipped.length) {
    html = `<p class="hint">还没有人物设定卡。在「设定卡」页新建类型为「人物」的卡片（标题写人名，如「主角 · 林晚」），这里就会统计每位人物在正文中的提及次数与出场章节。</p>`;
  } else if (mentions.length) {
    html = `<table class="analysis-table insight-table">
      <thead><tr><th>人物</th><th>总提及</th><th>出场章</th><th>首章</th><th>末章</th></tr></thead>
      <tbody>${mentions.slice(0, 50).map(m => `<tr>
        <td>${esc(m.name)}</td><td>${m.total}</td><td>${m.chaptersPresent}</td>
        <td class="insight-ch">${m.firstChapterTitle ? esc(m.firstChapterTitle) : "—"}</td>
        <td class="insight-ch">${m.lastChapterTitle ? esc(m.lastChapterTitle) : "—"}</td></tr>`).join("")}</tbody>
    </table>`;
    if (mentions.length > 50) html += `<p class="hint">共 ${mentions.length} 位人物，只显示提及最多的 50 位。</p>`;
    if (mentions.every(m => m.total === 0)) html += `<p class="hint">人物都还没在正文中出现过，写到他们出场后这里会自动更新。</p>`;
  }
  if (skipped.length) {
    html += `<p class="hint">以下人物卡没能识别出人名，未计入统计：${skipped.map(x => `「${esc(x.noteTitle || "无标题")}」${x.reason ? `（${esc(x.reason)}）` : ""}`).join("、")}。把标题改成「主角 · 名字」这类格式即可识别。</p>`;
  }
  $("#insightCharacters").innerHTML = html;
}

function renderInsightGraph(novel) {
  const box = $("#insightGraph");
  const graph = buildRelationshipGraph(liveNovelView(novel), { granularity: "chapter" });
  const nodes = graph.nodes.slice(0, 12);
  const names = new Set(nodes.map(n => n.name));
  const edges = graph.edges.filter(e => names.has(e.source) && names.has(e.target)).slice(0, 40);
  if (!nodes.length) {
    box.innerHTML = `<p class="hint">暂无人物数据：先建人物设定卡并在正文中写到他们，关系图会按同章共现自动生成。</p>`;
    return;
  }
  if (!edges.length) {
    box.innerHTML = `<p class="hint">人物尚未在同一章共同出现过，暂无共现关系。${nodes.length === 1 ? "（目前只有一位人物）" : ""}</p>`;
    return;
  }
  const W = 320, H = 280, cx = W / 2, cy = H / 2, R = Math.min(W, H) / 2 - 46;
  const maxMentions = Math.max(1, ...nodes.map(n => n.mentions));
  const maxWeight = Math.max(1, ...edges.map(e => e.weight));
  const pos = new Map(nodes.map((n, i) => {
    const angle = nodes.length === 1 ? 0 : (i / nodes.length) * Math.PI * 2 - Math.PI / 2;
    return [n.name, {
      x: nodes.length === 1 ? cx : cx + R * Math.cos(angle),
      y: nodes.length === 1 ? cy : cy + R * Math.sin(angle),
      r: 13 + 11 * Math.sqrt(n.mentions / maxMentions)
    }];
  }));
  const edgeSvg = edges.map(e => {
    const a = pos.get(e.source), b = pos.get(e.target);
    const w = (1 + 4.5 * (e.weight / maxWeight)).toFixed(1);
    return `<line class="graph-edge" x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}" stroke-width="${w}"><title>${esc(e.source)} 与 ${esc(e.target)}：同章共现 ${e.weight} 次</title></line>`;
  }).join("");
  const nodeSvg = nodes.map(n => {
    const p = pos.get(n.name);
    const label = n.name.length > 6 ? n.name.slice(0, 6) + "…" : n.name;
    return `<g><title>${esc(n.name)}：提及 ${n.mentions} 次，出场 ${n.chaptersPresent} 章</title>
      <circle class="graph-node" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${p.r.toFixed(1)}"></circle>
      <text class="graph-label" x="${p.x.toFixed(1)}" y="${(p.y + p.r + 14).toFixed(1)}" text-anchor="middle">${esc(label)}</text></g>`;
  }).join("");
  box.innerHTML = `<svg class="relation-graph" viewBox="0 0 ${W} ${H}" role="img" aria-label="人物关系图">${edgeSvg}${nodeSvg}</svg>
    <p class="hint">圆越大提及越多；悬停/长按可看共现次数。${graph.nodes.length > 12 ? `共 ${graph.nodes.length} 位人物，只画提及最多的 12 位。` : ""}</p>`;
}

function renderInsightTimeline(novel) {
  const box = $("#insightTimeline");
  const timeline = buildTimeline(liveNovelView(novel), { limit: 200 });
  if (!timeline.length) {
    box.innerHTML = `<p class="hint">正文中还没识别到时间表达（如「三天后」「清晨」「三年前」）。写到时间推进时，这里会按章节顺序列出，方便核对时间线。</p>`;
    return;
  }
  const shown = insightExpanded.timeline ? timeline : timeline.slice(0, INSIGHT_LIST_PAGE);
  box.innerHTML = shown.map(t => `
    <button class="insight-item" data-insight-chapter="${t.chapterIndex}">
      <span class="badge">${esc(t.chapterTitle)}</span> <b>${esc(t.timeExpr)}</b>
      <span class="insight-context">${esc(t.context)}</span>
    </button>`).join("")
    + (timeline.length > INSIGHT_LIST_PAGE
      ? `<button class="btn small ghost block" id="btnTimelineToggle">${insightExpanded.timeline ? "收起" : `展开全部 ${timeline.length} 条`}</button>` : "")
    + (timeline.truncated ? `<p class="hint">时间表达较多，只取前 200 条。</p>` : "");
  bindInsightJumps(box);
  const toggle = $("#btnTimelineToggle", box);
  if (toggle) toggle.onclick = () => { insightExpanded.timeline = !insightExpanded.timeline; renderInsightTimeline(novel); };
}

function renderInsightForeshadow(novel) {
  const box = $("#insightForeshadow");
  const view = liveNovelView(novel);
  const matched = matchForeshadows(foreshadowCandidates(view, { limit: 80 }), view);
  if (!matched.length) {
    box.innerHTML = `<p class="hint">还没识别到疑似伏笔句（含「似乎」「总觉得」「多年后」等信号词的句子）。埋下悬念后这里会列出，并粗略判断后续是否回收。</p>`;
    return;
  }
  const open = matched.filter(c => c.status !== "possibly-resolved").length;
  const shown = insightExpanded.foreshadow ? matched : matched.slice(0, INSIGHT_LIST_PAGE);
  box.innerHTML = `<p class="hint">共 ${matched.length} 条候选，其中 ${open} 条疑似未回收。</p>`
    + shown.map(c => `
    <button class="insight-item" data-insight-chapter="${c.chapterIndex}">
      <span class="badge ${c.status === "possibly-resolved" ? "done" : "warn"}">${c.status === "possibly-resolved" ? "可能已回收" : "疑似未回收"}</span>
      <span class="badge">${esc(c.chapterTitle)}</span>
      <span class="insight-context">${esc(c.sentence)}</span>
      <span class="insight-meta">信号词：${esc((c.signals || []).join("、"))}${c.status === "possibly-resolved" && c.matchedChapterTitle ? ` · 疑似回收于「${esc(c.matchedChapterTitle)}」` : ""}</span>
    </button>`).join("")
    + (matched.length > INSIGHT_LIST_PAGE
      ? `<button class="btn small ghost block" id="btnForeshadowToggle">${insightExpanded.foreshadow ? "收起" : `展开全部 ${matched.length} 条`}</button>` : "");
  bindInsightJumps(box);
  const toggle = $("#btnForeshadowToggle", box);
  if (toggle) toggle.onclick = () => { insightExpanded.foreshadow = !insightExpanded.foreshadow; renderInsightForeshadow(novel); };
}

/* ---------- 文本清洗 ---------- */
function cleanChapterModal() {
  const novel = activeNovel(), chapter = activeChapter();
  if (!novel || !chapter) return;
  if (!cleanPlatformText) return toast("清洗模块未加载，请刷新页面后重试");
  touchChapter();
  const original = $("#editor").value;
  const result = cleanPlatformText(original);
  if (result.text === original) return toast("本章无需清洗：没有发现广告水印行或平台复制痕迹");
  const st = result.stats || {};
  const extras = [
    st.htmlTagsRemoved ? `去除 HTML 标签 ${st.htmlTagsRemoved} 处` : "",
    st.entitiesDecoded ? `解码 HTML 实体 ${st.entitiesDecoded} 处` : "",
    st.zeroWidthRemoved ? `去除零宽字符 ${st.zeroWidthRemoved} 个` : ""
  ].filter(Boolean);
  openModal("清洗本章预览", `
    <p style="line-height:1.7">将删除 <b>${result.removedLines.length}</b> 行广告/水印，全文 ${st.originalLength ?? original.length} → ${st.cleanedLength ?? result.text.length} 字${extras.length ? "；" + extras.join("；") : ""}。确认后会先为当前正文存一份历史快照，再替换，可在「历史」里恢复。</p>
    ${result.removedLines.length ? `<h3>将被删除的行</h3><ul class="removed-lines">${result.removedLines.slice(0, 50).map(l => `<li>${esc(l)}</li>`).join("")}</ul>${result.removedLines.length > 50 ? `<p class="hint">另有 ${result.removedLines.length - 50} 行未列出。</p>` : ""}` : `<p class="hint">没有整行删除，主要是清理空白、缩进与多余空行。</p>`}
    <h3>清洗后预览（开头）</h3>
    <pre class="clean-preview">${esc(result.text.slice(0, 600))}${result.text.length > 600 ? "\n……" : ""}</pre>`, [
    { label: "取消", onClick: closeModal },
    { label: "确认清洗", primary: true, onClick: () => {
      addSnapshot(chapter, true); // 先存快照（取编辑器当前正文）
      $("#editor").value = result.text;
      pushUndo("clean");
      lastEditorWordCount = wordCount(result.text); // 清洗造成的字数变化不计入今日写作量
      touchChapter(); saveState(true); closeModal(); render();
      toast(`清洗完成，删除 ${result.removedLines.length} 行，原稿已存历史快照`);
    } }
  ]);
}

/* ---------- 一键排版（format-tools） ---------- */
// 预览先行：changes 逐条计数 + 排版后开头预览 + 长段落提示；确认后先存快照再替换，
// 字数变化不计今日量（对齐 lastEditorWordCount），本章排版可一步撤销；回收站章不参与全书排版。
function formatOptionsFromInputs() {
  return {
    indent: $("#fmtIndent") && $("#fmtIndent").checked ? "fullwidth" : "none",
    blankLineBetweenParagraphs: !$("#fmtBlankLine") || $("#fmtBlankLine").checked
  };
}
function longParagraphsHtml(text, chapterTitle) {
  if (!detectLongParagraphs) return "";
  const longs = detectLongParagraphs(text, 500);
  if (!longs.length) return "";
  const shown = longs.slice(0, 20);
  return `<h3>长段落提示（${chapterTitle ? esc(chapterTitle) + " · " : ""}共 ${longs.length} 段超过 500 字，只提示不自动拆段）</h3>
    <ul class="hint-list">${shown.map(p => `<li>第 ${p.index + 1} 段（原文第 ${p.lineNumber} 行）· ${p.length.toLocaleString()} 字：${esc(p.preview || "")}${p.suggestion ? `<br><span class="hint">${esc(p.suggestion)}</span>` : ""}</li>`).join("")}</ul>
    ${longs.length > shown.length ? `<p class="hint">另有 ${longs.length - shown.length} 段未列出。</p>` : ""}`;
}
function formatModal() {
  const novel = activeNovel(), chapter = activeChapter();
  if (!novel || !chapter) return;
  if (!formatText) return toast("排版模块未加载，请刷新页面后重试");
  touchChapter(); // 先同步编辑器最新正文，预览才准
  let latest = null; // { scope, results: [{chapter, result}], totalChanges }
  openModal("一键排版", `
    <p style="line-height:1.7">规范英文标点转全角、省略号/破折号、重复标点、弯引号、标点旁空格与空行。先看预览，确认后会先为受影响章节存历史快照再替换（本章可撤销），排版造成的字数变化不计入今日写作量。回收站章节不参与全书排版。</p>
    <div class="find-replace-scope" role="radiogroup" aria-label="排版范围">
      <label><input type="radio" name="fmtScope" value="chapter" checked> 本章</label>
      <label><input type="radio" name="fmtScope" value="book"> 全书（${liveChapters(novel).length} 章，不含回收站）</label>
    </div>
    <div class="find-replace-scope">
      <label><input type="checkbox" id="fmtIndent" checked> 段首缩进（两全角空格）</label>
      <label><input type="checkbox" id="fmtBlankLine" checked> 段间空行</label>
    </div>
    <div id="formatPreview" aria-live="polite"></div>`, [
    { label: "取消", onClick: closeModal },
    { label: "确认排版", primary: true, onClick: applyFormat }
  ]);
  function computePreview() {
    const scope = document.querySelector('input[name="fmtScope"]:checked').value;
    const options = formatOptionsFromInputs();
    const targets = scope === "book" ? liveChapters(novel) : [chapter];
    const results = targets.map(c => ({
      chapter: c,
      original: c.id === chapter.id ? $("#editor").value : (c.content || ""),
      result: formatText(c.id === chapter.id ? $("#editor").value : (c.content || ""), options)
    }));
    const totalChanges = results.reduce((sum, r) => sum + r.result.totalChanges, 0);
    const changed = results.filter(r => r.result.text !== r.original);
    latest = { scope, results, totalChanges, changed };
    // changes 逐条计数（全书时按类型汇总）
    const byType = new Map();
    results.forEach(r => r.result.changes.forEach(ch => {
      const entry = byType.get(ch.type) || { label: ch.label, count: 0 };
      entry.count += ch.count; byType.set(ch.type, entry);
    }));
    const changesHtml = byType.size
      ? `<ul class="hint-list">${[...byType.values()].map(ch => `<li>${esc(ch.label)}：${ch.count} 处</li>`).join("")}</ul>`
      : `<p class="hint">没有需要排版的改动，正文已经很规范了。</p>`;
    const previewSource = changed[0] || results[0];
    const bookSummary = scope === "book"
      ? `<h3>逐章汇总</h3><ul class="hint-list">${results.map(r => `<li>${esc(r.chapter.title || "未命名章节")}：${r.result.totalChanges} 处${r.result.changes.length ? "（" + r.result.changes.map(ch => `${esc(ch.label)} ${ch.count}`).join("、") + "）" : ""}</li>`).join("")}</ul>`
      : "";
    const longHtml = scope === "book"
      ? results.map(r => longParagraphsHtml(r.original, r.chapter.title || "未命名章节")).join("")
      : longParagraphsHtml(results[0].original, "");
    $("#formatPreview").innerHTML = `
      <p style="line-height:1.7">${scope === "book" ? `全书 ${results.length} 章` : "本章"}共将修改 <b>${totalChanges}</b> 处${scope === "book" ? `，其中 ${changed.length} 章有变化` : ""}。</p>
      ${changesHtml}
      ${bookSummary}
      <h3>排版后预览（开头${scope === "book" && previewSource ? " · " + esc(previewSource.chapter.title || "未命名章节") : ""}）</h3>
      <pre class="clean-preview">${esc((previewSource ? previewSource.result.text : "").slice(0, 600))}${previewSource && previewSource.result.text.length > 600 ? "\n……" : ""}</pre>
      ${longHtml}`;
  }
  function applyFormat() {
    if (!latest) computePreview();
    if (!latest.changed.length) return toast("没有需要排版的改动，未做替换");
    // 确认后先逐章存快照（当前章取编辑器最新正文），再替换
    latest.changed.forEach(r => addSnapshot(r.chapter, true));
    latest.changed.forEach(r => { r.chapter.content = r.result.text; r.chapter.updatedAt = Date.now(); });
    novel.updatedAt = Date.now();
    const current = latest.results.find(r => r.chapter.id === chapter.id);
    if (current && current.result.text !== current.original) {
      $("#editor").value = current.result.text;
      pushUndo("format-tools"); // 本章排版可一步撤销
    }
    lastEditorWordCount = wordCount($("#editor").value); // 排版字数变化不计今日量
    saveState(true); closeModal(); render();
    toast(latest.scope === "book"
      ? `全书排版完成：${latest.changed.length} 章共 ${latest.totalChanges} 处，原稿已逐章存历史快照`
      : `排版完成：共 ${latest.totalChanges} 处，原稿已存历史快照（可撤销）`);
  }
  $$('input[name="fmtScope"]').forEach(r => r.onchange = computePreview);
  $("#fmtIndent").onchange = computePreview;
  $("#fmtBlankLine").onchange = computePreview;
  computePreview();
}

/* ---------- 同步中心（sync-tools） ---------- */
// 安全红线：同步包由 buildSyncPayload 组装，绝不含 API Key 与 WebDAV 密码；
// WebDAV 密码只存 sessionStorage（关标签页即清除）或内存，绝不写 localStorage 明文，
// 也不进同步包/settings。设备名与 WebDAV 地址/用户名存 settings（非敏感，可随同步包迁移）。
const WEBDAV_PASSWORD_SESSION_KEY = "mojian-webdav-password";
let webdavPasswordMemory = "";
function getWebdavPassword() {
  try { return sessionStorage.getItem(WEBDAV_PASSWORD_SESSION_KEY) || webdavPasswordMemory; }
  catch { return webdavPasswordMemory; }
}
function setWebdavPassword(password) {
  webdavPasswordMemory = password || "";
  try {
    if (password) sessionStorage.setItem(WEBDAV_PASSWORD_SESSION_KEY, password);
    else sessionStorage.removeItem(WEBDAV_PASSWORD_SESSION_KEY);
  } catch { /* sessionStorage 不可用时只留在内存 */ }
}
function syncModuleReady() {
  return !!(buildSyncPayload && parseSyncPayload && compareSync && mergeStates && webdavRequestPlan);
}
function saveSyncConfigFromInputs() {
  const deviceName = $("#syncDeviceName") ? $("#syncDeviceName").value.trim().slice(0, 64) : (state.settings.deviceName || "");
  state.settings.deviceName = deviceName;
  if ($("#syncWebdavUrl")) state.settings.webdavUrl = $("#syncWebdavUrl").value.trim();
  if ($("#syncWebdavUsername")) state.settings.webdavUsername = $("#syncWebdavUsername").value.trim();
  if ($("#syncWebdavPassword")) setWebdavPassword($("#syncWebdavPassword").value);
  saveState(true);
  return deviceName;
}
function syncStatusHtml(html) {
  const box = $("#syncStatus");
  if (box) box.innerHTML = html;
}
function webdavAuthHeaders(username, password) {
  if (!username && !password) return {};
  // btoa 只吃 Latin1：先 UTF-8 编码再转义，中文用户名/密码也能用
  const raw = `${username || ""}:${password || ""}`;
  return { Authorization: "Basic " + btoa(unescape(encodeURIComponent(raw))) };
}
function webdavErrorHint(err, action) {
  const msg = err && err.message ? err.message : String(err);
  if (err instanceof TypeError || /failed to fetch|networkerror|load failed/i.test(msg)) {
    return `${action}失败：浏览器未能连通 WebDAV 服务器。常见原因是服务器未开启 CORS 跨域（需允许本站来源、PUT/GET/OPTIONS 方法与 Authorization 请求头），或网络/地址不通。请检查地址后重试，或改用「导出/导入同步包文件」手动同步。`;
  }
  return `${action}失败：${msg}`;
}
function openSyncModal() {
  if (!syncModuleReady()) return toast("同步模块未加载，请刷新页面后重试");
  if (activeNovel()) touchChapter(); // 同步前先把编辑器最新正文落进状态
  let pendingPayload = null; // parseSyncPayload 校验通过、待选策略合并的远端包
  openModal("同步中心", `
    <p style="line-height:1.7">在多台设备间同步全部作品、灵感收件箱、每日字数与非敏感设置。<b>同步包绝不包含 API Key，也绝不包含 WebDAV 密码</b>；换设备后 API Key 需重新填写。删除的作品不会经同步传播到其他设备（合并时两边独有的作品都会保留）。</p>
    <label>本机设备名<input id="syncDeviceName" value="${esc(state.settings.deviceName || "")}" placeholder="例如：手机 / 家里电脑（会写进同步包，方便辨认来源）"></label>
    <h3 style="margin-top:20px">同步包文件</h3>
    <div class="row wrap">
      <button type="button" class="btn primary" id="btnSyncExport">导出同步包文件</button>
      <label class="btn ghost" style="margin:0">导入同步包<input id="syncImportFile" type="file" accept=".json,application/json" hidden></label>
    </div>
    <p class="hint">导出为 JSON 文件（不含 API Key）；在另一台设备打开同步中心导入即可。导入会先校验完整性并显示新旧判定，再由你选择合并策略。每章字数目标、全书统一目标与阅读书签都在作品数据里，灵感收件箱是全局数据，两者都随同步包文件或 WebDAV 一起跨设备（收件箱合并按条目并集，删除的速记不会传播删除；阅读书签不会自动云同步，需手动导出/上传后在另一台导入/下载合并）。</p>
    <div class="find-replace-scope" role="radiogroup" aria-label="合并策略">
      <label><input type="radio" name="syncStrategy" value="newer-wins" checked> 以新为准（同作品取更新时间新的一版）</label>
      <label><input type="radio" name="syncStrategy" value="keep-both"> 保留两份（冲突时远端版另存「同步副本」，不覆盖本地）</label>
    </div>
    <div class="row wrap">
      <button type="button" class="btn primary" id="btnSyncApply" disabled>按所选策略合并导入</button>
    </div>
    <h3 style="margin-top:20px">WebDAV 同步（推荐免费：坚果云）</h3>
    <p class="hint" style="line-height:1.7">没有服务器也能同步：注册坚果云免费版后，在其「账户信息 → 安全选项」里添加应用并生成应用密码；WebDAV 地址填 <code>https://dav.jianguoyun.com/dav/墨间/</code>（先在坚果云里建好「墨间」文件夹），用户名填坚果云账号邮箱，密码填应用密码（不是登录密码）。上传会把全部作品、收件箱与非敏感设置打包覆盖云端那一份同步文件；下载不会直接覆盖本机，而是先校验并判定新旧，由你选合并策略——两边都改过同一本书时会判定冲突并默认建议「保留两份」，不会静默丢稿。同步包与上传内容绝不含 API Key 和 WebDAV 密码；删除的作品不会经同步传播。免费版流量与跨域策略以坚果云官网为准，若浏览器拦截跨域，可改用上方同步包文件手动同步。</p>
    <label>WebDAV 地址（目录或 .json 文件地址）<input id="syncWebdavUrl" value="${esc(state.settings.webdavUrl || "")}" placeholder="https://dav.example.com/remote.php/dav/files/用户名/墨间/"></label>
    <label>用户名<input id="syncWebdavUsername" value="${esc(state.settings.webdavUsername || "")}" placeholder="WebDAV 用户名" autocomplete="username"></label>
    <label>密码<input id="syncWebdavPassword" type="password" value="${esc(getWebdavPassword())}" placeholder="WebDAV 密码或应用专用密码" autocomplete="current-password"></label>
    <p class="hint">🔒 密码只保存在本标签页的 <code>sessionStorage</code>（关闭标签页即清除），<b>绝不存入 localStorage 明文，也不会写进同步包</b>；设备名、WebDAV 地址与用户名保存在本机设置中。建议使用 https 地址与应用专用密码；服务器需允许浏览器跨域（CORS），否则上传/下载会被浏览器拦截。</p>
    <div class="row wrap">
      <button type="button" class="btn primary" id="btnSyncWebdavUpload">上传到 WebDAV</button>
      <button type="button" class="btn ghost" id="btnSyncWebdavDownload">从 WebDAV 下载并合并</button>
      <button type="button" class="btn ghost" id="btnSyncWebdavForget">清除已保存密码</button>
    </div>
    <div id="syncStatus" class="sync-status" aria-live="polite"><p class="hint">尚未同步。导出/导入同步包，或配置 WebDAV 后上传/下载。</p></div>`, [
    { label: "保存设备名与 WebDAV 配置", onClick: () => { saveSyncConfigFromInputs(); toast("同步配置已保存（密码只存本标签页 sessionStorage）"); } },
    { label: "关闭", primary: true, onClick: closeModal }
  ]);

  function handleSyncImportText(jsonText, sourceLabel) {
    const parsed = parseSyncPayload(jsonText);
    if (!parsed.ok) {
      pendingPayload = null;
      $("#btnSyncApply").disabled = true;
      syncStatusHtml(`<p class="hint">❌ ${esc(sourceLabel)}校验未通过：${esc(parsed.error)}。未做任何合并，本机数据未改动。</p>`);
      return toast("同步包校验未通过，未合并");
    }
    pendingPayload = parsed.payload;
    if (activeNovel()) touchChapter();
    const cmp = compareSync(state, pendingPayload);
    const meta = pendingPayload.meta || {};
    const statusLabel = { same: "两边一致", "local-newer": "本机较新", "remote-newer": "远端较新", conflict: "两边都有更新（冲突）" }[cmp.status] || cmp.status;
    $("#btnSyncApply").disabled = false;
    // 冲突时默认建议保留两份，避免覆盖丢稿
    if (cmp.status === "conflict") {
      const keepBoth = document.querySelector('input[name="syncStrategy"][value="keep-both"]');
      if (keepBoth) keepBoth.checked = true;
    }
    syncStatusHtml(`
      <p style="line-height:1.7">✅ ${esc(sourceLabel)}校验通过：来自「${esc(meta.deviceName || "未命名设备")}」，导出于 ${esc(meta.exportedAt ? new Date(meta.exportedAt).toLocaleString("zh-CN") : "未知时间")}，共 ${esc(meta.novelCount ?? (pendingPayload.data.novels || []).length)} 部作品、约 ${(meta.totalWords || 0).toLocaleString()} 字。</p>
      <p style="line-height:1.7"><b>判定：${esc(statusLabel)}</b>。${esc(cmp.message || cmp.suggestion || "")}</p>
      ${pendingPayload.sanitizedSensitiveFields ? `<p class="hint">⚠️ 该同步包里混入了疑似凭据字段（如 API Key），已在导入时剔除，不会写入本机。</p>` : ""}
      <p class="hint">选择上方合并策略后点「按所选策略合并导入」。合并不会覆盖本机 API Key。</p>`);
  }

  $("#btnSyncExport").onclick = () => {
    if (activeNovel()) touchChapter();
    const deviceName = saveSyncConfigFromInputs();
    const payload = buildSyncPayload(state, deviceName, Date.now());
    const text = JSON.stringify(payload, null, 2);
    download(`墨间-同步包-${todayKey()}.json`, text, "application/json");
    syncStatusHtml(`<p class="hint">✅ 同步包已导出（${payload.meta.novelCount} 部作品、约 ${payload.meta.totalWords.toLocaleString()} 字，来自「${esc(payload.meta.deviceName)}」）。<b>不含 API Key 与 WebDAV 密码。</b>把文件传到另一台设备，在同步中心导入即可。</p>`);
    toast("同步包已导出（不含 API Key）");
  };
  $("#syncImportFile").onchange = async e => {
    const file = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!file) return;
    try { handleSyncImportText(await file.text(), "同步包文件"); }
    catch (err) { syncStatusHtml(`<p class="hint">❌ 同步包文件读取失败：${esc(err && err.message ? err.message : err)}</p>`); }
  };
  $("#btnSyncApply").onclick = () => {
    if (!pendingPayload) return toast("请先导入同步包或从 WebDAV 下载");
    if (activeNovel()) touchChapter();
    const strategy = document.querySelector('input[name="syncStrategy"]:checked').value;
    const localApiKey = state.ai && state.ai.apiKey;
    let merged;
    try { merged = mergeStates(state, pendingPayload, strategy); }
    catch (err) { return syncStatusHtml(`<p class="hint">❌ 合并失败：${esc(err && err.message ? err.message : err)}。本机数据未改动。</p>`); }
    state = merged.state;
    // 红线兜底：本机 API Key 原样保留；设置字段做类型兜底
    state.ai = state.ai && typeof state.ai === "object" ? state.ai : { baseUrl: "", model: "", apiKey: "" };
    if (localApiKey) state.ai.apiKey = localApiKey;
    state.settings = state.settings && typeof state.settings === "object" ? state.settings : {};
    ["deviceName", "webdavUrl", "webdavUsername"].forEach(k => { if (typeof state.settings[k] !== "string") state.settings[k] = ""; });
    if (typeof state.settings.paragraphFocus !== "boolean") state.settings.paragraphFocus = false;
    if (typeof state.settings.typewriterScroll !== "boolean") state.settings.typewriterScroll = false;
    if (!THEME_COLORS[state.settings.theme]) state.settings.theme = "paper";
    // 远端作品结构兜底，避免缺字段导致渲染崩溃。同步包深拷贝整本作品，
    // 正文批注 annotations 随包带过来且 chapterId 不变（同步不重生成章节 id）；
    // 这里只清洗一遍、坏数据丢弃，旧包无此字段保持缺失（按 [] 看待）。
    state.novels = (Array.isArray(state.novels) ? state.novels : []).map(n => {
      const mergedNovel = {
        ...n,
        chapters: (Array.isArray(n.chapters) ? n.chapters : []).map(c => ({ status: "draft", ...c, snapshots: snapshotsOf(c) })),
        notes: Array.isArray(n.notes) ? n.notes : []
      };
      if (mergedNovel.annotations != null) {
        if (Array.isArray(mergedNovel.annotations)) {
          if (normalizeAnnotations) mergedNovel.annotations = normalizeAnnotations(mergedNovel.annotations);
        } else delete mergedNovel.annotations;
      }
      // 本章目标 targetWords、全书统一目标与阅读书签随同步包整本带过来
      // （同步不重生成章节 id，书签 chapterId 直接可用；书签章已删时打开
      // 阅读走失效回退）。这里只清洗坏数据，旧包无此字段保持缺失。
      if (mergedNovel.defaultChapterTarget != null && !defaultChapterTargetOf(mergedNovel))
        delete mergedNovel.defaultChapterTarget;
      if (mergedNovel.readingBookmark != null) {
        const bm = sanitizeReadingBookmark(mergedNovel.readingBookmark);
        if (bm) mergedNovel.readingBookmark = bm; else delete mergedNovel.readingBookmark;
      }
      return mergedNovel;
    });
    // 同步包可能带重复 id（合并路径不走 sanitizeNovels）：同样去重，首个保留
    if (dedupeNovelIds) state.novels = dedupeNovelIds(state.novels, uid);
    if (!state.novels.some(n => n.id === state.activeNovelId)) { state.activeNovelId = null; state.activeChapterId = null; }
    else {
      const novel = activeNovel();
      const live = liveChapters(novel);
      if (!live.some(c => c.id === state.activeChapterId)) state.activeChapterId = live.length ? live[0].id : null;
    }
    undoChapterId = null; // 强制 render 时重置撤销栈，避免跨合并撤销到旧正文
    saveState(true); render();
    const report = merged.report;
    syncStatusHtml(`
      <p style="line-height:1.7">✅ 合并完成（策略：${report.strategy === "keep-both" ? "保留两份" : "以新为准"}）：新增 ${report.added} 部、更新 ${report.updated} 部、保留本地 ${report.kept} 部${report.conflicts ? `、冲突 ${report.conflicts} 部（请人工核对${report.strategy === "keep-both" ? "同步副本" : ""}）` : ""}。本机 API Key 未被覆盖。</p>
      <p class="hint">书架已刷新。${report.conflicts && report.strategy !== "keep-both" ? "有冲突作品保留了本地版，如需远端版可重新导入并选「保留两份」。" : ""}</p>`);
    toast(`同步合并完成：新增 ${report.added}、更新 ${report.updated}、保留 ${report.kept}`);
    pendingPayload = null;
    $("#btnSyncApply").disabled = true;
  };
  $("#btnSyncWebdavForget").onclick = () => {
    setWebdavPassword("");
    $("#syncWebdavPassword").value = "";
    syncStatusHtml(`<p class="hint">已清除本标签页保存的 WebDAV 密码（sessionStorage 与内存均已清）。</p>`);
    toast("WebDAV 密码已清除");
  };
  async function webdavFetch(method) {
    saveSyncConfigFromInputs();
    const url = state.settings.webdavUrl, username = state.settings.webdavUsername;
    if (!url) throw new Error("请先填写 WebDAV 地址");
    const payload = method === "PUT"
      ? buildSyncPayload(state, state.settings.deviceName, Date.now()) : null;
    const plan = webdavRequestPlan({ url, username, method }, payload);
    const headers = { ...plan.headers, ...webdavAuthHeaders(username, getWebdavPassword()) };
    const response = await fetch(plan.url, { method: plan.method, headers, body: plan.body || undefined });
    return { plan, payload, response };
  }
  function webdavHttpError(action, response) {
    const hints = {
      401: "用户名或密码不正确（或服务器要求应用专用密码）",
      403: "服务器拒绝访问：检查账号权限、目录是否可写，或服务器是否禁止浏览器跨域",
      404: action === "下载" ? "远端还没有同步文件，请先在另一台设备上传，或检查地址路径" : "地址路径不存在，请确认目录已存在",
      409: "父目录不存在，请先在 WebDAV 服务器上建好目录"
    };
    return `${action}失败：服务器返回 HTTP ${response.status}${hints[response.status] ? "（" + hints[response.status] + "）" : ""}。本机数据未改动。`;
  }
  $("#btnSyncWebdavUpload").onclick = async () => {
    if (activeNovel()) touchChapter();
    syncStatusHtml(`<p class="hint">正在上传到 WebDAV…</p>`);
    try {
      const { plan, payload, response } = await webdavFetch("PUT");
      if (!response.ok) return syncStatusHtml(`<p class="hint">❌ ${esc(webdavHttpError("上传", response))}</p>`);
      syncStatusHtml(`<p class="hint">✅ 已上传到 WebDAV（${payload.meta.novelCount} 部作品、约 ${payload.meta.totalWords.toLocaleString()} 字）。同步包不含 API Key 与 WebDAV 密码。${plan.url.startsWith("http://") ? "⚠️ 当前是 http 明文地址，稿件与凭据会明文传输，强烈建议改用 https。" : ""}</p>`);
      toast("已上传到 WebDAV");
    } catch (err) {
      syncStatusHtml(`<p class="hint">❌ ${esc(webdavErrorHint(err, "上传"))}</p>`);
    }
  };
  $("#btnSyncWebdavDownload").onclick = async () => {
    syncStatusHtml(`<p class="hint">正在从 WebDAV 下载…</p>`);
    try {
      const { response } = await webdavFetch("GET");
      if (!response.ok) return syncStatusHtml(`<p class="hint">❌ ${esc(webdavHttpError("下载", response))}</p>`);
      handleSyncImportText(await response.text(), "WebDAV 同步包");
    } catch (err) {
      syncStatusHtml(`<p class="hint">❌ ${esc(webdavErrorHint(err, "下载"))}</p>`);
    }
  };
}

/* ---------- 敏感词检测 ---------- */
function syncSensitiveWordsInput() {
  const el = $("#sensitiveWords");
  if (el && document.activeElement !== el) el.value = state.settings.sensitiveWords || "";
}
function runSensitiveCheck(scope) {
  const novel = activeNovel(); if (!novel) return;
  if (!checkSensitiveWords || !parseWordList) return toast("检测模块未加载，请刷新页面后重试");
  touchChapter();
  state.settings.sensitiveWords = $("#sensitiveWords").value;
  saveState(true);
  const words = parseWordList(state.settings.sensitiveWords);
  const box = $("#sensitiveResults");
  if (!words.length) {
    box.innerHTML = `<p class="hint">词表还是空的。本软件不内置词库：请按目标平台的最新规则，把要避开的词填到上方词表（每行一词），再点检测。</p>`;
    return toast("请先填写敏感词表");
  }
  const chapter = activeChapter();
  const live = liveChapters(novel);
  const targets = scope === "book"
    ? live.map((c, i) => ({ index: i, title: c.title || `第${i + 1}章`, content: c.content || "" }))
    : [{ index: live.indexOf(chapter), title: chapter ? chapter.title : "本章", content: chapter ? chapter.content : "" }];
  const byWord = new Map();
  let total = 0;
  for (const t of targets) {
    for (const hit of checkSensitiveWords(t.content, words)) {
      total += hit.count;
      let entry = byWord.get(hit.word);
      if (!entry) { entry = { word: hit.word, count: 0, contexts: [] }; byWord.set(hit.word, entry); }
      entry.count += hit.count;
      for (const pos of hit.positions) {
        if (entry.contexts.length < 8) entry.contexts.push({ index: t.index, title: t.title, context: pos.context });
      }
    }
  }
  if (!total) {
    box.innerHTML = `<p class="hint">${scope === "book" ? "全书" : "本章"}未命中词表中的 ${words.length} 个词。</p>`;
    return toast("检测完成：未命中");
  }
  const hits = [...byWord.values()].sort((a, b) => b.count - a.count);
  box.innerHTML = `<p class="hint">${scope === "book" ? "全书" : "本章"}共命中 ${total} 处、${hits.length} 个词（词表共 ${words.length} 词）。点击上下文跳到对应章。</p>`
    + hits.map(h => `<div class="sensitive-hit">
        <b>${esc(h.word)}</b> <span class="badge warn">×${h.count}</span>
        ${h.contexts.map(c => `<button class="insight-item" data-insight-chapter="${c.index}"><span class="badge">${esc(c.title)}</span> <span class="insight-context">${esc(c.context)}</span></button>`).join("")}
        ${h.count > h.contexts.length ? `<p class="hint">只显示前 ${h.contexts.length} 处上下文。</p>` : ""}
      </div>`).join("");
  bindInsightJumps(box);
  toast(`检测完成：命中 ${total} 处`);
}

/* ---------- 示例 ---------- */
function createSample() {
const novel = {
id: uid(), title: "示例 · 长安夜行", genre: "古风悬疑",
intro: "这是一部示例作品，用来熟悉章节、设定卡与 AI 助手。可以随时删除，换成你自己的故事。",
status: "构思中", coverColor: "#315c5c", dailyGoal: 1500,
createdAt: Date.now(), updatedAt: Date.now(),
chapters: [
{...newChapter(1, "第一章 雨夜来客", "雨下到三更，长安城的更鼓声被泡得发闷。\n\n沈照推开驿馆的门时，掌柜正趴在柜台上打盹。门轴一响，他猛地抬头，看清来人斗笠下那张脸，睡意顿时散了大半。\n\n“沈捕头，这么晚还查案？”\n\n沈照把一枚湿透的铜钱放在柜台上。铜钱背面，刻着一个不该出现在这里的字。")},
{...newChapter(2, "第二章 铜钱", "（在这里继续写，或打开右侧 AI 助手点「续写」。）")}
],
notes: [
{ id: uid(), type: "人物", title: "沈照", content: "长安捕头，寡言，记性极好。弱点：见不得无辜者替人顶罪。", updatedAt: Date.now()},
{ id: uid(), type: "大纲", title: "主线", content: "铜钱牵出十年前的旧案；每三章揭开一层，终局在上元灯会。", updatedAt: Date.now()},
{ id: uid(), type: "伏笔", title: "铜钱背面的字", content: "埋设位置：第一章。表面含义：旧案信物。真实含义：待揭晓，计划上元灯会回收。当前状态：未回收", updatedAt: Date.now()}
],
lastChapterId: null
};
novel.lastChapterId = novel.chapters[0].id;
state.novels.unshift(novel); saveState(true); openNovel(novel.id); toast("示例作品已创建");
}

/* ---------- 整书阅读 / 朗读（reader-tools.js） ---------- */
/* 阅读层为全屏覆盖层：目录抽屉、章节正文、上一章/下一章、字号、进度条、
   阅读书签、书内搜索、speechSynthesis 逐句朗读。
   书签存兼容字段 novel.readingBookmark={chapterId,ratio,updatedAt}（ratio 为章内
   滚动比例 0–1），随 JSON 备份/复制整书/同步包（文件或 WebDAV）跨设备走；
   旧版独立 localStorage 书签（只记章+页）打开时迁移为待恢复书签，保存时双写
   兼容旧版。打开阅读先显示恢复横幅（回到上次位置/从头读/清除书签），用户未
   选择前不覆盖旧书签；滚动/翻章节流保存，避免频繁写盘。
   阅读书由 buildReadingBook(liveNovelView) 构建，回收站章不进目录/搜索/朗读。 */
const READER_FONT_KEY = "mojian-reader-font-size";
let readerState = null; // { novelId, book, chapterIndex, fontSize, pagesInChapter, pageIndex }
let readerScrollTimer = null;
const speechState = { queue: [], index: 0, playing: false, paused: false, token: 0 };

function readerChapter() {
  return readerState ? readerState.book.chapters[readerState.chapterIndex] || null : null;
}
function loadReaderFontSize() {
  try {
    const v = Number(localStorage.getItem(READER_FONT_KEY));
    if (Number.isFinite(v) && v >= 15 && v <= 28) return Math.round(v);
  } catch { /* localStorage 不可用时用默认字号 */ }
  return Math.min(28, Math.max(15, Number(state.settings.fontSize) || 19));
}
// 清洗书签兼容字段：chapterId 非空、ratio 钳制 0–1、updatedAt 为有限时间戳；非法返回 null。
function sanitizeReadingBookmark(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  if (raw.chapterId == null || raw.chapterId === "") return null;
  const ratio = Number(raw.ratio);
  const updatedAt = Number(raw.updatedAt);
  return {
    chapterId: raw.chapterId,
    ratio: Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 0,
    updatedAt: Number.isFinite(updatedAt) && updatedAt > 0 ? updatedAt : 0
  };
}
function readLegacyReaderBookmark(novelId) {
  if (!bookmarkKey || !parseBookmark) return null;
  const key = bookmarkKey(novelId); if (!key) return null;
  try {
    const bm = parseBookmark(localStorage.getItem(key));
    return bm && String(bm.novelId) === String(novelId) ? bm : null;
  } catch { return null; }
}
// 当前阅读位置的章内滚动比例：整章一屏放得下视为已读完本章（与进度条口径一致）。
function readerScrollRatio() {
  const scroll = $("#readerScroll");
  if (!scroll) return 0;
  const max = (scroll.scrollHeight || 0) - (scroll.clientHeight || 0);
  if (max > 0) return Math.min(1, Math.max(0, (scroll.scrollTop || 0) / max));
  return scroll.clientHeight > 0 ? 1 : 0;
}
// 保存书签到作品字段（节流由调用方负责）；同时双写旧版独立记录兼容回滚。
// 位置无实质变化（同章且比例差 <1%）时不写盘、不刷新时间戳。
function saveReaderBookmark() {
  if (!readerState || !readerState.bookmarkReady) return;
  const novel = state.novels.find(n => n.id === readerState.novelId);
  const chapter = readerChapter();
  if (!novel || !chapter || chapter.id == null) return;
  const ratio = Math.round(readerScrollRatio() * 1000) / 1000;
  const prev = sanitizeReadingBookmark(novel.readingBookmark);
  if (prev && String(prev.chapterId) === String(chapter.id) && Math.abs(prev.ratio - ratio) < 0.01) return;
  const now = Date.now();
  novel.readingBookmark = { chapterId: chapter.id, ratio, updatedAt: now };
  novel.updatedAt = now; // 书签是作品数据，刷新时间戳让同步包以新为准时带上最新位置
  saveState(); // 本身 350ms 防抖合并写盘，滚动节流见 bindReaderEvents
  if (bookmarkKey && serializeBookmark) {
    const key = bookmarkKey(readerState.novelId);
    const raw = key && serializeBookmark({
      novelId: readerState.novelId, chapterId: chapter.id, page: readerState.pageIndex || 0
    });
    if (raw) { try { localStorage.setItem(key, raw); } catch { /* 隐私模式等写失败不打断阅读 */ } }
  }
}
function clearReaderBookmark(novel) {
  if (novel) delete novel.readingBookmark;
  if (bookmarkKey) {
    const key = bookmarkKey(novel ? novel.id : readerState && readerState.novelId);
    if (key) { try { localStorage.removeItem(key); } catch { /* 忽略 */ } }
  }
}
// 打开阅读时解析待恢复书签：优先作品字段，缺失时迁移旧版独立记录
// （旧版只记章+页，比例按该章分页数估算）。返回 { bookmark, progress, valid,
// liveIndex } 或 null（无书签）；章节已删/不存在时 valid=false、回退第一未删章。
function pendingReaderBookmark(novel, book) {
  let bookmark = sanitizeReadingBookmark(novel.readingBookmark);
  if (!bookmark) {
    const legacy = readLegacyReaderBookmark(novel.id);
    if (!legacy) return null;
    let chapter = book.chapters.find(c => c.id != null && String(c.id) === String(legacy.chapterId));
    if (!chapter && typeof legacy.chapterId === "number")
      chapter = book.chapters[Math.min(book.chapters.length - 1, Math.max(0, legacy.chapterId))];
    if (!chapter) {
      bookmark = { chapterId: legacy.chapterId, ratio: 0, updatedAt: 0 };
    } else {
      const pages = paginateChapter ? Math.max(1, paginateChapter(chapter.paragraphs).length) : 1;
      bookmark = {
        chapterId: chapter.id,
        ratio: Math.min(1, Math.max(0, (Number(legacy.page) || 0) / pages)),
        updatedAt: 0
      };
    }
  }
  const progress = bookmarkProgress
    ? bookmarkProgress(novel, bookmark)
    : { valid: false, chapterIndex: null, chapterTitle: "", ratio: bookmark.ratio, bookPercent: 0 };
  const live = liveChapters(novel);
  const liveIndex = progress.valid
    ? live.findIndex(c => String(c.id) === String(bookmark.chapterId)) : -1;
  return { bookmark, progress, valid: !!progress.valid && liveIndex >= 0, liveIndex };
}
function hideReaderBookmarkBanner() {
  const banner = $("#readerBookmarkBanner");
  if (banner) { banner.hidden = true; banner.innerHTML = ""; }
  if (readerState) readerState.pendingBookmark = null;
}
// 恢复横幅：上次读到第X章（本章约 N%），全书已读 M% + 回到上次位置/从头读/清除书签；
// 书签章已删时明示回退第一章。跨设备说明：书签随同步包/WebDAV 走。
function showReaderBookmarkBanner(pending) {
  const banner = $("#readerBookmarkBanner");
  if (!banner || !readerState || !pending) return;
  const { bookmark, progress, valid, liveIndex } = pending;
  const chapterPct = Math.round((progress.ratio || 0) * 100);
  const text = valid
    ? `🔖 上次读到第 ${liveIndex + 1} 章「${progress.chapterTitle || "未命名章节"}」（本章约 ${chapterPct}%），全书已读 ${progress.bookPercent}%。书签保存在本书数据里，跨设备靠同步包文件或 WebDAV 同步带过来。`
    : `🔖 上次的书签章节已不存在或已移入回收站，已回退到第一章。可以从头读，或清除这条失效书签。`;
  banner.innerHTML = `<span class="reader-bookmark-text">${esc(text)}</span>
    <span class="reader-bookmark-actions">
      ${valid ? `<button type="button" class="btn small primary" id="btnReaderBookmarkRestore">回到上次位置</button>` : ""}
      <button type="button" class="btn small ghost" id="btnReaderBookmarkRestart">从头读</button>
      <button type="button" class="btn small ghost" id="btnReaderBookmarkClear">清除书签</button>
    </span>`;
  banner.hidden = false;
  const restoreBtn = $("#btnReaderBookmarkRestore");
  if (restoreBtn) restoreBtn.onclick = () => {
    if (!readerState) return;
    readerState.bookmarkReady = true;
    hideReaderBookmarkBanner();
    renderReaderChapter(liveIndex, { restoreRatio: bookmark.ratio });
    toast(`已回到上次位置：第 ${liveIndex + 1} 章约 ${chapterPct}% 处`);
  };
  const restartBtn = $("#btnReaderBookmarkRestart");
  if (restartBtn) restartBtn.onclick = () => {
    if (!readerState) return;
    readerState.bookmarkReady = true;
    hideReaderBookmarkBanner();
    renderReaderChapter(0);
    toast("已从第一章开始读，书签将随阅读更新");
  };
  const clearBtn = $("#btnReaderBookmarkClear");
  if (clearBtn) clearBtn.onclick = () => {
    if (!readerState) return;
    const novel = state.novels.find(n => n.id === readerState.novelId);
    clearReaderBookmark(novel);
    if (novel) { novel.updatedAt = Date.now(); saveState(true); }
    // 清除后停在当前章不立即重建书签；继续滚动/翻章才会形成新书签
    readerState.bookmarkReady = false;
    hideReaderBookmarkBanner();
    toast("阅读书签已清除，继续滚动或翻章会重新记录位置");
  };
}
function openReader(novelId) {
  const novel = novelId ? state.novels.find(n => n.id === novelId) : activeNovel();
  if (!novel) return toast("先打开一部作品再阅读");
  if (!buildReadingBook) return toast("阅读模块未加载，请刷新页面后重试");
  if (activeNovel() && activeNovel().id === novel.id) touchChapter(); // 同步编辑器未落盘的正文
  const book = buildReadingBook(liveNovelView(novel));
  if (!book.chapters.length) return toast("这本书还没有可阅读的章节（回收站章节不参与阅读）");
  stopSpeech();
  // 书签不直接跳章：先停在默认章（写作台入口为当前章、书架入口为第一章），
  // 顶部横幅给出上次位置，由用户选「回到上次位置/从头读/清除书签」；
  // 书签章已删时回退第一章并在横幅明示。无书签时直接开始记录位置。
  const pending = pendingReaderBookmark(novel, book);
  let chapterIndex = 0;
  if (pending && !pending.valid) {
    chapterIndex = 0; // 失效回退第一未删章
  } else if (activeNovel() && activeNovel().id === novel.id && state.activeChapterId) {
    const current = book.chapters.findIndex(c => String(c.id) === String(state.activeChapterId));
    if (current >= 0) chapterIndex = current;
  }
  // 第一章开头附近的书签没有恢复价值，不弹横幅打扰（失效书签仍提示回退）
  const showBanner = !!pending && (!pending.valid || pending.liveIndex > 0 || pending.bookmark.ratio >= 0.02);
  // 分卷分隔：阅读书章节只带 id，这里按 id 对回所属卷名（无卷/未分卷为空串），
  // 目录在卷名变化处插入分隔标题，章首小字显示所属卷；阅读顺序不变。
  const volumeTitleById = new Map(volumesOf(novel).map(v => [String(v.id), v.title]));
  const volumeTitleByChapterId = new Map(liveChapters(novel).map(c => [String(c.id),
    c.volumeId != null && volumeTitleById.has(String(c.volumeId)) ? volumeTitleById.get(String(c.volumeId)) : ""]));
  const chapterVolumeTitles = book.chapters.map(c => volumeTitleByChapterId.get(String(c.id)) || "");
  readerState = {
    novelId: novel.id, book, chapterIndex, fontSize: loadReaderFontSize(),
    pagesInChapter: 1, pageIndex: 0, chapterVolumeTitles,
    pendingBookmark: showBanner ? pending : null,
    // 横幅待选择时不保存，避免打开阅读就把旧书签覆盖成默认章；
    // 用户滚动/翻章/点横幅按钮后才开始记录新位置。
    bookmarkReady: !showBanner,
    programmaticScrollUntil: 0
  };
  $("#readerBookTitle").textContent = book.title;
  $("#readerSearchInput").value = "";
  $("#readerSearchResults").hidden = true;
  $("#readerSearchResults").innerHTML = "";
  setReaderTocOpen(false);
  hideReaderBookmarkBanner();
  if (showBanner) readerState.pendingBookmark = pending; // hide 会清 pending，这里恢复待选书签
  $("#readerView").hidden = false;
  document.body.classList.add("reader-open");
  applyReaderFontSize();
  renderReaderToc();
  renderReaderChapter(chapterIndex, { initial: true });
  if (showBanner) showReaderBookmarkBanner(pending);
  updateSpeechButtons();
}
function closeReader() {
  if (!readerState) return;
  stopSpeech(); // 离开阅读层停止朗读
  clearTimeout(readerScrollTimer);
  saveReaderBookmark(); // 横幅未选择/刚清除书签时 bookmarkReady=false，不覆盖旧书签
  hideReaderBookmarkBanner();
  $("#readerView").hidden = true;
  document.body.classList.remove("reader-open");
  readerState = null;
}
function setReaderTocOpen(open) {
  $("#readerToc").hidden = !open;
  $("#btnReaderToc").setAttribute("aria-expanded", String(!!open));
}
function renderReaderToc() {
  if (!readerState) return;
  const volumeTitles = readerState.chapterVolumeTitles || [];
  const hasVolumes = volumeTitles.some(t => t);
  let lastVolumeTitle = null;
  $("#readerTocList").innerHTML = readerState.book.toc.map(item => {
    // 卷名变化处插入分隔标题（未分卷段标「未分卷」，仅当全书有卷时）
    const volTitle = volumeTitles[item.index] || "";
    const heading = hasVolumes && volTitle !== lastVolumeTitle
      ? `<div class="reader-toc-volume">${esc(volTitle || "未分卷")}</div>` : "";
    lastVolumeTitle = volTitle;
    return `${heading}
    <button class="reader-toc-item ${item.index === readerState.chapterIndex ? "active" : ""}" data-reader-chapter="${item.index}" ${item.index === readerState.chapterIndex ? 'aria-current="true"' : ""}>
      <b>${esc(item.title)}</b><small>${item.words.toLocaleString()} 字</small>
    </button>`;
  }).join("");
  $$("[data-reader-chapter]").forEach(b => b.onclick = () => {
    setReaderTocOpen(false);
    renderReaderChapter(Number(b.dataset.readerChapter));
  });
}
function renderReaderChapter(index, options = {}) {
  if (!readerState) return;
  const chapters = readerState.book.chapters;
  const nextIndex = Math.min(chapters.length - 1, Math.max(0, Math.floor(Number(index) || 0)));
  if (nextIndex !== readerState.chapterIndex) stopSpeech(); // 切章停掉上一章朗读
  readerState.chapterIndex = nextIndex;
  readerState.pageIndex = 0;
  const chapter = readerChapter();
  readerState.pagesInChapter = paginateChapter ? Math.max(1, paginateChapter(chapter.paragraphs).length) : 1;
  $("#readerChapterTitle").textContent = chapter.title;
  const volTitle = (readerState.chapterVolumeTitles || [])[nextIndex] || "";
  $("#readerChapterHead").textContent = volTitle ? `${volTitle} · ${chapter.title}` : chapter.title;
  $("#readerBody").innerHTML = chapter.paragraphs.length
    ? chapter.paragraphs.map(p => `<p>${esc(p.replace(/^[\s　]+/, ""))}</p>`).join("")
    : `<p class="hint">这一章还没有正文。</p>`;
  $("#readerChapterPos").textContent = `第 ${nextIndex + 1} / ${chapters.length} 章`;
  $("#btnReaderPrev").disabled = nextIndex <= 0;
  $("#btnReaderNext").disabled = nextIndex >= chapters.length - 1;
  const scroll = $("#readerScroll");
  // 程序化滚动（切章归零/书签恢复）不触发书签重记，短暂屏蔽 scroll 保存
  readerState.programmaticScrollUntil = Date.now() + 350;
  if (scroll) scroll.scrollTop = 0;
  renderReaderToc();
  if (options.restoreRatio != null && scroll) {
    const ratio = Math.min(1, Math.max(0, Number(options.restoreRatio) || 0));
    const applyRestore = () => {
      if (!readerState || readerState.chapterIndex !== nextIndex) return;
      const max = (scroll.scrollHeight || 0) - (scroll.clientHeight || 0);
      readerState.programmaticScrollUntil = Date.now() + 350;
      scroll.scrollTop = max > 0 ? Math.round(ratio * max) : 0;
      updateReaderProgress();
    };
    applyRestore();
    // 正文刚渲染时高度可能未定，下一帧再对齐一次比例
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(applyRestore);
    else setTimeout(applyRestore, 0);
  } else {
    updateReaderProgress();
  }
  if (options.initial) return; // 打开阅读的默认章不覆盖待恢复书签
  // 用户翻章（目录/搜索/上一章/下一章/横幅按钮）即开始记录新位置
  readerState.bookmarkReady = true;
  if (readerState.pendingBookmark) hideReaderBookmarkBanner();
  clearTimeout(readerScrollTimer);
  readerScrollTimer = setTimeout(saveReaderBookmark, 400);
}
function stepReaderChapter(dir) {
  if (!readerState) return;
  const next = readerState.chapterIndex + dir;
  if (next < 0) return toast("已经是第一章");
  if (next >= readerState.book.chapters.length) return toast("已经是最后一章");
  renderReaderChapter(next);
}
// 进度：按滚动位置估算本章页码（paginateChapter 分页），再用 readingProgress 算全书进度
function updateReaderProgress() {
  if (!readerState || !readingProgress) return;
  const scroll = $("#readerScroll");
  const pages = Math.max(1, readerState.pagesInChapter || 1);
  let fraction = 0;
  if (scroll) {
    const max = (scroll.scrollHeight || 0) - (scroll.clientHeight || 0);
    if (max > 0) fraction = Math.min(1, Math.max(0, (scroll.scrollTop || 0) / max));
    else if (scroll.clientHeight > 0) fraction = 1; // 整章一屏放得下，视为已读完本章
  }
  readerState.pageIndex = Math.min(pages - 1, Math.floor(fraction * pages));
  const progress = readingProgress(readerState.book, readerState.chapterIndex, readerState.pageIndex, pages);
  $("#readerProgressBar").style.width = progress.percent + "%";
  $("#readerProgressText").textContent =
    `全书进度 ${progress.percent}% · 已读 ${progress.readWords.toLocaleString()} / ${progress.totalWords.toLocaleString()} 字` +
    ` · 本章第 ${readerState.pageIndex + 1} / ${pages} 页 · 约剩 ${progress.remainingMinutes} 分钟`;
}
function applyReaderFontSize() {
  if (!readerState) return;
  $("#readerBody").style.fontSize = readerState.fontSize + "px";
  $("#readerFontSize").textContent = readerState.fontSize + "px";
  try { localStorage.setItem(READER_FONT_KEY, String(readerState.fontSize)); } catch { /* 忽略 */ }
}
function changeReaderFontSize(delta) {
  if (!readerState) return;
  readerState.fontSize = Math.min(28, Math.max(15, readerState.fontSize + delta));
  applyReaderFontSize();
  updateReaderProgress();
  if (readerState.bookmarkReady) { // 字号变化后章内比例变了，节流更新书签
    clearTimeout(readerScrollTimer);
    readerScrollTimer = setTimeout(saveReaderBookmark, 700);
  }
}
function runReaderSearch() {
  if (!readerState) return;
  if (!searchInBook) return toast("阅读模块未加载，请刷新页面后重试");
  const query = $("#readerSearchInput").value.trim();
  const box = $("#readerSearchResults");
  if (!query) { box.hidden = true; box.innerHTML = ""; return toast("先输入要搜索的词"); }
  const results = searchInBook(readerState.book, query);
  box.hidden = false;
  if (!results.length) {
    box.innerHTML = `<p class="hint">全书没有找到「${esc(query)}」（回收站章节不参与搜索）。</p>`;
    return;
  }
  const total = results.reduce((sum, r) => sum + r.count, 0);
  box.innerHTML = `<p class="hint">「${esc(query)}」共命中 ${total} 处、${results.length} 章，点击跳到对应章。</p>`
    + results.map(r => `<button class="insight-item" data-reader-search-chapter="${r.chapterIndex}">
        <b>${esc(r.chapterTitle)}</b> <span class="badge warn">×${r.count}</span>
        ${r.snippets.map(snippet => `<span class="insight-context">${esc(snippet)}</span>`).join("")}
      </button>`).join("");
  $$("[data-reader-search-chapter]").forEach(b => b.onclick = () => {
    box.hidden = true;
    renderReaderChapter(Number(b.dataset.readerSearchChapter));
  });
}

/* 朗读：splitForSpeech 分句后逐句入队，避免长文本被浏览器截断。
   token 用于丢弃 stop/切章后迟到的 onend/onerror 回调，防止队列复活。 */
function speechSupported() {
  return typeof window !== "undefined" && "speechSynthesis" in window && !!window.speechSynthesis
    && typeof SpeechSynthesisUtterance !== "undefined";
}
function updateSpeechButtons() {
  const pauseBtn = $("#btnReaderPause"), stopBtn = $("#btnReaderStop"), speakBtn = $("#btnReaderSpeak");
  if (!pauseBtn || !stopBtn || !speakBtn) return;
  pauseBtn.disabled = !speechState.playing;
  stopBtn.disabled = !speechState.playing;
  pauseBtn.textContent = speechState.paused ? "继续" : "暂停";
  speakBtn.textContent = speechState.playing ? "🔊 重新朗读本章" : "🔊 朗读本章";
}
function speakNextSentence() {
  const token = speechState.token;
  if (!speechState.playing || token !== speechState.token) return;
  if (speechState.index >= speechState.queue.length) {
    speechState.playing = false; speechState.paused = false; speechState.queue = []; speechState.index = 0;
    updateSpeechButtons();
    toast("本章朗读完成");
    return;
  }
  const utterance = new SpeechSynthesisUtterance(speechState.queue[speechState.index]);
  utterance.lang = "zh-CN";
  const rate = Number($("#readerRate") && $("#readerRate").value);
  utterance.rate = Number.isFinite(rate) && rate > 0 ? rate : 1;
  const advance = () => {
    if (token !== speechState.token || !speechState.playing) return;
    speechState.index += 1;
    speakNextSentence();
  };
  utterance.onend = advance;
  utterance.onerror = advance;
  window.speechSynthesis.speak(utterance);
}
function speakCurrentChapter() {
  if (!readerState) return;
  if (!speechSupported()) return toast("当前浏览器不支持朗读（speechSynthesis），可换 Chrome / Edge / Safari 再试");
  if (!splitForSpeech) return toast("阅读模块未加载，请刷新页面后重试");
  const chapter = readerChapter(); if (!chapter) return;
  const queue = splitForSpeech([chapter.title, ...chapter.paragraphs].join("\n"));
  if (!queue.length) return toast("这一章没有可朗读的正文");
  stopSpeech();
  speechState.queue = queue;
  speechState.index = 0;
  speechState.playing = true;
  speechState.paused = false;
  speechState.token += 1;
  updateSpeechButtons();
  speakNextSentence();
}
function toggleSpeechPause() {
  if (!speechState.playing) return toast("先点「朗读本章」开始朗读");
  if (!speechSupported()) return toast("当前浏览器不支持朗读（speechSynthesis）");
  if (speechState.paused) { window.speechSynthesis.resume(); speechState.paused = false; }
  else { window.speechSynthesis.pause(); speechState.paused = true; }
  updateSpeechButtons();
}
function stopSpeech() {
  speechState.token += 1;
  speechState.queue = [];
  speechState.index = 0;
  speechState.playing = false;
  speechState.paused = false;
  if (speechSupported()) { try { window.speechSynthesis.cancel(); } catch { /* 忽略 */ } }
  updateSpeechButtons();
}
function bindReaderEvents() {
  $("#btnOpenReader").onclick = () => openReader();
  $("#btnReaderClose").onclick = closeReader;
  $("#btnReaderToc").onclick = () => setReaderTocOpen($("#readerToc").hidden);
  $("#btnReaderTocClose").onclick = () => setReaderTocOpen(false);
  $("#btnReaderPrev").onclick = () => stepReaderChapter(-1);
  $("#btnReaderNext").onclick = () => stepReaderChapter(1);
  $("#btnReaderFontDec").onclick = () => changeReaderFontSize(-1);
  $("#btnReaderFontInc").onclick = () => changeReaderFontSize(1);
  $("#btnReaderSearch").onclick = runReaderSearch;
  $("#readerSearchInput").addEventListener("keydown", e => {
    if (e.key === "Enter") { e.preventDefault(); runReaderSearch(); }
  });
  $("#btnReaderSpeak").onclick = speakCurrentChapter;
  $("#btnReaderPause").onclick = toggleSpeechPause;
  $("#btnReaderStop").onclick = () => { stopSpeech(); toast("朗读已停止"); };
  $("#readerRate").onchange = () => {
    // 朗读中改语速：从当前句按新语速重读；暂停时新语速从下一句生效
    if (!speechState.playing || speechState.paused || !speechSupported()) return;
    speechState.token += 1;
    try { window.speechSynthesis.cancel(); } catch { /* 忽略 */ }
    speakNextSentence();
  };
  $("#readerScroll").addEventListener("scroll", () => {
    updateReaderProgress();
    if (!readerState) return;
    if (Date.now() < (readerState.programmaticScrollUntil || 0)) return; // 切章/恢复的程序化滚动不重记
    // 用户主动滚动即接管阅读位置：收起恢复横幅，开始记录新书签
    if (!readerState.bookmarkReady) {
      readerState.bookmarkReady = true;
      if (readerState.pendingBookmark) hideReaderBookmarkBanner();
    }
    // 节流：停滚 700ms 后才写书签（saveState 再防抖 350ms），防频繁写盘
    clearTimeout(readerScrollTimer);
    readerScrollTimer = setTimeout(saveReaderBookmark, 700);
  }, { passive: true });
}

/* ---------- 每日提醒 ---------- */
function checkReminder() {
  if (!reminderPlan || !state.settings.reminderEnabled) return;
  const novel = activeNovel();
  const plan = reminderPlan(
    { enabled: true, time: state.settings.reminderTime, lastRemindedKey: state.settings.lastRemindedKey },
    state.daily, todayKey(), new Date(),
    { goal: novel ? (novel.dailyGoal || 2000) : 2000 }
  );
  if (!plan.shouldRemind) return;
  state.settings.lastRemindedKey = todayKey(); // 每天最多提醒一次
  saveState(true);
  toast("⏰ " + (plan.message || "今天还没达到写作目标，写一会儿吧。"));
  if ("Notification" in window && Notification.permission === "granted") {
    try { new Notification("墨间 · 写作提醒", { body: plan.message || "今天还没达到写作目标。" }); } catch { /* 忽略 */ }
  }
}

/* ---------- 无障碍辅助 / 滑动切章 ---------- */
function syncToggleExpanded() {
  const chaptersBtn = $("#btnToggleChapters"), panelBtn = $("#btnTogglePanel"), focusBtn = $("#btnFocus");
  if (chaptersBtn) chaptersBtn.setAttribute("aria-expanded", String(document.body.classList.contains("show-chapters")));
  if (panelBtn) panelBtn.setAttribute("aria-expanded", String(document.body.classList.contains("show-tools")));
  if (focusBtn) focusBtn.setAttribute("aria-pressed", String(document.body.classList.contains("focus")));
}
function activateTab(tab, focusIt) {
  $$(".tab").forEach(x => {
    const active = x === tab;
    x.classList.toggle("active", active);
    x.setAttribute("aria-selected", String(active));
    x.tabIndex = active ? 0 : -1;
  });
  $$(".tab-page").forEach(pg => pg.classList.toggle("active", pg.id === "tab-" + tab.dataset.tab));
  if (focusIt && tab.focus) tab.focus();
  if (tab.dataset.tab === "chat") renderChat();
  if (tab.dataset.tab === "insight") renderInsight();
  if (tab.dataset.tab === "stats") renderStats();
  if (tab.dataset.tab === "sprint") renderSprintStats();
}
/* 移动端边缘滑动切章：仅当触摸起点在写作台左右边缘 28px 内、横向位移 ≥70px、
   纵向位移 ≤40px 且横向占优、时长 ≤600ms 时触发，避免与文本选择/纵向滚动冲突；
   有选中文本、弹窗打开、抽屉打开或起点在按钮/输入控件上时不触发。左滑下一章，右滑上一章。 */
function bindSwipeChapter() {
  const writing = document.querySelector(".writing");
  if (!writing || !writing.addEventListener) return;
  let start = null;
  writing.addEventListener("touchstart", e => {
    start = null;
    if (state.settings.swipeChapter === false || !activeNovel()) return;
    if (!$("#modalBackdrop").hidden) return;
    if (document.body.classList.contains("show-chapters") || document.body.classList.contains("show-tools")) return;
    if (!e.touches || e.touches.length !== 1) return;
    const touch = e.touches[0];
    const rect = writing.getBoundingClientRect ? writing.getBoundingClientRect() : null;
    const width = rect && rect.width ? rect.width : (window.innerWidth || 0);
    const left = rect ? rect.left : 0;
    const fromLeft = touch.clientX - left, fromRight = left + width - touch.clientX;
    if (fromLeft > 28 && fromRight > 28) return; // 非边缘起点不触发，防误触
    const target = e.target;
    if (target && target.closest && target.closest("button, select, input, .tabs, [data-no-swipe]")) return;
    const editor = $("#editor");
    if (editor && editor.selectionStart != null && editor.selectionStart !== editor.selectionEnd) return; // 正在选文本
    start = { x: touch.clientX, y: touch.clientY, time: Date.now() };
  }, { passive: true });
  writing.addEventListener("touchend", e => {
    if (!start) return;
    const s = start; start = null;
    if (state.settings.swipeChapter === false) return;
    const touch = e.changedTouches && e.changedTouches[0];
    if (!touch) return;
    const dx = touch.clientX - s.x, dy = touch.clientY - s.y;
    if (Date.now() - s.time > 600) return;
    if (Math.abs(dx) < 70 || Math.abs(dy) > 40 || Math.abs(dx) < Math.abs(dy) * 2) return;
    stepChapter(dx < 0 ? 1 : -1);
  }, { passive: true });
  writing.addEventListener("touchcancel", () => { start = null; }, { passive: true });
}

/* ---------- 事件 ---------- */
function bindEvents() {
$("#btnNewNovel").onclick = () => novelForm();
$("#btnEmptyNew").onclick = () => novelForm();
$("#btnSample").onclick = createSample;
$("#btnEmptySample").onclick = createSample;
const emptyAiBtn = $("#btnEmptyAi"); if (emptyAiBtn) emptyAiBtn.onclick = () => { if (aiConfigured()) { novelForm(); toast("建好书后在右侧「AI 助手」里生成大纲与下一章"); } else { settingsForm(); toast("先选一家免费服务商预置、粘贴免费 Key，AI 就能帮你构思"); } };
const emptyImportBtn = $("#btnEmptyImport"); if (emptyImportBtn) emptyImportBtn.onclick = () => { const t = $("#btnImportToggle"); if (t) { t.click(); t.scrollIntoView({ block: "nearest" }); } };
$("#btnSettings").onclick = settingsForm;
$("#btnSearch").onclick = searchModal;
$("#shelfSearch").oninput = renderShelf;
const shelfStatusEl = $("#shelfStatusFilter"); if (shelfStatusEl) shelfStatusEl.onchange = renderShelf;
const shelfSortEl = $("#shelfSort"); if (shelfSortEl) shelfSortEl.onchange = renderShelf;
$("#btnBackShelf").onclick = () => { touchChapter(); state.activeNovelId = null; undoChapterId = null; document.body.classList.remove("focus"); saveState(true); render();};
$("#btnFocus").onclick = () => { document.body.classList.toggle("focus"); syncToggleExpanded(); toast(document.body.classList.contains("focus")? "专注模式：再点右上角或按 Esc 退出": "已退出专注模式");};
document.addEventListener("keydown", e => {
// 输入法组合中（拼音未上屏）：按键归输入法——Esc 是取消组合、方向键是
// 选词，绝不能同时触发退出专注/关弹窗/Alt+↑↓切章（丢组合串）/
// Ctrl+Enter 新建章/Ctrl+S（把拼音当正文同步并计字数）。229 是部分
// 浏览器组合中 keydown 的 keyCode 兜底。
if (e.isComposing || e.keyCode === 229) return;
const mod = e.ctrlKey || e.metaKey;
const key = e.key.toLowerCase();
const modalOpen = !$("#modalBackdrop").hidden;
if (readerState && !(mod && key === "s")) {
if (e.key === "Escape") { if (!$("#readerToc").hidden) setReaderTocOpen(false); else closeReader(); }
else if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && !/INPUT|SELECT|TEXTAREA/.test((e.target && e.target.tagName) || "")) { e.preventDefault(); stepReaderChapter(e.key === "ArrowRight" ? 1 : -1); }
return;
}
if (e.key === "Escape") { document.body.classList.remove("focus", "show-chapters", "show-tools"); syncToggleExpanded(); closeModal(); const oc = $("#onboardingCard"); if (oc && !oc.hidden) dismissOnboarding(); }
else if (mod && key === "s") { e.preventDefault(); touchChapter(); if (saveState(true)) toast("已保存"); }
else if (mod && e.shiftKey && key === "n") { e.preventDefault(); if (!modalOpen) quickNoteModal();}
else if (mod && e.shiftKey && key === "f") { e.preventDefault(); if (!modalOpen) searchModal();}
else if (mod && key === "f" && activeNovel()) { e.preventDefault(); if (!modalOpen) findReplaceModal();}
else if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown") && activeNovel() && !modalOpen) {
e.preventDefault(); stepChapter(e.key === "ArrowDown" ? 1 : -1);
}
else if (e.altKey && !mod && (e.code === "KeyF" || key === "f") && activeNovel() && !modalOpen
  && (e.target === $("#editor") || !/INPUT|SELECT|TEXTAREA/.test((e.target && e.target.tagName) || ""))) {
e.preventDefault(); toggleParagraphFocus();
}
else if (e.altKey && !mod && (e.code === "KeyT" || key === "t") && activeNovel() && !modalOpen
  && (e.target === $("#editor") || !/INPUT|SELECT|TEXTAREA/.test((e.target && e.target.tagName) || ""))) {
e.preventDefault(); toggleTypewriterScroll();
}
else if (mod && e.key === "Enter" && activeNovel() && !modalOpen) { e.preventDefault(); addChapter();}
});
const bindImport = (id, handler) => { const el = $(id); if (el) el.onchange = e => { const f = e.target.files[0]; e.target.value = ""; closeImportMenu(); if (f) handler(f); }; };
bindImport("#importTxt", importTxtFile);
bindImport("#importMd", importMarkdownFile);
bindImport("#importHtml", importHtmlFile);
bindImport("#importDocx", importDocxFile);
bindImport("#importEpub", importEpubFile);
bindImport("#importJson", importJsonFile);
function closeImportMenu() {
  const list = $("#importMenuList"), btn = $("#btnImportToggle");
  if (list) list.hidden = true;
  if (btn) btn.setAttribute("aria-expanded", "false");
}
$("#btnImportToggle").onclick = e => {
  e.stopPropagation();
  const list = $("#importMenuList");
  list.hidden = !list.hidden;
  $("#btnImportToggle").setAttribute("aria-expanded", String(!list.hidden));
};
document.addEventListener("click", e => { if (!e.target.closest(".import-menu")) closeImportMenu(); });
$("#btnQuickNote").onclick = quickNoteModal;
const inboxBtn = $("#btnInbox"); if (inboxBtn) inboxBtn.onclick = inboxModal;
const recapBtn = $("#btnRecap"); if (recapBtn) recapBtn.onclick = recapModal;
$("#btnTrash").onclick = trashModal;
const renumberBtn = $("#btnRenumber"); if (renumberBtn) renumberBtn.onclick = renumberModal;
const markersBtn = $("#btnMarkers"); if (markersBtn) markersBtn.onclick = markersModal;
const workbenchBtn = $("#btnWorkbench"); if (workbenchBtn) workbenchBtn.onclick = workbenchModal;
const chapterGoalBtn = $("#btnChapterGoal"); if (chapterGoalBtn) chapterGoalBtn.onclick = chapterGoalModal;
const todosBtn = $("#btnTodos"); if (todosBtn) todosBtn.onclick = todoModal;
const quoteCardBtn = $("#btnQuoteCard"); if (quoteCardBtn) quoteCardBtn.onclick = quoteCardModal;
const annotationsBtn = $("#btnAnnotations"); if (annotationsBtn) annotationsBtn.onclick = () => annotationModal();
const chapterTemplatesBtn = $("#btnChapterTemplates"); if (chapterTemplatesBtn) chapterTemplatesBtn.onclick = chapterTemplateModal;
const sceneBoardBtn = $("#btnSceneBoard"); if (sceneBoardBtn) sceneBoardBtn.onclick = sceneBoardModal;
bindEditorModes();
const exportSettingsMdBtn = $("#btnExportSettingsMd"); if (exportSettingsMdBtn) exportSettingsMdBtn.onclick = () => exportSettingsFile("md");
const exportSettingsTxtBtn = $("#btnExportSettingsTxt"); if (exportSettingsTxtBtn) exportSettingsTxtBtn.onclick = () => exportSettingsFile("txt");
$("#btnSplitChapter").onclick = splitChapterModal;
$("#btnMergeNext").onclick = mergeNextChapterModal;
$("#btnExportAll").onclick = exportAllBackup;
const syncCenterBtn = $("#btnSyncCenter"); if (syncCenterBtn) syncCenterBtn.onclick = openSyncModal;
$("#btnBackupNow").onclick = exportAllBackup;
$("#btnPrintBook").onclick = printNovel;
$("#btnShareCard").onclick = downloadShareCard;
$("#btnUndo").onclick = () => applyUndoRedo(-1);
$("#btnRedo").onclick = () => applyUndoRedo(1);
$("#btnEditNovel").onclick = () => novelForm(activeNovel());
$("#btnNewChapter").onclick = () => addChapter();
$("#btnWriteNext").onclick = () => addChapter();
$("#btnPrevChapter").onclick = () => stepChapter(-1);
$("#btnNextChapter").onclick = () => stepChapter(1);
bindChapterFieldInput($("#chapterTitle"), "title");
const batchToggleBtn = $("#btnBatchToggle"); if (batchToggleBtn) batchToggleBtn.onclick = toggleBatchMode;
const volumesBtn = $("#btnVolumes"); if (volumesBtn) volumesBtn.onclick = volumeModal;
$$("[data-export-volume]").forEach(b => b.onclick = () => exportNovelWithVolumes(b.dataset.exportVolume));
bindChapterFieldInput($("#chapterOutline"), "outline");
bindChapterFieldInput($("#chapterSummary"), "summary");
$("#editor").oninput = e => {
  // 输入法组合中（拼音未上屏）：字母串不是正文，不进撤销栈、不计今日
  // 字数（拼音字母数远多于汉字，会把今日目标虚增数倍）、不自动保存；
  // 上屏后由 compositionend 的 syncEditorAfterComposition 同步一次。
  // editorComposing 标志兼容 Safari「先 input 后 compositionend」的顺序。
  if (e.isComposing || editorComposing) return;
  const inputType = e.inputType || "";
  const bigJump = undoStack && undoStack.current
    && Math.abs($("#editor").value.length - undoStack.current.value.length) > 500;
  const type = /paste|drop/i.test(inputType) ? "paste"
    : inputType === "insertReplacementText" || bigJump ? "edit" : "typing";
  // 回车分段、句末标点是撤销边界：撤销退到上一句/段末，而不是靠停顿猜
  const breakAfter = type === "typing" && (
    inputType === "insertParagraph" || inputType === "insertLineBreak"
    || (typeof e.data === "string" && /[\n。！？!?…]$/.test(e.data)));
  pushUndo(type, breakAfter ? { breakAfter: true } : undefined);
  touchChapter();
  maybeAutoSnapshot();
};
$("#editor").addEventListener("keydown", e => {
  if (e.isComposing) return;
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  if (mod && key === "z") { e.preventDefault(); applyUndoRedo(e.shiftKey ? 1 : -1); }
  else if (e.ctrlKey && key === "y") { e.preventDefault(); applyUndoRedo(1); }
});
$("#chapterStatus").onchange = () => { touchChapter(); renderEditor();};
$("#btnFormat").onclick = () => {
const editor = $("#editor");
editor.value = editor.value.split(/\n+/).map(p => p.trim()).filter(Boolean).join("\n\n");
pushUndo("format"); touchChapter(); toast("段落已整理");
};
const snap = () => { touchChapter(); addSnapshot(activeChapter());};
$("#btnSnapshot").onclick = snap; $("#btnSnapshot2").onclick = snap;
$("#btnFindReplace").onclick = findReplaceModal;
$("#btnCleanChapter").onclick = cleanChapterModal;
const formatToolsBtn = $("#btnFormatTools"); if (formatToolsBtn) formatToolsBtn.onclick = formatModal;
$("#btnCleanChapterInsight").onclick = cleanChapterModal;
$("#btnInsightRefresh").onclick = () => { renderInsight(); toast("洞察已刷新"); };
$("#btnProofread").onclick = runProofread;
const healthBtn = $("#btnHealthCheck"); if (healthBtn) healthBtn.onclick = runHealthCheck;
const worduseBtn = $("#btnWorduse"); if (worduseBtn) worduseBtn.onclick = () => runWorduse();
const narrativeBtn = $("#btnNarrative"); if (narrativeBtn) narrativeBtn.onclick = () => runNarrative();
const rhythmBtn = $("#btnRhythm"); if (rhythmBtn) rhythmBtn.onclick = () => runRhythm();
const storycheckBtn = $("#btnStorycheck"); if (storycheckBtn) storycheckBtn.onclick = () => runStorycheck();
const castBtn = $("#btnCastScan"); if (castBtn) castBtn.onclick = () => runCastScan();
const placeBtn = $("#btnPlaceScan"); if (placeBtn) placeBtn.onclick = () => runPlaceScan();
const glossaryBtn = $("#btnGlossaryScan"); if (glossaryBtn) glossaryBtn.onclick = () => runGlossaryScan();
const boardBtn = $("#btnChapterBoard"); if (boardBtn) boardBtn.onclick = () => runChapterBoard();
const wordCloudBtn = $("#btnWordCloud"); if (wordCloudBtn) wordCloudBtn.onclick = () => runWordCloud();
const wordCloudLimitEl = $("#wordCloudLimit");
if (wordCloudLimitEl) wordCloudLimitEl.onchange = () => { if (wordCloudState.result) runWordCloud(); };
const ledgerBtn = $("#btnLedger"); if (ledgerBtn) ledgerBtn.onclick = () => runLedger();
const ledgerCategoryEl = $("#ledgerCategoryFilter");
if (ledgerCategoryEl) ledgerCategoryEl.onchange = () => applyLedgerFilter();
const ledgerKeywordEl = $("#ledgerKeyword");
if (ledgerKeywordEl) ledgerKeywordEl.oninput = () => {
  if (ledgerKeywordTimer) clearTimeout(ledgerKeywordTimer);
  ledgerKeywordTimer = setTimeout(() => { ledgerKeywordTimer = null; applyLedgerFilter(); }, 250);
};
const stylecheckAllBtn = $("#btnStylecheckAll"); if (stylecheckAllBtn) stylecheckAllBtn.onclick = () => runStylecheck("all");
const stylecheckConsistencyBtn = $("#btnStylecheckConsistency"); if (stylecheckConsistencyBtn) stylecheckConsistencyBtn.onclick = () => runStylecheck("consistency");
const stylecheckAppellationBtn = $("#btnStylecheckAppellation"); if (stylecheckAppellationBtn) stylecheckAppellationBtn.onclick = () => runStylecheck("appellation");
const stylecheckSentenceBtn = $("#btnStylecheckSentence"); if (stylecheckSentenceBtn) stylecheckSentenceBtn.onclick = () => runStylecheck("sentence");
const copyStylecheckBtn = $("#btnCopyStylecheck"); if (copyStylecheckBtn) copyStylecheckBtn.onclick = () => copyStylecheckReport();
const goldenCheckBtn = $("#btnGoldenCheck"); if (goldenCheckBtn) goldenCheckBtn.onclick = () => runGoldenCheck();
const copyGoldenBtn = $("#btnCopyGolden"); if (copyGoldenBtn) copyGoldenBtn.onclick = () => copyGoldenReport();
const typoDictSaveBtn = $("#btnTypoDictSave"); if (typoDictSaveBtn) typoDictSaveBtn.onclick = () => saveTypoDictionary();
const typoDictScanBtn = $("#btnTypoDictScan"); if (typoDictScanBtn) typoDictScanBtn.onclick = () => runTypoDictScan();
const typoDictFixBtn = $("#btnTypoDictFix"); if (typoDictFixBtn) typoDictFixBtn.onclick = () => fixTypoDictAll();
const royaltyCalcBtn = $("#btnRoyaltyCalc"); if (royaltyCalcBtn) royaltyCalcBtn.onclick = () => runRoyaltyEstimate();
const typoDictInputEl = $("#typoDictInput");
if (typoDictInputEl) typoDictInputEl.oninput = () => { goldenState.typoDirty = true; };
["#royaltyPrice", "#royaltyDaily", "#royaltyTarget", "#royaltyAttendance", "#royaltyGoal"].forEach(sel => {
  const el = $(sel); if (el) el.oninput = () => { goldenState.royaltyDirty = true; };
});
const selectExportBtn = $("#btnSelectExport"); if (selectExportBtn) selectExportBtn.onclick = () => exportSelectedChapters();
["#selectExportPreset", "#selectExportFrom", "#selectExportTo"].forEach(sel => {
  const el = $(sel); if (el) el.onchange = () => syncSelectExportHint();
});
const sentenceBtn = $("#btnSentenceScan"); if (sentenceBtn) sentenceBtn.onclick = () => runSentenceScan();
const sentenceFilterEl = $("#sentenceIssueFilter");
if (sentenceFilterEl) sentenceFilterEl.onchange = e => {
  sentenceState.filter = e.target.value;
  if (sentenceState.stats) renderSentenceResults();
};
const seamOnlyEl = $("#seamOnlyIssues");
if (seamOnlyEl) seamOnlyEl.onchange = e => {
  sentenceState.seamOnlyIssues = !!e.target.checked;
  if (sentenceState.seams) renderSentenceResults();
};
const bookSearchBtn = $("#btnBookSearch"); if (bookSearchBtn) bookSearchBtn.onclick = () => searchModal();
$("#proofreadFilter").onchange = e => { proofreadState.filter = e.target.value; renderProofreadResults(); };
$("#nameType").onchange = () => { syncNameTypeOpts(); generateNames(); };
$("#btnNameGenerate").onclick = generateNames;
$("#publishPlatform").onchange = renderPublish;
let publishNoteTimer = null;
$("#publishAuthorNote").oninput = () => { clearTimeout(publishNoteTimer); publishNoteTimer = setTimeout(renderPublish, 300); };
$("#btnPublishRefresh").onclick = () => { renderPublish(); toast("发布预览已刷新"); };
$("#btnPublishCopy").onclick = () => {
  renderPublish(); // 复制前按当前章/平台/作者的话重新生成，避免复制到旧预览
  const text = $("#publishPreview").value;
  if (!text.trim()) return toast("当前章还没有可发布的文本");
  copyText(text, "发布文本已复制，粘贴到平台后台即可");
};
$("#sensitiveWords").oninput = e => { state.settings.sensitiveWords = e.target.value; saveState(); };
$("#btnSensitiveChapter").onclick = () => runSensitiveCheck("chapter");
$("#btnSensitiveBook").onclick = () => runSensitiveCheck("book");
bindSprint();
$$("[data-export]").forEach(b => b.onclick = () => exportNovel(b.dataset.export));
$$(".tab").forEach(t => {
  t.onclick = () => activateTab(t);
  t.addEventListener("keydown", e => {
    const tabs = $$(".tab"); const i = tabs.indexOf(t);
    let next = null;
    if (e.key === "ArrowRight") next = tabs[(i + 1) % tabs.length];
    else if (e.key === "ArrowLeft") next = tabs[(i - 1 + tabs.length) % tabs.length];
    else if (e.key === "Home") next = tabs[0];
    else if (e.key === "End") next = tabs[tabs.length - 1];
    if (next) { e.preventDefault(); activateTab(next, true); }
  });
});
$("#btnToggleChapters").onclick = () => { document.body.classList.toggle("show-chapters"); syncToggleExpanded(); };
$("#btnTogglePanel").onclick = () => { document.body.classList.toggle("show-tools"); syncToggleExpanded(); };
bindSwipeChapter();
bindReaderEvents();
$("#noteFilter").onchange = renderNotes;
$("#btnNewNote").onclick = () => noteForm();
initNoteTemplates();
$("#btnChatSend").onclick = sendChatMessage;
$("#btnChatClear").onclick = clearChat;
$("#btnChatSettings").onclick = settingsForm;
$("#btnChatCopyPrompt").onclick = () => {
  const text = buildChatPromptText();
  if (!text) return toast("对话模块未加载，请刷新页面后重试");
  copyText(text, "完整提示词已复制（系统提示词 + 全部对话历史），粘贴到任意 AI 工具即可");
};
$("#chatInput").addEventListener("keydown", e => {
  if (e.isComposing) return;
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendChatMessage(); }
});
$("#btnInspirationDraw").onclick = drawInspiration;
$("#btnAiRun").onclick = runAi;
$("#btnAiSettings").onclick = settingsForm;
$("#btnAiCopyPrompt").onclick = () => { const prompt = buildAiPrompt(); updateAiTokenEstimate(prompt); copyText(prompt, "提示词已复制，粘贴到任意 AI 工具即可"); };
$("#aiMode").onchange = () => updateAiTokenEstimate();
let aiTokenTimer = null;
$("#aiInstruction").oninput = () => { clearTimeout(aiTokenTimer); aiTokenTimer = setTimeout(() => updateAiTokenEstimate(), 300); };
$("#btnAiParseChapter").onclick = parseAiResultAsChapter;
const chapterPlanBtn = $("#btnChapterPlan"); if (chapterPlanBtn) chapterPlanBtn.onclick = () => openChapterPlanModal();
$("#btnAiTemplateFill").onclick = () => {
const rendered = renderCurrentTemplate();
if (!rendered) return toast("模板模块未加载，请刷新页面后重试");
$("#aiInstruction").value = rendered.text;
updateTemplateMissing(); updateAiTokenEstimate();
toast(rendered.missing.length ? `已填入补充要求，还缺变量：${rendered.missing.join("、")}` : "模板已渲染并填入补充要求");
};
$("#btnAiTemplateCopy").onclick = () => {
const rendered = renderCurrentTemplate();
if (!rendered) return toast("模板模块未加载，请刷新页面后重试");
updateTemplateMissing();
copyText(rendered.text, rendered.missing.length ? `已复制，还缺变量：${rendered.missing.join("、")}` : "模板提示词已复制");
};
initAiTemplates();
$("#aiResult").addEventListener("input", () => {
delete $("#aiResult").dataset.kind;
setAiResultStatus("");
aiResultOrigin = null; // 手改/粘贴的内容视为作者自己的，不再绑来源
const novel = activeNovel();
if (novel) aiResultStash[novel.id] = { text: $("#aiResult").value, kind: "ok", origin: null };
});
$("#btnAiCopyResult").onclick = () => copyText($("#aiResult").value, "AI 结果已复制");
$("#btnAiInsertCursor").onclick = () => insertAiResult("cursor");
$("#btnAiAppend").onclick = () => insertAiResult("append");
$("#btnAiReplace").onclick = () => insertAiResult("replace");
// 切后台/锁屏/关页前把防抖中的修改立即落盘（手机上最常见的丢稿场景）
const flushPendingSave = () => {
  captureEditorPosition(); // 关页/切后台前把最新光标/滚动位置记进 state
  // 组合中切后台/关页：组合文本还没走自动保存，这里落盘防丢（长组合
  // 整句都在组合串里，丢了比存下未上屏文本更伤）；回前台上屏同步时
  // 正文已一致则不重复计字数。
  if (!savePending && !positionDirty && !editorComposing && !fieldComposing) return;
  if (savePending || editorComposing || fieldComposing) { try { touchChapter(); } catch { /* 编辑器未就绪时只保存现有 state */ } }
  saveState(true);
};
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flushPendingSave(); });
// 多窗口同步：另一窗口保存后本窗口收到 storage 事件。本窗口无未落盘修改
// 且没开弹窗时直接采纳新状态（含另一窗口的删除），保持当前书/章视图；
// 有未落盘修改时不打断写作，保存前由 saveState 合并（见上），先提示一句。
window.addEventListener("storage", e => {
  if (e.key !== STORAGE_KEY || !e.newValue || e.newValue === lastKnownStorageRaw) return;
  const modalOpen = !$("#modalBackdrop").hidden;
  if (savePending || positionDirty || editorComposing || fieldComposing || modalOpen) {
    toast("另一窗口已修改稿件，本窗口保存时将自动合并，不会互相覆盖");
    return;
  }
  const external = loadState(e.newValue);
  if (!external) return;
  const keepNovelId = state.activeNovelId, keepChapterId = state.activeChapterId;
  state = external;
  if (keepNovelId && state.novels.some(n => n.id === keepNovelId)) {
    state.activeNovelId = keepNovelId;
    const novel = state.novels.find(n => n.id === keepNovelId);
    if (keepChapterId && novel.chapters.some(c => c.id === keepChapterId)) state.activeChapterId = keepChapterId;
  }
  lastKnownStorageRaw = e.newValue;
  undoChapterId = null; // 正文可能已变，撤销栈重置避免撤到另一窗口之前的旧稿
  render();
  toast("已同步另一窗口的修改");
});
window.addEventListener("pagehide", flushPendingSave);
window.addEventListener("beforeunload", flushPendingSave);
$("#modalClose").onclick = closeModal;
$("#modalBackdrop").addEventListener("click", e => { if (e.target.id === "modalBackdrop") closeModal();});
}
function addChapter() {
const novel = activeNovel(); if (!novel) return;
touchChapter();
const chapter = newChapter(liveChapters(novel).length + 1);
applyInheritedVolume(novel, chapter);
novel.chapters.push(chapter); state.activeChapterId = chapter.id; novel.updatedAt = Date.now();
saveState(true); render(); $("#chapterTitle").focus(); $("#chapterTitle").select();
}
function stepChapter(dir) {
const novel = activeNovel(); if (!novel) return;
const live = liveChapters(novel);
const i = live.findIndex(c => c.id === state.activeChapterId);
const next = live[i + dir];
if (!next) return toast(dir > 0? "已经是最后一章": "已经是第一章");
state.activeChapterId = next.id; saveState(true); render();
}

if (CORE_MODULE_READY) {
  bindEvents();
  render();
  notifyCorruptRecovery();
  checkReminder();
  setInterval(checkReminder, 60000);
} else {
  // core.js 缺失：只显示可读横幅并停在静态页面，不绑定/不渲染/不保存，
  // 避免 wordCount 等未定义函数连环抛错白屏，也绝不覆盖本地稿件。
  // （若同时有损坏数据，loadState 已先备份；下次正常加载会再次检测并明示。）
  showCoreLoadError();
}
if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
  navigator.serviceWorker.register("sw.js").then(reg => {
    const promptUpdate = () => showAlertBanner("swUpdateBanner",
      "✨ 墨间有新版本已下载好，刷新即可用上（稿件保存在本浏览器，刷新不丢）。",
      { label: "立即刷新", onClick: () => { try { touchChapter(); } catch { /* 忽略 */ } saveState(true); location.reload(); } });
    if (reg.waiting && navigator.serviceWorker.controller) promptUpdate();
    reg.addEventListener("updatefound", () => {
      const worker = reg.installing;
      if (!worker) return;
      worker.addEventListener("statechange", () => {
        if (worker.state === "installed" && navigator.serviceWorker.controller) promptUpdate();
      });
    });
    // 长时间挂后台的 PWA 回到前台时主动查一次更新，避免一直停在旧版
    let lastUpdateCheck = Date.now();
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && Date.now() - lastUpdateCheck > 3600000) {
        lastUpdateCheck = Date.now();
        reg.update().catch(() => {});
      }
    });
  }).catch(() => {});
}

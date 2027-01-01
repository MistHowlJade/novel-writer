# 开发日志（夜间持续开发）

用户指令：「今晚你就开发新功能和测试直到周限额100就停」
规则：周限额约 97-98% 时收尾汇报；或次日 07:00 HKT 停下汇报。

## 2027-01-01 每小时轮次 · 写支柱：重复 id 去重防误删两份（sw v68，含 v64–v67 一并发布）
- 对齐：线上 sw v63，本地 v67（v64 创/v65 写/v66 传/v67 创积压未推）；上一轮创，本轮轮换写，做完合并 v68 一并推。
- 审计：sanitizeNovels 只补缺失 id、不查重复；同步合并路径不走 sanitizeNovels。重复作品/章节 id 时按 id 查找只命中首个（第二章打不开、编辑落到第一章），回收站彻底删除/删书/删设定卡按 id filter 会把同 id 两份一起删。数据健康能报告重复 id，但要用户手动跑修复，修复前写作已受影响。
- 实现：chapter-tools 新增纯函数 dedupeNovelIds（首个保留原 id、后续重复/缺失重生成，作品/章节 id 全书架唯一、设定卡/分卷书内唯一，数字与字符串 id 按字符串等值判重，工厂返回占用 id 时计数后缀兜底，不改入参）；app 接线 sanitizeNovels 出口与同步合并写回后两处。引用（lastChapterId/书签/待办）本指向首个，行为不变。本地数据结构不变。
- 门禁：tests/writing-duplicate-ids.test.js 7 项先全红后绿；sw 版本断言 v67→v68 二十余处；全量串行 1378/1378（并行跑 health 性能用例负载抖动 1 次）；jsdom 真实加载走种子两本同 id 书+书内两章同 id→书架两本都在→打开点第二章真打开第二章→删第二章第一章还在→逐本删测试书删一本另一本还在，零页面错误（verify-duplicate-ids-jsdom.mjs，jsdom 重装 /tmp/mojian-jsdom）。真浏览器线上复测待推送后。
- 下一轮轮换「传」支柱。

## 2027-01-01 每小时轮次 · 创支柱：章节计划生成期间手改不被覆盖（sw v67，含 v64–v66 一并发布）
- 对齐：线上 sw v63，本地 v66（v64 创/v65 写/v66 传积压未推）；上一轮传，本轮轮换创，做完合并 v67 一并推。
- 审计：runPlanAi 成功返回无条件覆盖 planPaste 与预览 items。生成最长等 3 分钟，等待期间粘贴外部计划、解析后手改标题/章纲/目标字数/勾选都会被迟到结果静默冲掉；切书丢弃也无提示。AI 助手结果框 v64 已防覆盖，唯独章节计划没有。
- 实现：plan-tools 新增纯函数 planDraftChangedDuringGeneration（快照 {pasteText, items} 指纹比对，目标字数数值等值、草稿已清空不拦截、畸形按空草稿）；app runPlanAi 生成前快照草稿，返回时改动过则弹窗选「保留我的修改」（重开计划弹窗、草稿完好）或「用新生成替换」，未改动旧行为直接填入；切书丢弃 toast 明示书名。本地数据结构不变。
- 门禁：tests/ai-plan-preserve.test.js 6 项先全红后绿；sw 版本断言 v66→v67 二十余处；全量 1371/1371；jsdom 真实加载走打开测试书→章节计划→假接口延迟生成→等待期间粘贴解析并改名→返回弹选择→保留我的修改（粘贴与改名完好）→再次生成不改动直接填入→删测试书，零页面错误（verify-ai-plan-preserve-jsdom.mjs）。真浏览器线上复测与真实免费 Key 待推送后。
- 下一轮轮换「写」支柱。

## 2027-01-01 每小时轮次 · 传支柱：DOCX 导入带回作者/简介/类型/标签（sw v66，含 v64/v65 一并发布）
- 对齐：线上 sw v63，本地 v65（v64 创/v65 写积压未推，推送多次被服务重启打断）；上一轮写，本轮轮换传，做完合并 v66 一并推。
- 审计：v51 起 DOCX 导出把作者/简介/类型/标签写进 docProps/core.xml，但 parseDocx 只读 word/document.xml，正文书名后的简介段落（preamble）也被丢弃——自己导出的 DOCX 导回来署名/简介/类型/标签全丢。EPUB（v60）与 Markdown（v63）导入都已带元数据，唯独 DOCX 没有。
- 实现：docx.js 新增 parseCoreProps（dc:creator=作者、dc:description=简介、首个 dc:subject=类型、cp:keywords 按 ;；,，、 拆标签并剔除与类型重复项、多余 subject 并入标签、CDATA/实体解码、标签封顶 20）；paragraphsToNovel 前置段落作 intro（无书名样式时第一段书名、其余简介；无章节时仍合成正文章不冒充简介）；parseDocx 读 core.xml 合并（正文无书名用 core 书名、core 简介优先、只有 lastModifiedBy 不冒充作者、坏 core 不阻断导入）。createImportedNovel 本就接 author/genre/tags/intro，app 无需改。本地数据结构不变。
- 门禁：tests/import-docx-metadata.test.js 6 项先全红后绿；sw 版本断言 v65→v66 二十处；全量 1365/1365；jsdom 真实加载走空书架→导入菜单选自导出带署名 DOCX→自动打开、落盘 author/intro/genre/tags 齐、编辑器显示第一章→删测试书，零页面错误（verify-import-docx-metadata-jsdom.mjs，jsdom 重装 /tmp/mojian-jsdom）。真浏览器线上复测待推送后。
- 下一轮轮换「创」支柱。

## 2027-01-01 每小时轮次 · 写支柱：删除当前章落到相邻章（sw v65，含 v64 一并发布）
- 对齐：线上 sw v63，本地 v64（上轮创支柱因 health 性能用例高负载抖动未推，本轮单跑 health 20/20 已恢复）；上一轮创，本轮轮换写，做完合并 v65 一并推。
- 审计：单章删除当前章（bindChapterList 删除回调）与批量删除含当前章（applyBatchResult）都把 activeChapterId 设为 remaining/live[0]，即全书第一章。写到第 50 章删本章被甩回第 1 章，位置全丢。合并路径已有 mergedId 口径不受影响。
- 实现：chapter-tools 新增纯函数 chapterAfterRemoval（删除前/后未删章 id 序列+当前章 id：当前章存活原地不动、被删落下一存活章、无下一章落上一存活章、全删光返回 null，id 字符串等值、返回存活序列原值）；app 新增 pickChapterAfterRemoval（模块缺失回退旧口径），单章删除与 applyBatchResult 写回前先记删除前序列再按相邻口径选章，删光补空章逻辑不变。本地数据结构不变。
- 门禁：tests/writing-delete-neighbor.test.js 7 项先全红后绿；sw 版本断言 v64→v65 十九处；全量串行 1359/1359（health 性能用例本轮通过）；jsdom 真实加载走种子四章书→打开停第三章→删第三章落第四章→删第四章（末章）落第二章→删非当前第一章仍停第二章→删测试书，零页面错误（verify-delete-neighbor-jsdom.mjs）。真浏览器线上复测待推送后。
- 下一轮轮换「传」支柱。

## 2026-12-31 每小时轮次 · 创支柱：重新生成失败不冲掉上一次好结果（sw v64）
- 对齐：线上 sw v63 = 本地 v63；上一轮传，本轮轮换创。
- 审计：runAi 失败/未配置都 setAiResult 把失败说明/引导文字写进结果框并覆盖按书暂存。结果框已有可用结果（上次生成未插入、粘贴、手改）时再点生成失败，上一次好结果静默丢失无法恢复；章节计划失败不覆盖粘贴文本、AI 搭档失败保留用户消息，唯独 AI 助手结果框无保护。
- 实现：ai-tools 新增纯函数 aiPreserveResultOnFailure（previous kind=ok 且非空才保留、原文逐字不 trim，失败/引导旧条目与畸形输入按旧行为替换）；app 新增 applyAiFailureResult（以最新暂存为准、生成等待期间手改同样保留）+ 结果框上方状态行 #aiResultStatus 明示失败原因与「上一次结果已保留」（toast 装不下人话报错），切书/手改/生成成功清状态行、切书后失败不串状态。本地数据结构不变。
- 门禁：tests/ai-result-preserve.test.js 6 项先全红后绿；ai-insert-clean 旧接线断言更新为新语义、integration-v43 版本断言 v63→v64、sw 版本断言十七处；全量串行 1351/1352，唯一红为 health-tools nearDuplicateParagraphs 性能用例（阈值 5s、机器 load 6.8 下 5.7–12s，health-tools 本轮未动，属负载抖动，待低负载复跑确认）；jsdom 真实加载走打开测试书→粘贴好结果→未配置生成保留+状态行→设置填假接口 stub fetch 401 生成失败保留+状态行→清空结果框后失败说明进框（旧行为）→删测试书，零页面错误（verify-ai-result-preserve-jsdom.mjs）。真浏览器线上复测与真实免费 Key 待推送后。
- 下一轮轮换「写」支柱。

## 2026-12-31 每小时轮次 · 传支柱：Markdown 导出带署名/类型/标签（sw v63，含 v56–v62 一并发布）
- 对齐：线上 sw v55，本地 v62（v56 写/v57 传/v58 创/v59 写/v60 传/v61 创/v62 写积压未推）；上一轮写，本轮轮换传，做完合并 v63 一并推。
- 审计：EPUB/DOCX v51 已带元数据，Markdown 没有。平铺 novelToText(md) 只写书名+简介+章节；带分卷 exportWithVolumes(md) 只写「作者：X」一行，parseMarkdownNovel 导回时混进简介、author 为空，genre/tags 两处全丢。导入层本就支持 front matter，导出却不写。
- 实现：core 新增 markdownFrontMatter、volume-tools 同口径复刻：有作者/类型/标签时写 YAML front matter（title/author/genre/tags，JSON.stringify 转义），带分卷 MD 不再写作者行；无元数据与 TXT 输出逐字不变。import-tools stripQuotes 双引号按 JSON 转义还原、单引号 '' 还原，parseTagList 引号内逗号不切（标签含逗号/引号/冒号往返保真）。本地数据结构不变。
- 门禁：tests/export-markdown-metadata.test.js 5 项先 4 红后绿；volume-tools 旧断言更新为 front matter 形态；sw 版本断言 v62→v63 十七处；全量串行 1346/1346（并行跑时 health 性能用例抖动 1 次、单跑与串行全过）；jsdom 真实加载走种子署名书→打开→点 Markdown 与带分卷 Markdown 导出截获下载文本核对 front matter→删测试书，零页面错误（verify-export-markdown-metadata-jsdom.mjs，jsdom 重装 /tmp/mojian-jsdom）。真浏览器线上复测待推送后。
- 下一轮轮换「创」支柱。
## 2026-12-31 每小时轮次 · 写支柱：历史快照坏数据不崩写作台（sw v62，含 v56–v61 一并发布）
- 对齐：线上 sw v55，本地 v61（v56 写/v57 传/v58 创/v59 写/v60 传/v61 创积压未推，推送多次被服务重启打断）；上一轮创，本轮轮换写，做完合并 v62 一并推。
- 审计：sanitizeNovels 只清洗章节 id/标题/正文，snapshots 条目原样保留。同步/导入/旧数据混入 snapshots:[null]、字符串条目或缺 content 的快照时，打开书 renderEditor→renderSnapshots 在 s.content.slice 抛错、写作台渲染中断；恢复缺 content 快照把 undefined 写进正文。导入 JSON 与同步合并两处同样只保证 snapshots 是数组、不查条目。
- 实现：history-tools 新增纯函数 normalizeSnapshots（只留对象且 content 为字符串的快照、空正文合法保留，id 缺失/重复补唯一 id，title/time/label 类型兜底，未知字段不带入，顺序正文逐字保留）；app 新增 snapshotsOf 入口（模块缺失兜底过滤），接线 sanitizeNovels、JSON 恢复、同步合并、renderSnapshots（恢复/删除/对比走清洗列表）、addSnapshot（追加前先清）、seedUndo。本地数据结构不变，坏条目下次保存时清掉。
- 门禁：tests/writing-snapshot-sanitize.test.js 5 项先全红后绿；sw 版本断言 v61→v62 十六处；全量 1341/1341；jsdom 真实加载走种子坏快照书（null/字符串/缺 content/好快照）→打开书编辑器正常、历史只剩 1 张好快照→恢复这一版正文变快照内容、落盘快照只剩好条目+恢复前自动快照→删测试书，零页面错误（verify-snapshot-sanitize-jsdom.mjs，jsdom 重装 /tmp/mojian-jsdom）。真浏览器线上复测待推送后。
- 下一轮轮换「传」支柱。

## 2026-12-31 每小时轮次 · 创支柱：AI 替换选中防错删（sw v61，含 v56–v60 一并发布）
- 对齐：线上 sw v55，本地 v60（v56 写/v57 传/v58 创/v59 写/v60 传积压未推）；上一轮传，本轮轮换创，做完合并 v61 一并推。
- 审计：AI 结果 v55 已绑书/章，但不绑生成时选区。润色/扩写/去 AI 腔拿选中原文生成（最长等 3 分钟），等待期间选区丢失/改选另一段/原文被改后点「替换选中文字」，insertAiResult 直接 setRangeText 当前选区——错删无关文字、原选区留着；选区丢了则报先选中、结果用不了。
- 实现：ai-tools 新增纯函数 aiReplaceTarget（unbound/original/changed，畸形快照按 unbound、原处原文对不上按 changed 宁可确认不误删）；app currentAiOrigin 快照选区 {start,end,text}（只在内存暂存、不进本地数据），insertAiResult replace 路径按核对走：original 换原处并 toast 明示、changed 先 confirmModal（无当前选区明示未替换）、unbound 旧行为；跨章确认与替换确认分开传参不互相吞。手改结果清 origin 的旧逻辑不变。
- 门禁：tests/ai-replace-selection.test.js 5 项先全红后绿（首版测试下标算错一位已修正）；sw 版本断言 v60→v61 十五处（含 integration-v43 的 v60 字符串）；全量 1336/1336；jsdom 真实加载走打开测试书→选中旧句润色生成→改选「结尾」点替换（原处被换、结尾完好）→再生成后改掉原选区文字点替换（弹确认、正文未删、取消后不变）→删测试书，零页面错误（verify-ai-replace-selection-jsdom.mjs，jsdom 重装 /tmp/mojian-jsdom）。真浏览器线上复测与真实免费 Key 待推送后。
- 下一轮轮换「写」支柱。

## 2026-12-31 每小时轮次 · 传支柱：EPUB 导入（sw v60，含 v56–v59 一并发布）
- 对齐：线上 sw v55，本地 v59（v56 写/v57 传/v58 创/v59 写积压未推，推送多次被服务重启打断）；上一轮写，本轮轮换传，做完合并 v60 一并推。
- 审计：墨间能导出 EPUB 却不能导入（CHANGELOG v31 明记「EPUB 目前只有导出、没有导入」），自己导出的带卷 EPUB 导不回来，外部 EPUB 只能转 TXT 丢分卷。
- 实现：import-tools 新增 parseEpub（ZIP 中央目录→container.xml→OPF 元数据/manifest/spine，store/deflate 解压，href 百分号解码与相对路径归一，封面/标题页/目录页跳过，epub:type="part" 卷页还原分卷、后续章归卷，script/style/svg 不进正文，DRM 加密正文明示拒绝、字体混淆放行，单条目 32MB 上限防 zip 炸弹）；app 新增 importEpubFile 接线，导入菜单加「导入 EPUB」。本地数据结构不变。
- 门禁：tests/import-epub.test.js 5 项先全红后绿（自导出往返/外部 deflate+子目录 OPF+百分号 href/坏文件与 DRM/菜单接线/sw v60）；sw 版本断言 v59→v60 十四处；全量串行 1331/1331；jsdom 真实加载走空书架→导入菜单选 EPUB 文件→新书自动打开、章节归卷一、编辑器显示第一章正文→删测试书，零页面错误（verify-import-epub-jsdom.mjs，jsdom 重装 /tmp/mojian-jsdom）。真浏览器线上复测待推送后。
- 下一轮轮换「创」支柱。

## 2026-12-31 每小时轮次 · 写支柱：新建章节继承分卷（sw v59，含 v56/v57/v58 一并发布）
- 对齐：线上 sw v55，本地 v58（v56 写/v57 传/v58 创积压未推，推送多次被服务重启打断）；上一轮创，本轮轮换写，做完合并 v59 一并推。
- 审计：四条建章路径（addChapter 新建、splitChapterModal 拆章、parseAiResultAsChapter、createPlanChapters 计划批量）都不写 volumeId。有分卷的书新章掉进「未分卷」组，而未分卷组排在所有卷之前（groupChaptersByVolume unassignedFirst），目录新章跑书最前、带分卷导出顺序错。
- 实现：volume-tools 新增纯函数 inheritedVolumeId（拆章传来源章继承同卷；追加建章继承最后一章未删章所在卷，回收站不算；孤儿/无卷/畸形返回 null 不造引用，返回卷 id 原值）；app 新增 applyInheritedVolume 并接线四处（入列前调用，无继承不写字段）。本地数据结构不变。
- 门禁：tests/writing-new-chapter-volume.test.js 5 项先全红后绿；sw 版本断言 v58→v59 十三处；全量串行 1326/1326；jsdom 真实加载走打开分卷测试书→新建章归卷二→卷一章拆章下半归卷一→目录只有两卷组无未分卷组→删测试书，零页面错误（verify-new-chapter-volume-jsdom.mjs，jsdom 重装 /tmp/mojian-jsdom）。真浏览器线上复测待推送后。
- 下一轮轮换「传」支柱。

## 2026-12-31 每小时轮次 · 创支柱：AI 过滤/拒绝/200-error 明示（sw v58，含 v56/v57 一并发布）
- 上一轮传，本轮轮换创（本条据 CHANGELOG v58 条目与 verify-ai-filtered-jsdom.mjs 补记，上一轮未写 DEVLOG）。
- 审计：AI 返回只认长度截断一种不完整——内容过滤半截提示「生成完成」、refusal 与 HTTP 200 带 error 体只报笼统「没有返回文本」、测试连接遇 200-error 假报连接成功。
- 实现：三处生成统一明示过滤半截可能不完整、拒绝显示原因、error 体人话分类打码；测试连接检查 error 字段。本地数据结构不变。
- 门禁：tests/ai-filtered-refusal.test.js 5 项；全量 1321/1321（据 CHANGELOG）；jsdom 验证脚本 verify-ai-filtered-jsdom.mjs。真浏览器线上复测与真实免费 Key 待推送后。
- 下一轮轮换「写」支柱。

## 2026-12-31 每小时轮次 · 传支柱：EPUB/DOCX 导出剥 XML 非法字符（sw v57，含 v56 一并发布）
- 对齐：线上 sw v55，本地 v56（上轮写支柱未推）；上一轮写，本轮轮换传，做完合并 v57 一并推。
- 审计：core escXml、docx escapeXml、cover-tools escapeXml 只转义 &<>"'，不剥 XML 1.0 非法字符（U+0000–U+0008/U+000B/U+000C/U+000E–U+001F/U+FFFE/U+FFFF、孤立代理）。粘贴稿常带 U+000B/U+000C，进 EPUB OPF/XHTML、DOCX document.xml/core.xml、封面 SVG 后整包 XML 不良构，阅读器拒开、Word 报损坏。validCoverSvg 也不查控制字符。
- 实现：三处各加 cleanXmlText（零依赖复刻，合法字符含制表/emoji 代理对逐字保留、快路径无非法字符原样返回），escXml/escapeXml 先清洗再转义；buildEpub 封面 SVG 入包前再清洗。本地数据结构不变，稿件原文不动、只导出时清洗。
- 门禁：tests/export-xml-valid.test.js 5 项先红 4 项后绿；sw 版本断言 v56→v57 十二处；全量串行 1316/1316（并行跑时 health 性能断言在机器高负载下超时、单独与串行均过，非本轮改动）；Python 独立解脏书 EPUB/DOCX 全部 XML 良构（8+6 条目）；jsdom 真实加载走打开带控制字符测试书→EPUB/DOCX 导出捕获逐条目断言无非法字符且正文/署名保留→删测试书，零页面错误（verify-export-xml-jsdom.mjs，jsdom 重装 /tmp/mojian-jsdom）。真浏览器线上复测待推送后。
- 下一轮轮换「创」支柱。

## 2026-12-31 每小时轮次 · 写支柱：切章标题不串章（sw v56）
- 对齐：线上 sw v55 = 本地 v55；上一轮创，本轮轮换写。
- 审计：renderEditor 同步正文/章纲/摘要都带 chapterSwitched 强制条件，唯独章节标题只判「标题框没聚焦才同步」。标题框里 Alt+↑/↓ 切章或 Ctrl+Enter 新建章时焦点还在标题框，框里留上一章标题，随后一打字 touchChapter 把旧标题写进新章、覆盖新章标题。
- 实现：标题同步条件加 chapterSwitched，与正文/章纲/摘要同口径；同章内编辑不回写。本地数据结构不变。
- 门禁：tests/writing-chapter-switch-title.test.js 3 项先红（标题条件缺 chapterSwitched）后绿；sw 版本断言 v55→v56 十一处；全量 1311/1311；jsdom 真实加载走打开测试书→标题框聚焦 Alt+↓ 切第二章（标题同步）→正文打字（第二章标题不被覆盖）→标题框聚焦 Ctrl+Enter 新建（标题为第3章）→删测试书，零页面错误（verify-chapter-switch-title-jsdom.mjs，jsdom 重装 /tmp/mojian-jsdom）。真浏览器线上复测待推送后。
- 下一轮轮换「传」支柱。

## 2026-12-30 每小时轮次 · 创支柱：AI 生成跨书/跨章不串稿（sw v55，含 v53/v54 一并发布）
- 对齐：线上 sw v52，本地 v54（v53 写/v54 传推送被服务重启打断积压）；上一轮传，本轮轮换创，做完合并 v55 一并推。
- 审计：章节计划 runPlanAi 已有 token+切书丢弃防护，但 AI 助手 runAi 与 AI 搭档 sendChatMessage 没有：结果不绑书/章，生成等待（最长 3 分钟）中切书，结果落进另一本书结果框可误插入正文；搭档回复写进已切走的 conv 但 persistConversation 因 novelId 不符拒绝落盘，刷新丢回复；清空对话后迟到回复复活已清对话；删书后回复/结果无处理。
- 实现：ai-tools 新增纯函数 aiOriginCheck（same/other-chapter/other-book/unbound，来源无章同书即 same）；app 结果按书暂存 aiResultStash + aiResultOrigin，setAiResult 带 origin、只写发起书的框，renderEditor 切书 syncAiResultForNovel 恢复本书结果；aiOriginGuard 异书拦截、同书异章插入 confirmModal 确认、解析为新章同书放行；手改结果解除绑定并按书暂存；runAi 捕获 origin、切书完成 toast 明示书名、删书丢弃；搭档 chatState.generation 作废清空/删书后的迟到回复，persistConversation(novel, conv) 按发起书落盘。本地数据结构不变。
- 门禁：tests/ai-origin-guard.test.js 5 项先全红后绿；sw 版本断言 v54→v55 十处、ai-insert-clean 签名断言更新；全量 1308/1308；jsdom 真实加载双测试书+假 AI 接口延迟返回：甲书生成中切乙书结果不落乙书框且 toast 明示甲书→切回甲书结果恢复→切甲第二章追加先确认未直接插入→搭档甲书发送中切乙书回复按甲书落盘、乙书无此对话→删两本测试书，零页面错误（verify-ai-origin-jsdom.mjs，jsdom 重装 /tmp/mojian-jsdom）。真浏览器线上复测与真实免费 Key 待推送后。
- 下一轮轮换「写」支柱。

## 2026-12-30 每小时轮次 · 传支柱：JSON 备份含回收站章（sw v54，含 v53 一并发布）
- 对齐：线上 sw v52，本地 v53（写支柱推送两次被服务重启打断积压）；上一轮写，本轮轮换传，做完合并 v54 一并推。
- 审计：上轮顺带发现坐实——exportAllBackup 与单本 JSON 备份（exportNovel kind=json）都走 liveNovelView，回收站章静默剔除无提示；JSON 是备份不是投稿导出，换设备恢复即丢废稿。修复前备份（downloadRepairBackup）本就含回收站，两处口径不一致。恢复路径章节展开保留 trashed、ensureLiveChapter 兜底全回收站，恢复端无需改数据处理，只缺明示。
- 实现：exportAllBackup 改 novels: state.novels 整本带走，toast 明示含回收站 N 章；单本 JSON 改 novels: [novel]，toast 同口径；TXT/MD/EPUB/DOCX 仍走 live 视图；importJsonFile 确认文案统计并明示回收站章数；回收站弹窗与代码注释口径同步。本地数据结构不变，旧备份兼容。
- 门禁：tests/export-backup-trash.test.js 4 项先全红后绿；sw 版本断言 v53→v54 九处；全量 1303/1303；jsdom 真实加载走种子测试书（1 未删+1 回收站）→整库备份含回收站+toast 明示→打开书单本 JSON 含回收站、TXT 不含→回书架恢复备份（确认明示回收站 1 章、恢复后 trashed 保留、未删章正常）→删两本测试书，零页面错误（verify-backup-trash-jsdom.mjs，jsdom 重装 /tmp/mojian-jsdom）。真浏览器线上复测待推送后。
- 下一轮轮换「创」支柱。

## 2026-12-30 每小时轮次 · 写支柱：输入法组合守卫补全 + 确认按钮对比度（sw v53）
- 对齐：线上 sw v52 = 本地 v52；上一轮创，本轮轮换写。
- 审计：v47 只守正文编辑器组合。全局 keydown 不判 isComposing：组合中 Esc 退专注+关弹窗、Alt+↑/↓ 切章丢组合串、Ctrl+Enter/Ctrl+S 把拼音当正文同步并计今日字数；标题/章纲/摘要 oninput 裸绑 touchChapter，拼音直接写进 chapter.title/outline/summary 并落盘；Ctrl+S 保存失败仍 toast「已保存」；确认弹窗 primary+danger 红字压主题色底（上轮小观察），深色主题 danger 红字压深底。
- 实现：全局 keydown 顶部组合守卫（isComposing/keyCode 229 直接返回）；bindChapterFieldInput(el, field) 统一标题/章纲/摘要（组合中不 touch、上屏同步、取消组合值一致不冒充修改），fieldComposing 接入 flushPendingSave 与 storage 事件守卫；Ctrl+S 按 saveState 返回值提示；styles 加 .btn.primary.danger 红底白字 + 深色主题 danger 提亮。本地数据结构不变。
- 门禁：tests/writing-ime-shortcuts.test.js 6 项先全红后绿（含对比度计算 ≥4.5）；mobile-stability flush 断言随新语义更新、sw 版本断言 v52→v53 八处；全量 1299/1299；jsdom 真实加载走打开测试书→标题拼音组合不落盘→上屏同步→正文组合中 Alt+↓ 不切章/Esc 不退专注→上屏今日字数只计汉字 6→非组合 Esc 正常退出→Ctrl+S 提示→回书架删测试书（确认按钮计算样式白字 rgb(255,255,255) 红底 rgb(179,38,30)），零页面错误（verify-ime-shortcuts-jsdom.mjs，jsdom 重装 /tmp/mojian-jsdom）。真浏览器线上复测与真实输入法待推送后。
- 下一轮轮换「传」支柱。审计顺带发现（传支柱候选）：exportAllBackup 用 liveNovelView，整书 JSON 备份不含回收站章且无提示。

## 2026-12-29 每小时轮次 · 创支柱：AI 结果落正文净化 + 失败/引导文本防误插入（sw v52）
- 对齐：线上 sw v51 = 本地 v51（用户 12-29 批准的 v47–v51 推送已生效，Pages sw.js 核实 v51）；上一轮传，本轮轮换创。
- 审计：insertAiResult 三路径走原文，代码围栏/前言客套/结尾说明进正文；runAi 失败与未配置引导文字写进 #aiResult 后，插入/解析为新章只查非空，报错文字可被插进稿子。
- 实现：ai-tools 新增纯函数 cleanAiInsertText（剥围栏行/前言/正文标签/结尾客套，标题/列表/*** 场景分隔逐字保留，纯客套返回空）；app 新增 setAiResult/aiResultBlocked，结果框 dataset.kind 标记 ok/guide/error，插入与解析为新章拦截 guide/error，用户手动 input 解除标记；净化发生时 toast 明示。本地数据结构不变。
- 门禁：tests/ai-insert-clean.test.js 7 项先全红后绿；sw 版本断言 v51→v52 七处；全量 1293/1293；jsdom 真实加载走打开测试书→粘贴带围栏客套结果追加（净化入正文）→未配置生成得引导文字→追加被拦截正文不变→手动改结果框再追加成功→删测试书，零页面错误（verify-ai-insert-jsdom.mjs，jsdom 重装 /tmp/mojian-jsdom）。真浏览器线上复测与真实免费 Key 待推送后。
- 下一轮轮换「写」支柱。

## 2026-12-28 每小时轮次 · 传支柱：EPUB 封面+元数据、DOCX 文档属性、作者栏（sw v51，含 v47–v50 一并发布）
- 对齐：线上 sw v46，本地 v50（v47 写/v48 传/v49 创/v50 写推送连续被服务重启打断积压）；本轮传支柱做完合并 v51 一并推。
- 审计：EPUB 无封面（阅读器书架空白）、genre/tags 不进 dc:subject、author 不去空白；DOCX 无 docProps/core.xml（Word 属性全空）；作品表单无作者栏，封面提示写「书名/类型/简介/作者」却无处填，author 只能导入带入——传出去的成品没封面没署名。
- 实现：core buildEpub 新增 options.coverSvg（validCoverSvg 只收自包含 SVG，脚本/事件/外链拒绝）入包 cover.svg+cover.xhtml、manifest properties=cover-image、meta name=cover、spine 最前；dc:creator 去空白、genre+tags 去重进 dc:subject（封顶 20）；无/坏封面结构与旧版一致。docx 新增 buildCorePropsXml（标题/作者/简介/类型/keywords/created/modified，非法时间不写）+ content-types/rels 登记。app 作品表单加 fAuthor（保存/清空 delete/封面预览即时），EPUB 导出传 coverSvgFor(view)。本地数据结构不变。
- 门禁：tests/export-metadata.test.js 7 项先红 6 项后绿；sw 版本断言 v50→v51 六处；全量 1286/1286；Python 独立解 EPUB/DOCX 全部 XML 良构；jsdom 真实加载走打开测试书→作品设置填作者保存落盘→EPUB 捕获 Blob（封面/creator/subject 齐）→DOCX 捕获（core.xml 署名/类型/简介齐）→删测试书，零页面错误（verify-export-metadata-jsdom.mjs，jsdom 重装 /tmp/mojian-jsdom）。真浏览器线上复测与各阅读器封面显示待推送后。
- 下一轮轮换「创」支柱。

## 2026-12-28 每小时轮次 · 写支柱：多窗口防互相覆盖（sw v50，含 v47/v48/v49 一并发布）
- 对齐：线上 sw v46，本地 v49（v47 写/v48 传/v49 创推送连续被服务重启打断积压）；本轮写支柱做完合并 v50 一并推。
- 审计：整包 state 单 key 存 localStorage，无 storage 事件监听、保存前不核对盘上版本；PWA+浏览器或双标签同开，后保存旧窗口整包覆盖另一窗口新章，静默丢稿——防丢稿支柱的真实缺口。
- 实现：history-tools 新增纯函数 mergeExternalState（作品/章节/设定卡/收件箱按 id 并集、同章 updatedAt 新者胜、正在编辑章本窗口胜、daily 逐日取大、active/settings/ai 本窗口为准、畸形外部按空）；app 记录 lastKnownStorageRaw（加载+每次成功落盘更新），saveState 写前比对盘上原文、被另一窗口改过先合并再写并横幅明示；storage 事件：本窗口干净且无弹窗时采纳外部状态（删除照常生效、保持书/章视图、撤销栈重置），脏时只提示、保存时合并；外部数据损坏 loadState(externalRaw) 返回 null 拒绝采纳。本地数据结构不变。
- 门禁：tests/writing-multitab.test.js 8 项先红后绿；sw 版本断言 v49→v50 四处；全量 1279/1279；jsdom 真实加载走打开测试书→另一窗口加章 storage 事件采纳且仍停当前章→本窗口打字未落盘时另一窗口建新书→防抖保存合并（两书都在盘、当前章本窗口胜、另一窗口章保留、横幅出现），零页面错误（verify-multitab-jsdom.mjs，jsdom 重装 /tmp/mojian-jsdom）。真浏览器双窗口与线上复测待推送后。
- 下一轮轮换「传」支柱。

## 2026-12-27 每小时轮次 · 创支柱：AI 设定卡上下文按置顶/相关性选取（sw v49，含 v47/v48 一并发布）
- 对齐：线上 sw v46，本地 v48（v47 写支柱+v48 传支柱推送多次被服务重启打断未上线）；本轮创支柱做完合并为 v49 一并推。
- 审计：buildAiPrompt 设定卡取 novel.notes.slice(0,20)——新卡 unshift 排最前，早期核心设定越写越被挤出；置顶（note.pinned）不优先；join 后 slice(0,4000) 把卡截一半不说明。chat-tools cardSections 同样 slice 前 60 忽略置顶（全书检查 buildAiCheckPrompt 已有类型优先级+预算+省略说明，不动）。insertAiResult 点「替换选中」无选区时静默改插入光标处；追加空章留开头空行。
- 实现：ai-tools.js 新增纯函数 selectAiNotesContext（置顶 > 标题/别名命中 focusText（正文节选+补充要求+章名）> 类型优先级人物/世界观/伏笔/大纲/地点/势力 > 原序；单卡 600 字封顶带…；预算 4000 装不下明示张数并要求不臆测；畸形卡过滤）；app.js 接线；chat-tools 置顶优先排序后再 slice；insertAiResult 两处守卫。本地数据结构不变。
- 门禁：tests/ai-notes-context.test.js 8 项先红后绿；sw 版本断言 v48→v49 四处；全量 1271/1271；jsdom 真实加载全部脚本走打开种子书（26 卡，置顶/相关卡排最后）→复制提示词（置顶+相关入选、省略张数明示）→替换无选区拦截→空章追加无空行，零页面错误（verify-ai-notes-jsdom.mjs，jsdom 重装于 /tmp/mojian-jsdom）。真浏览器线上复测与真实免费 Key 未验证。
- 下一轮轮换「写」支柱。

## 2026-12-27 每小时轮次 · 传支柱：TXT 导出编码兼容（sw v48，含 v47 一并发布）
- 对齐：线上 sw v46，本地 v47（上轮写支柱推送四次被服务重启打断、未上线）；本轮传支柱做完合并为 v48 一并推。
- 审计：导入层已能识别 UTF-8/UTF-16/GBK 防乱码，但导出层所有 .txt 都是无 BOM 的 UTF-8 + LF：Windows 老记事本/部分投稿后台/微信网盘预览按 ANSI(GBK) 解码即乱码，LF 在老记事本挤成一行——传出去的文件在别人手里打不开等于没传。
- 实现：core.js 新增纯函数 prepareTxtDownload（补 UTF-8 BOM、换行统一 CRLF、已有 BOM 不重复、孤立 CR 归一）；app.js download() 中央入口只对 .txt 字符串应用，JSON/Markdown/EPUB/DOCX/ICS/SVG 不碰（BOM 会让部分 JSON 解析器报错）；本地数据结构不变，导出的 TXT 导回墨间导入层去 BOM/归一换行、切章往返无损。
- 门禁：tests/export-txt-encoding.test.js 5 项先红后绿（纯函数/往返切章/app 接线/sw 版本）；sw 版本断言 v47→v48 三处；全量 1263/1263；jsdom 真实加载全部脚本走打开测试书→点 TXT 导出捕获 Blob（首三字节 EF BB BF、全 CRLF 无裸 LF、章节齐全）→JSON 导出无 BOM 且可解析→Markdown 无 BOM，零页面错误（verify-txt-encoding-jsdom.mjs）。
- 下一轮轮换「创」支柱。

## 2026-12-27 每小时轮次 · 写支柱：撤销粒度 + 中文输入法组合守卫（sw v47）
- 对齐：线上 sw v46 = 本地 v46；上一轮创支柱，本轮轮换写。
- 审计：① 撤销栈 createUndoStack 只传 mergeWindowMs 800、没接 history-tools 早已支持的 maxMergeDurationMs，连续打字不停顿则合并无上限，一次撤销整段全没；句末/段末无撤销边界。② 编辑器 oninput 不判 isComposing：拼音组合串进撤销栈（选词慢 >800ms 时撤销恢复出拼音）、touchChapter 按字母数计今日字数（拼音字母 >> 汉字，今日目标虚增数倍）、自动保存把拼音落盘。
- 实现：app.js 撤销栈加 maxMergeDurationMs 5000；history-tools 新增 meta.breakAfter（本次照常合并/入栈、下一次 typing 另起一步），app 在回车分段（insertParagraph/insertLineBreak）与句末标点时传 breakAfter；editorComposing 标志 + oninput 守卫（e.isComposing 或标志，兼容 Safari 先 input 后 compositionend），组合中不 pushUndo/不 touchChapter；compositionend 走 syncEditorAfterComposition 同步一次（正文与章节一致则跳过，取消组合不冒充修改；Chrome 补发 input 同状态被撤销栈忽略、字数增量 0）；flushPendingSave 把 editorComposing 纳入落盘条件，长组合切后台/关页不丢。本地数据结构不变。
- 门禁：tests/writing-undo-ime.test.js 8 项先红 7 项后绿（合并上限纯函数本已支持、缺的是 app 接线）；mobile-stability flush 断言随新语义更新、sw 版本断言 v46→v47 三处；全量 1258/1258；jsdom 真实加载全部脚本走打开测试书→拼音组合 11 字母（不落盘、今日字数 0）→上屏「你好世界。」（落盘、今日字数 5 不是 11）→第二句→撤销只退第二句→重做→回车分段+新段→撤销只退新段→回书架，零页面错误（verify-undo-ime-jsdom.mjs）。真浏览器线上复测与真实输入法/手机未验证。
- 下一轮轮换「传」支柱。

## 2026-12-26 每小时轮次 · 创支柱：AI 生成错误人话化 + 超时 + 返回健壮性（sw v46，含 v44/v45 一并发布）
- 对齐：线上 sw v43，本地 v45（写/传两轮推送均被服务重启中断）；本轮创支柱做完合并为 v46 一并推。
- 审计：v43 错误人话化只覆盖「测试连接」；三条真实生成路径（runAi/runPlanAi/sendChatMessage）各自裸 fetch：原始英文报错直出且可能回显 Key、无超时永久卡「生成中」、Base URL 带完整 /chat/completions 时重复拼接 404、content 为数组 parts 时 .trim() 崩溃、思考型模型只回 reasoning_content 报「没有返回文本」、finish_reason=length 截断无提示半截当完整。
- 实现：ai-tools.js 新增纯函数 aiChatUrl/extractAiText/formatAiError/AI_REQUEST_TIMEOUT_MS(180s)，classifyAiError 补 AbortError→timeout、402→rate_limit；app.js 新增共享 fetchAiChatText/aiFailureText，三处改走共享层，截断 toast 明示，思考内容不冒充正文。本地数据结构不变，Key 仍只存浏览器本地。
- 门禁：tests/ai-generation.test.js 8 项先红后绿；jsdom 真实加载全部脚本走建种子书→打开→AI 助手生成四场景（401 人话+Key 打码/数组 content 拼接/截断警告/只有思考明示，端点不重复拼接、按钮恢复、零页面错误，verify-ai-generation-jsdom.mjs）；全量测试与推送结果见本轮汇报/hidden_files。真浏览器第一眼与真实免费 Key 调用仍未验证（无 Key）。
- 下一轮轮换「写」支柱。

## 2026-12-26 每小时轮次 · 传支柱：导出不静默丢分卷（sw v45，含 v44 一并发布）
- 上一轮写支柱 v44 本地验通但推送被服务重启中断、线上仍 v43；本轮传支柱做完后合并推送 v45，避免两次批准。
- 审计：带分卷 TXT/MD 已有专用按钮（volume-tools exportWithVolumes），平铺 TXT 是投稿需要的故意选项，不能合并掉；真实缺陷是点普通 TXT/MD 静默丢卷名无提示、两种导出同名互相覆盖、平铺 novelToText 遇畸形章节项崩溃/无标题章正文并入上一章/回收站靠调用方过滤。
- 实现：平铺导出有分卷时 toast 明示不带卷名并指路带分卷按钮，按钮 title 写清；exportWithVolumes 实际带非空卷时文件名加「-带分卷」后缀；novelToText 过滤回收站/畸形项、无标题补第X章，正常数据逐字不变。
- 门禁：tests/export-volumes.test.js 5 项先红（3 失败）后绿，volume-tools 文件名断言随新语义更新；全量 1242/1242。界面路径验证与推送结果见本轮汇报/hidden_files。
- 下一轮轮换「创」支柱。

## 2026-12-26 每小时轮次 · 写支柱：每章光标/滚动位置记忆（sw v44）
- 用户定方向「写传创做到极致」后第一轮，支柱轮换从「写」开始。审计写作路径：字数 WeakMap 缓存、自动保存防抖+切后台 flush、配额预警、撤销栈、自动快照均已齐；真实缺口是切章/切书/刷新后光标与滚动全丢、回章首——标杆写作软件（橙瓜/作家助手/Scrivener）均按章记忆位置。
- 实现：章节兼容字段 `cursorPos`/`scrollTop`；`history-tools.js` 新增纯函数 `normalizeEditorPosition`（无记录/畸形返回 null 保持章首旧行为、正文改短钳制文末、章首 0 是合法记录）；`app.js` 在 renderEditor 切章中央路径覆盖正文前捕获旧章、同步后恢复新章，touchChapter/选区变化/滚动/关页 flush 均捕获；位置变化不 bump updatedAt（不污染同步 newer-wins 与书架排序），纯位置落盘走切章/关页立即写 + 8 秒静默兜底，不在阅读滚动时频繁整包序列化；恢复不抢焦点（手机不弹键盘）；撤销栈种子光标与恢复位置一致；sanitizeNovels 规范化畸形位置字段。
- 门禁：新测试 `tests/writing-position.test.js` 8 项先在旧代码全红再实现转绿；全量测试见本轮汇报。真浏览器发布前验证受阻（浏览器拒绝 localhost、本机 Chromium 有策略锁、Playwright 下载失败），改 jsdom 真实加载全部脚本走建书→长文→光标停中间→切章→切回→模拟刷新→删测试书全路径（光标 2160 精确恢复、落盘字段正确、零页面错误；jsdom 无布局，滚动像素不可验），发布后用真浏览器在线上版复测滚动与第一眼。
- 下一轮轮换「传」支柱。

## 2026-12-20 三项升级（AI 免费预置 / WebDAV 协议实测 / 新手引导，sw v43）
- 三项升级（2026-12-20，离线缓存升至 v43）：① AI 免费接口开箱用——设置里预置智谱 GLM（GLM-4.7-Flash/GLM-4-Flash）、NVIDIA NIM、Google Gemini、Groq、OpenRouter 免费模型，选预置自动填 Base URL+模型名，附「去申请免费 Key」链接与免费额度说明（以官网为准），用户只粘贴自己的免费 Key（只存本地浏览器，代码/仓库无任何真实 Key）；新增「测试连接」最小请求验证，错误人话化区分 Key 无效/限流/模型地址不对/服务商故障/网络或 CORS；未配置时 AI 面板改为三步引导。② 云同步实测——本地真实 WebDAV 协议往返测试（PUT/GET/HEAD/PROPFIND/MKCOL+Basic Auth+CORS）：首次上传、异设备下载恢复、双端改同一章冲突（keep-both/newer-wins 不静默覆盖）、错密码 401 不覆盖远端、服务器不可达、损坏包拒绝、200 章约 100 万字超大书架字节级完整；审计修复敏感键变体（authToken/secretKey 等）与 URL 内嵌凭据进同步包、脏包 checksum 未重算、__proto__ id、无 id 作品重复合并、filename 路径逃逸等；同步中心补坚果云免费版填法与覆盖/冲突说明。真实第三方服务器（坚果云等）无账号未测。③ 新手引导——首次空书架显示三步卡片（建书→写章自动保存→AI/设定卡在哪），可跳过/Esc 关、看过不再弹、设置可重看；空书架补「AI 构思一本书」「导入已有小说」按钮。新增 ai-presets/webdav-protocol/onboarding/integration-v43 测试。

## 2026-12-11 23:21 HKT 启动
- 周限额已用 25%（2026-12-13 19:47 HKT 重置）。
- 托管版 artifact（xie-xiao-shuo-ruan-jian）已发起大批次升级 edit。
- GitHub 独立版第 1 批并行开发中：
  - 批次 1A：core.js 纯函数抽取、EPUB 导出、查找替换、写作冲刺计时器、文本分析、键盘快捷键、core 自动化测试。
  - 批次 1B（独立模块）：docx.js DOCX 导出/导入 + 测试，待整合。
- 推送状态：待本批完成测试后推送。

## 第 1 批完成（约 23:25 HKT，用量 27%）
- core.js 纯函数抽取、EPUB 导出、查找替换（本章/全书，替换前存快照）、冲刺计时器、文本分析、键盘快捷键。
- docx.js 独立模块完成（DOCX 导出/导入，含 deflate 解压）。
- 测试：core 14/14、docx 7/7、npm test 合计 21/21；EPUB 经 Python 独立校验；本地 HTTP 全部 200。
- 进行中：DOCX 整合进界面；text-tools 模块（平台文本清洗/敏感词机制/重复短语/可读性提示）；story-tools 模块（人物提及/关系图数据/时间线/伏笔候选/AI 检查提示词）。
- 推送状态：待 DOCX 整合与全量测试后一并推送第 1 批。
- 托管版第 1 批上线：EPUB 导出、全书查找替换（预览+替换前快照）、写作冲刺计时、伏笔设定卡、AI 查一致模式；审计通过，EPUB 经 Python 校验。已发起托管版第 2 批升级。
- DOCX 已整合进界面（导入/导出），全量测试 21/21 复核通过。
- text-tools 模块完成 28/28 测试；story-tools 模块完成 14/14 测试。
- 进行中：洞察页签整合（人物出场/关系图/时间线/伏笔/AI检查模式/清洗/敏感词/重复短语）；history-tools（撤销重做/自动快照策略）；planner-tools（streak/月历/完稿预测/备份提醒/冲刺统计）；托管版第 2 批。
- 托管版第 2 批上线：人物关系图、全书洞察、AI 全书一致性检查；审计与沙盒实测通过。已发起托管版第 3 批。
- 洞察页签整合完成（人物出场/关系图 SVG/时间线/伏笔候选/AI四种检查模式/清洗本章/敏感词/重复短语/可读性），四组测试 63/63，全量一度 129/129。
- planner-tools 24/24、history-tools 27/27、print-tools 15/15 独立模块完成。
- 进行中：history+planner+print 整合（撤销重做/自动快照/日历热力图/完稿预测/备份提醒/冲刺记录/打印PDF/分享卡/每日提醒）；import-tools 模块；托管版第 3 批。
- import-tools 模块完成 22/22（Markdown/HTML 导入解析、编码检测、合并策略），待整合。
- 托管版第 3 批上线：章节回收站、拆分/合并章节、全书架 JSON 备份恢复、12 周写作热力图；沙盒全流程实测通过。已发起托管版第 4 批。
- history+planner+print 整合完成：撤销/重做、自动快照、streak/日历热力图/完稿预测/阅读时长、备份提醒、冲刺记录、打印PDF、分享卡SVG、每日提醒；npm test 151/151。
- 进行中：import 整合+回收站/拆分合并/拖拽排序/灵感速记；outline-tools；ai-tools（提示词模板/token估算/对话裁剪/AI章节解析/文风指纹）；托管版第 4 批。
- 推送状态：待本轮整合完成、全量测试后统一推送（避免抓到半成品）。
- import 整合+回收站/拆分合并/拖拽排序/灵感速记完成，npm test 171/171。
- outline-tools 20/20、ai-tools 33/33 独立模块完成。
- 托管版第 4 批上线：故事时间线、本地校对、全书目标字数、导出 Word。已发起托管版第 5 批。
- 进行中：outline+ai-tools 整合（大纲覆盖/场景卡/提示词模板/解析为新章/文风指纹/token估算）；proofread-tools 本地校对模块。
- outline+ai-tools 整合完成，npm test 204/204 复核。
- proofread-tools 本地校对模块完成 35/35。
- 进行中：校对整合+新主题/无障碍/滑动切章；name-tools 本地起名器；publish-tools 平台发布格式；托管版第 5 批。
- 校对整合+三新主题/无障碍/边缘滑动切章完成，239/239。
- publish-tools 36/36、name-tools 22/22 独立模块完成。
- 托管版第 5 批上线：AI 章节计划、章节批量操作、发布体检、取名与灵感抽卡、文风体检。已发起托管版第 6 批。
- 进行中：name+publish 整合（本地起名/发布助手）；cover-tools 本地封面 SVG；reader-tools 阅读模式数据层。
- name+publish 整合完成，npm test 297/297。
- cover-tools 27/27、reader-tools 23/23 独立模块完成。
- 托管版第 6 批上线：章纲/章节摘要、AI 摘要与前情、版本对比、完本预测等。已发起托管版第 7 批。
- 进行中：cover+reader 整合（SVG封面/整书阅读/朗读/书签）；chat-tools AI对话数据层；world-tools 设定模板/力量体系/灵感抽卡。
- cover+reader 整合完成（SVG封面/整书阅读/朗读/书签）；chat-tools 16/16、world-tools 26/26 独立模块完成待整合。
- 检查点：npm test 389/389 全过，周限额 43%，准备推送 GitHub（远端 head 与同步记录一致，无分歧）。
- 推送尝试：GitHub 推送审批超时未批准，代码保留本地待推送（389 测试全过版本），不反复重试；下个检查点再尝试或等用户批准。
- chat+world 整合完成（AI对话页签/设定模板/人物完整度/力量体系/地理图/灵感抽卡/伏笔类型），npm test 447/447。
- diff-tools 41/41、goal-tools 17/17 独立模块完成。
- 托管版第 7 批上线：一键排版、大纲总览、30天写作节奏。已发起托管版第 8 批。
- 进行中：diff+goal 整合（版本对比/成就墙/周报/挑战计划）；format-tools 一键排版引擎；sync-tools 同步数据层。
- diff+goal 整合完成（版本对比/成就墙/周报/挑战），447/447。
- format-tools 39/39、sync-tools 26/26 独立模块完成。
- 托管版第 8-10 批上线：章节编号/出场人物/置顶/里程碑；截稿日/书架筛选排序/整书复制/待补清单；全书健康检查。托管版下一批进行中。
- 进行中：format+sync 整合（一键排版/同步中心/WebDAV）；health-tools；chapter-tools（编号/标记/复制/截稿）。
- format+sync 整合完成（一键排版/同步中心/WebDAV，apiKey 不出包），512/512。
- health-tools 20/20、chapter-tools 19/19 独立模块完成。
- 托管版第 9-11 批上线：编号/出场/置顶/里程碑；截稿/筛选排序/复制/待补；健康检查。下一批进行中。
- 进行中：health+chapter 整合（健康检查/自动编号/待补清单/书架筛选排序/复制整书/截稿日/出场人物/置顶）；batch-tools；data-tools。

## 2026-12-12 00:45 HKT 批次记录（用量 53%）
- 健康/章节整合完成：全书健康检查、章节自动编号、待补清单、书架状态筛选/排序、复制整书、截稿日、本章出场人物、设定卡置顶；sw v14；全量测试 593/593。
- batch-tools.js 模块完成（20 测试）：批量状态/回收站/恢复/导出/移动、连选、章纲摘要覆盖率、合并所选。
- 进行中：data-tools+batch-tools 整合（含章纲/摘要编辑与 AI 上下文）；schedule-tools 模块（存稿计划/发布 streak/补稿计划/对话收集/AI 钩子与去 AI 腔提示词）；托管版下一批。
- GitHub 推送仍待审批（上次审批超时，远端仍为初始提交），本批未重试。

## 2026-12-12 00:49 HKT 批次记录（用量 55%）
- 托管版第 12 批：修订待办清单、金句卡片、单文件 HTML 导出；托管测试 97/97。下一批已启动。
- 独立版 data/batch 整合完成：数据健康（完整性检查/一键修复/快照瘦身）、章节批量操作（多选/连选/状态/移动/导出/合并/回收站批量恢复）、章纲摘要编辑+覆盖率+AI 上下文；sw v15；全量测试 639/639。
- schedule-tools 模块完成（46 测试）：存稿计划、发布 streak、补稿计划、对话收集、钩子/去 AI 腔提示词。整合进行中。
- volume-tools 模块（分卷逻辑）进行中。
- GitHub 推送仍待审批，本批未重试。

## 2026-12-12 00:52 HKT 批次记录（用量 57%）
- 托管版第 13 批：用词检查（错别字词典/高频词组/口头禅密度/阅读时长）；托管测试 112/112。下一批已启动。
- 独立版 schedule 整合完成：连载计划（存稿/断更预警/14 天安排/发布记录 streak/补稿计划）、人物对话集、AI 章末钩子与去 AI 腔模式；sw v16；全量测试 663/663。
- volume-tools 模块完成（24 测试），整合进行中；worduse-tools 模块进行中。
- GitHub 推送仍待审批，本批未重试。

## 2026-12-12 00:56 HKT 批次记录
- 托管版第 14 批：DOCX 导入+编码识别、写作周报/月报、存稿计划 ICS 日历导出；托管测试 123/123。下一批已启动。
- 独立版分卷整合完成：目录按卷分组折叠、卷管理、单章/批量归卷、快速分卷、结构大纲、带卷导出、阅读卷分隔、复制整书卷引用修复；sw v17；全量测试 663/663。
- worduse-tools 模块进行中。
- GitHub 推送仍待审批，本批未重试。

## 2026-12-12 01:00 HKT 批次记录
- 独立版 report 整合完成：写作报表（近7/30天、柱状图、环比、复制报表）、本月小结、连载计划 ICS 日历导出；sw v18；全量测试 714/714。
- worduse-tools 模块完成（289 条错别字词典、65 口头禅、26 测试），整合启动。
- GitHub 推送仍待审批，本批未重试。

## 2026-12-12 01:04 HKT 批次记录
- 托管版第 15 批：分卷管理、叙事体检（视角漂移/场景切分/标题体检）；托管测试 142/142。下一批已启动。
- 独立版用词检查整合完成：289 条错别字扫描+一键修正（快照+确认）、高频词组、口头禅密度、阅读时长；sw v19；全量测试 749/749。
- todo-tools 模块完成（35 测试，含金句卡片 SVG），整合启动；narrative-tools 模块进行中。
- GitHub 推送仍待审批，本批未重试。

## 2026-12-12 01:08 HKT 批次记录
- 托管版第 16 批：正文批注、章节模板库、设定集 Markdown 导出；托管测试 153/153。下一批已启动。
- 独立版待办/金句整合完成：修订待办（优先级/关联章/标记导入/AI 上下文）、金句卡片 SVG/PNG 下载；sw v20；全量测试 778/778。
- narrative-tools 模块完成（29 测试），整合启动；plan-tools 模块进行中。
- GitHub 推送仍待审批，本批未重试。

## 2026-12-12 01:11 HKT 批次记录
- 独立版叙事体检整合完成：视角漂移/场景切分/标题体检；sw v21；全量测试 812/812。
- plan-tools 模块完成（34 测试），整合启动；annotation-tools 模块进行中。
- GitHub 推送仍待审批，本批未重试。

## 2026-12-12 01:14 HKT 批次记录
- 托管版第 17 批：本章提及词条速查、节奏曲线、错别字一键全书修复；托管测试 174/174。下一批已启动。
- 独立版 AI 章节计划整合完成：三步弹窗（设置/生成或粘贴/预览确认）、批量建章、并入大纲；sw v22；全量测试 837/837。
- annotation-tools 模块完成（25 测试），整合启动；rhythm-tools 模块进行中。
- GitHub 推送仍待审批，本批未重试。

## 2026-12-12 01:19 HKT 批次记录
- 托管版第 18 批：开头钩子、情绪曲线、章纲落实；托管测试 204/204。下一批已启动。
- 独立版批注/模板/设定集整合完成：正文批注、8 套章节模板、设定集 MD/TXT 导出；sw v23；全量测试 887/887。
- rhythm-tools（20 测试）、search-tools（30 测试）模块完成，整合启动。
- GitHub 推送仍待审批，本批未重试。

## 2026-12-12 01:24 HKT 批次记录
- 独立版节奏/搜索整合完成：节奏曲线、本章提及词条、全书搜索增强（多词/正则/设定卡/历史）、替换预览；sw v24；全量测试 920/920。
- storycheck-tools 模块完成（33 测试），整合启动。
- GitHub 推送仍待审批，本批未重试。

## 2026-12-12 01:26 HKT 批次记录
- 托管版第 19 批：出场矩阵、字数体检；托管测试 221/221。下一批已启动。
- 独立版 storycheck 整合完成：开头钩子、情绪曲线、章纲落实；sw v25；全量测试 920/920。
- GitHub 推送仍待审批，本批未重试。

## 2026-12-12 01:31 HKT 批次记录
- 独立版出场矩阵/字数体检整合完成；sw v26；全量测试 944/944。
- GitHub 推送仍待审批，本批未重试。

## 2026-12-12 01:34 HKT 审计记录
- 全仓审计通过：资源一致性、安全（无硬编码密钥、同步包排除 Key）、数据兼容、944/944 测试、43 资源 HTTP 200。
- 修复真 bug：sw.js 跨域 GET 被 cache-first 缓存导致 WebDAV 同步包下载旧包；改为只拦截同源 GET，CACHE v27。
- 剩余风险：app.js/sw.js 无自动化测试、core.js 无降级兜底、loadState 损坏静默重置、API Key 明文 localStorage（设计如此）、SW 需手动升版本。

## 2026-12-12 01:36 HKT 批次记录
- 可靠性修复完成：core.js 缺失降级横幅、loadState 损坏自动备份+导出、sw.js 自动化测试 10 条；sw v28；全量测试 954/954。
- GitHub 推送仍待审批，本批未重试。

## 2026-12-12 01:40 HKT 安全审计记录
- esc() 全量审计（128 处 innerHTML、1559 处 HTML 插值）：修复同步包/恢复数据 id 属性注入等注入点（23 处 id + 数值字段 + 封面色 CSS 注入），payload 冒烟修复前可复现、修复后全部转义；sw v29；全量测试 954/954。
- GitHub 推送仍待审批，本批未重试。

## 2026-12-12 01:43 HKT 批次记录
- EPUB/DOCX/HTML 打印导出补齐分卷标题（EPUB 卷标题页+nav 嵌套、DOCX Heading1 卷名、HTML 卷分隔）；sw v30；全量测试 964/964。
- GitHub 推送仍待审批，本批未重试。

## 2026-12-12 01:47 HKT 批次记录
- 托管版第 20 批：场景板、段落聚焦、打字机滚动、选中字数；托管测试 229/229。下一批已启动。
- 独立版导入分卷还原完成：DOCX Heading1 卷、TXT/MD/HTML 卷行切卷、往返一致；sw v31；全量测试 978/978。
- GitHub 推送仍待审批，本批未重试。

## 2026-12-12 01:53 HKT 批次记录
- 托管版第 21 批：句段体检、章节衔接；托管测试 246/246。下一批已启动。
- 独立版场景板整合完成：场景板、段落聚焦（镜像层）、打字机滚动、选中字数；sw v32；全量测试 1004/1004。
- GitHub 推送仍待审批，本批未重试。

## 2026-12-12 01:58 HKT 批次记录
- 托管版第 22 批：修订工作台、本章字数目标、阅读书签；托管测试 264/264。下一批已启动。
- 独立版句段/衔接整合完成：句段体检、章节衔接；sw v33；全量测试 1034/1034。
- GitHub 推送仍待审批，本批未重试。

## 2026-12-12 02:06 HKT 批次记录
- 托管版第 23 批：灵感速记收件箱、前情提要、地点势力、设定落地；托管测试 281/281。下一批已启动。
- 独立版工作台整合完成：修订工作台、本章字数目标、阅读书签；sw v34；全量测试 1056/1056。
- GitHub 推送仍待审批，本批未重试。

## 2026-12-12 02:13 HKT 批次记录
- 托管版第 24 批：章节看板、全书词云、选章导出；托管测试 303/303。下一批已启动。
- 独立版 glossary 整合完成：灵感收件箱、前情提要、地点势力、设定落地；同步包补 inbox；sw v35；全量测试 1078/1078。
- GitHub 推送仍待审批，本批未重试。

## 2026-12-12 02:16 HKT
- 托管版第 25 批完成：数值账本（自动抽取带单位数值、按人物归属、年龄/境界倒退标红、筛选搜索跳章导出）、场景调序（场景板上下移动整场、调序前存历史版本）。测试 318 全过。已启动托管版第 26 批。
- 独立版 board-tools 模块完成（章节看板/进度清单/词云/选章导出，26 测试全过），整合 UI 进行中。
- 推送状态：待审批（本地远超远端 88aa892）。
- 周限额用量：88%。

## 2026-12-12 02:19 HKT
- 独立版 board 整合完成：章节看板（两列/完成率/分卷进度/接下来先写/复制进度清单）、全书词云（设定词条突出、点词看分布跳章）、选章导出（预设/自定义区间/TXT·MD/带简介）。sw v36，npm test 1104 全过，DOM-stub 冒烟 18 项全过（含恶意标题/id 转义）。
- 下一批独立版：ledger-tools 模块（数值账本+场景调序，对齐托管版第 25 批）开发中；托管版第 26 批进行中。
- 推送状态：待审批。周限额用量：88%（02:16 查）。

## 2026-12-12 02:23 HKT
- 托管版第 26 批完成：EPUB 导入（目录结构化、跳过封面/目录页、单文件多章切分）、全书查找替换支持正则（$1 分组、试运行示例、错误提前报错）、AI 助手新增「投稿包装」「读者评论」模式。测试 332 全过。已启动托管版第 27 批。
- 独立版 ledger-tools 模块完成（数值账本 8 类抽取/人物归属/变化置顶/倒退标红、场景调序 moveScene，31 测试全过），整合 UI 进行中。
- 推送状态：待审批。周限额用量：89%。

## 2026-12-12 02:27 HKT
- 托管版第 27 批完成：写法一致（英文大小写/中阿数字/全角混用）、称谓体检（16 组称呼混用）、句式体检（段首分布/连接词/虚词密度）。测试 345 全过。已启动托管版第 28 批。
- 独立版 ledger 整合完成：数值账本 UI（变化置顶、可疑标红、类别筛选/搜索、复制账本、跳章选中原文）、场景调序（上移/下移、调序前快照带标注）。sw v37，npm test 1135 全过，冒烟 20 项全过。
- 独立版下一批：stylecheck-tools 模块（写法一致/称谓/句式，对齐托管版第 27 批）开发中。
- 推送状态：待审批。周限额用量：91%。

## 2026-12-12 02:34 HKT
- 托管版第 28 批完成：黄金三章体检、我的错别字词典（跨设备同步、一键修复）、稿费与完结测算。测试 357 全过。已启动托管版第 29 批。
- 独立版 stylecheck 整合完成：文风体检（写法一致/称谓体检/句式体检，一键全查、复制报告自动补跑）。sw v38，npm test 1159 全过，冒烟全过。
- 推送状态：待审批。周限额用量：94%（02:33 查）。

## 2026-12-12 02:40 HKT
- 托管版第 29 批完成：昼夜天气（时段倒退/天气突变）、台词声纹（人物声音指纹/太像与漂移）、伤病状态（死后出场/未愈打斗/昏迷说话）。测试 376 全过。已启动托管版第 30 批。
- 独立版 golden 整合完成：黄金三章体检、我的错别字词典（按书保存 typoDictionary、扫描、一键修复全书存快照）、稿费与完结测算（royaltyParams 按书保存）。sw v39，npm test 1175 全过，冒烟 46/46。
- 推送状态：待审批。周限额用量：95%（02:38 查）。

## 2026-12-12 03:25 HKT（收尾）
- 托管版第 30 批完成：道具追踪、承诺约定、悬念清单。测试 391 全过。
- 托管版第 31 批完成：境界战力、爽点密度、时光账本。测试 406 全过。
- 独立版最终状态：sw v39，npm test 1175/1175 全过（协调者复跑确认），102 个文件共 3.4MB，推送清单已生成 ~/workspace/novel-writer-paths.bin。
- 推送状态：仍待推送。收尾时尝试核对远端 head，GitHub 连接器调用多次导致 exec 会话中断，未能完成核对与推送；远端最后确认 head 为 88aa892（今晚早些时候核对，无分歧）。本地代码完整保留，待用户批准推送后即可一次性推上，Pages 随之更新。
- 周限额用量：97%，按约定停止开发并汇报。

## 2026-12-19 深度测试与修复
- npm test 全量：修复前 1175/1175，修复后 1180/1180（新增 tests/app-smoke.test.js 5 项）。
- 本地 HTTP：index.html 引用的 49 个资源 + sw.js/manifest 共 51 个全部 200；sw ASSETS 51 项与磁盘一致（仅 sw.js 本身不在缓存清单，属正常）。
- DOM stub 核心路径 22/22：空书架启动、建示例、写章自动保存、刷新恢复、加章、XSS 转义、TXT/MD/EPUB/DOCX 导出（EPUB/DOCX 经 Python zipfile+XML 解析校验、DOCX 往返还原）、导入切章、坏文件、搜索、损坏恢复、50 万字统计、特殊书名、删最后一章/最后一本书。
- 发现并修复：① 畸形 novels 条目启动白屏（sanitizeNovels）；② 配额溢出 saveState 抛错无感知（捕获+横幅+状态栏明示）；③ JSON 导入坏条目中途抛错只导入一半（过滤）；④ 导出文件名非法字符清洗。离线缓存升至 v40。
- 静态审计：全部 JS node --check 通过；密钥模式扫描无命中；app.js 引用的 425 个 #id 在 index.html/动态模板中全部存在；CSS 大括号配平、移动端媒体查询齐全。
- 未做：真实浏览器截图/点击（本机无浏览器二进制），待主 agent 用浏览器或托管版 inspect 补第一眼截图。
- 推送状态：未推送，推送清单已备 ~/workspace/novel-writer-paths.bin，待主 agent 审批推送。

## 2026-12-19 线上实测 P0 修复
- 真实浏览器走用户路径发现阻断级 P0：`styles.css` 的 `.modal-backdrop`/`.editor-view` 等 `display` 规则顶掉浏览器默认 `[hidden]` 隐藏，打开首页弹关不掉的空对话框、书架与写作台叠放、删书后旧写作台仍可见。
- 修复：样式表靠前加全局 `[hidden]{display:none!important}`；审计全部靠 `hidden` 切换的元素（弹窗/写作台/书架/备份横幅/空书架/批量条/徽标/镜像/起名选项/阅读层/导入菜单/文件输入/toast）均被覆盖，`el.hidden=false` 显示路径不受影响。
- 同批轻微问题：① 输入保存时轻量同步左侧栏（当前章标题/字数/状态、作品总字数、所在卷字数、今日目标），不重建目录不打断输入；② 右侧标签栏改换行，7 页签全部可达；③ 设定卡「＋新建」`nowrap` 不竖排、筛选下拉可收缩；④ 设定卡增删改后刷新「本章提及」区。
- 新增 `tests/ui-regressions.test.js` 8 项（全局 hidden 规则位置与审计、标签栏换行、新建按钮 nowrap、侧栏同步真实执行、提及区刷新、sw 版本）；`npm test` 全量 1188/1188 通过。离线缓存升至 v41。
- 推送状态：未推送，推送清单已重新生成 ~/workspace/novel-writer-paths.bin，待主 agent 审批推送。

## 2026-12-19 手机端体验与稳定性打磨（用户选定方向，不堆新功能）
- 审计 360–430px：输入框小字号（iOS 聚焦缩放）、触摸目标偏小（图标钮 36px/小按钮约 30px/链接钮约 24px）、顶栏按钮挤压、抽屉/弹窗无安全区与 dvh、表格可能撑宽页面，逐项在 styles.css 末尾移动端块修复。
- PWA：manifest 只有 SVG 图标补 PNG 192/512/maskable + apple-touch-icon；SW 新版横幅提示刷新（先落盘）、回前台查更新。
- 稳定性：切后台/关页 flush 防抖保存；配额 300 万/400 万字符分档预警；章字数 WeakMap 缓存（50 万字基准：200 次按键全书重算 299ms→8ms）；统计页输入防抖渲染。
- 新增 tests/mobile-stability.test.js 8 项，npm test 全量 1196/1196 通过，离线缓存升至 v42。未推送，等主 agent 审批；真实手机触摸/PWA 安装/iOS 缩放本机无法验证，待真机或浏览器移动端复测。

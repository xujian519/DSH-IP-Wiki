# 已知缺口与已验收批次

> 这是本项目的诚实台账。**没有做到的事**、**做到但必须知道边界的事**、以及**还没定的事**都在这里写清楚，别当成已完成。
>
> 台账的规矩：缺口补上了就把它改成事实（带证据），不是删掉；每条缺口要么带复现命令，要么带指向证据的链接。

## 开放的缺口

### 真机浏览器验证覆盖的是已记录链路，其余交互仍靠 jsdom

浏览器验证不再是从未做过：v1 面板、标签中心、撤销合并、提案差异/修改/确认、迁入复核、旧卡片面板初始渲染与 DSH 面板席位已通过 `ego-browser` 走真实 HTTP 路由与临时库验证，清单与范围记录在 [README](../README.md)、[HANDOFF](../HANDOFF.md) 与对应决策记录里；2026-12-22 审阅加固后也复验了提案陈旧提示/元信息差异、错误重试清零、搜索候选分层、刷新保留最近打开时间、迁入复核错误分区、模式切换保留状态与 390×844 无横向溢出（见[审阅加固修复](notes/implemented/2026-12-22-review-hardening.md)）；材料收件箱随后在真实 Chromium 验收首页入口、表单校验、网页原文快照/重复粘贴/Markdown 文件导入、开始整理、刷新保持与 390×844 无横向溢出，并再次验收收件箱记录移除的二次确认、取消保留、确认后列表与通知、刷新保持，以及磁盘只删运行态记录而 Raw 原文保留，以及多选两条的「开始整理所选（2）」与刷新保持，并验收按需语义近似重复提示的候选展示、跳转后清空、API 阈值/来源 ID、390×844 无横向溢出与未配置 `embedding` 时的不可用提示（见[材料收件箱入口](notes/implemented/2026-12-22-wiki-inbox-material-entry.md)）；收件箱讨论会话随后在真实 Chromium（临时 harness：Host 使用 stub `sessionController`，Client 走真实入口与 stub `uiWorkspace`）验收材料A「开始整理」创建 `sess-1`、发送含标题/来源 ID/原文路径与摘录的 `queue` 提示、调用 `openSession('sess-1')` 并标为「整理中」，`/?noWorkspace=1` 时材料B通知附会话 ID `（sess-2）`，多选材料C/D 逐份创建 `sess-3`/`sess-4` 并只打开 `sess-4`，缺少 `sessionController` 时显示不可用错误且阶段保持「待整理」，390×844 下 `docScroll=390`、收件箱无横向溢出（见[收件箱材料接入真实 DSH 讨论会话](notes/implemented/2026-12-22-wiki-inbox-dsh-discussion.md)）；客户端模块表漂移修复后在隔离 `DSH_HOME` 的临时 profile 用 `ego-browser` 重新加载页面，侧边栏「IP 知识库」面板正常打开且无同步错误（见[客户端产物只引用 shell 模块表](notes/implemented/2026-12-23-client-shell-module-table.md)）。仍没有入库、可一键复跑的浏览器验收脚本，其余面板交互由 jsdom 覆盖；**旧面板视觉与安全一轮（2026-09-29）的亮暗对比度、40 字版心、30px 行高仍未单独真机截图核对**（[决策记录](notes/implemented/2026-09-29-panel-visual-and-safety-pass.md)）。

### dispose 断言只做过一条

`ctx.effect` 的写法有规定（[architecture.md](architecture.md) 第 7 条），但"卸载后注册真的移除了"长期没有测试证明。**2026-10-02 补了第一条**：启动预热那条 effect 的清理函数被断言过——`tests/search.spec.ts` 让第一批嵌入悬在半空、调用清理函数、再放行，断言第二批从没被请求过。

其余三条 effect（路由、工具、指引段）仍然只断言"注册了什么、清理函数被调用过"，没有断言"卸载后真的不再生效"（`tests/host-entry.spec.ts` 的 stub 把 `disposed` 记成 `route` / `tool:<name>` / `guidance`，那是 stub 自己写的标记，不是被测对象的行为）。

### CI 曾经一次都没跑过（已修）

2026-10-02 起有了本地钩子（`lefthook.yml`：pre-commit 暂存文件 lint + 空白、pre-push typecheck）与 CI（`.github/workflows/check.yml`：一条 job 跑 `pnpm run check`），仓库也 `git init` 了（[决策记录](notes/implemented/2026-10-02-local-hooks-and-ci.md)）。同日接上远端，**workflow 第一次执行就通过**：`check` 在 ubuntu-latest 上 success（运行 `37028718041`，30 秒，`pnpm install --frozen-lockfile` 与 `pnpm run check` 逐步全绿）。`tests/gates/package-runtime.spec.ts` 在 `pnpm run check` 里在临时副本中执行真实构建、打包、解包并加载 Host，因此 `client-shape` 构建门禁已被 CI 覆盖；仍然缺平台矩阵（只有 ubuntu + node 22）。

### 语义级曾经在真机上从未执行过（已修）

**2026-10-02 已修**，留在台账里是因为它记着一个值得记住的形态：一条从没在真机上生效过的能力。

起因：真库 1,155 张卡片一次整批提交本机端点，`HTTP 200`、1,155 条向量全部返回，耗时 **107.5 秒**，而部署配置 `embedding.timeoutMs` 是 **20000**；而 `embedCorpus` 一次提交全部、`AbortSignal.timeout` 罩整批、向量只在整批成功后才写内存——于是缓存**暖不起来**，每次检索都先等满 20 秒超时再退回关键词。验收口 `p1-eval` 早就绕开了它（`timeoutMs: 240_000`），所以评测量的是管线、部署跑的是关键词。

修法与三次真库实测（冷 **498.51 s** → 热 **79.72 s** / **80.22 s**，缓存 1,155 条 / 6.4 MB，20 题在部署的 20 秒下全部走 `rerank`）见[向量缓存落库外与启动预热](notes/implemented/2026-10-02-vector-cache-outside-library.md)。仍然没做的是：面板不轮询预热进度，预热与检索并发时不互斥。

### 文档门禁没有字数预算

两道文档门禁只管链接与笔记格式，没有 harness 那样的字数上限（`verify-doc-budgets`）。文档变长目前只靠 review 管。

### 指向仓外的「设计文档 §N」引用无法核对

[README](../README.md) 与两条决策记录里引用了「设计文档 §23–§24」「方案 §4」这类**仓库里不存在**的文件与段落号，门禁看不见（它不是 Markdown 链接），只能靠人核对——这是"别在正文里写会漂移的引用"的反例。有证据价值的结论那几条记录里已经有，引用留着是为了回溯当时的讨论。

### 面板删除没有服务端二次校验

`/card/delete` 的服务端不认"确认"标记：重放同一个请求就会再删一次。面板侧只有"误点保护"（danger 变体 + 二次确认行），拦不住脚本或重放。放弃"确认令牌"的理由记在[删除审计线](notes/implemented/2026-09-29-delete-audit-line.md)。

## 事故

### 删除在真库上意外演练过一次

2026-09-29，`/card/delete` 的破坏性负控制**把控制脚本跑在了真实库根上**，删掉了 `cards/rule/wiki-救济-原理-永久禁令救济-拆分-01-1.-基本规则-f8671f2e.md`，并按设计剥掉了 `29526e84` 那张卡上指向它的一条反链。两处都从 `.dsh-ip-wiki/archive/` 里的确认草稿按字节写回，索引重建后 1,137 张、`duplicate-title` 回到 8 条。当时 `log.md` 里没有删除行（**已修**：删除现在写一行审计），定位只能靠对比 `index/` 的历史备份。自此"破坏性验证只对副本或临时目录跑"成为常驻军规（[testing.md](testing.md#破坏性验证的规矩)），删除的正式验收仍只走临时库 + 真 socket（`tests/delete.spec.ts` / `tests/routes.spec.ts` / `tests/host-entry.spec.ts`）。

## 已验收批次

事实，不是缺口；列在这里是为了让"哪些面已经过关、过的什么关"有唯一的落点。

### P1–P4

- **检索**：三级管线 + 逐级降级 + 面板检索框。真库 139 张实测命中@1 = 17/20、命中@3 = 19/20，全部由精排级排序（20 题里有 4 题的金标卡已被合并取代，金标改以合并卡为正解，同轮沿用旧金标为 14/20、16/20）。
- **素材 → 卡片闭环**：草稿 + 差异预览 + 确认 + 回滚 + 来源分级 + 审计，三份真实素材实测通过。
- **质量门禁**：确定性规则分三档 + `failOn` 结论 + 面板报告 + 真库实测 0 critical / 0 warning / 61 suggestion + 三条注入失败用例。
- **确认入库**：`ip_wiki_confirm` 把已入库的 `status: draft` 卡提交为「状态确认」草稿（`kind: 'status'`，确认时按磁盘现算只翻 `status` 一行），面板「全部确认 / 回滚整批」逐份调用既有写路由；真库副本实测把 117 张在用卡放回 `status: draft` 后提交 → 确认 → 回滚，**树哈希逐字节复原**，门禁 finding 计数不受影响。
- **合并落库**：合并草稿（`supersedes`）确认后写合并卡并把被弃用的卡标成 `status: deprecated` + `superseded_by`（正文只改 `status` 一行、加 `superseded_by` 一行，可逐字节回滚）。真库落库结果：9 组 22 张逐字同题 → 139 张卡、117 在用 / 22 已废弃，重复标题 finding 22 → 0、断链仍为 0、索引 139/139 无漂移；9 份整批回滚树哈希复原（[记录](notes/implemented/2026-09-29-merge-supersede-rollback.md)）。被弃用的卡不再计入重复/孤立规则，也不再抢答——检索把它们排在**所有在用卡之后**（[记录](notes/implemented/2026-09-29-deprecated-cards-rank-last.md)）。
- **索引重建闭环**：`rebuildIndex` 只覆盖它拥有的字段（迁移写的其它键原样保留）+ 写卡片后自动重建 + 面板「重建索引」按钮 + `POST /index/rebuild`；`confirmDraft` 把旧索引字节并入草稿备份、`revertDraft` 放回旧字节，所以 confirm→revert 逐字节复原。
- **面板视觉与安全一轮**：中性面改从墨水派生、色相只留给状态、正文 40 字版心、标题分三档、树行定高 30px、补 `:focus-visible` 与链接规则、按钮按读/写/销毁分四档、「全部确认（N）」先展开确认行再开写并报「正在落库 N/总数」、错误横幅接线「重试」。五条负控制真变红，其中状态色那条**第一版是假门禁**（按行首锚定的正则量不出原始缺陷），重写后才有牙（[记录](notes/implemented/2026-09-29-panel-visual-and-safety-pass.md)）。

验收命令与仍然红着的声明线见 [development.md](development.md#验收评测) 与 [README](../README.md#检索)。

### Wiki 批次导入

`scripts/import-wiki.ts` 把 vault 的 998 页导入真库（139 → **1,137 张**，已确认 117 / 未确认 998 / 已废弃 22），索引无漂移、导入卡 3,499 条 `related_concepts` **0 断链**、门禁 findings 61 → 422（`duplicate-title` 8 = 4 组源内同题、`low-confidence` 248 待人工看、`orphan-card` 84、`unclassified` 82）。判定口径见[决策记录](notes/implemented/2026-09-29-wiki-import-mapping.md)，库侧报告 `reports/wiki-import.md` / `reports/wiki-import-dry-run.md`。

> **库在这之后又长过**：2026-10-02 门禁实测是 **1,155 张**（已确认 133 / 未确认 959 / 已废弃 63）。多出来的 41 张已废弃正是"近重复去重"那 20 组 41 张冗余卡——它们**已经落库了**（不再是待确认草稿）；另有 18 张新卡与 16 张新确认的卡，来源在本插件的记录之外。下面这段"导入后"的实测数字仍按下表记的 1,137 张来读。

导入后同一套 20 题的检索实测是**命中@1 = 13/20、命中@3 = 16/20**（声明线 14/18 仍红着）。两轮已修：①候选池把两阶段分数混在一起截断，导致向量级排第 5/6 的金标卡进不了精排，现每阶段保底席位（[记录](notes/implemented/2026-09-29-recall-pool-stage-share.md)）；②池子 20 → 40 席、保底席位随之从 10 提到 20——有一题的金标在关键词级第 20、向量级第 19，20 席刚好挡在池外，40 席进池后精排把它排到第 2（[记录](notes/implemented/2026-09-29-pool-size-and-near-duplicates.md)）。**上一轮那句「剩余差距是精排更偏爱同族卡」已被实测否掉**：源页≤1 / 主题≤2 / 主题≤3 三种限席与排名融合都做了端到端对照，指标一个不差或更差；剩下 4 题是精排给同主题材料打了更高的分，而唯一能让指标过线的「整理层整层优先」（17/20、18/20）会降低部分题目的答案质量、且在金标全取自整理层的验收上是自我印证，**未采纳**。

### 近重复去重

判重不再只看标题。库侧 `tools/near_duplicates.py` 给每一对卡算三个信号（嵌入余弦 / 正文 5-gram 精确 J / **覆盖率**），合并判据是**覆盖率 ≥ 0.90 且 J ≥ 0.30**；已合并的 9 组是它的正控制（9/9 召回）。真库 1,137 张量出 **20 组 41 张**冗余卡（覆盖率 0.90–1.00；9 组"主内容 + 它的拆分片段"、8 组 vault 两棵树各存一份同文、3 组同目录同文两页），其中 1 组在已确认卡之间。`scripts/merge-duplicates.ts --groups <文件.json>` 用同一套组装/备份/回滚写了 20 份合并草稿（[记录](notes/implemented/2026-09-29-near-duplicate-coverage-criterion.md)）。

同轮量出的两件事：①门禁 `duplicate-title` 剩下的 4 组**都不是重复**（组内 J < 0.15、覆盖率 < 0.5，`权利要求解释` 那两张是 531 字与 19,309 字的两份不同文档），正确处置是**改标题**；②复核早前 9 组合并，22 张被吸收卡里 **13 张**在合并卡中的覆盖率只有 0.41–0.80——原文仍在库内（`deprecated`），但"只留一张"并未真正成立，作为证据记录，不回滚（用户已确认过）。

## 未决事项

- **v1 Wiki 已接 Host HTTP、只读视图、首页与阅读偏好、材料收件箱、标签中心、面板阅读/提案审核、智能体工具、旧工作台与当前卡片库只读迁移清单与迁入复核；未建可重建 SQLite/向量索引**：Host 已能保存待确认提案（`.dsh-ip-wiki/proposals/`）、验证并提交知识页/来源摘要/标签目录批次、保存不可变版本和恢复中断，并通过受守卫的 `/wiki/*` 路由暴露快照、提案列表/详情、创建、确认和拒绝（[批次提交记录](notes/implemented/2026-12-22-wiki-batch-commit.md)、[待确认提案记录](notes/implemented/2026-12-22-wiki-proposal-inbox.md)、[标签目录批次记录](notes/implemented/2026-12-22-wiki-tag-catalog-batch.md)、[Wiki HTTP 路由](notes/implemented/2026-12-22-wiki-http-routes.md)）。[`wiki-read.ts`](../src/host/wiki-read.ts) 已从磁盘派生标签计数、标签中心使用/合并建议/已合并历史、范围列表（多标签默认取交集）、全文检索与双向关系，并通过受守卫的 `/wiki/tag-center`、`/wiki/tags`、`/wiki/pages`、`/wiki/search`、`/wiki/document` 只读路由提供给 Client；Client 在 [`shared/parse.ts`](../src/shared/parse.ts) 逐字段解析 v1 快照、标签中心、提案与阅读视图响应（[阅读视图与 Client 解析](notes/implemented/2026-12-22-wiki-read-views.md)、[只读阅读路由](notes/implemented/2026-12-22-wiki-read-routes.md)、[标签中心](notes/implemented/2026-12-22-wiki-tag-center.md)）。[`WikiPanel.tsx`](../src/client/WikiPanel.tsx) 已在面板中接入 v1 标签导航、标签中心（合并建议、未预选保留名称的比较页、生成待确认合并提案、活动标签改名/别名编辑、固定/取消固定与已固定分组、已合并历史撤销合并）、迁入复核（分组筛选、条目详情、卡片状态芯片与元数据、来源文件核对状态/大小/SHA-256/文本预览、已导入归档流计数与时间、归档流分页浏览与原始 JSON 查看、四种去向、仍在待确认的合并提案入口与撤销决定）、分层列表、搜索与候选、文档正文/双向关系以及提案接受/拒绝/整批确认拒绝，通过顶部模式按钮与旧卡片库切换（[v1 面板阅读器与提案确认](notes/implemented/2026-12-22-wiki-panel.md)）；旧卡片库仍为初始视图。[`wiki-tools.ts`](../src/host/wiki-tools.ts) 已注册 `ip_wiki_v1_search` / `ip_wiki_v1_read` / `ip_wiki_v1_propose` / `ip_wiki_v1_review` 四个智能体工具，[`createWikiProposalFromDraft()`](../src/host/wiki-store.ts)、[`createTagMergeProposal()`](../src/host/wiki-store.ts)、[`createTagUpdateProposal()`](../src/host/wiki-store.ts) 与 [`createTagUnmergeProposal()`](../src/host/wiki-store.ts) 从精简草稿/标签对/标签更新/已提交合并批次派生 ID、Schema 快照与前后文件哈希，标签更新经 POST `/wiki/tag/update`、撤销合并提案经受守卫 POST `/wiki/tag/unmerge` 生成（[v1 智能体工具](notes/implemented/2026-12-22-wiki-agent-tools.md)、[标签撤销合并](notes/implemented/2026-12-22-wiki-tag-unmerge.md)、[标签改名/别名编辑](notes/implemented/2026-12-22-wiki-tag-update.md)）。面板已支持提案正文差异预览、`modified` 正文修改（保留 frontmatter 原字节）与标签目录 YAML 修改（[v1 面板提案正文差异与 modified 修改](notes/implemented/2026-12-22-wiki-panel-proposal-edit.md)）。活动标签改名/别名编辑已落地（[标签改名/别名编辑](notes/implemented/2026-12-22-wiki-tag-update.md)），固定标签偏好随后由浏览器本地 `localStorage` 提供（固定/取消固定与置顶分组，不写 `tags.yaml`，只在当前 origin 有效，见[标签固定偏好](notes/implemented/2026-12-22-wiki-tag-pinned-preference.md)）；v1 面板默认打开首页，提供「我的标签」「继续阅读」「最近主题」与仅在有提案时显示的「待确认批次」，最近打开、筛选范围与阅读滚动位置保存在浏览器 `dsh-ip-wiki.recent-docs.v1` 并在继续阅读/重新打开时恢复（见[首页与最近阅读偏好](notes/implemented/2026-12-22-wiki-home-recent-reading.md)）；撤销合并只处理标准合并批次里的 `tag_change` 文档，合并后被改动、当前文件缺失或前版版本不可用的页面只报告并跳过，需要后续人工调整；合并建议只按名称包含与别名交叉匹配，不接语义模型；未建可重建 SQLite/向量索引；标签中心、撤销合并、提案流程与迁入复核（含决定撤销、待确认合并提案撤销并拒绝、收件箱拒绝后撤销重选 `r2` 提案、独立页与已确认合并锁定提示、卡片库状态芯片与元数据、真实旧库来源文件的二进制/目录/缺失/可读取/截断预览核对、真实双库归档流计数展示、真实双库归档流分页浏览与原始 JSON 查看及 390×844 无横向溢出）已在独立 harness 用 `ego-browser` 走真实 HTTP 路由与临时库做真浏览器验证；DSH 面板席位也已用隔离 `DSH_HOME` 的临时 web profile、临时库与官方 `dsh 0.2.3-alpha.3` + `ego-browser` 验收旧卡片面板初始渲染、切换 v1、标签中心合并→确认→撤销合并→确认、活动标签改名/别名编辑（含重名报错、确认前后 shell 核对与 390×844 移动布局）与固定/取消固定（刷新后偏好保留、全固定分组与 390×844 无横向溢出）完整链路，以及首页（固定标签、待确认批次、继续阅读、最近主题）、真实滚轮阅读位置保存与刷新后恢复和 390×844 首页无横向溢出，其余面板交互仍由 jsdom 与独立 harness 覆盖。提交 `available` 页面和读取快照时都会核对 Raw 资产字节数/SHA-256、引文在抽取文本中逐字出现、page/section/paragraph/字符范围 locator，以及 `web_anchor`（按来源清单 `files[]` 中 `text/html`/`application/xhtml+xml` 保存快照的元素 `id`/`name` 文本，见[网页锚点核对](notes/implemented/2026-12-22-wiki-web-anchor-html-snapshot.md)）；读取时源文件缺失、篡改或引文/锚点位置不符只在返回值中把状态派生为 `needs_review`，不改写磁盘正文；HTML 扫描不推断 HTML5 可选结束标签，带锚点的纯文本抽取约定尚未提供。模型路由与检索/工具结果按保密等级过滤已明确暂缓。同一库由多个 Host 进程同时写尚未串行化，见[批次提交记录](notes/implemented/2026-12-22-wiki-batch-commit.md)。旧工作台只读迁移清单与归档导出已落地（[legacy-migration.ts](../src/host/legacy-migration.ts)、[legacy-migration.ts](../scripts/legacy-migration.ts)、[决策记录](notes/implemented/2026-12-22-legacy-workbench-migration-inventory.md)）：两份活动 SQLite 库以只读模式扫描，按正文精确哈希归并待复核条目并保留全部原始记录、旧标签、文件链接状态与召回统计，草稿/召回日志/任务记忆单独导出为 JSONL，写出 `inventory.json`、`manifest.json` 与带哈希文件清单；扫描不写目标库、不生成提案。迁入复核与四种去向已落地（[wiki-migration.ts](../src/host/wiki-migration.ts)、[决策记录](notes/implemented/2026-12-22-legacy-migration-review.md)）：`--library` 可把清单导入 `.dsh-ip-wiki/migration/inventory.json`，面板「迁入复核」按旧标签/来源库分组并提供条目详情与四种去向，独立页写不可变 `Raw/sources/src_mig…/` 后经批次提交可用知识页，合并写同一 Raw 来源并只生成待确认提案（会提升目标页保密等级），历史与暂缓只写 `decisions.json`；历史决定与未确认合并决定可经 POST `/wiki/migration/reopen` 撤销回待复核（待确认合并提案同时拒绝，再次合并使用 `r2` 等新提案 ID，见[撤销迁入决定](notes/implemented/2026-12-22-legacy-migration-reopen.md)），独立页与已确认合并仍不可撤销；当前 IP 卡片库只读迁入清单与复核元数据已落地（`--card-library`，三张真实卡片经独立 harness 验证列表状态芯片、旧标签分组筛选、详情卡片路径/类型/状态/领域/概念/置信质量/旧关系与 390×844 无横向溢出，见[当前卡片库只读迁入清单](notes/implemented/2026-12-22-card-library-migration-inventory.md)），卡片库本身未修改且切换前继续只读；完整卡片元数据保留在迁移清单与归档输出，不写入页面 Schema；旧 `file_link` 已在扫描期做有界只读核对（绝对路径/本地 `file://`、1 MiB 上限、2,000 字符预览、SHA-256、缺失/不可读/非普通文件/超限/二进制/无效路径状态，见[旧 file_link 来源文件的有界只读核对](notes/implemented/2026-12-22-file-link-content-check.md)），核对结果是扫描时快照、需重新扫描并导入无决定清单才能刷新；草稿/召回日志/任务记忆归档流已通过 `--library` 导入目标库隐藏目录 `.dsh-ip-wiki/migration/archive/`（与 `--out` 同名 JSONL 逐字节一致，带 `manifest.json` 哈希清单，`readLegacyMigrationReview()` 返回批次匹配时的可选 `archive` 摘要并在面板显示计数；见[归档流导入目标库](notes/implemented/2026-12-22-archive-stream-import.md)），归档流分页浏览与按库内文件再导出也已落地（GET `/wiki/migration/archive` 核对清单文件项、字节数、精确字节 SHA-256、行数与逐行来源库字段后分页返回归一字段与精确 `raw`；`exportLegacyMigrationArchive()` / CLI `--export-archive` 不打开源数据库、逐字节导出库内三份 JSONL 与 `manifest.json`，2026-12-22 真实双库只读验收导出文件哈希与 `--out/archive`、目标库隐藏目录全部一致，两份源 `.db` 哈希未变，见[归档流分页浏览与按库内文件再导出](notes/implemented/2026-12-22-archive-stream-browse-export.md)），模型辅助建议与按需重读来源文件仍未实现；SQLite WAL 只读连接会触碰 `-shm` 共享内存索引文件（`.db`/`-wal` 字节不变，`-shm` 的字节与时间戳都可能变化）；只读连接设置 `PRAGMA busy_timeout = 5000`，旧工作台正在写入时仍可能超时失败，错误信息会提示先关闭旧工作台或复制数据库。2026-12-22 审阅加固修复见[审阅加固修复](notes/implemented/2026-12-22-review-hardening.md)：提案写入口先恢复未完成提交、字段规范化比较、Raw 核对单次读取缓存、来源清单不可读与 `scope.uncertainty`/`effective_to` 读取时派生 `needs_review`、提案元信息差异与陈旧提示、搜索默认/候选上限、迁入清单整份摘要与归档严格校验/修复、`file_link` 有界 `open`/`fstat` 读取、Schema 的 `schema_snapshot` 哈希/草稿证据/路径约束与文档路径门禁；按需重读来源文件核对与模型辅助迁移建议仍未实现。材料收件箱入口已落地（[wiki-inbox.ts](../src/host/wiki-inbox.ts)、[wiki-inbox-discussion.ts](../src/host/wiki-inbox-discussion.ts)、[wiki-inbox-neighbors.ts](../src/host/wiki-inbox-neighbors.ts)、七条 `/wiki/inbox*` 路由、面板「收件箱」与首页「整理一份材料」）：按正文精确哈希写不可变 `Raw/sources/src_inb…/`、重复导入只追加来源记录、支持粘贴原文/文本或 Markdown 文件/网页原文快照与 http(s) 链接、2 MiB 材料上限、`received`/`discussing` 阶段、收件箱记录移除（只删运行态记录，Raw 来源保留）、「开始整理」与多选逐份开始整理（POST `/wiki/inbox/discuss` 在知识库根目录创建真实 DSH 会话、发送带摘录与边界的开场提示后再标为 `discussing`，面板经 `uiWorkspace.openSession()` 切到会话；会话 ID 不落盘、重复点击会新建会话）与详情页按需语义近似重复提示（GET `/wiki/inbox/neighbors`，复用本地 `embedding` 配置，余弦 ≥ 0.90 取前 5 条，缺 key/未配置/端点失败返回不可用原因，向量只在 Host 进程内存缓存、重启后重算，见[材料收件箱入口](notes/implemented/2026-12-22-wiki-inbox-material-entry.md)与[收件箱材料接入真实 DSH 讨论会话](notes/implemented/2026-12-22-wiki-inbox-dsh-discussion.md)）；尚未实现网页自动抓取与 HTML/PDF/Word 解析、设计基线中的专用左右分栏材料工作区（左侧原文、右侧讨论/确认切换）与会话重命名。

- **对照 llm_wiki 那一轮已收口**：取了四件事（向量缓存、两条门禁规则、双链的两种 Obsidian 写法、预热与进度上报），否掉一件（图扩展召回）。见[总纲](notes/implemented/2026-10-02-knowledge-side-optimization-from-llm-wiki.md)与它链出去的四条记录。
- **精排侧怎么改没有定论**：图扩展被实测否决之后，"金标 100% 在 40 席池内、瓶颈是精排把它排低了"成了唯一明确的结论，而修它的办法（换精排模型 / 调排序 / 给同主题族降权）一条都没试过（[否决记录](notes/rejected/2026-10-02-graph-expansion-retrieval.md)）。
- **门禁 findings 不可消解**：`wanted-card` 的目标建了卡就会离开报告、`island-domain` 补了跨域互链也会离开，但没有"这条我看过了、别再报"的机制。面板会话内的「已阅」只淡化并收起当前报告里的一组，不改报告，面板重挂即丢（[待确认草稿与门禁分组方案 B1](notes/implemented/2026-11-02-lint-draft-queue-scheme-b1.md)）。
- **门禁方案 B2（树行 / 卡头逐卡徽标）未做**：方案 B1 只改待确认草稿行，以及阅读器里按 path 分组。逐卡徽标仍会和生命周期状态挤在同一行，本轮不做。
- **向量缓存多个库共用一份**：键含卡片的库内相对路径与内容哈希，不会串味，但两个库交替使用会让缓存来回重写（未处理）。
- **面板不轮询 `/search-status`**：所以「预热 N/M」是打开面板那一刻的快照，靠「刷新」更新；预热与检索并发时也不互斥。
- **998 张导入卡是否标为已确认**：`ip_wiki_confirm` 排队 + 面板一次点击即可，等人决定。（2026-10-02 实测库内 133 已确认 / 959 未确认。）
- **4 组同题不同文的 `duplicate-title` 改标题**：未做，待决。
- **"同题不同文"的已确认卡是否要把两段答案并成一段**：需要写文字，机械合并做不到，待决。
- **检索声明线**：命中@3 尚差 2 题（16/20 对声明线 18/20），是否接受现状由人决定。
- **仓库里的真实卡片身份信息待脱敏**：真实卡片**文件**从未入库（历史 117 个路径里没有 `cards/`、`raw/`、`snapshots/`），入库的是卡片的身份信息与一套真实业务问题。
  - 范围：`tests/p1-cases.ts`（20 条真实业务问题 + 每题答案卡的真名与短 ID）、`tests/p2-eval.spec.ts`（3 张真卡的目标路径与标题，外加带人名的素材路径与一条 `client-material` 素材）、本篇「事故」一节与[删除审计线](notes/implemented/2026-09-29-delete-audit-line.md)（带哈希的真卡文件名）、[导入映射](notes/implemented/2026-09-29-wiki-import-mapping.md)、[两条门禁规则](notes/implemented/2026-10-02-two-lint-rules.md)、[双链的两种 Obsidian 写法](notes/implemented/2026-10-02-obsidian-wikilink-forms.md)、[检索分级与降级](notes/implemented/2026-09-29-retrieval-stages-and-degradation.md)里的真库规模与业务域。
  - 枚举（三条都在 2026-10-02 实测过；`git grep` 是 POSIX ERE，别用 `\S`/`\s`）：`git grep -nE 'cards/[a-z]+/[^ ]+-[0-9a-f]{8}\.md|/Users/[a-z]+/' -- .`（真卡文件名与本机绝对路径，20 行）、`git grep -nE '^[[:space:]]*(target|title|sourceRef):' -- tests/`（评测里写死的真卡标题、目标路径与来源）、`git grep -nE 'wanted: \[' -- tests/p1-cases.ts`（每题的问题与答案卡 ID，20 行）。**故意不在这里转录具体标题与 ID**——转录会让这条台账自己也需要脱敏。
  - 处置：标题 / 短 ID / 问题集换成脱敏合成值，与 README 等 9 处本机绝对路径同一批做。远端已于 2026-10-02 转 private 作临时屏障，时机定在插件成熟后统一进行。

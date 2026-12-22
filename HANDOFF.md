# IP-wiki 开发现场交接

更新时间：2026-12-23。工作目录：`<仓库根>`。

这份文件只帮助接手的开发者恢复现场；产品事实、架构约束和未办事项仍以仓库中的正式文档为准。继续开发前先读 [AGENTS.md](AGENTS.md)、[架构约束](docs/architecture.md) 和[测试证据规范](docs/testing.md)。

## 当前目标

把现有卡片式 IP-wiki 重建为个人本机使用的可信知识库：`Raw → Wiki → Schema`，智能体提出，人确认，Markdown 是唯一真源。第一期不做案件管理，不设计团队权限。

产品基线在 [IP 知识库重设计](docs/design/2026-12-22-ip-knowledge-redesign.md)，页面与字段在 [数据模型](docs/design/2026-12-22-ip-knowledge-data-model.md)，整体系统决定仍记在[拟议决策记录](docs/notes/proposed/2026-12-22-ip-knowledge-system.md)。六套静态原型在 `docs/design/mockups/`。

旧专利工作台仍是历史数据来源，路径为 `<旧工作台库根>`。当前卡片库 `<卡片库根>` 保持只读过渡；这轮没有修改任何真实知识库或数据库。

## 本轮完成到哪里

当前已经把数据契约推进到可运行的 Host 文件服务（含待确认提案层、v1 HTTP 路由、只读阅读视图、只读阅读路由、Client 字段解析、v1 面板首页与阅读器/提案差异/修改、材料收件箱入口（粘贴原文/文本或 Markdown 文件/网页原文快照导入不可变 Raw、内容哈希去重、阶段标记、多选逐份整理、收件箱记录移除与按需语义近似重复提示，以及「开始整理」接入真实 DSH 讨论会话）、标签中心（含固定偏好）、撤销合并与标签改名/别名编辑、四个 v1 智能体工具、网页 HTML 快照 `web_anchor` 核对、旧工作台只读迁移清单与归档导出、旧工作台迁入复核与四种去向落盘、迁入决定撤销与合并提案被拒绝后的重选、当前 IP 卡片库只读迁入清单与复核元数据、旧 `file_link` 来源文件的有界只读核对与预览、旧工作台归档流导入目标库隐藏目录与复核计数、归档流分页浏览与按库内文件再导出，以及 Client 单文件构建只引用 shell 模块表）。

1. 五类持久记录的 JSON Schema 在 [ip-wiki-records.v1.schema.json](schemas/ip-wiki-records.v1.schema.json)，覆盖 `sourceManifest`、`sourceSummary`、`knowledgePage`、`tagCatalog` 和 `changeBatch`。
2. [data-model.ts](src/host/data-model.ts) 的 `validateModelSnapshot()` 检查跨记录事实，包括来源、证据、标签、关系、替代状态、保密等级和重复 ID。
3. [record-runtime.ts](src/host/record-runtime.ts) 在运行时读取发布包中的同一份 Schema，用 Ajv 和 `yaml` 校验单条记录，并提供 `fileSha256()`、`currentSchemaSnapshot()` 与 Markdown frontmatter 解析。
4. [wiki-store.ts](src/host/wiki-store.ts) 的 `commitWikiBatch()` 已能接收一份已确认批次和完整 Markdown 正文，完成单记录校验、after-snapshot 跨文件校验、暂存、版本保存、正文替换、批次记录与中断恢复；[traceability.ts](src/host/traceability.ts) 负责核对 Raw 资产、引文和 locator，`web_anchor` 由 [html-anchor.ts](src/host/html-anchor.ts) 从保存的 HTML 快照提取锚点元素文本后核对。
5. [src/index.ts](src/index.ts) 已导出 `commitWikiBatch`、`createWikiProposal`、`readWikiProposal`、`listWikiProposals`、`confirmWikiProposal`、`rejectWikiProposal`、`readWikiSnapshot`、`recoverPendingBatchCommits`、`revisionIdFor`、`currentSchemaSnapshot`、`readWikiLibrary`、`wikiTagSummaries`、`listWikiDocuments`、`searchWikiDocuments`、`wikiRelations`、`readWikiDocument`、错误类型和输入/返回类型。
6. `ajv`、`ajv-formats`、`yaml` 已从开发依赖改为 Host 运行时依赖，`schemas/` 已进入 `package.json.files`。Client 仍是单文件，不引用这三个库。
7. 待确认提案层只写 `.dsh-ip-wiki/proposals/<batch_id>/batch.json` 与 `documents/<target_id>.md`（标签目录为 `documents/tags.yaml`），创建时复用提交预检，确认时再调用 `commitWikiBatch()`，拒绝写成 `.dsh-ip-wiki/batches/<batch_id>.json` 的 `rejected` 记录；见[待确认提案与批次确认分流](docs/notes/implemented/2026-12-22-wiki-proposal-inbox.md)。
8. 标签目录通过同一 `changes[]` 写入：`action: tag_catalog_change`、`target_id: tags`，after-image 为完整 `tags.yaml` 内容；与页面 `tag_change` 在同一 after-snapshot 中原子提交，版本落在 `.dsh-ip-wiki/versions/tags/<revision_id>.yaml`；见[以确认批次原子写入标签目录](docs/notes/implemented/2026-12-22-wiki-tag-catalog-batch.md)。
9. [routes.ts](src/host/routes.ts) 与 [wire.ts](src/shared/wire.ts) 新增受守卫的 v1 HTTP 路由：GET `/wiki/snapshot`、`/wiki/proposals`、`/wiki/proposal?id=`；POST `/wiki/proposal`、`/wiki/proposal/confirm`、`/wiki/proposal/reject`；见[以受守卫的 /wiki/* HTTP 路由暴露 v1 快照与提案](docs/notes/implemented/2026-12-22-wiki-http-routes.md)。
10. [wiki-read.ts](src/host/wiki-read.ts) 从磁盘快照与正文派生只读视图：`readWikiLibrary()`（含正文与 `needs_review` 派生）、`wikiTagSummaries()`（活动标签按状态计数）、`listWikiDocuments()`（默认 `available` 知识页，多标签取交集）、`searchWikiDocuments()`（精确标题/别名优先，候选与非可用状态分开计数）、`wikiRelations()`（出边与反向入边）与 `readWikiDocument()`；[shared/parse.ts](src/shared/parse.ts) 逐字段解析 v1 快照、提案与阅读视图响应，[host-api.ts](src/client/host-api.ts) 新增 v1 读取方法；见[v1 阅读视图、范围过滤与 Client 字段解析](docs/notes/implemented/2026-12-22-wiki-read-views.md)。
11. [routes.ts](src/host/routes.ts) 与 [wire.ts](src/shared/wire.ts) 新增受守卫的只读阅读路由：GET `/wiki/tags`、`/wiki/pages`（`tags`/`statuses`/`kinds`，标签交集）、`/wiki/search`（`q`/`tags`/`statuses`/`kinds`/`limit`）、`/wiki/document?id=`（正文与双向关系，缺失 404）；查询参数非法返回 400，Client 增加 `fetchWikiTags()`、`fetchWikiPages()`、`fetchWikiSearch()`、`fetchWikiDocument()`；见[以受守卫的只读路由暴露 v1 阅读视图](docs/notes/implemented/2026-12-22-wiki-read-routes.md)。
12. [WikiPanel.tsx](src/client/WikiPanel.tsx) 在面板头部加入旧卡片库/知识库切换；v1 面板提供标签多选交集、按可用/待整理/待复核/来源摘要分层的有界列表、标签内搜索与全库扩大、候选单独展开、文档元信息/依据/双向关系与关系跳转，以及待确认提案的逐项接受/拒绝与整批确认/拒绝；[host-api.ts](src/client/host-api.ts) 增加 `confirmWikiProposal()` 与 `rejectWikiProposal()`；见[在面板里接入 v1 阅读器与提案确认](docs/notes/implemented/2026-12-22-wiki-panel.md)。
13. [wiki-tools.ts](src/host/wiki-tools.ts) 注册四个 v1 智能体工具：`ip_wiki_v1_search`（标签交集/状态/类型检索与候选分离）、`ip_wiki_v1_read`（稳定 ID 读正文、证据、双向关系，或列标签/页面）、`ip_wiki_v1_propose`（精简草稿生成待确认提案，不写 `Wiki/`）与 `ip_wiki_v1_review`（列表/差异查看/确认/拒绝）；[wiki-store.ts](src/host/wiki-store.ts) 新增 `createWikiProposalFromDraft()`，由服务端派生批次与变更 ID、`schema_snapshot`、`created_at`、默认 `kind: manual` / `risk: key` 以及文件精确字节的前后哈希；见[v1 智能体工具入口](docs/notes/implemented/2026-12-22-wiki-agent-tools.md)。
14. [WikiPanel.tsx](src/client/WikiPanel.tsx) 的提案阅读器增加正文差异预览与 `modified` 正文修改：打开提案时用既有 `fetchWikiDocument()` 读取非新建、非标签目标的当前正文，用共享 `diffLines()` 显示逐行差异（新建按空正文、标签目录显示完整 YAML、正文相同/当前不可用/提案缺正文各有提示）；「修改正文」编辑知识页/来源摘要的 Markdown body 并原样拼回 frontmatter 字节，标签目录编辑完整 YAML，「应用修改」记录 `modified` 覆盖、「还原提案」退回 `accepted`，确认时把覆盖作为既有 `confirmWikiProposal()` 的 `documents` 提交；未改 Host 路由/Client 契约；见[在 v1 面板里预览提案正文差异并支持 modified 修改](docs/notes/implemented/2026-12-22-wiki-panel-proposal-edit.md)。
15. 标签中心落地：[wiki-read.ts](src/host/wiki-read.ts) 新增 `wikiTagCenter()`，派生活动标签使用（状态计数、页面数、来源摘要数、最近使用、最多 3 个代表页面）、已合并标签及名称包含/别名交叉匹配的合并建议（附共同页面数）；[wiki-store.ts](src/host/wiki-store.ts) 新增 `createTagMergeProposal()`，把保留标签别名去重合并、被合并标签改为 `merged`、所有相关知识页/来源摘要改为 `tag_change`，整批为低风险待确认提案且确认前不改 `Wiki/`；新增受守卫路由 GET `/wiki/tag-center` 与 POST `/wiki/tag/merge`（`src/shared/wire.ts`、[routes.ts](src/host/routes.ts)、[index.ts](src/index.ts)），Client 增加 `parseWikiTagCenter()`、`fetchWikiTagCenter()`、`createWikiTagMerge()`；[WikiPanel.tsx](src/client/WikiPanel.tsx) 侧栏增加「标签中心」，总览列建议/活动标签/已合并历史，比较页展示页面数、来源摘要数、最近使用与代表页面且不预选保留名称，生成合并提案后自动打开待确认提案；见[在 v1 标签中心提供合并建议、比较页与待确认合并提案](docs/notes/implemented/2026-12-22-wiki-tag-center.md)。
16. 撤销合并落地：[wiki-store.ts](src/host/wiki-store.ts) 新增 `createTagUnmergeProposal()`，扫描 `.dsh-ip-wiki/batches/` 中已提交批次与 `.dsh-ip-wiki/versions/tags/` 和页面前版版本，定位最近一次把目标标签合并到当前保留标签的提交，生成 `kind: rollback` 的待确认提案：恢复被合并标签为活动状态（恢复合并前 `created_at`、保留当前名称与别名）、只移除合并给保留标签新增的别名、恢复合并后未改动页面的标签分布；合并后被改动、当前文件缺失或前版版本不可用的页面记入 `skipped` 并保守跳过；新增受守卫路由 POST `/wiki/tag/unmerge`（`src/shared/wire.ts`、[routes.ts](src/host/routes.ts)、[index.ts](src/index.ts)），Client 增加 `parseWikiTagUnmergeResult()`、`createWikiTagUnmerge()`；[WikiPanel.tsx](src/client/WikiPanel.tsx) 在已合并标签行增加「撤销合并」按钮，提示新提案与跳过冲突页面数量并自动打开待确认提案，[styles.ts](src/client/styles.ts) 让提示条芯片可换行；见[以已提交合并批次生成标签撤销合并待确认提案](docs/notes/implemented/2026-12-22-wiki-tag-unmerge.md)。
17. 标签改名与别名编辑落地：[wiki-store.ts](src/host/wiki-store.ts) 新增 `createTagUpdateProposal()`，只针对活动标签生成单条低风险 `tag_catalog_change` 的标签目录待确认提案：校验名称非空且不与其它活动标签规范化重名、别名非空/不与名称相同/不重复、名称与别名至少一项有变化，保留标签 ID 与 `created_at`，空别名省略字段，不改页面标签；新增受守卫路由 POST `/wiki/tag/update`（`src/shared/wire.ts`、[routes.ts](src/host/routes.ts)、[index.ts](src/index.ts)），Client 增加 `createWikiTagUpdate()`；[WikiPanel.tsx](src/client/WikiPanel.tsx) 在标签中心活动标签行显示别名与「编辑」入口，编辑页提供名称与每行一个别名的表单，成功后提示提案 ID 并自动打开待确认提案；见[以待确认提案编辑标签名称与别名](docs/notes/implemented/2026-12-22-wiki-tag-update.md)。
18. 标签中心固定偏好落地：[wiki-prefs.ts](src/client/wiki-prefs.ts) 提供浏览器本地固定标签存储（`dsh-ip-wiki.pinned-tags.v1`，畸形、禁用或写满存储安全回退）；[WikiPanel.tsx](src/client/WikiPanel.tsx) 在活动标签行提供「固定」/「已固定」切换（`aria-pressed`）并按固定状态分组（「已固定（N）」与「其他活动标签（M）」，没有固定标签时保留原平铺列表，缺失或已合并标签 ID 忽略）；[styles.ts](src/client/styles.ts) 补充已固定行标记、分组标题与窄屏换行；不写 `Wiki/tags.yaml`、不生成提案/批次/版本、不新增 Host 路由；见[以浏览器本地偏好固定标签并分组展示](docs/notes/implemented/2026-12-22-wiki-tag-pinned-preference.md)。
19. `web_anchor` 核对落地：[html-anchor.ts](src/host/html-anchor.ts) 的 `extractAnchoredTexts()` 从保存的 HTML 快照按元素 `id`/`name` 提取锚点文本（跳过注释、声明、处理指令、CDATA、`script`/`style`，支持自闭合与空元素、嵌套锚点、常见命名与数字实体，不推断 HTML5 可选结束标签）；[traceability.ts](src/host/traceability.ts) 在核对 `extracted_text` 及其它 locator 后，用来源清单 `files[]` 中 `text/html`、`application/xhtml+xml`（去媒体类型参数）资产核对 `web_anchor`，缺失锚点或快照报 `网页锚点未在 HTML 快照中找到：…`，引文不在锚点元素内报 `引文与网页锚点不一致`，失败按既有口径在读取时派生 `needs_review`、提交时报 `evidence-unverified`；不新增 Schema、依赖或路由；见[以保存的 HTML 快照核对 web_anchor 证据定位](docs/notes/implemented/2026-12-22-wiki-web-anchor-html-snapshot.md)。
20. 首页与阅读偏好落地：[wiki-prefs.ts](src/client/wiki-prefs.ts) 新增浏览器本地最近文档存储（`dsh-ip-wiki.recent-docs.v1`，最多 12 条，字段含 `id`、`title`、`summary`、`tags`、`opened_at`、`scroll_top`、`scope_tags`、`layer`，畸形条目丢弃/去重，存储缺失或抛错安全回退）与记录/滚动更新辅助；[WikiPanel.tsx](src/client/WikiPanel.tsx) 以 `selection === null` 作为默认首页并在侧栏增加「首页」入口，首页显示仅在存在提案时出现的「待确认批次」数量与「进入待确认」、最近文档「继续阅读」卡片（摘要、标签、继续上次位置）、固定活动标签「我的标签」与最多 5 条其余「最近主题」；打开文档记录标题/摘要/标签/打开时间/筛选范围/分层/滚动位置，滚动 200 ms 节流写入并在切换或卸载时刷写，打开新文档/首页/提案/标签中心先归零滚动、正文就绪后经 `setScrollTop()` 恢复非负偏移，继续阅读或点击最近主题恢复侧栏标签交集与列表分层；[styles.ts](src/client/styles.ts) 与 [locales.ts](src/client/locales.ts) 补充首页样式与中英文文案；不写 `Wiki/`、不新增 Host 路由、依赖或 Schema 变更；见[以浏览器本地偏好提供首页、最近打开与阅读位置](docs/notes/implemented/2026-12-22-wiki-home-recent-reading.md)。

21. 旧工作台只读迁移清单落地：[legacy-migration.ts](src/host/legacy-migration.ts) 以只读方式扫描调用方传入的 SQLite 数据库，按 `content_md` 精确 SHA-256 归并规范条目但保留每条原始记录（database/id/kind/title/content/tags/原始 tags_json/来源字段/时间/文件链接状态/召回使用统计），记录 `duplicate_content`、`same_title_different_content`、`missing_source_file`、`case_bound`、`superseded`、`time_bounded` 标记；畸形标签或召回 JSON 只写入告警不丢原始行；草稿、召回日志与任务记忆分别保留在 `archive` 流中，旧标签只做计数不改写；`writeLegacyMigrationArchive()` 写出 `inventory.json`、三份 JSONL 与带哈希的 `manifest.json`；[legacy-migration.ts](scripts/legacy-migration.ts) 提供显式 `--database name=path` 与 `--out` 的 CLI；不写目标库、不生成提案、不新增依赖/路由/Schema；见[旧工作台只读迁移清单与归档导出](docs/notes/implemented/2026-12-22-legacy-workbench-migration-inventory.md)。
22. 旧工作台迁入复核与四种去向落盘：[wiki-migration.ts](src/host/wiki-migration.ts) 新增清单导入（`.dsh-ip-wiki/migration/inventory.json`，确定性 `source_batch`、幂等、有决定时拒绝替换）、复核总览（待处理/已决定/暂缓计数、旧标签与来源库分组、条目摘要）、条目详情（全部原始记录与 `proposal_pending`）和决定存储（`.dsh-ip-wiki/migration/decisions.json`，`independent` / `merge` / `history` / `defer`，最终决定不可改选、`defer` 可重选）；独立页写不可变 `Raw/sources/src_mig…/`（`source_type: note`、`review_export`、`confidential`）后经 `commitWikiBatch()` 提交 `available` 知识页并保存 `migration.original_records`，合并写同一 Raw 来源并只生成 `kind: migration` 待确认提案（追加正文/证据、提升目标页保密等级，确认前不改 `Wiki/`），历史与暂缓只写决定记录；[legacy-migration.ts](scripts/legacy-migration.ts) 新增可选 `--library <库根>` 导入清单；新增受守卫路由 GET `/wiki/migration`、GET `/wiki/migration/entry?sha=…`、POST `/wiki/migration/decide`（[wire.ts](src/shared/wire.ts)、[routes.ts](src/host/routes.ts)、[index.ts](src/index.ts)），[parse.ts](src/shared/parse.ts) 与 [host-api.ts](src/client/host-api.ts) 增加解析与调用，[WikiPanel.tsx](src/client/WikiPanel.tsx) 侧栏增加「迁入复核」（分组下拉、筛选、详情、四去向、合并目标页与仍在待确认的提案入口）；见[旧工作台迁入复核与四种去向落盘](docs/notes/implemented/2026-12-22-legacy-migration-review.md)。
23. 迁入决定撤销与重选：`reopenLegacyMigrationEntry(root, { content_sha256, reopened_at? })` 撤销最终决定：`history` 只删除决定记录；`merge` 在提案仍待确认时先经 `rejectWikiProposal()` 写成 `rejected` 批次记录再删除决定，提案已被拒绝时直接删除，目标页已带 `ev_mig<hex>` 证据（提案已确认）时报错拒绝；`independent` 与 `defer`/未决定不可撤销。`readLegacyMigrationEntry()` 新增 `reopenable` 实时标记；`createMergeEntryProposal()` 遇已有正式批次记录的候选 ID 时依次使用 `bt_mig<hex>r2`、`bt_mig<hex>r3`…（变更 ID 同后缀）生成新提案，Raw 来源与证据 ID 保持不变（`source.yaml` 的 `captured_at`/`accessed_at` 取旧条目时间或清单导入时间回退，不随决定时间变化，重选复用同字节 Raw 文件）；新增受守卫路由 POST `/wiki/migration/reopen`（[wire.ts](src/shared/wire.ts)、[routes.ts](src/host/routes.ts)、[index.ts](src/index.ts)），[parse.ts](src/shared/parse.ts) 与 [host-api.ts](src/client/host-api.ts) 增加解析与 `reopenWikiMigration()`，[WikiPanel.tsx](src/client/WikiPanel.tsx) 已决定详情增加「撤销决定」与锁定提示；见[撤销迁入决定与合并提案被拒绝后的重选](docs/notes/implemented/2026-12-22-legacy-migration-reopen.md)。
24. 当前 IP 卡片库只读迁入清单：`scanLegacyMigration()` 新增可选 `cardLibraries: [{ name, root }]`（`databases` 改为可选，两者至少一个），递归只读扫描 `cards/**/*.md`，用现有 frontmatter 解析器保留正文（仅去掉分隔用的首个换行）与可选 `card` 元数据（原路径、类型、状态、领域、概念、辖区、置信度/质量、版本、生成方式、来源字段、`wiki_path`、`related_concepts`/`law_refs`/`wiki_links`、`from_id`、`superseded_by`、`needs_review`）；`tags` 由 `domain_l1`/`domain_l2`/`concept` 去重派生，`file_link` 来自 `source.path` 的存在状态，缺/未知类型保留为 `kind_code: unknown` 并写 `invalid-card` 告警，标题依次回退 frontmatter、一级标题、文件名；来源摘要新增可选 `kind: 'card_library'` 与 `card_status_counts`，条目排序优先包含已确认卡片的条目，同正文仍与旧工作台跨来源归并；[legacy-migration.ts](scripts/legacy-migration.ts) 新增 `--card-library <名称>=<卡片库根>`；`readLegacyMigrationReview()` 条目摘要新增 `card_statuses`，[parse.ts](src/shared/parse.ts) 新增 `parseLegacyCard()` 与 `invalid-card` 告警码，[WikiPanel.tsx](src/client/WikiPanel.tsx) 列表显示卡片状态芯片、详情显示卡片元数据并修复窄屏长路径换行；不新增路由、依赖或 Schema 变更；见[当前 IP 卡片库只读迁入清单与复核元数据](docs/notes/implemented/2026-12-22-card-library-migration-inventory.md)。
25. 旧 `file_link` 来源文件有界只读核对：[legacy-migration.ts](src/host/legacy-migration.ts) 的 `LegacyFileLink` 新增可选 `check`（`status` 取 `ok`/`missing`/`unreadable`/`not-file`/`too-large`/`binary`/`invalid-path`，含 `size_bytes`/`sha256`/`preview`/`truncated`），只接受绝对路径与主机为空或 `localhost` 的 `file://` URL，相对路径与畸形/远程 URL 记为 `invalid-path`；普通文件上限 1 MiB（`LEGACY_FILE_LINK_READ_LIMIT_BYTES`），超限只记大小；文本按精确字节记 `sha256:…` 并保留前 2,000 字符预览（`LEGACY_FILE_LINK_PREVIEW_CHARS`）与截断标记，含 NUL 或非法 UTF-8 记为 `binary`，目录记为 `not-file`，权限/读取失败记为 `unreadable`，`ENOENT`/`ENOTDIR` 记为 `missing`；存在状态与 `missing_source_file` 标记口径不变。`readLegacyMigrationReview()` 的 `file_links[]` 透传可选 `check`，旧清单无 `check` 仍可读；[parse.ts](src/shared/parse.ts) 解析 `check` 与状态枚举并逐段点名坏字段，[WikiPanel.tsx](src/client/WikiPanel.tsx) 详情显示文件核对行（状态、大小、SHA-256、截断提示）与来源文件预览，[locales.ts](src/client/locales.ts) 与 [styles.ts](src/client/styles.ts) 补中英文文案与窄屏换行；不新增路由、依赖、Schema 或 CLI 参数；见[旧 file_link 来源文件的有界只读核对](docs/notes/implemented/2026-12-22-file-link-content-check.md)。
26. 旧工作台归档流导入目标库：`importLegacyMigrationArchive(root, archive, { importedAt? })` 要求已导入清单，把草稿、召回日志、任务记忆三份 JSONL 写到 `.dsh-ip-wiki/migration/archive/` 并写 `manifest.json`（`schema_version: 1`、`source_batch`、`imported_at`、`counts`、`files` 路径/字节数/SHA-256），文件序列化与文件名复用 `LEGACY_ARCHIVE_STREAM_FILES` 与 `legacyArchiveJsonLines()`，与 CLI `--out` 同名文件逐字节一致；相同批次与文件重复导入幂等并保留首次 `imported_at`，内容不同且已有迁入决定时拒绝替换，无决定时允许替换；归档入参逐流校验数组与非空来源库。[legacy-migration.ts](scripts/legacy-migration.ts) 的 `--library` 同时导入清单与归档并输出 `library_archive_import`；`readLegacyMigrationReview()` 仅在归档 `source_batch` 与当前清单一致时返回可选 `archive` 摘要（`draft_count`/`recall_log_count`/`task_memory_count`/`imported_at`），[parse.ts](src/shared/parse.ts) 解析该摘要，[WikiPanel.tsx](src/client/WikiPanel.tsx) 在迁入复核顶部显示「已导入归档流：草稿 · 召回日志 · 任务记忆 · 导入时间」；不新增路由、依赖、Schema 或 Host 配置字段；见[旧工作台归档流导入目标库隐藏目录](docs/notes/implemented/2026-12-22-archive-stream-import.md)。
27. 归档流分页浏览与按库内文件再导出：[wiki-migration.ts](src/host/wiki-migration.ts) 新增 `readLegacyMigrationArchivePage(root, stream, { offset?, limit? })`（`drafts`/`recall_logs`/`task_memories`，默认 25 行、上限 100 行），按 `.dsh-ip-wiki/migration/archive/manifest.json` 核对文件存在、字节数、精确字节 SHA-256、行数与 `counts` 一致并逐行校验 JSON 对象与非空 `database`，把行归一为 `{ database, id, headline, meta, body, raw }`（`raw` 保留精确 JSONL 行）；未导入清单返回 `undefined`，归档缺失或批次与当前清单不一致报错。`exportLegacyMigrationArchive(root, outDir)` 经同一核对后把库内三份 JSONL 与 `manifest.json` 逐字节导出（不读源数据库）；[legacy-migration.ts](scripts/legacy-migration.ts) 新增互斥导出模式 `--library <root> --export-archive <dir>` 并输出 `library_archive_export`。新增受守卫 GET `/wiki/migration/archive`（`stream`、`offset`、`limit`；`stream` 必填，`offset` 缺省 0 且须非负整数，`limit` 复用正整数解析并上限 100；未导入清单 404、校验/核对失败 400），`wire.ts`/`parse.ts`/`host-api.ts` 增加路径、URL 构造器、`parseLegacyMigrationArchivePage()` 与 `fetchWikiMigrationArchive()`；[WikiPanel.tsx](src/client/WikiPanel.tsx) 在迁入复核归档摘要下提供三流切换、上一页/下一页、归一字段与「查看原始 JSON」，[locales.ts](src/client/locales.ts) 与 [styles.ts](src/client/styles.ts) 补中英文案和窄屏样式；不新增依赖、Schema、路由前缀、守卫头或 Host 配置字段；见[归档流分页浏览与按库内文件再导出](docs/notes/implemented/2026-12-22-archive-stream-browse-export.md)。
28. 全面审阅加固：修复客户端异步竞态与错误状态串用、刷新重写最近打开时间、提案确认用错批次；提案/标签写入口先恢复中断提交、字段规范化比较与 `migration` 字段保护、`parseJournal` 空 `commit`、多文档错误点名目标与确认后清理失败容错；读取时不可读来源清单与 `scope.uncertainty`/`effective_to` 派生 `needs_review`、Raw 核对单次读取缓存；迁移合并提案前后哈希取自同一份读取、`source_batch` 覆盖整份清单（不含生成时间）、迁入决定换时间戳重试恢复、归档清单严格校验与重复导入修复、`file_link` 有界 `open`/`fstat` 读取、卡片目录/文件错误点名、SQLite `busy_timeout` 与 CLI 输出目录/覆盖保护；Schema 的 `schema_snapshot` 哈希约束、草稿可空证据与路径约束；提案/确认 10 MiB 请求体与 413、归档分页上限 100、搜索默认 50 条与候选渲染上限；面板提案元信息差异与陈旧提示、文档 `sha256`、Markdown 链接协议白名单、可访问性与模式切换保留状态；门禁改为读取真实配置/执行真实 lint 脚本/临时副本构建，并补文档本机路径门禁与回归测试；见[提交 3db016b 全面审阅后的加固修复](docs/notes/implemented/2026-12-22-review-hardening.md)。
29. 材料收件箱入口落地：[wiki-inbox.ts](src/host/wiki-inbox.ts) 按正文精确 UTF-8 SHA-256 派生 `src_inb<24 hex>` / `as_inb<24 hex>`，写不可变 `Raw/sources/<source_id>/assets/original.txt|md`、`extracted/content.txt` 与 `source.yaml`（经 `validateRecord('sourceManifest', …)`），同正文重复导入先查确定性 `src_inb…` 再扫描 `Raw/sources/*/source.yaml` 首个资产哈希与字节数，复用已有 Raw 来源（含迁入/手工/无 `extracted_text` 来源）并只追加一条 `duplicate: true` 的收件箱运行态记录（`.dsh-ip-wiki/inbox/<inb_id>.json`，含 `source_id`、`stage: received|discussing`、`imported_at` 与当次 `origin`）；重复导入前校验并补齐缺失的资产与 `raw-text` 抽取文本、内容不一致则拒绝；导入与阶段更新经进程内互斥队列串行执行，原子写入使用随机后缀临时文件；阶段更新先校验来源清单再落盘；支持粘贴原文（`clip`，链接可选，Schema 的 `origin` 规则相应改为仅 `url` 必填链接）、文本/Markdown 文件（`file` + `supplied_name`，按后缀定媒体类型，拒绝路径分隔符与其他后缀）与网页原文快照 + http(s) 链接（`url`）；材料正文上限 2 MiB；新增受守卫路由 GET `/wiki/inbox`、GET `/wiki/inbox/item?id=`、POST `/wiki/inbox/material`（沿用 10 MiB 请求体上限）、POST `/wiki/inbox/stage` 与 POST `/wiki/inbox/remove`（`wire.ts`/[routes.ts](src/host/routes.ts)/[index.ts](src/index.ts)），Client 增加 `parseWikiInboxItem()`/`parseWikiInboxItems()`/`parseWikiInboxDetail()`/`parseWikiInboxRemoveResult()` 与 `fetchWikiInbox()`/`fetchWikiInboxItem()`/`addWikiInboxMaterial()`/`setWikiInboxStage()`/`removeWikiInboxItem()`；[WikiPanel.tsx](src/client/WikiPanel.tsx) 首页增加「整理一份材料 / 选择材料」入口、侧栏增加「收件箱」，表单支持标题/材料类型/保密等级/来源方式/链接/文件/原文，列表显示类型、保密、阶段、来源与重复芯片，详情显示来源 ID、时间、字节数、SHA-256 与原文并可「开始整理」标为 `discussing`、经二次确认「移除」运行态记录（只删 `.dsh-ip-wiki/inbox/` 记录，Raw 来源保留）；列表每行带复选框，仅 `received` 条目可选，勾选后出现「开始整理所选（N）」并按勾选顺序逐份开始整理（接入真实 DSH 讨论会话见第 30 条；失败即停止、刷新保留可重试选择）；语义近似重复提示随后落地：[wiki-inbox-neighbors.ts](src/host/wiki-inbox-neighbors.ts) 的 `createInboxNeighborService()` 复用同一份 `embedding` 配置与本地 key，把选中材料与可读 Raw 正文按每批 32 条、前 1,200 字符嵌入，按余弦 ≥ 0.90 返回最多 5 条候选（含 `source_id`、`title`、`score` 与收件箱记录 `inbox_item_ids`），向量只在当前 Host 进程内存按 `source_id|sha256` 缓存；未配置/缺 key/端点失败/畸形响应返回 `available: false` 与原因且不抛出；新增受守卫 GET `/wiki/inbox/neighbors?id=`，[parse.ts](src/shared/parse.ts) 增加 `parseWikiInboxNeighbors()`，[host-api.ts](src/client/host-api.ts) 增加 `fetchWikiInboxNeighbors()`，面板详情增加「检查近似重复」按钮、不可用/无候选/候选展示与「查看对应材料」跳转；失败在对应区域提示且列表可刷新；[locales.ts](src/client/locales.ts) 与 [styles.ts](src/client/styles.ts) 同步中英文案和窄屏样式；不自动抓取网页、不解析 PDF/Word，专用材料工作区尚未实现；见[材料收件箱入口与不可变 Raw 写入](docs/notes/implemented/2026-12-22-wiki-inbox-material-entry.md)。
30. 收件箱材料接入真实 DSH 讨论会话：[wiki-inbox-discussion.ts](src/host/wiki-inbox-discussion.ts) 的 `createInboxDiscussionService()` 在运行期可选解析 `ctx.get('sessionController')`，以知识库根目录为 cwd 用 `create({ cwd })` 新建 DSH 会话，再用 `prompt({ requestId, sessionId, mode: 'queue', content: [{ type: 'text', text }] })` 发送开场提示（`inboxDiscussionPrompt()` 含标题、来源 ID、收件箱条目 ID、`Raw/sources/<source_id>/extracted/content.txt` 相对路径与前 4,000 字符摘录，要求先讨论、未经确认不写 `Wiki/`/`Raw/`、同意后用 `ip_wiki_v1_propose` 生成待确认提案）；`sessionController` 缺失、创建或发送失败、无效会话 ID 或 `accepted !== true` 时抛 `WikiInboxError` 且阶段保持 `received`，提示被接受后才调用 `setWikiInboxStage()` 标为 `discussing` 并返回 `{ item, session_id }`；新增受守卫 POST `/wiki/inbox/discuss`（`wire.ts`、`routes.ts`、`index.ts`），[parse.ts](src/shared/parse.ts) 增加 `parseWikiInboxDiscussion()`，[host-api.ts](src/client/host-api.ts) 增加 `startWikiInboxDiscussion()`；[WikiPanel.tsx](src/client/WikiPanel.tsx) 详情「开始整理」与多选「开始整理所选」改走该路由，多选逐份建会话并只打开最后一份，[client/index.tsx](src/client/index.tsx) 点击时惰性取 `ctx.get('uiWorkspace')` 并调用 `openSession(sessionId)`，服务缺失时通知附会话 ID；不持久化条目与会话映射、不重命名会话、不建专用分栏工作区；见[收件箱材料接入真实 DSH 讨论会话](docs/notes/implemented/2026-12-22-wiki-inbox-dsh-discussion.md)。

31. 客户端模块表漂移修复：[tsdown.config.ts](tsdown.config.ts) 的 client 配置把 `yaml` 别名到其 browser 构建（原先 tsdown 对 CJS 产物强制按 Node 解析，产物含 `require("process")`/`require("buffer")`，导致 DSH 页面同步报 `client-modules: require("process") missed the module table`）；`clientBundleProblems()` 检查产物中所有裸 `require("…")`，只允许 `react` / `react/jsx-runtime` / `react-dom` / `react-dom/client` 走 shell 模块表，兄弟文件与其它裸 require 均在 `client-shape` 构建插件里失败；新增 [client-contract.spec.ts](tests/gates/client-contract.spec.ts) 负控制，[package-runtime.spec.ts](tests/gates/package-runtime.spec.ts) 真实构建后断言 `lib/client.js` 无越界 require；`lib/client.js` 现在只 `require("react")` 与 `require("react/jsx-runtime")`；隔离 `DSH_HOME` + 临时 profile 的真实 `dsh` 加载页面已确认无页面同步错误且「IP 知识库」面板正常渲染；不新增依赖、不改路由/守卫头/配置字段；见[客户端产物只引用 shell 模块表](docs/notes/implemented/2026-12-23-client-shell-module-table.md)。

相关决策已写入 [Wiki 批次提交记录](docs/notes/implemented/2026-12-22-wiki-batch-commit.md)、[待确认提案与批次确认分流](docs/notes/implemented/2026-12-22-wiki-proposal-inbox.md)、[以确认批次原子写入标签目录](docs/notes/implemented/2026-12-22-wiki-tag-catalog-batch.md)、[Wiki HTTP 路由](docs/notes/implemented/2026-12-22-wiki-http-routes.md)、[v1 阅读视图与 Client 字段解析](docs/notes/implemented/2026-12-22-wiki-read-views.md) 与 [只读阅读路由](docs/notes/implemented/2026-12-22-wiki-read-routes.md)，面板接线见 [在面板里接入 v1 阅读器与提案确认](docs/notes/implemented/2026-12-22-wiki-panel.md)，智能体工具见 [v1 智能体工具入口](docs/notes/implemented/2026-12-22-wiki-agent-tools.md)，面板提案差异/修改见 [在 v1 面板里预览提案正文差异并支持 modified 修改](docs/notes/implemented/2026-12-22-wiki-panel-proposal-edit.md)，标签中心见[在 v1 标签中心提供合并建议、比较页与待确认合并提案](docs/notes/implemented/2026-12-22-wiki-tag-center.md)，撤销合并见[以已提交合并批次生成标签撤销合并待确认提案](docs/notes/implemented/2026-12-22-wiki-tag-unmerge.md)，标签改名/别名编辑见[以待确认提案编辑标签名称与别名](docs/notes/implemented/2026-12-22-wiki-tag-update.md)，标签固定偏好见[以浏览器本地偏好固定标签并分组展示](docs/notes/implemented/2026-12-22-wiki-tag-pinned-preference.md)，`web_anchor` 核对见[以保存的 HTML 快照核对 web_anchor 证据定位](docs/notes/implemented/2026-12-22-wiki-web-anchor-html-snapshot.md)，首页与最近阅读偏好见[以浏览器本地偏好提供首页、最近打开与阅读位置](docs/notes/implemented/2026-12-22-wiki-home-recent-reading.md)，旧工作台只读迁移清单见[旧工作台只读迁移清单与归档导出](docs/notes/implemented/2026-12-22-legacy-workbench-migration-inventory.md)，迁入复核见[旧工作台迁入复核与四种去向落盘](docs/notes/implemented/2026-12-22-legacy-migration-review.md)，决定撤销与重选见[撤销迁入决定与合并提案被拒绝后的重选](docs/notes/implemented/2026-12-22-legacy-migration-reopen.md)，当前卡片库只读迁入清单见[当前 IP 卡片库只读迁入清单与复核元数据](docs/notes/implemented/2026-12-22-card-library-migration-inventory.md)，旧 `file_link` 来源文件核对见[旧 file_link 来源文件的有界只读核对](docs/notes/implemented/2026-12-22-file-link-content-check.md)，归档流导入目标库见[旧工作台归档流导入目标库隐藏目录](docs/notes/implemented/2026-12-22-archive-stream-import.md)，归档流分页浏览与按库内文件再导出见[归档流分页浏览与按库内文件再导出](docs/notes/implemented/2026-12-22-archive-stream-browse-export.md)，审阅加固见[提交 3db016b 全面审阅后的加固修复](docs/notes/implemented/2026-12-22-review-hardening.md)，材料收件箱见[材料收件箱入口与不可变 Raw 写入](docs/notes/implemented/2026-12-22-wiki-inbox-material-entry.md)，讨论会话见[收件箱材料接入真实 DSH 讨论会话](docs/notes/implemented/2026-12-22-wiki-inbox-dsh-discussion.md)，客户端模块表修复见[客户端产物只引用 shell 模块表](docs/notes/implemented/2026-12-23-client-shell-module-table.md)。

## 批次入口的契约

当前 API 是：

```ts
const result = await commitWikiBatch(root, {
  batch: changeBatchRecord,
  documents: [{ target_id: 'kp_… 或 ss_…', content: '完整 Markdown，含 frontmatter' }],
})
```

`batch` 必须通过 `changeBatch` Schema，且：

- `status` 必须是 `committed`，`confirmed_at` 必填；
- `schema_snapshot` 必须等于 `currentSchemaSnapshot()`，也就是当前 v1 Schema 文件的精确字节哈希；
- 每个 `key` 变化必须有单独的 `accepted` 或 `modified` 决定；没有决定的 `low` 变化按整批确认接受；`rejected` 变化不得提交；
- 服务端按前后记录差异重算风险等级：新建页面、状态、保密等级、范围、证据、非一般关联关系和正文变化必须标为 `key`，声明为 `low` 会在落盘前被拒绝；
- 服务端核对 `action` 与实际差异：`retitle` 只改标题、别名和时间，`tag_change` 只改标签和时间，`relation_change` 只改关系和时间，`archive` 必须把状态改为 `archived`，不符报 `action-mismatch`；
- 每个获准变化必须且只能对应一份完整 after Markdown，正文 ID 必须与 `target_id` 相同；
- `before_sha256`、`after_sha256`、`schema_snapshot` 和版本 ID 使用**文件精确 UTF-8 字节**的 SHA-256。证据引文仍使用 `quoteSha256()` 的规范化文本哈希，两条规则不可互换；
- 标签目录使用 `changes[]` 中 `action: tag_catalog_change`、`target_id: tags` 的变更项，`documents` 里提供完整 `tags.yaml` 正文（`target_id: tags`）。前后哈希是文件精确字节哈希；`tags.yaml` 不存在时允许 `before_sha256: null`。服务端保留已有标签 ID 和活动标签的 `created_at`，已合并标签的 `merged_into` 需先恢复为活动标签再重新合并；合并必须与相关页面的 `tag_change` 同批提交。标签目录版本保存在 `.dsh-ip-wiki/versions/tags/<revision_id>.yaml`。
- 当前提交 `kp_` 知识页、`ss_` 来源摘要和 `tags` 标签目录。Raw 清单只读。

## 待确认提案的契约

```ts
const created = await createWikiProposal(root, { batch, documents })
const pending = await listWikiProposals(root)
const one = await readWikiProposal(root, batchId)
const result = await confirmWikiProposal(root, batchId, {
  confirmed_at,
  decisions, // 关键变化逐项 accepted / modified / rejected
  documents, // 可选：替换某目标的 after 正文
})
const rejected = await rejectWikiProposal(root, batchId, { decisions })
```

- `batch` 必须是 `pending`、不能携带 `decisions`、`schema_snapshot` 必须等于 `currentSchemaSnapshot()`；创建时复用提交预检（`available` 追溯、动作语义、风险重算、跨文件校验），但不要求关键变化已有决定。
- 提案目录布局是 `.dsh-ip-wiki/proposals/<batch_id>/batch.json` 与 `documents/<target_id>.md`（标签目录为 `documents/tags.yaml`）；`batch.json` 最后原子写入，是完整提案标记。创建/读取/列表/拒绝都不写 `Wiki/`、`Raw/`、`batches/` 或 `versions/`。
- `confirmWikiProposal()` 重新走 `commitWikiBatch()` 全量校验，成功后删除待确认副本；失败时提案保持 pending。传入的改后正文字节若与提案不同，必须对应 `modified` 决定，服务端重算 `after_sha256`；被拒绝的变更不提供正文。
- `rejectWikiProposal()` 校验决定引用后把 `status: rejected` 的批次记录写进 `.dsh-ip-wiki/batches/<batch_id>.json`，再删除待确认副本；不生成版本。
- 读取和列表会忽略缺少 `batch.json` 的目录、非 `bt_` 目录，以及已经有正式批次标记的残留提案目录。跨 Host 进程并发写仍未支持。

## v1 HTTP 路由

在现有 `/dsh-ip-wiki` 前缀和 `x-dsh-ip-wiki` 请求头、`Sec-Fetch-Site` 守卫下提供：

| 方法 | 路径 | 请求 | 成功返回 |
| --- | --- | --- | --- |
| GET | `/dsh-ip-wiki/wiki/snapshot` | — | `ModelSnapshot`（经 `readWikiSnapshot()`） |
| GET | `/dsh-ip-wiki/wiki/proposals` | — | `{ proposals: WikiProposal[] }` |
| GET | `/dsh-ip-wiki/wiki/proposal?id=bt_…` | 查询参数 `id` | `WikiProposal`；不存在或非法 ID 返回 404 |
| POST | `/dsh-ip-wiki/wiki/proposal` | `{ batch, documents }` | `WikiProposal` |
| POST | `/dsh-ip-wiki/wiki/proposal/confirm` | `{ id, confirmed_at, decisions?, documents? }` | `BatchCommitResult` |
| POST | `/dsh-ip-wiki/wiki/proposal/reject` | `{ id, decisions? }` | `{ batch: ChangeBatchRecord }` |
| GET | `/dsh-ip-wiki/wiki/tag-center` | — | `WikiTagCenter`（活动标签使用、已合并历史、合并建议） |
| POST | `/dsh-ip-wiki/wiki/tag/merge` | `{ keep_tag_id, merge_tag_id }` | 待确认 `WikiProposal`（确认前不改 `Wiki/`） |
| POST | `/dsh-ip-wiki/wiki/tag/update` | `{ tag_id, label, aliases }` | 待确认 `WikiProposal`（只改标签目录，确认前不改 `Wiki/`） |
| POST | `/dsh-ip-wiki/wiki/tag/unmerge` | `{ merge_tag_id }` | `{ proposal: WikiProposal, skipped: WikiTagUnmergeSkip[] }`（确认前不改 `Wiki/`） |
| GET | `/dsh-ip-wiki/wiki/tags` | — | `{ tags: WikiTagSummary[] }` |
| GET | `/dsh-ip-wiki/wiki/pages` | `tags?`、`statuses?`、`kinds?` | `{ pages: WikiListRow[] }` |
| GET | `/dsh-ip-wiki/wiki/search` | `q`、`tags?`、`statuses?`、`kinds?`、`limit?` | `WikiSearchResult` |
| GET | `/dsh-ip-wiki/wiki/document?id=…` | `id` | `{ document: { record, body }, relations: WikiRelations }`；缺失或空 ID 返回 404 |
| GET | `/dsh-ip-wiki/wiki/migration` | — | `LegacyMigrationReview`；未导入清单返回 404 |
| GET | `/dsh-ip-wiki/wiki/migration/entry?sha=…` | 查询参数 `sha` | `LegacyMigrationEntryDetail`（含全部原始记录与 `proposal_pending`）；缺失返回 404 |
| GET | `/dsh-ip-wiki/wiki/migration/archive` | 查询参数 `stream`、`offset`、`limit` | `LegacyMigrationArchivePage`（`source_batch`、`stream`、`total`、`offset`、`limit`、`rows[]`，每行含 `database`/`id`/`headline`/`meta`/`body`/`raw`）；未导入清单返回 404，未知流/非法分页/归档缺失或与清单不一致返回 400 |
| POST | `/dsh-ip-wiki/wiki/migration/decide` | `{ content_sha256, destination, target_id?, decided_at? }` | `{ decision, proposal?, commit? }`；`merge` 需 `target_id`，决定校验失败返回 400 |
| POST | `/dsh-ip-wiki/wiki/migration/reopen` | `{ content_sha256, reopened_at? }` | `{ content_sha256, reopened_at, rejected_proposal }`；`independent`、已确认合并与无最终决定返回 400 |
| GET | `/dsh-ip-wiki/wiki/inbox` | — | `{ items: InboxItem[] }`（按导入时间倒序） |
| GET | `/dsh-ip-wiki/wiki/inbox/item?id=…` | `id` | `WikiInboxDetail`；缺失或空 ID 返回 404 |
| GET | `/dsh-ip-wiki/wiki/inbox/neighbors?id=…` | `id` | `WikiInboxNeighbors`（`available`、`reason`、`threshold`、`candidates[]`）；未配置 key/端点失败返回 `available: false` 与原因；条目缺失返回 404 |
| POST | `/dsh-ip-wiki/wiki/inbox/discuss` | `{ id }` | `{ item, session_id }`：在知识库根目录创建 DSH 会话并发送开场提示，再标为 `discussing`；缺少 `sessionController`/启动失败返回 400，条目缺失返回 404 |
| POST | `/dsh-ip-wiki/wiki/inbox/material` | 材料字段（`title`、`source_type`、`confidentiality`、`text`、`origin`、`captured_at?`） | `InboxItem`（沿用 10 MiB 请求体上限） |
| POST | `/dsh-ip-wiki/wiki/inbox/stage` | `{ id, stage }` | `InboxItem`（`received` / `discussing`） |
| POST | `/dsh-ip-wiki/wiki/inbox/remove` | `{ id }` | `{ id, source_id }`；缺失返回 404 |

错误统一 JSON：400 `{ error, issues? }`（`issues` 透传 `WikiStoreValidationError`），方法不符 405；列表参数逗号分隔、空段忽略，多个标签取交集，`statuses`/`kinds` 未知值或非法 `limit` 返回 400，`limit` 按 50 封顶；`src/shared/wire.ts` 导出路径、URL、查询参数名（`WIKI_QUERY`）和 URL 构造器。路由只做请求校验与转调，不新增前缀、守卫头或配置字段；归档页由面板 `fetchWikiMigrationArchive()` 读取，智能体工具不新增入口。

## 迁入复核契约

`importLegacyMigrationInventory(root, inventory, { importedAt? })` 把扫描清单写入 `.dsh-ip-wiki/migration/inventory.json`（`schema_version: 1`、确定性 `source_batch: mig_…`、`imported_at` 与原清单）；同一清单重复导入幂等，有决定时拒绝替换。`readLegacyMigrationReview(root)` 返回总览与旧标签/来源库分组（`pending` 含未决定与暂缓，`decided` 只计独立页/合并/历史），`readLegacyMigrationEntry(root, sha)` 返回原始记录详情、实时检查合并提案是否仍为 pending 的 `proposal_pending`，以及可撤销标记 `reopenable`（`history` 为真；`merge` 在提案待确认或目标页尚无迁移证据时为真）；条目摘要的 `card_statuses` 列出卡片库原始记录的状态，详情原始记录带可选 `card` 元数据。原始记录的 `file_link` 与条目摘要 `file_links[]` 可带可选 `check`（`status`、`size_bytes`、`sha256`、`preview`、`truncated`）：扫描期对绝对路径或本地 `file://` 文件做 1 MiB 上限的只读核对，文本保留前 2,000 字符预览与精确字节 SHA-256，缺失/不可读/非普通文件/超限/二进制/无效路径只记录状态；旧清单没有 `check` 时仍可读取与展示路径存在状态。`importLegacyMigrationArchive(root, archive, { importedAt? })` 把扫描归档流写到 `.dsh-ip-wiki/migration/archive/`（`drafts.jsonl`、`recall-logs.jsonl`、`task-memories.jsonl` 与 `manifest.json`，清单记录批次、计数及每个文件的字节数与 SHA-256），要求先导入清单；相同批次与文件重复导入幂等，已有决定时拒绝替换。`readLegacyMigrationReview()` 在归档批次与当前清单一致时附带 `archive` 摘要，面板显示已导入归档流计数与时间；清单换批次后旧归档保留但摘要隐藏，重新导入匹配归档后恢复。`readLegacyMigrationArchivePage(root, stream, { offset?, limit? })` 从库内归档文件按页读取并先核对清单文件项、字节数、精确字节 SHA-256、行数与清单计数、每行 JSON 对象与非空 `database`，再把行归一为 `{ database, id, headline, meta, body, raw }`（`raw` 为精确 JSONL 行）；默认 25 行、上限 100 行，未导入清单返回 `undefined`，归档缺失或批次与当前清单不一致报错。`exportLegacyMigrationArchive(root, outDir)` 经同一核对把 `drafts.jsonl`、`recall-logs.jsonl`、`task-memories.jsonl` 与 `manifest.json` 逐字节写到输出目录并返回摘要与文件清单；[legacy-migration.ts](scripts/legacy-migration.ts) 的 `--library <root> --export-archive <dir>` 只做导出，不打开源数据库。`decideLegacyMigrationEntry(root, { content_sha256, destination, target_id?, decided_at? })` 仅接受四种去向：`independent` 写不可变 `Raw/sources/src_mig…/`（`assets/original.md`、`extracted/content.txt`、`source.yaml`）并用 `commitWikiBatch()` 提交 `available` 知识页（`confidential`、空 `scope`、全文证据、`migration.original_records`）；`merge` 写同一 Raw 来源并生成 `kind: migration` 待确认提案（追加正文/证据、提升目标页为 `confidential`、追加迁移记录，确认前不改 `Wiki/`，目标须存在且非 `archived`/`superseded`）；`history` 与 `defer` 只写决定记录。最终决定不能直接改成另一去向，重复提交同一去向返回已有决定；`defer` 可重选。提交或提案失败时已写出的 Raw 来源留在库内供重试复用。`reopenLegacyMigrationEntry()` 可撤销 `history` 与 `merge`：撤销待确认合并提案时先拒绝提案再删除决定，合并已确认落盘则拒绝撤销；`independent` 不可撤销；重复撤销返回错误。撤销后可重选去向，再次合并时若基础提案 ID 已被正式批次占用，依次使用 `bt_mig<hex>r2`、`bt_mig<hex>r3`…（变更 ID 同后缀），Raw 来源与证据 ID 不变。

## 标签中心契约

`createTagMergeProposal(root, { keep_tag_id, merge_tag_id, created_at? })` 只接受两个不同且都是活动状态的标签：保留标签的 `aliases` 合并原有别名、被合并标签的 `label` 与其 `aliases`（去重并排除保留标签自身 `label`）；被合并标签改为 `status: merged`、`merged_into`、`merged_at`，不保留 `created_at`；所有带被合并标签的知识页/来源摘要统一改为保留标签并把 `updated_at` 设为 `created_at`，正文原样保留。批次固定包含 `action: tag_catalog_change`（`target_id: tags`）与每条文档一条 `action: tag_change`，全部 `low`、`kind: manual`，`confidentiality` 取受影响文档最高等级（无则 `public`），只写 `.dsh-ip-wiki/proposals/`。`wikiTagCenter(library)` 只按规范化名称包含（较短者长度 >1）或名称/别名交叉匹配、共享别名给建议，附带共同知识页数；不按共现单独建议。面板「比较并合并」不预选保留名称，生成提案后自动打开待确认提案，仍需人在提案收件箱确认才会落盘。

`createTagUpdateProposal(root, { tag_id, label, aliases, created_at? })` 只接受当前 `status: active` 的标签：名称与别名去首尾空白后校验非空、名称不与其它活动标签规范化重名、别名不与自身名称相同且不重复、名称与别名至少一项变化，否则报 `tag-update-invalid`；生成只含一条低风险 `tag_catalog_change`（`target_id: tags`）的 `manual`/`public` 待确认提案，保留标签 ID、`created_at` 与其他标签，空别名省略字段，不生成任何页面 `tag_change`。面板活动标签行显示别名和「编辑」，提交成功后提示提案 ID 并自动打开待确认提案。

固定标签是浏览器本地界面偏好，不写入 `Wiki/tags.yaml`：[`src/client/wiki-prefs.ts`](src/client/wiki-prefs.ts) 用 `dsh-ip-wiki.pinned-tags.v1` 保存去重后的标签 ID 数组，读取畸形或存储不可用时按空列表处理、写入失败保持当前会话的内存状态；`WikiPanel.tsx` 在每个活动标签行提供「固定」/「已固定」切换（`aria-pressed`），已固定标签按「已固定（N）」置顶分组，其余进入「其他活动标签（M）」，全部固定时省略其他分组，缺失或已合并标签 ID 只忽略不显示，不触发任何路由或落盘。

`createTagUnmergeProposal(root, { merge_tag_id, created_at? })` 针对当前 `status: merged` 的标签：从已提交批次与不可变标签目录/页面版本里找到最近一次合并转移，恢复被合并标签为 `active`（`created_at` 取合并前版本，`label`/`aliases` 保留当前值），保留标签只移除该次合并新增的别名；合并批次里 `tag_change` 目标的当前字节仍等于合并后哈希且前版版本可用时，恢复合并前 `tags` 并把 `updated_at` 设为本次 `created_at`，其余页面记入 `skipped`（`modified_after_merge` / `missing_current` / `missing_before_version`）并跳过。提案 `kind: rollback`，仅含低风险 `tag_catalog_change` 与恢复文档的 `tag_change`，返回 `{ proposal, skipped }`；标签缺失/非 `merged`/找不到合并批次报 `tag-unmerge-invalid`，历史不完整或合并前标签/保留标签不可用报 `tag-unmerge-conflict`。面板「撤销合并」成功后提示提案 ID（有跳过时附「跳过冲突页面 N」）并自动打开待确认提案，仍需确认才落盘。

读取 v1 快照必须调用 `readWikiSnapshot(root)`。它会先恢复未完成提交，再解析并校验完整快照，并对 `available` 页面和来源摘要核对 Raw 资产、引文及 locator；核对失败时只在返回值中派生 `needs_review`，不改写磁盘正文。不要绕过它直接扫描 `Wiki/`，否则可能在提交中断后看到一半新、一半旧的文件。

## v1 智能体工具的契约

`src/host/wiki-tools.ts` 导出 `ipWikiV1Tools({ libraryRoot })`，在 `apply()` 与旧卡片工具同一个 `ctx.effect` 里注册，旧工具不改：

```ts
ip_wiki_v1_search({ query, tags?, statuses?, kinds?, limit? })
ip_wiki_v1_read({ action: 'document' | 'pages' | 'tags', id?, tags?, statuses?, kinds?, limit? })
ip_wiki_v1_propose({ batch: { id?, kind?, source_ids?, confidentiality, created_at?, changes: [{ id?, action, target_id, risk?, reason }] }, documents: [{ target_id, content }] })
ip_wiki_v1_review({ action: 'list' | 'view' | 'confirm' | 'reject', id?, confirmed_at?, decisions?: [{ change_id, decision, decided_at?, note? }], documents? })
```

- `ip_wiki_v1_search` 默认只搜 `available` 知识页，范围外候选单列并计数；`ip_wiki_v1_read action=pages` 默认列 `available` 知识页，`action=tags` 列活动标签与状态计数。
- `ip_wiki_v1_propose` 只做参数提取，随后调用 `createWikiProposalFromDraft(root, draft, documents)`：服务端用 `existingBytesFor()` 与 `fileSha256()` 计算文件精确字节的 before/after 哈希，派生 `bt_`/`chg_` 随机 ID、`schema_version: 1`、`status: 'pending'`、当前 `schema_snapshot`、默认 `kind: 'manual'`、默认 `risk: 'key'` 与 `created_at`；仍走 `validatePendingProposalShape()`、`planCommit(..., requireDecisions=false)` 和与 `createWikiProposal()` 共用的 `storeProposalUnlocked()`，只写 `.dsh-ip-wiki/proposals/`。缺正文、动作或风险不符、跨文件错误等继续由 `WikiStoreValidationError` 报出。
- `ip_wiki_v1_review view` 用 `parseMarkdownRecord()` + `diffLines()` 对比页面/来源摘要现有正文与提案正文，标签目录直接显示 `tags.yaml` 文本，单份预览超过 120 行截断；`confirm` 省略 `confirmed_at` 时取当前 ISO 时间，`decisions[]` 省略 `decided_at` 时也取当前 ISO 时间，改后正文必须对应 `modified`；`reject` 可带决定或省略。
- 四个工具都声明 `{ text: string }` 输出并由 `tests/wiki-tools.spec.ts` 的注册表契约测试验证 `output.schema` 与 `execute()` 返回值一致。工具不新增路由、前缀、守卫头或配置字段；`src/host/**` 改动后需要重启 Harness。

## 文件事务与恢复

写入布局由 `wiki-store.ts` 独占：

```text
Wiki/pages/<page_id>.md
Wiki/sources/<source_id>.md
.dsh-ip-wiki/proposals/<batch_id>/batch.json
.dsh-ip-wiki/proposals/<batch_id>/documents/<target_id>.md
.dsh-ip-wiki/proposals/<batch_id>/documents/tags.yaml
.dsh-ip-wiki/batches/<batch_id>.json
.dsh-ip-wiki/versions/<target_id>/<revision_id>.md
.dsh-ip-wiki/versions/tags/<revision_id>.yaml
.dsh-ip-wiki/transactions/<batch_id>/journal.json
.dsh-ip-wiki/transactions/<batch_id>/staged/
```

正常提交顺序是：先完整校验，再写不可变版本和暂存内容，写恢复日志，替换正文，最后把批次 JSON 放到正式位置。批次 JSON 是提交标记。

- 批次 JSON 不存在时，异常或崩溃后的恢复会恢复前版，并删除本批新建文件。
- 批次 JSON 已经存在且哈希匹配时，恢复只补完剩余写入。
- 恢复时发现文件是既非前版、也非本批目标的外部内容，会报 `recovery-conflict` 并停止，不覆盖手工修改。
- 恢复日志里的路径必须是库内相对路径；绝对路径、`..`、空段、`.` 段和反斜杠会在恢复前报 `invalid-journal`，不会触碰库外文件。
- 版本 ID 由页面 ID 与内容哈希确定，路径可重新计算。提交中断可能留下未被批次引用的不可变版本文件；它们位于隐藏目录，不会成为当前页面。
- 当前串行队列只在单个 Host 进程内生效，不支持多个 Host 进程同时写同一库。

## 测试与命令

日常命令：

```sh
cd <仓库根>
pnpm install --frozen-lockfile

# 只跑本轮数据契约、提案层、批次文件库、只读视图与解析
pnpm vitest run tests/gates/data-model-schema.spec.ts \
  tests/data-model-validator.spec.ts \
  tests/record-runtime.spec.ts \
  tests/html-anchor.spec.ts \
  tests/traceability.spec.ts \
  tests/wiki-store.spec.ts \
  tests/proposals.spec.ts \
  tests/wiki-tag-catalog.spec.ts \
  tests/wiki-tag-merge.spec.ts \
  tests/wiki-tag-unmerge.spec.ts \
  tests/wiki-routes.spec.ts \
  tests/wiki-read.spec.ts \
  tests/wiki-parse.spec.ts \
  tests/wiki-panel.spec.tsx \
  tests/wiki-prefs.spec.ts \
  tests/wiki-tools.spec.ts \
  tests/wiki-inbox.spec.ts \
  tests/wiki-inbox-discussion.spec.ts \
  tests/wiki-inbox-neighbors.spec.ts \
  tests/legacy-migration.spec.ts \
  tests/wiki-migration.spec.ts

# 验证构建、打包、解包后的 Host
pnpm vitest run tests/gates/package-runtime.spec.ts

# 提交前全量门禁
pnpm run check
```

2026-12-23 最后一次本地全量结果（客户端模块表漂移修复后）：985 项测试通过，7 项需要本地模型或真库环境评测跳过，全部 `src/**` 文件的行、分支、函数和语句覆盖率均为 100%。`package-runtime.spec.ts` 会在临时副本中真实构建、打包、解包，并从解包产物加载 Host，同时断言 Client 单文件只引用 shell 模块表；删除解包副本的 Schema 作为负控制必须失败。

改动写入行为时先在真实临时目录上写失败测试。删除、覆盖、恢复类验证只针对临时目录或副本；不要对真实库根运行破坏性测试。

## 当前工作区状态

`main` 上已有 v1 重设计基线 `3db016b`、审阅加固 `368125a`、材料收件箱入口 `045053f`、收件箱审阅修复 `f20dddb`、收件箱记录移除 `8e7f71a`、收件箱多选逐份开始整理 `529d764` 与收件箱按需语义近似重复提示及真实 DSH 讨论会话 `46c54a6`（已推送 `origin/main`）。当前工作区在其上叠加**未提交**的客户端模块表漂移修复（`tsdown.config.ts` 的 `yaml` browser 别名与裸 `require` 检查、`tests/gates/client-contract.spec.ts`、`package-runtime.spec.ts` 断言与文档，见[客户端产物只引用 shell 模块表](docs/notes/implemented/2026-12-23-client-shell-module-table.md)），`git status --short` 可看现场；不要做 `git reset --hard`。主要涉及 [tsdown.config.ts](tsdown.config.ts)、[client-contract.spec.ts](tests/gates/client-contract.spec.ts)、[package-runtime.spec.ts](tests/gates/package-runtime.spec.ts)、[architecture.md](docs/architecture.md)、[testing.md](docs/testing.md)、[review-hardening 记录](docs/notes/implemented/2026-12-22-review-hardening.md) 与本篇。

`lib/` 是构建产物，不手工修改。需要发布验证时运行 `pnpm run build`。

## 已知边界

完整缺口以 [TECH_DEBT.md](docs/TECH_DEBT.md) 为准。接手时最容易误判的边界是：

- Client 单文件只允许从 DSH shell 模块表 `require` React 的四个入口（当前产物只出现 `react` 与 `react/jsx-runtime`）；`yaml` 在 Client 侧固定走 browser 构建，`pnpm run build` 的 `client-shape` 插件会拦下任何越界裸 `require` 或相对 chunk，不要绕过构建直接改 `lib/client.js`。

- 已新增受守卫的 v1 HTTP 路由（含只读阅读路由、标签中心/合并/更新提案路由与撤销合并路由）、Host 只读视图、Client v1 响应解析与读取方法、v1 面板首页（我的标签/继续阅读/最近主题/待确认批次）、面板里的 v1 阅读器、提案正文差异预览与 `modified` 正文修改、提案接受/拒绝/整批确认拒绝界面、标签中心（合并建议、未预选保留名称的比较页、生成待确认合并提案、活动标签改名与别名编辑、固定/取消固定与已固定分组、已合并历史撤销合并），以及 `ip_wiki_v1_search` / `ip_wiki_v1_read` / `ip_wiki_v1_propose` / `ip_wiki_v1_review` 四个智能体工具；旧卡片面板保留原读取路径并仍作为初始视图，可在顶部切换到 v1。标签中心、撤销合并（含跳过冲突页面与移动端提示条换行）、标签编辑、迁入复核（分组筛选、合并→提案确认写入、独立页、暂缓→历史、刷新保持与 390×844 无横向溢出）与提案差异/修改/确认流程已在独立 harness 通过 `ego-browser` 走真实 HTTP 路由与临时库做真浏览器验证；DSH 面板席位也已用隔离 `DSH_HOME` 的临时 web profile、临时库与官方 `dsh 0.2.3-alpha.3` + `ego-browser` 验收旧卡片面板初始渲染、切换 v1、标签中心合并→确认→撤销合并→确认、活动标签改名/别名编辑（含重名报错、确认前不改 `Wiki/`、确认后页面哈希不变与版本/批次记录、390×844 移动布局）完整链路，固定/取消固定、刷新后本地偏好保留、全固定分组与 390×844 无横向溢出，以及默认首页、固定标签入口、待确认批次入口、真实滚轮阅读位置保存与继续阅读/刷新后恢复、390×844 首页无横向溢出，其余交互仍由 jsdom 与其他 harness 用例覆盖。2026-12-22 审阅加固后另在独立 harness 用 `ego-browser` 走真实 HTTP 路由与临时库复验：提案元信息差异/陈旧提示与确认禁用、切换提案后提示消失、搜索候选按分层写入最近记录、安全链接过滤、刷新保留最近打开时间、注入检索失败后成功清错、模式切换保留当前文档、迁入复核与标签中心加载、390×844 提案与迁入复核无横向溢出，以及 CLI `--export-archive` 目录保护与 `--force` 行为。材料收件箱随后在同一类独立 harness 用真实路由与临时库验收：首页「选择材料」进入收件箱、表单校验（标题/网页链接）、网页原文快照 + 链接导入、重复粘贴产生「同正文重复」芯片并复用 Raw 来源、Markdown 文件导入（`note.md`）、「开始整理」标记为「整理中」、刷新后列表/详情/阶段保持，以及 390×844 无横向溢出（`docScroll=390`、收件箱与正文区 `scrollWidth === clientWidth`）；磁盘核对 `Raw/sources/src_inb…/` 与收件箱记录写出正确；审阅修复后另用真实 Chromium 复验文件导入后输入重置、同名文件再次导入成功并标记重复与 390×844 无横向溢出；收件箱记录移除随后也用真实 Chromium 走真实路由验收「移除」二次确认、取消保留详情、确认后列表与通知、刷新后保持、磁盘只删收件箱记录而 Raw 原文保留，以及 390×844 无横向溢出；收件箱多选逐份开始整理也在真实 Chromium 验收三份材料中勾选两条生成「开始整理所选（2）」，点击后两条变为「整理中」且复选框禁用、剩余一条保持「待整理」、刷新后保持，以及 390×844 无横向溢出；按需语义近似重复提示随后在真实 Chromium（临时 harness + 本地假嵌入端点）验收：材料A/B/C 中材料A「检查近似重复」只列出材料B（`0.960`，带「查看对应材料」），点跳转后清空旧结果并显示材料B详情，再检查材料B列出材料A，直接请求 GET `/wiki/inbox/neighbors` 返回 `available: true`、阈值 0.9 与收件箱记录 ID，390×844 下 `docScroll=390`、收件箱/详情/候选行无横向溢出；不配置 `embedding` 的 harness 显示「语义检查不可用：未配置 embedding（config.embedding 缺失）」。收件箱讨论会话随后在真实 Chromium（临时 harness：Host 使用 stub `sessionController`，Client 走真实入口与 stub `uiWorkspace`）验收：材料A「开始整理」显示「已创建讨论会话」、以知识库根目录为 cwd 创建 `sess-1`、发送含标题/来源 ID/`Raw/sources/<source_id>/extracted/content.txt` 与原文摘录的 `queue` 提示并调用 `openSession('sess-1')`，阶段变为「整理中」；`/?noWorkspace=1` 下材料B通知为「已创建讨论会话（sess-2）」且不调用 `openSession`；勾选材料C/D 批量「开始整理所选（2）」依次创建 `sess-3`/`sess-4` 并只打开 `sess-4`，四条均为「整理中」；缺少 `sessionController` 的 harness 点「开始整理」显示「DSH 会话服务不可用：当前组合缺少 sessionController」、阶段保持「待整理」且未创建会话；390×844 下 `docScroll=390`、收件箱 `scrollWidth === clientWidth`（见[收件箱材料接入真实 DSH 讨论会话](docs/notes/implemented/2026-12-22-wiki-inbox-dsh-discussion.md)）。
- 材料收件箱入口已落地（`src/host/wiki-inbox.ts`、`src/host/wiki-inbox-discussion.ts`、`src/host/wiki-inbox-neighbors.ts`、七条 `/wiki/inbox*` 路由、面板「收件箱」与首页「整理一份材料」）：只接受文本/Markdown/粘贴原文与网页原文快照（链接只作元数据），按正文精确哈希写入不可变 `Raw/sources/src_inb…/` 并对重复导入只追加来源记录；正文上限 2 MiB，阶段只有 `received` / `discussing`；「开始整理」与多选逐份开始整理调用 POST `/wiki/inbox/discuss`，在知识库根目录创建真实 DSH 会话并发送带材料摘录与边界的开场提示，提示被接受后才标为 `discussing`，面板经 `uiWorkspace.openSession()` 切到会话（`uiWorkspace` 缺失时通知附会话 ID；会话 ID 不落盘、重复点击会新建会话、不重命名会话、不合成共同结论）；「移除」只删除 `.dsh-ip-wiki/inbox/` 运行态记录并保留 Raw 来源；详情页可按需检查语义近似重复（本地 `embedding` 配置，余弦 ≥ 0.90 取前 5 条，缺 key/端点失败返回不可用原因，向量只在进程内缓存、重启后重算）；不自动抓取网页、不解析 PDF/Word，专用左右分栏材料工作区尚未实现，后续「接着开发的顺序」见此。
- 标签目录已能通过确认批次新增、改名、别名编辑、合并和恢复，并可与页面 `tag_change` 同批原子提交；标签中心已能列出合并建议、比较页、生成待确认合并提案，对活动标签显示别名并生成只改标签目录的改名/别名待确认提案（不改页面），并对已合并标签生成 `rollback` 反向待确认提案（合并后被改动、当前文件缺失或缺少可用前版的页面列为冲突并跳过）；固定标签、最近打开、筛选范围与阅读滚动位置偏好已由浏览器本地 `localStorage` 提供（不写 `Wiki/`、不产生提案/版本；偏好只对当前 origin 有效，最近记录只保存上次打开时的标题/摘要/标签快照，文档被删除后继续入口会读取失败并显示缺失提示）；合并建议只看名称与别名。
- 提交 `available` 页面和读取快照时都会核对 Raw 资产字节数/SHA-256、引文在抽取文本中逐字出现、page/section/paragraph/字符范围 locator，以及 `web_anchor`（按 `files[]` 中 `text/html` 或 `application/xhtml+xml` 保存快照的元素 `id`/`name` 文本）；读取失败（含来源清单缺失/不可读、`scope.uncertainty` 非空或 `effective_to` 已过）只在返回值中派生 `needs_review`，不改写磁盘。HTML 扫描不推断 HTML5 可选结束标签，锚点元素需显式闭合；带锚点的纯文本抽取约定尚未提供。模型路由与检索/工具结果按保密等级过滤已明确暂缓。
- 已有从磁盘重建的标签/范围/全文/反向关系视图，但每次全量读盘；没有持久化 SQLite/向量索引重建或来源摘要原文检索接口。旧工作台已有只读迁移清单与归档导出（`src/host/legacy-migration.ts`、`scripts/legacy-migration.ts`，2026-12-22 对两份真实旧库只读验收：242 个待复核条目、68 组同正文重复、331 条草稿、2,551 条召回日志、9 条任务记忆；源 `.db`/`-wal` 哈希未变，SQLite 只读连接会触碰 `-shm` 文件（字节与时间戳都可能变化）），并已接入迁入复核与四种去向落盘（`src/host/wiki-migration.ts`、五条 `/wiki/migration*` 路由、面板「迁入复核」，同一份真实清单导入临时库根后复核为 242 条目/721 旧标签分组，面板经独立 harness + 真实路由在桌面与 390×844 视口验收合并→确认、独立页、暂缓→历史、刷新保持与决定撤销/合并拒绝后重选：历史决定撤销后回到待复核并刷新保持、待确认合并提案撤销时同步拒绝并重选生成 `r2` 提案后确认写入、收件箱拒绝合并提案后撤销并改选历史、独立页与已确认合并锁定提示，390×844 无横向溢出）。历史决定与未确认合并决定可撤销，待确认提案同时被拒绝，再次合并使用 `r2` 等新提案 ID；独立页与已确认合并仍不可撤销。当前 IP 卡片库只读迁入清单也已落地（`--card-library`，2026-12-22 只读验收 1,153 条/129 已确认/961 草稿/63 已废弃、1,000 旧标签分组、0 告警，源库哈希未变），面板显示卡片状态芯片与路径/类型/领域/概念/置信质量/旧关系元数据，390×844 无横向溢出；旧 `file_link` 来源文件有界只读核对也已落地（2026-12-22 真实双库只读验收 227 条链接：`ok` 177 条带预览、`missing` 44、`not-file` 5、`binary` 1，178 条带 SHA-256，两份 `.db` 哈希未变；独立 harness + 真实路由在桌面与 390×844 视口验收二进制/目录/缺失/小文本/超长截断五种核对展示与预览，详情与预览 `scrollWidth === clientWidth`；审阅加固后 `file_link` 改为 `open`/`fstat` 有界读取，跟随符号链接、FIFO 记为 `not-file`、1 MiB 上限与 2,000 字符预览不变），核对是扫描时快照，文件后续变化需重新扫描并导入无决定的清单；旧工作台归档流导入目标库也已落地（2026-12-22 真实双库 `--library` 验收：目标库 `.dsh-ip-wiki/migration/archive/` 写入 331 份草稿/2,551 条召回日志/9 条任务记忆，三个 JSONL 的 SHA-256 与 `--out` 同名文件及目标库 `manifest.json` 全部一致，两份源 `.db` 哈希未变；独立 harness + 真实路由在桌面与 390×844 视口验收「已导入归档流：草稿 331 · 召回日志 2551 · 任务记忆 9」与原有 242 条计数、无横向溢出）；归档流分页浏览与按库内文件再导出也已落地（GET `/wiki/migration/archive` 分页读取库内归档并校验清单/字节/SHA-256/计数/行结构，`--library … --export-archive …` 导出逐字节副本；2026-12-22 真实双库只读验收：先 `--library` 导入 242 条目与 331/2,551/9 三流，再仅按库内文件导出，导出的三个 JSONL 与 `--out/archive`、目标库隐藏目录哈希全部一致，导出 `manifest.json` 与库内清单哈希一致，两份源 `.db` 哈希未变；独立 harness + 真实路由在桌面与 390×844 视口验收 331 份草稿/2551 条召回日志/9 条任务记忆三种流切换、上一页/下一页翻页与首行变化、直接 API `offset=25&limit=25` 返回 25 行、展开原始 JSON、切换流回第一页及无横向溢出）；归档清单与清单结构经严格校验，重复导入会校验并修复库内损坏归档，迁入清单批次号由整份清单摘要决定，`--out`/`--export-archive` 拒绝写进来源或库根内部且覆盖已有目标文件需 `--force`；模型辅助建议与按需重读来源文件仍未实现。
- `Wiki/pages` 与 `Wiki/sources` 当前直接扫描目录中的 `.md` 文件，没有递归扫描子目录；页内稳定身份仍来自 frontmatter ID，不来自文件名。
- 跨 Host 进程文件锁尚未实现。用户明确允许外部直接修改 Markdown；提交前会比对 before 哈希，但文件系统没有跨编辑器的原子比较交换能力。

## 接着开发的顺序

Inbox/草稿提案层、标签目录批次、v1 HTTP 路由、只读阅读视图、只读阅读路由、Client v1 解析、v1 面板（含提案差异与 `modified` 修改）与 v1 智能体工具已落地（见上）；接下来建议按下面顺序继续，每次只推进一个可验证闭环：

1. **材料进入与整理工作区**：材料收件箱入口、收件箱记录移除、多选逐份开始整理、按需语义近似重复提示与「开始整理」接入真实 DSH 讨论会话（创建会话、发送开场提示并切到会话）已落地（见上），下一步按设计基线补专用材料工作区（左侧原文、右侧讨论/确认切换，含会话映射与会话重命名）以及网页自动抓取/HTML 抽取与 PDF/Word 解析（新增运行时依赖前先问用户）。
2. **服务规模与界面收尾**：合并建议/比较页/生成待确认合并提案、活动标签改名/别名编辑、固定/取消固定、首页「我的标签」/继续阅读/最近主题、最近打开与阅读滚动位置偏好（浏览器本地偏好）与「撤销合并」自动反向批次已落地（见上），DSH 面板席位真实浏览器验收也已完成；下一步按实际规模决定是否加可重建 SQLite/向量索引（新增运行时依赖前先问用户）。
3. **原文可追溯性收尾**：`needs_review` 派生、page/section/paragraph/字符范围 locator 与按保存 HTML 快照的 `web_anchor` 核对已实现（见上）；仍缺带锚点的纯文本抽取约定与更完整的 HTML5 解析。保密等级路由与结果过滤按用户要求暂不实施。
4. **旧数据迁移**：只读迁移清单与归档导出、显式导入与迁入复核（按旧标签/来源分组、四种去向的逐条决定与落盘）、决定撤销与合并提案被拒绝后的重选、当前 IP 卡片库只读迁入清单（`--card-library`、卡片元数据与状态芯片），旧 `file_link` 来源文件有界只读核对（扫描期快照、大小/SHA-256/文本预览与状态分类），归档流导入目标库隐藏目录（草稿/召回日志/任务记忆 JSONL、哈希清单与复核计数展示），以及归档流分页浏览与按库内文件再导出（库内清单/哈希/计数核对、三流分页与原始 JSON 查看、`--export-archive` 逐字节导出）已落地（见上），保留旧库原文、旧标签、来源、两份数据库差异与卡片原始元数据；下一步按实际需要补按需重读来源文件核对与模型辅助建议，当前卡片库在切换前继续只读；`independent` 与已确认合并仍不可撤销。

涉及行为、架构、契约或流程的改动，同一批里补决策记录。新增运行时依赖、改 Host/Client 路由契约或放宽门禁之前先问用户。`src/host/**` 或 `src/shared/**` 改变后需要重启 Harness；只改 `src/client/**` 可刷新页面。

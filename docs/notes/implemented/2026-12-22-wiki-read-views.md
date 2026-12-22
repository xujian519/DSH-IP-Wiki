# Note: v1 阅读视图、范围过滤与 Client 字段解析

Status: implemented

## Problem

v1 Wiki 的快照、提案与 `/wiki/*` 路由已经能读写 `Wiki/`，但读取面只有 `ModelSnapshot` 的字段：没有页面正文、标签计数、反向关系或按标签与状态收窄的列表，也没有从磁盘重建的全文检索。旧检索只扫 `cards/` 并把候选资料混在结果里；Client 也还没有 v1 响应的逐字段解析，无法安全消费 `/wiki/snapshot` 与提案响应。

## Decision

只读视图在 [`src/host/wiki-read.ts`](../../../src/host/wiki-read.ts) 里从磁盘派生，不落任何派生文件：

- `readWikiLibrary(root)` 经 [`wiki-store.ts`](../../../src/host/wiki-store.ts) 的 `readWikiDocuments()` 读取：先恢复未完成提交并校验完整快照，再返回同一份快照和每份知识页/来源摘要的 Markdown 正文；Raw 核对失败时，`needs_review` 同时在快照与文档记录上派生，不改写文件。
- `wikiTagSummaries(snapshot)` 按标签目录顺序列出活动标签（合并标签不列入），统计知识页在五种状态下的数量；来源摘要不计入标签浏览计数。
- `listWikiDocuments(library, scope)` 默认只列 `available` 知识页，按 `updated_at` 倒序、同时间按 ID 排序；`scope.tags` 多个标签取交集（每个标签都必须命中），`scope.statuses` 与 `scope.kinds` 可切到草稿、待复核或来源摘要层。列表行的 `summary` 取正文第一条非空且非标题的行。
- `searchWikiDocuments(library, query, scope)` 把查询按空白切词，要求所有词同时出现在标题、别名、正文或证据引文的可检索文本中；排序先精确标题/别名，再标题部分命中，最后正文/证据命中，同级按更新时间与 ID。标签过滤同时约束正式结果与候选；不在请求状态/类型范围内的命中放进 `candidates` 并给出完整 `candidate_count`，不混入 `hits`；`limit` 只截断正式命中。空白查询返回空结果并带回生效范围。
- `wikiRelations(snapshot, id)` 返回记录自身声明的出边和从全部页面与来源摘要计算的反向入边；目标页面缺失的边被跳过。

Client 边界在 [`src/shared/parse.ts`](../../../src/shared/parse.ts) 增加 `parseModelSnapshot`、`parseWikiProposal`、`parseWikiProposalList`、`parseChangeBatchRecord`、`parseBatchCommitResult` 与 `parseWikiProposalRejected`：按提交字段逐项读入，`record_type`、`status`、`role`、`relation type`、`tag status`、`action`、`risk`、`decision` 与 `origin.kind` 等判别字段缺失或未知时抛错并点名出错段；可选字段缺失时保持缺省，非判别字段用文档化的空值。Client API [`src/client/host-api.ts`](../../../src/client/host-api.ts) 增加 `fetchWikiSnapshot()`、`fetchWikiProposals()` 与 `fetchWikiProposal(id)`，沿用现有守卫头与 URL 常量。

[`data-model.ts`](../../../src/host/data-model.ts) 的 TypeScript 记录类型补齐到 Schema 的完整字段（`schema_version`、`aliases`、`scope`、时间、来源清单的 `source_type`/`title`/`origin`/资产字段、标签目录的 `schema_version` 等），作为读取视图与解析器的单一类型来源。

[`wiki-read.spec.ts`](../../../tests/wiki-read.spec.ts) 在真实临时库上验证正文读取、Raw 篡改与恢复时的 `needs_review` 派生、标签计数、默认与交集范围、候选分离、排序和反向关系，并用合成快照覆盖未知标签引用、缺失关系目标与别名/正则查询；[`wiki-parse.spec.ts`](../../../tests/wiki-parse.spec.ts) 用真实主机快照做往返解析并逐段验证畸形载荷报错；[`host-api.spec.ts`](../../../tests/host-api.spec.ts) 覆盖三条 v1 读取请求的 URL 与守卫头。

## Alternatives considered

- **先建可重建 SQLite 派生索引** —— SQLite 的标签计数、反向关系和全文索引都可以从文件重建，但当前数据量可以直接读盘；先把派生口径和范围语义固定下来，后续替换成索引时测试可以对照同一组行为；落选。
- **把正文并入 `/wiki/snapshot` 响应** —— 会改变已批准的快照契约并让每次列表读取都带上全库正文；正文由 Host 读取视图按需读取，HTTP 入口与面板留到界面接线时再定；落选。
- **在 Client 端从快照自行计算反向关系或标签计数** —— Client 拿不到正文，且两处口径会漂移；派生统一放在 Host 的 `wiki-read.ts`，Client 只解析线上载荷；落选。
- **多条标签默认取并集，或把来源摘要混入正式知识结果** —— 与设计基线中“多个标签默认取交集”和“候选不混入正式结果”相反；交集作为默认，来源摘要与非可用状态进入独立候选并单独计数；落选。
- **基于关键词打分或向量相似度排序** —— 第一阶段没有语义索引；先按精确标题/别名、标题部分命中、正文/证据命中分层并用更新时间打破平局，后续再在分数前加资格过滤；落选。

## Consequences

Host 现在可以直接从 `Wiki/` 与 `Raw/` 派生标签、范围列表、全文检索与双向关系，Client 可以逐字段安全读取现有 v1 HTTP 响应；这些视图后来通过[受守卫的只读路由](2026-12-22-wiki-read-routes.md)暴露给 Client，并由[v1 面板阅读器](2026-12-22-wiki-panel.md)与[v1 智能体工具](2026-12-22-wiki-agent-tools.md)使用；旧卡片面板仍是初始视图；标签中心使用统计、合并建议与已合并历史后来由 [`wikiTagCenter()`](../../../src/host/wiki-read.ts) 派生（见[标签中心](2026-12-22-wiki-tag-center.md)）。SQLite/向量索引、保密等级过滤仍未实现；`web_anchor` 核对随后已按保存的 HTML 快照补上（见[以保存的 HTML 快照核对 web_anchor 证据定位](2026-12-22-wiki-web-anchor-html-snapshot.md)）。读取视图每次全量读盘，页面规模上来后再接可重建索引。

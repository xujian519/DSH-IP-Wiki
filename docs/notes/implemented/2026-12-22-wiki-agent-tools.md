# Note: 为 v1 知识库增加智能体工具入口

Status: implemented

## Problem

v1 Wiki 已有磁盘真源、批次提交、待确认提案层、受守卫的 `/wiki/*` 读写路由、只读视图与面板阅读/确认界面，但智能体仍只能调用旧 `cards/` 工具。智能体既不能按标签/状态/类型检索 v1 知识或读取来源摘要与双向关系，也无法生成待确认提案；直接调用 `createWikiProposal()` 又要求调用方自己提供完整 `ChangeBatchRecord`，包括文件精确 UTF-8 字节的 `before_sha256`、`after_sha256` 和 `schema_snapshot`，模型无法可靠计算这些哈希与当前 Schema 快照。

## Decision

新增 [`src/host/wiki-tools.ts`](../../../src/host/wiki-tools.ts) 导出 `ipWikiV1Tools({ libraryRoot })`，在 [`src/index.ts`](../../../src/index.ts) 与旧工具同一个 `ctx.effect` 里注册四个 `ip_wiki_v1_*` 工具；旧卡片工具保持原契约与名称不变。

- `ip_wiki_v1_search`：调用 `searchWikiDocuments()`，支持 `query`、`tags`（交集）、`statuses`、`kinds`、`limit`；默认只搜 `available` 知识页，范围外候选单独计数列出，结果带稳定 ID。
- `ip_wiki_v1_read`：`action=document` 按稳定 ID 返回元信息、标签、证据、出边/入边关系与正文；`action=pages` 按标签/状态/类型列页面并受 `limit` 截断；`action=tags` 列活动标签与可用/待复核/草稿计数。
- `ip_wiki_v1_propose`：接收精简草稿 `{ batch: { id?, kind?, source_ids?, confidentiality, created_at?, changes: [{ id?, action, target_id, risk?, reason }] }, documents: [{ target_id, content }] }`，调用 [`wiki-store.ts`](../../../src/host/wiki-store.ts) 新增的 `createWikiProposalFromDraft()`；服务端派生 `bt_`/`chg_` 随机 ID、`schema_version`、`status: pending`、当前 `schema_snapshot`、默认 `kind: manual`、默认 `risk: key`、`created_at`，并用现有 `existingBytesFor()` 与 `fileSha256()` 计算文件精确字节的前后哈希。生成后仍走 `validatePendingProposalShape()`、`planCommit(..., requireDecisions=false)` 与和 `createWikiProposal()` 共用的 `storeProposalUnlocked()`，只写 `.dsh-ip-wiki/proposals/`，不碰 `Wiki/`、`Raw/`、`batches/` 或 `versions/`。
- `ip_wiki_v1_review`：`list` 列待确认提案；`view` 显示批次与正文差异（页面/来源摘要用 `parseMarkdownRecord()` + `diffLines()` 对比现有正文，标签目录显示 `tags.yaml` 文本，预览超过 120 行截断）；`confirm` 调 `confirmWikiProposal()`，`confirmed_at` 省略时取当前 ISO 时间，`decisions[]` 省略 `decided_at` 时取当前 ISO 时间，可带对应 `modified` 的替换正文；`reject` 调 `rejectWikiProposal()`，可带决定或省略。
- 工具输入只做字段提取与枚举校验，Schema、跨文件、动作与风险重算继续由 `wiki-store.ts` 与 `data-model.ts` 把关；`src/index.ts` 同时导出 `createWikiProposalFromDraft` 与 `WikiProposalDraft` / `WikiProposalChangeDraft` 类型。`guidance()` 增加一行 v1 工具与「提案待确认」说明。

[`tests/wiki-tools.spec.ts`](../../../tests/wiki-tools.spec.ts) 用真实临时库覆盖四个工具的注册表输出契约（`output.schema` 与 `{ text }` 返回值一致）、检索候选分离与空片段、文档/来源摘要/标签/页面读取与关系、精简提案的服务端哈希与派生字段、缺正文被 store 拦下、畸形参数的字段名报错、提案列表、差异视图（更新/新建/标签目录/截断）、低风险无决定确认、关键变化 `modified` 改写确认、带默认决定与无决定的拒绝、畸形决定列表；[`tests/host-entry.spec.ts`](../../../tests/host-entry.spec.ts) 更新 11 个工具的注册、释放与指引断言。

## Alternatives considered

- **让 `ip_wiki_v1_propose` 直接包裹 `createWikiProposal()` 并要求完整批次** —— 调用方要自己算出文件精确字节的 SHA-256 与当前 Schema 文件哈希，模型无法可靠完成，提案入口在真机上不可用；把哈希与身份收进 store 派生；落选。
- **复用旧名或扩展 `ip_wiki_search` / `ip_wiki_get` 去读 v1** —— 旧工具以 `cards/` 路径和卡片类型为中心，语义与 v1 稳定 ID 冲突，还会改变既有调用方行为；保留旧工具并新增 `ip_wiki_v1_*`；落选。
- **只给智能体读与提案，确认/拒绝只留在面板** —— 用户选择四个工具的完整契约，与旧 `ip_wiki_review` 的显式确认对齐；待确认提案仍不进正式阅读与检索，确认/拒绝需要单独调用；落选。
- **由工具自己复制一套哈希、风险与跨文件校验** —— 会产生与 store 漂移的第二套口径；工具只做参数提取，校验与派生留在 `wiki-store.ts` / `data-model.ts`；落选。

## Consequences

智能体可以只提供精简草稿就生成待确认提案，查看正文差异，并按决定确认或拒绝；提交前仍受同一套 Schema、哈希、动作语义、风险重算、跨文件与追溯校验约束。面板保持旧卡片库为初始视图，v1 提案差异预览与 `modified` 正文编辑界面后续已补上（见[在 v1 面板里预览提案正文差异并支持 modified 修改](2026-12-22-wiki-panel-proposal-edit.md)），标签中心随后也补上合并建议、比较页与待确认合并提案（见[在 v1 标签中心提供合并建议、比较页与待确认合并提案](2026-12-22-wiki-tag-center.md)）与撤销合并（见[以已提交合并批次生成标签撤销合并待确认提案](2026-12-22-wiki-tag-unmerge.md)）；DSH 面板席位随后已在隔离 `DSH_HOME` 与临时库上验收标签中心主链路，可重建 SQLite/向量索引仍未实现。新增工具不改变路由前缀、守卫头或配置字段，但 `src/host/**` 改动需要重启 Harness 才生效。

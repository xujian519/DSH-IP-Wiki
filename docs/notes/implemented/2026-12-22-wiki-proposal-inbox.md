# Note: 待确认提案与批次确认分流

Status: implemented

## Problem

批次提交入口已经能把已确认批次写成正式 Wiki，但智能体在讨论后生成的跨页修改还没有落脚点。直接调用 `commitWikiBatch()` 要求提交者已经给出全部决定和 `confirmed_at`，也会立即改动 `Wiki/`；若把待确认草稿只放内存或 SQLite，重启和崩溃会丢掉人与智能体约定的修改正文和哈希，无法在确认时可靠比对。

## Decision

[`wiki-store.ts`](../../../src/host/wiki-store.ts) 增加待确认提案层，由 `createWikiProposal()`、`readWikiProposal()`、`listWikiProposals()`、`confirmWikiProposal()`、`rejectWikiProposal()` 管理；根入口 [`src/index.ts`](../../../src/index.ts) 导出这些入口与类型。

提案保存在 `.dsh-ip-wiki/proposals/<batch_id>/batch.json` 与同目录 `documents/<target_id>.md`，不写 `Wiki/`、`Raw/`、`versions/` 或 `batches/`。创建时批次必须是 `pending`、不带 `decisions`、`schema_snapshot` 等于当前 Schema，并复用与提交相同的预检：逐项核对变更 ID/目标、前后哈希、动作语义与风险重算、整份 after-snapshot 跨文件校验，以及 `available` 页面的 Raw 资产/引文/locator 追溯。`batch.json` 最后原子写入，是完整提案标记；缺省它的不完整目录会被列表忽略，下一次同 ID 创建会先清掉。

确认时 `confirmWikiProposal()` 读取待确认批次，合并人给出的逐项决定与可选改后正文：改后字节与提案不同时必须对应该变更的 `modified` 决定，服务端重算 `after_sha256`；被拒绝的变更不提供正文；随后把 `status: committed`、`confirmed_at` 和决定交给 `commitWikiBatch()` 重新完整校验并发布。确认成功后删除待确认副本；确认失败（缺关键决定、Wiki 已被外部修改、哈希过期等）不改 Wiki，提案保持 pending。拒绝由 `rejectWikiProposal()` 校验决定引用后写成 `.dsh-ip-wiki/batches/<batch_id>.json` 的 `rejected` 批次记录，再删除待确认副本；不生成版本。读取和列表会忽略已经有正式批次标记的残留提案目录。

[`proposals.spec.ts`](../../../tests/proposals.spec.ts) 只在临时库上验证：创建不碰 `Wiki/`、`Raw/`、`batches/` 和 `versions/`，列表排序与忽略规则，损坏存储逐项点名，缺决定、陈旧哈希、未标 `modified` 的改写、重复或意外正文被拦下，部分拒绝后提交其余变更，以及拒绝落盘与确认后的版本文件。

## Alternatives considered

- **把 pending 批次直接写进 `.dsh-ip-wiki/batches/<batch_id>.json`** —— 该路径当前是提交标记，已存在即拒绝覆盖，且读取、列表和恢复无法区分待确认与已确认；另设 proposals 目录并保持批次记录只在确认或拒绝后落正式位置；落选。
- **只在内存或 SQLite 保存待确认提案** —— 进程退出会丢失提案正文和前后哈希，也无法在确认时证明与智能体提议的是同一份字节；待确认内容需要跨重启保留；落选。
- **创建提案时跳过提交预检，只做 JSON Schema 校验** —— 会让明显过期或自称低风险的关键变化长期挂在待确认列表，直到确认时才发现；复用同一套规划校验能更早指出问题；落选。
- **确认时允许调用方任意改正文而不要求 `modified` 决定** —— 人的决定记录会与实际落盘内容不一致，无法审计“接受”与“修过”的区别；要求改字节必须对应 `modified`；落选。

## Consequences

待确认提案现在可以跨重启保存，确认前不改变正式 Wiki；确认仍走既有可恢复事务、逐字节版本、风险重算和 Raw 追溯门禁；拒绝保留 `rejected` 批次记录并阻止同一批次 ID 被复用。提案层已通过[Wiki HTTP 路由](2026-12-22-wiki-http-routes.md)暴露给 Host HTTP，后已接[面板阅读与提案确认](2026-12-22-wiki-panel.md)和[v1 智能体工具](2026-12-22-wiki-agent-tools.md)；标签目录写入见[以确认批次原子写入标签目录](2026-12-22-wiki-tag-catalog-batch.md)，从磁盘重建的阅读视图见[阅读视图、范围过滤与 Client 字段解析](2026-12-22-wiki-read-views.md)；持久化索引重建、旧数据迁入复核/落盘仍未实现（旧工作台只读迁移清单与归档导出随后已落地，见[旧工作台只读迁移清单与归档导出](2026-12-22-legacy-workbench-migration-inventory.md)）；`web_anchor` 核对随后已按保存的 HTML 快照补上，见[以保存的 HTML 快照核对 web_anchor 证据定位](2026-12-22-wiki-web-anchor-html-snapshot.md)），跨 Host 进程并发写也仍由第一期范围排除，保密等级模型路由与结果过滤按用户要求暂缓。

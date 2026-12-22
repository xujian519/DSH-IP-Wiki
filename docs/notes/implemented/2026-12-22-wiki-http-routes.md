# Note: 以受守卫的 /wiki/* HTTP 路由暴露 v1 快照与提案

Status: implemented

## Problem

v1 Wiki 的快照读取、待确认提案和批次确认已经能在 Host 内调用，但面板与外部调用方没有 HTTP 入口。旧卡片路由只读 `cards/` 和旧草稿；若把 v1 接口混进旧路由或另起前缀，会破坏“前缀与守卫只有一个家”的约束，也容易让写入绕过 `commitWikiBatch()` 的整批校验。

## Decision

在现有 `/dsh-ip-wiki` 前缀和 `x-dsh-ip-wiki` 请求头、`Sec-Fetch-Site` 守卫下增加六条 `/wiki/*` 路由；路径与 URL 常量集中在 [`src/shared/wire.ts`](../../../src/shared/wire.ts)，Host 在 [`src/host/routes.ts`](../../../src/host/routes.ts) 匹配同一组常量。

| 方法 | 路径 | 请求 | 成功返回 |
| --- | --- | --- | --- |
| GET | `/dsh-ip-wiki/wiki/snapshot` | — | `ModelSnapshot`（经 `readWikiSnapshot()`，读取时派生 `needs_review`） |
| GET | `/dsh-ip-wiki/wiki/proposals` | — | `{ proposals: WikiProposal[] }`（只列 pending，按创建时间与 ID 排序） |
| GET | `/dsh-ip-wiki/wiki/proposal?id=bt_…` | 查询参数 `id` | `WikiProposal`；不存在或非法 ID 返回 404 `{ error }` |
| POST | `/dsh-ip-wiki/wiki/proposal` | `{ batch, documents }` | `WikiProposal`（只写 `.dsh-ip-wiki/proposals/`） |
| POST | `/dsh-ip-wiki/wiki/proposal/confirm` | `{ id, confirmed_at, decisions?, documents? }` | `BatchCommitResult` |
| POST | `/dsh-ip-wiki/wiki/proposal/reject` | `{ id, decisions? }` | `{ batch: ChangeBatchRecord }` |

请求体在进入服务前逐字段解析：`batch` 必须是对象、`documents` 必须是 `{ target_id, content }` 数组、`decisions` 必须是 `{ change_id, decision, decided_at, note? }` 数组，缺 `id` 或 `confirmed_at` 返回 400；方法不符返回 405。服务抛出的 `WikiStoreValidationError` 统一返回 400 `{ error, issues }`，其余错误返回 400 `{ error }`，不吞掉结构化问题。GET 和 POST 共用 `/wiki/proposal`：POST 创建待确认提案，GET 读取单条待确认提案。

路由只做请求校验与转调：确认仍由 `confirmWikiProposal()` 委托 `commitWikiBatch()` 重新验证完整 after-snapshot 并写可恢复日志；拒绝仍写 `rejected` 批次记录；创建提案仍不碰 `Wiki/`。不新增前缀、守卫头、配置字段或运行时依赖，路由层本身不接面板和智能体工具；后续面板接线见[在面板里接入 v1 阅读器与提案确认](2026-12-22-wiki-panel.md)。后续在同一前缀与守卫下追加的四条只读阅读路由（`/wiki/tags`、`/wiki/pages`、`/wiki/search`、`/wiki/document`）见[以受守卫的只读路由暴露 v1 阅读视图](2026-12-22-wiki-read-routes.md)。

[`wiki-routes.spec.ts`](../../../tests/wiki-routes.spec.ts) 在真实 socket 与临时库上走完读取、创建、确认、改写、拒绝、守卫、405 和错误响应；[`host-entry.spec.ts`](../../../tests/host-entry.spec.ts) 验证 `apply()` 把六条路由接到真实 Host 服务；[`routes.spec.ts`](../../../tests/routes.spec.ts) 覆盖依赖抛出纯字符串时的 400 响应。

## Alternatives considered

- **另起 `/dsh-ip-wiki/v1` 前缀或独立路由插件** —— 会复制守卫和前缀配置，两侧各维护一份头部与路径；把 `/wiki/*` 挂在已共享的常量下，旧卡片路由保持原样；落选。
- **把 propose、confirm、reject 合成一个带 `op` 字段的 POST** —— 返回形状与错误语义会混在一起，路由方法与资源动作不再对应；拆成三个明确的 POST 路径；落选。
- **确认路由直接写 `Wiki/`，或由 HTTP 层重算哈希** —— 会绕开 `commitWikiBatch()` 的跨文件校验、版本和恢复日志；HTTP 层只传请求并调用 Host 服务；落选。
- **只先提供 GET 读取路由** —— 面板虽然能看快照和提案，但确认与拒绝无法形成可测试闭环；一次落地只读与提交流程，且确认仍只写待确认提案不会越过人工确认；落选。
- **校验失败统一 500 或只回一句文字** —— 调用方无法展示哪条变更/字段不合法；保留 `WikiStoreValidationError.issues` 并在 400 响应中透传；落选。

## Consequences

v1 快照和提案流程现在可以通过 HTTP 在真实 socket 上端到端调用；客户端已能在 [`shared/parse.ts`](../../../src/shared/parse.ts) 逐字段解析快照与提案响应，Host 的阅读视图见[阅读视图、范围过滤与 Client 字段解析](2026-12-22-wiki-read-views.md)，这些视图的只读路由见[只读阅读路由](2026-12-22-wiki-read-routes.md)。面板已通过 [`WikiPanel.tsx`](../../../src/client/WikiPanel.tsx) 接入 v1 阅读器与提案确认/拒绝（见[在面板里接入 v1 阅读器与提案确认](2026-12-22-wiki-panel.md)），旧卡片面板仍读旧 `cards/` 并保留为初始视图；v1 智能体工具见[v1 智能体工具入口](2026-12-22-wiki-agent-tools.md)，面板里的提案差异与 `modified` 正文修改见[在 v1 面板里预览提案正文差异并支持 modified 修改](2026-12-22-wiki-panel-proposal-edit.md)，标签中心读写路由与合并提案见[在 v1 标签中心提供合并建议、比较页与待确认合并提案](2026-12-22-wiki-tag-center.md)，标签撤销合并路由见[以已提交合并批次生成标签撤销合并待确认提案](2026-12-22-wiki-tag-unmerge.md)；索引重建与旧数据迁入复核/落盘仍未实现（旧工作台只读迁移清单与归档导出随后已落地，见[旧工作台只读迁移清单与归档导出](2026-12-22-legacy-workbench-migration-inventory.md)）；`web_anchor` 核对随后已按保存的 HTML 快照补上，见[以保存的 HTML 快照核对 web_anchor 证据定位](2026-12-22-wiki-web-anchor-html-snapshot.md)）；跨 Host 进程并发写和保密等级模型路由/结果过滤继续按前期范围暂缓。

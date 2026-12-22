# Note: 撤销迁入决定与合并提案被拒绝后的重选

Status: implemented

## Problem

[旧工作台迁入复核与四种去向落盘](2026-12-22-legacy-migration-review.md)把最终决定写成不可改选的记录，只允许 `defer` 再选。人在复核时点错「仅保留为历史资料」没有办法回到待复核；合并到已有主题后如果提案在收件箱被拒绝，决定仍记作 `merge`，条目既不能再选去向，也看不到可操作入口。即使直接允许重选，合并提案 ID 由正文哈希确定性派生（`bt_mig<hex>`），已拒绝批次在 `.dsh-ip-wiki/batches/` 留下同 ID 记录后，下一次合并提案又会被「批次已存在」拦下。

## Decision

[`src/host/wiki-migration.ts`](../../../src/host/wiki-migration.ts) 新增 `reopenLegacyMigrationEntry(root, { content_sha256, reopened_at? })`，并在现有 `/dsh-ip-wiki` 前缀、`x-dsh-ip-wiki` 请求头和 `Sec-Fetch-Site` 守卫下增加 POST `/dsh-ip-wiki/wiki/migration/reopen`：请求体为 `{ content_sha256, reopened_at? }`，成功返回 `{ content_sha256, reopened_at, rejected_proposal }`；错误经既有 `sendWikiError` 返回 400。

- **可撤销范围**：`history` 决定直接移除决定记录；`merge` 决定在提案仍待确认时先走 `rejectWikiProposal()` 写成 `rejected` 批次记录再移除决定（返回 `rejected_proposal: true`）；提案已被拒绝或未落盘时只移除决定（`rejected_proposal: false`）。`independent` 已提交页面、不可变版本与 Raw 来源，拒绝撤销（`独立知识页已落盘，不能撤销`）；`merge` 目标页已带 `ev_mig<hex>` 证据时表示提案已确认，同样拒绝（`合并提案已确认，不能撤销`）；`defer`、未决定或重复撤销返回 `该条目尚无可撤销的迁入决定`。撤销只删除 `decisions.json` 中该条记录，不改 `Wiki/` 与已写出的 Raw 来源。
- **详情可撤销标记**：`readLegacyMigrationEntry()` 返回值新增 `reopenable`：`history` 为 `true`；`merge` 在提案仍待确认或目标页尚无迁移证据时为 `true`，已确认落盘后为 `false`；`independent`、`defer` 与未决定为 `false`。`proposal_pending` 继续实时读取提案状态。
- **合并重选的新提案 ID**：`createMergeEntryProposal()` 从基础 ID `bt_mig<hex>` / `chg_mig<hex>` 开始查找候选；若该 ID 已有待确认提案则按原规则校验复用或报冲突；若候选 ID 已有正式批次记录（例如上次提案被拒绝），依次尝试 `bt_mig<hex>r2`、`bt_mig<hex>r3`…（变更 ID 同后缀），直到找到空闲 ID。Raw 来源 ID（`src_mig<hex>`）与证据 ID（`ev_mig<hex>`）保持确定性不变；`ensureLegacySource()` 的 `captured_at` 与 `origin.accessed_at` 只取旧条目标注时间或清单 `imported_at` 回退，不随决定时间变化，保证重试与重选时 `source.yaml`、旧正文和 `source.yaml` 引用逐字节一致并可复用。
- **契约与界面**：`src/shared/wire.ts` 导出 `WIKI_MIGRATION_REOPEN_PATH` 与 `WIKI_MIGRATION_REOPEN_URL`；[`parse.ts`](../../../src/shared/parse.ts) 新增 `parseLegacyMigrationReopenResult()` 并在条目详情解析 `reopenable`；[`host-api.ts`](../../../src/client/host-api.ts) 增加 `reopenWikiMigration()`；[`WikiPanel.tsx`](../../../src/client/WikiPanel.tsx) 在已决定详情中为可撤销条目显示提示与「撤销决定」按钮，撤销后刷新总览与详情回到四去向表单；不可撤销时分别提示独立页已落盘或合并提案已确认；合并提案仍待确认时保留「打开待确认提案」入口，撤销成功按是否同时拒绝提案显示不同通知。窄屏按钮行可换行。
- 不新增运行时依赖、配置字段、Schema 或旧工作台读取路径；`src/host/**` 与 `src/shared/**` 改动需要重启 Harness 才生效。

## 验收

- 全量门禁：`pnpm run check` 通过，888 项测试通过、7 项需本地模型或真库环境的评测跳过，所有 `src/**` 文件的行、分支、函数和语句覆盖率均为 100%；`pnpm run build` 成功。
- 新增 [`tests/wiki-migration.spec.ts`](../../../tests/wiki-migration.spec.ts) 3 项：历史决定撤销与重选、输入时间校验与独立页拒绝、待确认合并提案撤销时同时拒绝并可生成 `r2` 新提案、确认后的合并决定拒绝撤销；收件箱拒绝合并提案后撤销重选；缺少提案链接或目标页缺失的合并决定按可撤销处理。
- 路由与契约：[`wiki-routes.spec.ts`](../../../tests/wiki-routes.spec.ts) 覆盖新路由 405、字段校验、非法时间、撤销后复核计数回退、重复撤销 400 与服务错误 400；[`wiki-parse.spec.ts`](../../../tests/wiki-parse.spec.ts)、[`host-api.spec.ts`](../../../tests/host-api.spec.ts) 与 [`host-entry.spec.ts`](../../../tests/host-entry.spec.ts) 覆盖解析缺省值、逐段报错、请求 URL/方法/请求体与入口接线；[`wiki-panel.spec.tsx`](../../../tests/wiki-panel.spec.tsx) 覆盖历史撤销、待确认合并撤销及通知、锁定提示、失败与写入中禁用。
- 真浏览器验收：在独立 harness 中以真实 HTTP 路由与临时库验证历史决定撤销回待复核、待确认合并提案撤销同时拒绝并重选后生成 `r2` 提案、在提案收件箱拒绝后撤销重选、独立页与已确认合并的锁定提示、刷新后状态保持，以及 390×844 视口无横向溢出。

## Alternatives considered

- **撤销独立页并删除已落盘页面/版本/Raw 来源** —— 与不可变版本和来源留痕冲突，v1 也没有删除知识页的反向批次；独立页继续作为不可撤销决定，落选。
- **合并提案被拒绝时自动清除决定，无需人工撤销** —— 决定是人的明确记录，收件箱拒绝提案不等于人已选择另一去向；保留显式撤销步骤，落选。
- **重选合并时复用被拒绝的批次 ID 并覆盖旧记录** —— 会破坏已拒绝批次的审计记录，且 `storeProposalUnlocked` 明确拒绝覆盖已有批次；改用 `r2`/`r3` 后缀，落选。
- **把可撤销状态只放在客户端按提案是否存在推断** —— 客户端需要区分「提案已被拒绝」与「合并已确认落盘」；由 Host 实时读取目标页证据并返回 `reopenable`，避免两侧规则漂移，落选。
- **撤销时删除待确认合并提案目录而不写拒绝记录** —— 丢失拒绝审计线，且与 `rejectWikiProposal()` 的统一出口不一致；复用拒绝接口，落选。

## Consequences

历史档案与未确认的合并决定现在可以安全退回待复核：待确认提案在撤销时同时被拒绝，已拒绝提案可在复核界面重新选择任意去向，再次合并会生成带 `r2` 后缀的新提案，已写出的 Raw 来源与证据 ID 保持稳定。独立知识页与已确认合并仍由不可变批次保护，不能从这里撤销；当前 IP 卡片库只读迁入清单与复核元数据已由[当前 IP 卡片库只读迁入清单与复核元数据](2026-12-22-card-library-migration-inventory.md)实现；旧 `file_link` 来源文件已由[旧 file_link 来源文件的有界只读核对](2026-12-22-file-link-content-check.md)提供扫描期核对；归档流导入目标库已由[旧工作台归档流导入目标库隐藏目录](2026-12-22-archive-stream-import.md)实现；决定文件仍是内部持久化文件，只做顶层结构校验；跨 Host 进程文件锁仍未实现（见 [TECH_DEBT.md](../../../docs/TECH_DEBT.md)）。

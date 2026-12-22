# Note: 旧工作台迁入复核与四种去向落盘

Status: implemented

## Problem

[重设计 §12](../../design/2026-12-22-ip-knowledge-redesign.md#12-从旧工作台和现有卡片库迁入)要求旧知识先形成来源归档，再按旧标签和来源逐条复核，并由人在「确认为独立知识页、合并到已有主题、仅保留为历史资料、暂缓处理」中明确选择去向；不允许自动通过全部，也不能静默合并同题异文或重复正文。

[只读迁移清单](2026-12-22-legacy-workbench-migration-inventory.md)已经能盘点两份活动旧库（2026-12-22 实测 242 个待复核条目、68 组同正文重复、721 个旧标签计数），但清单只能从 CLI 输出到目录，面板看不到，决定没有地方保存，四种去向也没有确定的落盘规则。若直接生成页面，会绕过证据核对、Raw 来源和待确认提案；若把草稿、召回日志或任务记忆混进知识页，则会把历史流误当知识。

## Decision

新增 [`src/host/wiki-migration.ts`](../../../src/host/wiki-migration.ts)，并在现有 `/dsh-ip-wiki` 前缀、`x-dsh-ip-wiki` 请求头和 `Sec-Fetch-Site` 守卫下增加三条 v1 路由：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/dsh-ip-wiki/wiki/migration` | 复核总览：进度计数、旧标签分组、来源库分组、条目摘要；未导入返回 404 |
| GET | `/dsh-ip-wiki/wiki/migration/entry?sha=…` | 单个条目的全部原始记录正文与当前决定，附 `proposal_pending` |
| POST | `/dsh-ip-wiki/wiki/migration/decide` | 按 `content_sha256` 记录一条去向：`independent / merge / history / defer` |

- **导入与存储**：`importLegacyMigrationInventory(root, inventory, { importedAt? })` 只把扫描结果写进 `.dsh-ip-wiki/migration/inventory.json`（`schema_version: 1`、`source_batch: mig_<12 位哈希>`、`imported_at` 与原始 `inventory`）；`source_batch` 由条目正文哈希集合确定性派生，同一清单重复导入是幂等空操作，已有决定时拒绝替换成另一份清单。`scripts/legacy-migration.ts` 新增可选 `--library <库根>`，扫描并导出归档后把同一份清单导入该库，输出 JSON 附 `library_import`。复核模块不打开任何 SQLite 文件。
- **决定存储**：每条决定写入 `.dsh-ip-wiki/migration/decisions.json`（`{ schema_version: 1, decisions: [...] }`），包含 `content_sha256`、`destination`、规范化 ISO `decided_at`，以及该去向产生的 `page_id` / `source_id` / `batch_id` / `proposal_id` / `target_id`。已落定的决定不能改成另一去向；重复提交同一去向返回已有决定；只有 `defer` 可以再次选择其他去向。决定文件和清单文件损坏时报 `WikiMigrationError`，路由返回 400。
- **分组与进度**：总览保留清单的最近使用排序，按旧标签与来源库各生成一组计数（`entry_count` / `pending_count`）。`pending` 包含未决定和暂缓条目，`decided` 只计独立页/合并/历史；`defer` 单列。旧标签仍只作检索与分组，不创建新标签目录项、不改写旧标签。
- **`independent`**：为旧条目写一份不可变 Raw 来源 `Raw/sources/src_mig<正文哈希前 24 位>/`：
  - `assets/original.md` 保存旧正文原字节，`extracted/content.txt` 是同一正文抽取文本，`source.yaml` 为 `source_type: note`、`origin.kind: review_export`、`confidentiality: confidential`（旧库作用域不明，按最严默认），`files[]` 声明的字节数与 SHA-256 由服务端计算。
  - 通过正常的 `commitWikiBatch()` 提交一条已确认的 `migration` 批次：新建 `kp_mig<同理 24 位>` 知识页，状态直接为 `available`，`scope` 为空的辖区/程序列表，证据引用旧正文全文并以 `start_char/end_char` 覆盖全文，`migration.original_records` 保留每份来源库记录（来源/task/session/review 时间、标签去重），批次和变更 ID 由正文哈希确定性派生。
  - 目标页已存在且字节相同则视为上次中断后的恢复，直接返回同一批次结果；已存在但内容不同报错，不覆盖。Raw 来源文件已存在且字节不同同样报错。
- **`merge`**：同样写一份上述 Raw 来源，但只生成 `status: pending`、`kind: migration`、`confidentiality: confidential` 的待确认提案（目标为已有知识页）：正文追加 `## <旧标题>` 与旧正文，证据追加同一份全文证据，页面 `confidentiality` 提升为 `confidential`，`migration.original_records` 追加旧记录，`updated_at` 记为决定时间；`Wiki/` 在提案确认前不变。目标必须是存在的知识页且状态不是 `archived` / `superseded`，页面已有同一证据 ID 时报错；已有的同 ID 待确认提案在内容一致时复用，不一致时报冲突。确认仍走普通提案确认与批次校验。
- **`history`**：只写决定记录；旧正文继续保留在迁移清单与外部归档中，不再进入待复核列表，也不生成 Wiki 页面。
- **`defer`**：只写决定记录；条目仍留在待复核分组并计入 `pending`，之后可改选其他去向。
- **界面与契约**：`src/shared/wire.ts` 导出三个路径与 URL 常量、`WIKI_QUERY.sha` 与 `wikiMigrationEntryUrl()`；[`parse.ts`](../../../src/shared/parse.ts) 逐字段解析总览、详情与决定结果；[`host-api.ts`](../../../src/client/host-api.ts) 增加 `fetchWikiMigration()`、`fetchWikiMigrationEntry()`、`decideWikiMigration()`；[`WikiPanel.tsx`](../../../src/client/WikiPanel.tsx) 侧栏增加「迁入复核」，提供分组下拉（全部 / 按来源库 / 按旧标签）、标题与旧标签筛选、带标记和决定状态的条目列表、旧库原文/原始记录/文件存在状态/用法统计、四个去向按钮、合并目标页下拉，以及待确认提案仍在时的「打开待确认提案」入口。详情返回的 `proposal_pending` 由 `readWikiProposal()` 实时判断，提案确认或拒绝后入口自动隐藏；后续补上的决定撤销、合并提案被拒绝后的重选与可撤销标记见[撤销迁入决定与合并提案被拒绝后的重选](2026-12-22-legacy-migration-reopen.md)。窄屏下长哈希与来源信息在面板内换行，390×844 无横向溢出。
- 不新增运行时依赖、配置字段、Schema 或旧工作台读取路径；`src/host/**` / `src/shared/**` 改动需要重启 Harness 才生效。

## 验收

- 全量门禁：`pnpm run check` 通过，882 项测试通过、7 项需本地模型或真库环境的评测跳过，所有 `src/**` 文件的行、分支、函数和语句覆盖率均为 100%；`pnpm run build` 成功。
- 新增 [`tests/wiki-migration.spec.ts`](../../../tests/wiki-migration.spec.ts) 10 项：导入幂等与替换保护、分组/进度/摘要、损坏文件报错、历史与暂缓决定及重新选择、独立页落盘与 Raw 来源/批次/版本/迁移记录、重试恢复与冲突、补齐时间戳、合并提案生成与确认、提案复用/冲突、非法目标与目标缺省迁移记录、真实扫描 SQLite 清单导入落盘。
- 路由与界面：[`wiki-routes.spec.ts`](../../../tests/wiki-routes.spec.ts) 覆盖三条路由的 404/405/400、决定请求字段校验与落盘；[`wiki-parse.spec.ts`](../../../tests/wiki-parse.spec.ts) 与 [`host-api.spec.ts`](../../../tests/host-api.spec.ts) 覆盖逐字段解析、错误点名与请求构造；[`wiki-panel.spec.tsx`](../../../tests/wiki-panel.spec.tsx) 覆盖分组筛选、搜索、详情、四去向、合并目标、通知、失败与加载状态。
- 真实旧库只读验收：该命令把两份旧库扫描并导入临时库根，得到 242 个待复核条目、721 个旧标签分组、来源库 `patent-workbench` 170 条与 `workbench` 139 条，`source_batch` 为 `mig_9aaf422bc5ac`；临时库只写出 `.dsh-ip-wiki/migration/inventory.json`，两份源 `.db` 的 SHA-256 前后一致。
- 真浏览器验收（独立 harness + 真实 HTTP 路由 + 临时库，ego-browser）：从首页进入「迁入复核」查看总览与条目，按来源库分组与标题筛选，打开条目核对旧库原文与两份来源记录；合并到已有主题生成待确认提案、在提案阅读器接受并确认写入，磁盘页面的证据与正文新增，确认后「打开待确认提案」入口消失；独立知识页直接落盘；暂缓后可重新选择历史资料；刷新后决定仍在；390×844 视口下 `main.iw-read` 与迁入复核容器均无横向溢出。此前一次性浏览器复测验出的长哈希溢出与已确认提案入口残留均已修复并复验。

## Alternatives considered

- **批量自动通过或自动确认全部条目** —— 设计明确禁止「自动通过全部」，旧条目缺新系统的范围、证据与保密判断；每条都要求人明确点选，独立页也只在该次确认后成为 `available`；落选。
- **独立知识页也只生成待确认提案，不进待确认页面不落盘** —— 设计写明「确认为独立知识页后可以直接成为可用知识并保留迁移来源」；独立页已走正常 `commitWikiBatch` 与 Raw 核验，人手点选即确认；落选。
- **历史资料生成 `archived` 页面** —— 会为只在归档里保留的历史记录制造 Raw 来源和页面文件，污染文档与关系；历史决定只留记录并可查旧归档；落选。
- **把旧标签自动写进 `Wiki/tags.yaml`** —— 旧标签须经标签中心比较与合并决定，自动写入会污染新标签目录且无法确定别名；复核只按旧标签分组，旧标签保留在迁移来源记录中；落选。
- **把决定存进 SQLite 或新建 Wiki 记录** —— 引入额外持久化来源和重建负担，且决定不是正式知识；两份 JSON 文件位于现有隐藏目录，删除即可重建；落选。
- **由 Host 直接按配置路径读旧库** —— 会新增配置字段并把只读 SQLite 扫描耦合进路由进程；沿用显式导入步骤，复核只读已导入清单；落选。
- **合并也直接写入目标页** —— 设计要求合并进入普通 Wiki 变更批次并比较正文差异；生成待确认提案并在提案阅读器确认；落选。
- **迁移默认使用较低保密等级** —— 旧条目的客户/案件信息未知，按数据模型「未知时最严」默认 `confidential`，合并时同步提升目标页与批次等级；落选。

## Consequences

旧工作台知识现在有完整的「只读扫描 → 显式导入 → 分组复核 → 四种去向落盘」链路：原始记录与旧标签不丢失，独立页和合并页都带有可核对 Raw 证据与迁移来源，历史与暂缓决定有记录，合并仍由普通提案确认写入。

边界与仍未做：后续已补上历史决定撤销、待确认合并提案撤销与合并提案被拒绝后的重选路径（见[撤销迁入决定与合并提案被拒绝后的重选](2026-12-22-legacy-migration-reopen.md)）；`independent` 已写页面与版本、`merge` 已确认落盘后仍不可撤销；提交或提案失败时已写出的 Raw 来源文件会作为合法来源留在库内，重试会复用，不会覆盖不同字节；决定文件是内部持久化文件，只做顶层结构校验；当前 IP 卡片库只读迁入清单与复核元数据已落地（见[当前 IP 卡片库只读迁入清单与复核元数据](2026-12-22-card-library-migration-inventory.md)）；旧 `file_link` 来源文件已由[旧 file_link 来源文件的有界只读核对](2026-12-22-file-link-content-check.md)提供扫描期核对；归档流导入目标库已由[旧工作台归档流导入目标库隐藏目录](2026-12-22-archive-stream-import.md)实现；跨 Host 进程文件锁仍未实现（见 [TECH_DEBT.md](../../TECH_DEBT.md)）。

2026-12-22 全面审阅加固后：迁入决定重试恢复独立页/待确认合并提案的原始内容与时间，同一合并条目改选不同目标被拒绝，合并提案的前后哈希取自同一份读取，清单与归档读入校验结构及正文哈希；见[审阅加固修复](2026-12-22-review-hardening.md)。

# Note: 旧工作台归档流导入目标库隐藏目录

Status: implemented

## Problem

[重设计 §12.2](../../design/2026-12-22-ip-knowledge-redesign.md#12-从旧工作台和现有卡片库迁入)要求旧工作台的草稿、召回日志与任务记忆分别作为归档历史、使用历史和案卷材料保存，不自动变成知识。[只读扫描与归档导出](2026-12-22-legacy-workbench-migration-inventory.md)已经把三类记录写成 CLI 输出目录的 `archive/*.jsonl`，但 `--library` 只把紧凑清单导入 `.dsh-ip-wiki/migration/inventory.json`；目标库本身不保留 331 份草稿、2,551 条召回日志和 9 条任务记忆，丢掉外部输出目录后就无法从库内追溯这些历史流，复核界面也看不到归档是否已导入。

## Decision

在 [`src/host/wiki-migration.ts`](../../../src/host/wiki-migration.ts) 增加 `importLegacyMigrationArchive(root, archive, { importedAt? })`，沿用 `.dsh-ip-wiki/migration/` 隐藏目录与 `exclusiveMigration` 串行化，不新增路由、依赖、Schema 或 Host 配置字段：

- **独立隐藏存储**：三类流写到 `.dsh-ip-wiki/migration/archive/drafts.jsonl`、`recall-logs.jsonl`、`task-memories.jsonl`，并写 `manifest.json`（`schema_version: 1`、`source_batch`、`imported_at`、`counts: { drafts, recall_logs, task_memories }`、`files: [{ path, bytes, sha256 }]`）。它们保持原始 JSONL，不进入 `Wiki/`、`Raw/`、提案或待复核知识条目。
- **与清单绑定**：导入前要求已经导入迁移清单，归档的 `source_batch` 取当前存储清单的批次；`readLegacyMigrationReview()` 仅在归档清单 `source_batch` 与当前清单一致时返回可选 `archive` 摘要（`source_batch`、`imported_at`、`draft_count`、`recall_log_count`、`task_memory_count`）。清单被替换成另一批次后，旧归档留在盘上但复核摘要不再展示，直到重新导入匹配归档。
- **幂等与保护**：相同 `source_batch` 且三个流文件的路径/字节数/SHA-256 与现有清单完全一致时重复导入直接返回已有结果（保留首次 `imported_at`）；内容不同且已有任意迁入决定（含暂缓）时拒绝替换并报「已有迁入决定，不能替换迁移归档」，没有决定时允许用新扫描结果替换。归档入参校验三个流都是数组且每行带非空 `database`，坏数据按流名与行号报错。
- **单一序列化来源**：[`src/host/legacy-migration.ts`](../../../src/host/legacy-migration.ts) 导出 `LEGACY_ARCHIVE_STREAM_FILES` 与 `legacyArchiveJsonLines()`，CLI 输出目录与目标库隐藏目录共用同一个文件名、JSONL 序列化与 `sha256:…` 计算；因此目标库归档文件与 `--out` 目录的同名文件逐字节一致，`manifest.json` 的哈希与 CLI 输出清单可互相核对。
- **CLI 与界面**：[`scripts/legacy-migration.ts`](../../../scripts/legacy-migration.ts) 在 `--library` 时先导入清单再导入归档，输出 JSON 新增 `library_archive_import`；[`src/shared/parse.ts`](../../../src/shared/parse.ts) 解析复核响应中可选的 `archive` 摘要并逐字段点名错误；[`src/client/WikiPanel.tsx`](../../../src/client/WikiPanel.tsx) 在迁入复核标题下显示「已导入归档流：草稿 N · 召回日志 N · 任务记忆 N · imported_at」，[`src/client/locales.ts`](../../../src/client/locales.ts) 补中英文文案。

## 验收

- 全量门禁：`pnpm run check` 通过，898 项测试通过、7 项需要本地模型或真库环境的评测跳过，全部 `src/**` 文件行、分支、函数和语句覆盖率均为 100%；`pnpm run build` 成功。
- [`tests/wiki-migration.spec.ts`](../../../tests/wiki-migration.spec.ts) 覆盖归档导入写入三个 JSONL 与带字节数/SHA-256 的 `manifest.json`、复核摘要计数、重复导入幂等且保留首次导入时间、无清单拒绝、坏归档结构与坏行逐项报错、无决定时可替换、有决定时拒绝替换、清单换批次后隐藏旧归档、坏归档清单逐字段报错与非法 JSON；真实临时 SQLite 扫描后导入归档并核对计数与复核摘要。
- [`tests/wiki-parse.spec.ts`](../../../tests/wiki-parse.spec.ts) 覆盖 `archive` 完整/缺省解析与坏对象/缺 `source_batch` 点名；[`tests/wiki-panel.spec.tsx`](../../../tests/wiki-panel.spec.tsx) 覆盖迁入复核中的归档流计数与导入时间展示。
- 真实双库只读验收：`scripts/legacy-migration.ts --database patent-workbench=… --database workbench=… --out /tmp/… --library /tmp/…` 输出 `library_import.entry_count = 242`、`library_archive_import = { draft_count: 331, recall_log_count: 2551, task_memory_count: 9 }`、同一 `source_batch: mig_9aaf422bc5ac`；目标库 `archive/` 三个文件的 SHA-256 与 `--out` 同名文件及目标库 `manifest.json` 全部一致（2,237,059 / 3,031,823 / 24,039 字节）；两份源 `.db` 的 SHA-256 前后不变。
- 真浏览器验收（独立 harness、真实 HTTP 路由、临时库由上述 CLI `--library` 导入，`ego-browser`）：打开迁入复核可见 `已导入归档流：草稿 331 · 召回日志 2551 · 任务记忆 9 · 2026-12-22T14:05:54.476Z` 且原有未处理 242 计数正常；390×844 视口 `docScrollWidth = rootScrollWidth = 390`，无元素超出视口。

## Alternatives considered

- **把三类归档记录塞进 `inventory.json`** —— 会让复核总览响应从约 2.3 MB 进一步膨胀，每次读复核都解析几千条历史日志；改为独立 JSONL 与摘要计数，落选。
- **把草稿、召回日志或任务记忆转成知识页/提案** —— 重设计要求它们分别作为归档历史、使用历史和案卷材料保存，转成知识会污染待复核队列，落选。
- **只保留 CLI `--out` 目录的归档文件** —— 外部输出目录是临时验收产物，目标库自身无法追溯旧草稿与召回历史，也无法在面板里确认导入状态；改为写进目标库隐藏归档目录，落选。
- **每次导入清单都覆盖归档或反之** —— 已有迁入决定后归档应保持与当时核对的历史一致；采用“幂等复用 + 有决定时拒绝替换 + 清单批次不匹配时隐藏摘要”的规则，落选覆盖方案。
- **新增 HTTP 路由让面板浏览全部归档原始行** —— 2,551 条召回日志与 331 份草稿会带来较大的按需分页/检索设计，当前只需确认导入结果与计数；先在既有 `/wiki/migration` 响应附带摘要，完整浏览与按库内文件再导出后来在[归档流分页浏览与按库内文件再导出](2026-12-22-archive-stream-browse-export.md)落地。
- **导入归档时自动补导清单或把归档附在清单请求体** —— 会把两个独立隐藏文件写入混成一个事务接口，CLI 已经按顺序调用两个明确函数；保持分离与各自幂等，落选。

## Consequences

目标库现在同时保留紧凑复核清单与草稿/召回日志/任务记忆原始归档流，离开 CLI 输出目录后仍能核对历史流的字节数与哈希，迁入复核顶部直接显示三类归档计数与导入时间。归档与当前清单批次绑定：清单换批次后旧归档不会被自动删除，但复核摘要会隐藏，重新导入匹配批次后恢复显示；已有迁入决定后归档内容冻结。归档流的分页浏览与按库内文件再导出后来已在[归档流分页浏览与按库内文件再导出](2026-12-22-archive-stream-browse-export.md)落地；仍未做：模型辅助建议、把完整卡片元数据写入页面 Schema、`independent` 与已确认合并撤销、跨 Host 进程文件锁（见 [TECH_DEBT.md](../../TECH_DEBT.md)）。

2026-12-22 全面审阅加固后：归档清单与清单结构严格校验，重复导入会校验并修复库内损坏归档，`source_batch` 由整份清单摘要派生；见[审阅加固修复](2026-12-22-review-hardening.md)。

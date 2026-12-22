# Note: 旧工作台只读迁移清单与归档导出

Status: implemented

## Problem

[重设计 §12](../../design/2026-12-22-ip-knowledge-redesign.md#12-从旧工作台和现有卡片库迁入)要求先把旧工作台知识形成来源归档，再以待复核条目进入新 Wiki，并完整保留正文、旧标签、旧 ID、旧类型、时间与来源库。旧工作台有两份都在活动的 SQLite 数据库：2026-12-22 只读清点为 173 条与 139 条知识、242 条不同正文、68 组同正文重复（共 138 条原始记录），另有 331 份任务草稿（其中 310 份知识草稿）、2,551 条召回记录和 9 条任务记忆。不能任选一份作为最新版本覆盖另一份，也不能把人读的清单和原始归档混在目标库里。

之前迁移只有设计原则，没有可重复执行的只读提取工具；手工查库无法同时保住两份库的原始差异、旧标签与使用历史，也容易把草稿、召回日志或任务记忆误当知识迁入。

## Decision

新增 [`src/host/legacy-migration.ts`](../../../src/host/legacy-migration.ts) 与 [`scripts/legacy-migration.ts`](../../../scripts/legacy-migration.ts)，只读扫描调用方显式传入的旧工作台数据库并把结果写到调用方指定的输出目录，不使用任何默认路径、不写入目标 IP-wiki 库、不生成 v1 提案或页面，也不新增 Host 路由、配置字段或运行时依赖（使用 Node 内置 `node:sqlite`）：

- **只读打开与显式来源**：`scanLegacyMigration({ databases, generatedAt? })` 要求至少一个 `{ name, path }`，名称与路径去空白后不能为空、名称不能重复。每个数据库用 `DatabaseSync(path, { readOnly: true })` 打开，按显式列清单读取 `knowledge_entries`、`knowledge_recall_log`、`task_drafts`、`task_memories`；打不开或不匹配预期表/列时抛 `LegacyMigrationError` 并点名来源。
- **原始记录按正文分组**：知识条目按 `content_md` 的精确 UTF-8 SHA-256（`sha256:…`）归为一个待复核条目，`originals[]` 保留每条来源记录的全部旧字段：`database`、`id`、`kind_code`、`title`、`content_md`、解析后的 `tags`、原始 `tags_json`、来源 task/session/review、`created_at`/`updated_at`、`superseded_by_id`、`valid_until`、`matter_id`、`file_link` 与 `usage`。同一正文在多个来源库出现时只形成一个规范条目，但所有来源记录原样保留；规范标题取该组 `updated_at` 最新的原始记录，条目 `tags` 是原始标签的去重排序并集，不改写旧标签。
- **不静默合并的标记**：每个条目带 `flags`：`duplicate_content`（同一正文有多个原始记录）、`same_title_different_content`（规范化标题相同但正文哈希不同）、`missing_source_file`（任一 `file_link` 当前不存在）、`case_bound`（有 `matter_id`）、`superseded`（有 `superseded_by_id`）、`time_bounded`（有 `valid_until`）。文件链接保留路径与 `present` / `missing` 状态，不尝试恢复或猜测；扫描期另做有界只读文件核对（见[旧 file_link 来源文件的有界只读核对](2026-12-22-file-link-content-check.md)）。`duplicate_content_groups` 与 `same_title_groups` 单独列出，供后续复核界面直接使用。
- **旧使用统计**：从 `knowledge_recall_log.hits_json` 与 `cited_ids_json` 按记录 ID 聚合每份来源内的召回/引用次数和最近时间（每行同一 ID 只计一次）；规范条目汇总各来源的 `hit_count` / `cited_count` 与最晚 `last_used_at`。待复核条目按最近使用时间、最近更新时间、标题、正文哈希依次降序/升序排列，模型置信度不参与排序。
- **数据问题只告警**：`tags_json` 或多条召回日志的 JSON 畸形、非数组或元素类型不符时，不丢弃原始行，也不中断整次扫描；在 `warnings[]` 记录来源、记录 ID、代码 `invalid-tags` / `invalid-usage` 与消息，解析失败的字段按空数组参与索引，但原始 `tags_json` / `hits_json` / `cited_ids_json` 仍在原始归档中保留。
- **历史流与知识分开**：`task_drafts`、`knowledge_recall_log`、`task_memories` 的全部行按来源库归入 `archive.drafts`、`archive.recall_logs`、`archive.task_memories`，不进入待复核条目；每份来源汇总记录总条目数、不同正文数、草稿总数、知识草稿数（`kind_code: knowledge`）、已放弃草稿数（`status_code: abandoned`）、召回日志数与任务记忆数。旧标签只生成 `tag_summaries` 计数，不自动合并或改名。
- **归档导出**：`writeLegacyMigrationArchive(scan, outDir)` 写出 `inventory.json`、`archive/drafts.jsonl`、`archive/recall-logs.jsonl`、`archive/task-memories.jsonl` 与 `manifest.json`；`manifest.json` 记录每个文件的相对路径、UTF-8 字节数与 `sha256:…` 哈希、四类计数和生成时间。CLI 用法为：

  ```sh
  tsx scripts/legacy-migration.ts \
    --database patent-workbench=/path/to/patent-workbench.db \
    --database workbench=/path/to/workbench.db \
    --out /tmp/ip-wiki-migration
  ```

- **测试**：[`tests/legacy-migration.spec.ts`](../../../tests/legacy-migration.spec.ts) 用真实临时 SQLite 数据库覆盖双库合并、原始记录/使用统计/归档保留、只读前后源文件哈希不变、同题异文与排序、畸形 JSON 告警、无效来源/缺库/缺表报错、空库与空归档导出。

## 验收

- 全量 Vitest：863 项通过，7 项需要本地模型或真库环境评测跳过；`tests/legacy-migration.spec.ts` 新增 5 项测试，`src/host/legacy-migration.ts` 的行、分支、函数和语句覆盖率均为 100%。
- `tsc --noEmit` 与 type-aware `oxlint --deny-warnings` 通过；未新增依赖、Host 路由、Schema 或 Client 契约。
- 用 CLI 对真实旧工作台两份数据库做只读验收：输出到临时目录 `/tmp/ip-wiki-migration-acceptance`，清点为 `patent-workbench` 173 条/170 个不同正文/176 份知识草稿/5 份已放弃草稿/775 条召回/4 条任务记忆，`workbench` 139 条/139 个不同正文/134 份知识草稿/5 份已放弃草稿/1,776 条召回/5 条任务记忆；合并后 242 个待复核条目、68 组同正文重复（覆盖 138 条原始记录）、0 组同题异文、721 个旧标签计数、0 条告警；归档写出 331 条草稿、2,551 条召回日志、9 条任务记忆，`manifest.json` 的 `entries/drafts/recall_logs/task_memories` 计数和 4 个文件哈希与 shell 重读一致。
- 运行前后两份 `.db` 的 SHA-256 完全一致（数据库与 WAL 内容未改）；SQLite 只读连接会触碰两份库的 `-shm` 共享内存索引文件时间戳，这是 WAL 模式读取的正常副作用，不改变知识数据。目标 IP-wiki 库未参与本次运行，也没有被写入。

## Alternatives considered

- **把 `workbench.db` 当作最新版本、忽略另一份库** —— 两份库都在活动，条目计数与内容不同（139 条与 173 条、仅 242 个不同正文）；忽略任一份会丢失其独有记录、旧标签或时间，也会掩盖两份库的差异；改为双源并列保留；落选。
- **按正文去重后直接生成 v1 知识页或提案** —— 迁移设计要求先形成来源归档、再由人按四种去向逐条复核；旧条目还缺新系统的 `scope`、证据与保密判断，直接生成会制造未经核对的正式知识；本步只产出待复核清单与归档；落选。
- **把草稿、召回日志与任务记忆也作为知识条目迁入** —— 它们分别是归档历史、使用历史和案卷材料，不是知识；混在一起会污染待复核队列；改为独立 JSONL 归档流；落选。
- **遇到畸形标签或日志 JSON 就中止整次扫描** —— 一条坏记录会挡住其余 300 多条知识，迁移无法继续；改为保留原始行并写入告警；落选。
- **引入第三方 SQLite 包或先把数据库复制成 JSON 再读** —— Node 内置 `node:sqlite` 已满足只读访问，不需要新增运行时依赖；复制数据库会增加陈旧副本与磁盘开销；落选。
- **把扫描结果直接写进目标库或立刻接 HTTP/面板** —— 会新增 `Wiki/` / `.dsh-ip-wiki/` 写入路径和 Host/Client 契约，而迁入复核界面、四种去向与落盘规则还未定清；本步输出到用户指定目录；落选。

## Consequences

旧工作台两份活动数据库现在可以被同一命令只读盘点，原始条目、正文差异、旧标签、使用统计、草稿、召回日志与任务记忆都不会在提取阶段丢失；输出目录的 `inventory.json` 可继续为迁入复核界面供数（复核与四种去向落盘已由[旧工作台迁入复核与四种去向落盘](2026-12-22-legacy-migration-review.md)实现），`manifest.json` 可在不重读源库的情况下核对归档字节。扫描本身仍保持 `review_state: pending`，不确认、合并或写入目标库。

当前 IP 卡片库只读迁入清单与复核元数据已由[当前 IP 卡片库只读迁入清单与复核元数据](2026-12-22-card-library-migration-inventory.md)实现；旧 `file_link` 来源文件已由[旧 file_link 来源文件的有界只读核对](2026-12-22-file-link-content-check.md)补上有界只读核对（大小、哈希与文本预览）；归档流导入目标库已由[旧工作台归档流导入目标库隐藏目录](2026-12-22-archive-stream-import.md)实现；仍未做：模型辅助建议；只读连接对 `-shm` 时间戳的触碰也仍是 SQLite WAL 模式的边界（见 [TECH_DEBT.md](../../TECH_DEBT.md)）。

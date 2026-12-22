# Note: 当前 IP 卡片库只读迁入清单与复核元数据

Status: implemented

## Problem

[重设计 §12](../../design/2026-12-22-ip-knowledge-redesign.md#12-从旧工作台和现有卡片库迁入)要求当前 IP 卡片库先保持只读原样，已有已确认卡片作为优先整理对象，每条内容经过同样的复核流程形成或更新主题页。2026-12-22 只读统计显示当前卡片库有 1,153 张卡片（129 张已确认、961 张草稿、63 张已废弃），但[旧工作台只读迁移清单](2026-12-22-legacy-workbench-migration-inventory.md)只扫描两份 SQLite 数据库；卡片库的路径、类型、状态、领域、概念、置信度/质量、来源和旧关系既进不了复核清单，也无法在迁入复核里逐条选择四种去向。

## Decision

扩展 [`src/host/legacy-migration.ts`](../../../src/host/legacy-migration.ts) 的扫描入口，使卡片库作为只读来源进入同一份迁移清单，不新增运行时依赖、路由、配置字段或 Schema：

- **扫描入口**：`LegacyMigrationOptions` 增加 `cardLibraries?: LegacyCardLibrary[]`（`{ name, root }`），`databases` 改为可选；两者至少提供一个。`scripts/legacy-migration.ts` 增加 `--card-library <名称>=<卡片库根>`，可与 `--database` 组合，也可单独扫描卡片库。校验名称非空且跨数据库/卡片库不重复，根目录必须存在且是目录；`cards/` 缺失按空卡片库处理。
- **只读读取**：递归读取 `<root>/cards/**/*.md`（忽略非 `.md` 文件），用现有 frontmatter 子集解析器读取字段，正文保留 frontmatter 之后的原文（仅去掉分隔用的首个换行）。每个卡片生成一条 `LegacyMigrationEntryOriginal`：`database` 为卡片库名称，`id` 取 `id` 或相对路径，`kind_code` 取卡片类型（未知或缺省为 `unknown` 并写 `invalid-card` 告警），`title` 依次回退 frontmatter `title`、正文一级标题、文件名，`content_md` 为正文，`tags` 由 `domain_l1`、`domain_l2`、`concept` 去重派生，`tags_json` 为同一数组的 JSON，`file_link` 来自 `source.path` 的本地存在状态与有界只读文件核对（见[旧 file_link 来源文件的有界只读核对](2026-12-22-file-link-content-check.md)），`superseded_by_id` 来自 `superseded_by`，使用统计为零。`status` 通过 `asCardStatus` 归一化为 `confirmed` / `draft` / `deprecated`。
- **卡片元数据**：`LegacyMigrationEntryOriginal` 新增可选 `card?: LegacyCardRecord`，保留原卡片相对路径、类型、状态、领域、概念、辖区、置信度、质量、版本、生成方式、来源字段（`kind`/`path`/`quote`/`retrieved_at`）、`wiki_path`、`related_concepts`、`law_refs`、`wiki_links`、`from_id`、`superseded_by` 与 `needs_review`。来源摘要新增可选 `kind: 'card_library'` 与 `card_status_counts`；旧工作台来源的摘要字段保持不变。
- **归并与排序**：正文哈希与旧工作台共用同一分组逻辑，同一正文可同时归并工作台记录和卡片原始记录，并沿用 `duplicate_content`、`same_title_different_content`、`missing_source_file`、`superseded` 等标记。条目排序先放含已确认卡片的条目，再沿用最近使用时间、更新时间、标题和哈希。
- **复核视图与界面**：`readLegacyMigrationReview()` 的条目摘要新增 `card_statuses`（从原始记录卡片状态去重排序）；详情直接返回原始记录的 `card`。`shared/parse.ts` 新增 `parseLegacyCard()` 与 `invalid-card` 告警码；`WikiPanel.tsx` 列表行显示卡片状态芯片（已确认卡/未确认卡/已废弃卡，未知状态原样显示），详情显示卡片路径、类型、状态、领域、概念、置信/质量与旧关系；窄屏下迁移条目行与来源路径芯片自动换行。
- **四种去向不变**：独立页与合并仍从卡片正文写不可变 Raw 来源并经既有批次/提案流程落盘，`migration.original_records` 保持既有字段；完整卡片元数据保留在迁移清单与 CLI 归档输出中。决定撤销与合并重选规则沿用[撤销迁入决定与合并提案被拒绝后的重选](2026-12-22-legacy-migration-reopen.md)。

## 验收

- 全量门禁：`pnpm run check` 通过，892 项测试通过、7 项需本地模型或真库环境的评测跳过，所有 `src/**` 文件的行、分支、函数和语句覆盖率均为 100%；`pnpm run build` 成功。
- 新增 [`tests/legacy-migration.spec.ts`](../../../tests/legacy-migration.spec.ts) 2 项：临时卡片库的完整/最小/废弃/未知类型/无 frontmatter 卡片扫描，覆盖元数据、缺省回退、`invalid-card` 告警、确认卡优先排序、重复正文、标签计数与源目录未变；工作台与卡片库同正文跨来源归并。另补卡片库来源校验（空名称/根、重复名称、缺失目录、非目录）。
- [`tests/wiki-migration.spec.ts`](../../../tests/wiki-migration.spec.ts) 覆盖真实扫描的卡片库清单导入、复核 `card_statuses`、详情卡片元数据与独立页落盘；[`tests/wiki-parse.spec.ts`](../../../tests/wiki-parse.spec.ts) 覆盖卡片元数据完整/缺省解析、`invalid-card` 告警码与坏 `card` 逐段点名；[`tests/wiki-panel.spec.tsx`](../../../tests/wiki-panel.spec.tsx) 覆盖卡片状态芯片、完整与最小卡片元数据展示以及未知状态原样显示。
- 真实卡片库只读验收：对 `/Users/xujian/projects/LLM-wiki-card` 运行 `--card-library card-library=<卡片库根>`，得到 1,153 个待复核条目（129 已确认、961 草稿、63 已废弃）、1,000 个旧标签分组、0 条告警、67 条同题异文标记、4 条来源缺失标记与 63 条替代标记；扫描并导入临时库前后卡片库文件哈希一致，临时复核总览为 1,153 条与来源分组 `card-library` 1,153 条。
- 真浏览器验收（独立 harness 取真实扫描条目的已确认/草稿/已废弃三张卡片，真实 HTTP 路由 + 临时库）：列表显示状态芯片与来源/旧标签分组，标签分组筛选与搜索生效，详情显示卡片路径、类型、状态、领域、概念、置信/质量、旧关系与来源路径状态；390×844 视口修复了新增芯片与长来源路径造成的横向溢出，复测 `readerScrollWidth === readerClientWidth === 390`、`docScrollWidth === 390`。

## Alternatives considered

- **为卡片库单独建一套清单格式与复核界面** —— 会复制分组、四去向、撤销与落盘规则，两套呈现容易漂移；沿用同一份清单与复核界面，只增加可选卡片元数据，落选。
- **把卡片元数据写入迁移页面的 `migration.original_records`** —— 需要扩展 v1 Schema 与跨记录校验；当前完整元数据保留在迁移清单与归档输出中，页面迁移记录保持既有契约，落选。
- **跳过缺类型或无 frontmatter 的卡片** —— 会静默丢失潜在内容；保留为 `kind_code: unknown` 并写 `invalid-card` 告警，由复核人判断，落选。
- **把卡片状态混入旧标签分组** —— 无法区分业务标签与流程状态；新增显式 `card_statuses` 字段与芯片，落选。
- **按旧卡片已确认状态自动通过或直接生成知识页** —— 设计明确要求人工逐条选择去向；扫描只把已确认卡片排在前面，仍由人决定，落选。

## Consequences

当前 IP 卡片库现在可以只读扫描、显式导入临时或目标库，并在既有「迁入复核」界面按来源、领域/概念分组逐条复核和落盘；卡片路径、类型、状态、来源与旧关系随清单完整保留，卡片库本身未被修改。归档流导入目标库已由[旧工作台归档流导入目标库隐藏目录](2026-12-22-archive-stream-import.md)实现；仍未做：把完整卡片元数据写入迁移批次/页面 Schema（旧 `file_link` 来源文件核对已由[旧 file_link 来源文件的有界只读核对](2026-12-22-file-link-content-check.md)提供）；当前卡片库在切换主入口前继续只读，`independent` 与已确认合并仍不可撤销，跨 Host 进程文件锁仍未实现（见 [TECH_DEBT.md](../../../docs/TECH_DEBT.md)）。

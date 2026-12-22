# Note: 以可恢复提交写入 Wiki 批次

Status: implemented

## Problem

v1 数据契约已经能判断单条记录和跨文件引用是否成立，但还没有入口把一份人工确认的批次从提议写到磁盘。若直接逐文件覆盖，正文文件、不可变版本和批次记录之间没有共同边界：中途退出可能留下新正文配旧标签/关系校验、没有版本的历史，或已经显示但无法追溯的决定。仅把文件逐个临时改名也不能让多个文件共同原子生效。

## Decision

[`wiki-store.ts`](../../../src/host/wiki-store.ts) 提供 `commitWikiBatch()`、`readWikiSnapshot()` 和 `recoverPendingBatchCommits()`；根入口 [`src/index.ts`](../../../src/index.ts) 导出批次入口与 `currentSchemaSnapshot()`。当前不接 HTTP 或界面，只供后续 Host 服务调用。

提交先验证批次本身：必须是 `committed`，`schema_snapshot` 必须等于随包发布的数据 Schema 文件哈希；关键变化必须有每项决定，拒绝项不提交，低风险项可由整批确认接受。服务端按前后记录差异重算风险等级：新建页面、状态、保密等级、范围、证据、非一般关联关系和正文变化必须标为 `key`；声明为 `low` 而重算为关键变化的批次在落盘前报 `risk-understated` 拒绝。服务端同时核对 `action` 与实际差异：`retitle` 只能改标题、别名和时间，`tag_change` 只能改标签和时间，`relation_change` 只能改关系和时间，`archive` 必须把状态改为 `archived`，不符报 `action-mismatch`。每份 after Markdown 先做 frontmatter/YAML 解析和单记录 JSON Schema 校验，再与应用后的完整 `ModelSnapshot` 一起跑 `validateModelSnapshot()`。正文 ID、确认后的文件字节哈希、当前 before 哈希、批次保密等级（覆盖页面与批次引用的来源）和 Raw 来源引用都在落盘前核对。提交 `available` 页面时还会调用 [`traceability.ts`](../../../src/host/traceability.ts) 核对 Raw 资产的字节数与 SHA-256，确认引文逐字出现在来源的抽取文本中，并按 locator 核对页码、章节、段落、字符范围或网页锚点（`web_anchor` 按保存的 HTML 快照核对，见[以保存的 HTML 快照核对 web_anchor 证据定位](2026-12-22-wiki-web-anchor-html-snapshot.md)）；核对失败报 `evidence-unverified` 并拒绝落盘。抽取文本约定见[数据模型](../../design/2026-12-22-ip-knowledge-data-model.md)。

通过校验后，提交先写不可变页面版本（按页面 ID 与精确内容哈希确定 `rv_…`），再把新正文、前版备份和批次记录暂存到 `.dsh-ip-wiki/transactions/<batch_id>/`，最后写恢复日志。正文替换可以重试；只要批次记录还没有以正确哈希出现在 `.dsh-ip-wiki/batches/<batch_id>.json`，失败或中断就恢复前版并删除本批新建页。批次记录最后出现并作为提交标记；写入前会重新校验暂存批次文件与日志哈希，不一致就回滚；它存在时，恢复只补完剩余写入。恢复日志里的每个路径都必须是库内相对路径：绝对路径、`..`、空段、`.` 段或反斜杠在恢复前报 `invalid-journal`，不会触碰库外文件。日志、暂存文件或正被恢复的页面出现无法识别的字节时，恢复报 `recovery-conflict` 并停止，不覆盖手工修改。

[`record-runtime.ts`](../../../src/host/record-runtime.ts) 直接读取发布的 `schemas/ip-wiki-records.v1.schema.json`，用 Ajv 2020-12 与 `ajv-formats` 编译同一契约，用 `yaml` 解析标准 YAML；没有另写一套字段校验。三个库因此从开发依赖改为 Host 运行时依赖，`schemas/` 纳入发布文件，Client 仍为单文件且不引用它们。

[`wiki-store.spec.ts`](../../../tests/wiki-store.spec.ts) 只在临时库上验证正常提交、逐项拒绝、失败回滚、提交后恢复、未知手工修改冲突和版本不可改；[`package-runtime.spec.ts`](../../../tests/gates/package-runtime.spec.ts) 真实构建、打包、解包后执行 Host，并删除解包副本中的 Schema 作为负控制。

## Alternatives considered

- **在一个进程内依次覆盖正文、版本和批次文件，出错后靠 Git 或备份手找** —— 崩溃点前后没有统一提交标记，也无法判断哪组文件属于同一次确认；落选。
- **等索引或 SQLite 成功后再回滚正文** —— 索引是可重建数据，不能决定知识是否已确认；确认后的正文先成立，索引失败只标记过期并重建；落选。
- **恢复时总是前滚到新内容** —— 批次记录尚未写成时用户还没有一份完整提交，擅自补完会把失败回执变成知识变更；当前只在前滚标记存在时补完，其余恢复前版；落选。
- **把解析和校验包进 Host 构建产物，或另写 JSON/YAML 校验器** —— 包体更大且可能形成第二套契约；普通 Host 运行时依赖和发布原 Schema 更直接；落选。
- **本期同时支持多个 Host 进程共享同一库** —— 需要跨进程锁、租约和失效进程判定，超出“个人本机、一个 Host”的第一期；当前只在单进程内串行，并在架构约束与数据模型里明示；落选。

## Consequences

批次确认现在有确定性的提交前门禁、逐字节不可变版本、可重试日志和保守恢复。待确认提案层见[待确认提案与批次确认分流](2026-12-22-wiki-proposal-inbox.md)，标签目录批次见[以确认批次原子写入标签目录](2026-12-22-wiki-tag-catalog-batch.md)，HTTP 入口见[以受守卫的 /wiki/* HTTP 路由暴露 v1 快照与提案](2026-12-22-wiki-http-routes.md)。提交 `available` 页面与每次读取都会核对 Raw 资产和抽取文本；读取时源文件缺失、字节/哈希变化、引文缺失或 locator 不一致只在返回值中把 `available` 页面和来源摘要派生为 `needs_review`，不改写磁盘，恢复源文件后重新核对可回到 `available`。locator 支持页码、章节、段落和字符范围；网页锚点随后已按保存的 HTML 快照核对（见[以保存的 HTML 快照核对 web_anchor 证据定位](2026-12-22-wiki-web-anchor-html-snapshot.md)）。目标页面在批次提交后仍使用原路径；新建页面落在 `Wiki/pages/<kp_id>.md` 或 `Wiki/sources/<ss_id>.md`。索引重建、智能体生成批次、旧工作台迁入复核/落盘和界面接线仍未实现（旧工作台只读迁移清单与归档导出随后已落地，见[旧工作台只读迁移清单与归档导出](2026-12-22-legacy-workbench-migration-inventory.md)）；模型路由与检索/工具结果按保密等级过滤暂时不实施。

每次读取 v1 快照都会检查未完成提交，因此调用方必须使用 `readWikiSnapshot()`，不能自行扫描目录后跳过恢复。Raw 在该入口只读；同一库的多 Host 进程并发写仍由第一期范围排除。

2026-12-22 全面审阅加固后：提案写入口先恢复未完成提交，字段比较改为规范化结构比较并保护 `migration` 字段，恢复日志校验空 `commit`，确认后清理失败不再误报，读取时来源清单不可读/`scope` 不确定或过期派生 `needs_review` 且 Raw 核对使用单次读取缓存；见[审阅加固修复](2026-12-22-review-hardening.md)。

# Note: 归档流分页浏览与按库内文件再导出

Status: implemented

## Problem

[旧工作台归档流导入目标库隐藏目录](2026-12-22-archive-stream-import.md)已经把草稿、召回日志和任务记忆写入 `.dsh-ip-wiki/migration/archive/`，面板只显示三类计数与导入时间。复核人无法在库内查看这些归档记录的原文；离开 CLI `--out` 输出目录后，也没有办法把目标库保存的三个 JSONL 与清单再导出成一份可核对的副本。三类流真实规模是 331 份草稿、2,551 条召回日志和 9 条任务记忆，一次全量返回会给复核总览带来很大的响应体。

## Decision

在 [`src/host/wiki-migration.ts`](../../../src/host/wiki-migration.ts) 增加按库内文件读取的分页器与导出函数，路由沿用现有受守卫 `/wiki/*` 前缀，CLI 增加导出模式，面板在迁入复核里提供分页浏览：

- **分页读取与完整性核对**：`readLegacyMigrationArchivePage(root, stream, { offset?, limit? })` 接受 `drafts` / `recall_logs` / `task_memories`，默认偏移 0、分页大小 25、上限 100（`LEGACY_MIGRATION_ARCHIVE_DEFAULT_LIMIT` / `LEGACY_MIGRATION_ARCHIVE_MAX_LIMIT`）。读取时按 `manifest.json` 找到对应流文件，核对文件存在、字节数、精确字节 SHA-256、行数与清单 `counts` 一致，并逐行解析 JSON 确认每行都是带非空 `database` 的对象；不一致分别报清单缺文件、文件缺失、文件与清单不一致、计数不一致、非有效 JSONL 或第 N 行缺少来源库。未导入清单返回 `undefined`；尚未导入归档或归档批次与当前清单不一致时报错，避免把旧批次流当成当前清单的归档。
- **浏览器行与原始 JSON**：每行归一成 `{ database, id, headline, meta, body, raw }`，`raw` 保留该 JSONL 行的精确文本，面板可展开查看完整 JSON。草稿显示 `kind_code`/`status_code`、时间与 `payload_json`；召回日志显示 `trigger_code`、时间/命中/注入/跳过原因与 `query`；任务记忆显示 `kind`/`task_id`、时间与 `content`。
- **按库内文件再导出**：`exportLegacyMigrationArchive(root, outDir)` 使用同一核对逻辑验证三条流后，把库内 `drafts.jsonl`、`recall-logs.jsonl`、`task-memories.jsonl` 与 `manifest.json` 逐字节写到输出目录并返回摘要与文件清单；不读取源 SQLite 数据库。CLI 增加 `--library <IP-wiki库根> --export-archive <导出目录>` 导出模式，与扫描模式互斥（扫描模式仍要求来源参数与 `--out`），输出 `{ library_archive_export: … }`。
- **只读 HTTP 路由**：新增受守卫 GET `/dsh-ip-wiki/wiki/migration/archive?stream=…&offset=…&limit=…`（路径、URL、查询参数名与构造器在 [`src/shared/wire.ts`](../../../src/shared/wire.ts)）。`stream` 必填且只接受三种值；`offset` 缺省 0、必须是非负整数；`limit` 复用现有正整数解析并按 50 封顶；未导入清单 404，校验或核对失败 400，其他方法 405。没有新增路由前缀、守卫头或 Host 配置字段。
- **Client 与面板**：`fetchWikiMigrationArchive()` 经共享 URL 构造器读取并用 `parseLegacyMigrationArchivePage()` 逐字段解析（缺判别字段或坏枚举报错并点名段）；[`WikiPanel.tsx`](../../../src/client/WikiPanel.tsx) 在迁入复核归档摘要下增加「浏览归档流」区域，可在草稿/召回日志/任务记忆间切换、上一页/下一页翻页（切换流重置到第一页）、查看归一字段与「查看原始 JSON」，中英文案在 [`locales.ts`](../../../src/client/locales.ts)，窄屏换行与滚动样式在 [`styles.ts`](../../../src/client/styles.ts)。

## 验收

- 全量门禁：`pnpm run check` 通过，904 项测试通过、7 项需要本地模型或真库环境的评测跳过，全部 `src/**` 文件行、分支、函数和语句覆盖率均为 100%；`pnpm run build` 成功；`pnpm run verify:docs` 通过。
- [`tests/wiki-migration.spec.ts`](../../../tests/wiki-migration.spec.ts) 覆盖三种归档流的分页与归一字段、默认页大小与越界偏移、空流、非法流/偏移/分页大小、未导入清单/未导入归档/批次不一致、清单缺文件、文件缺失、字节数不一致、同长度哈希不一致、计数不一致、非 JSONL 与缺少来源库逐项报错；导出函数覆盖四个文件逐字节一致、嵌套输出目录、未导入清单/未导入归档/批次不一致与文件被篡改拒绝。
- [`tests/wiki-parse.spec.ts`](../../../tests/wiki-parse.spec.ts) 覆盖归档页完整/缺省解析与坏对象、缺 `source_batch`、坏流名、行缺来源库逐段点名；[`tests/wiki-routes.spec.ts`](../../../tests/wiki-routes.spec.ts) 覆盖 404/400/405、三种流、默认与封顶分页、非法流/偏移/limit 与错误透传；[`tests/host-api.spec.ts`](../../../tests/host-api.spec.ts) 与 [`tests/client-entry.spec.tsx`](../../../tests/client-entry.spec.tsx) 覆盖 URL 构造与注入方法；[`tests/host-entry.spec.ts`](../../../tests/host-entry.spec.ts) 经真实处理函数确认新路由已接线；[`tests/wiki-panel.spec.tsx`](../../../tests/wiki-panel.spec.tsx) 覆盖三种流切换、原始 JSON 展示、30 行翻页、空流、加载/失败态与英文文案。
- 真实双库只读验收：`--database patent-workbench=… --database workbench=… --out /tmp/… --library /tmp/…` 导入 242 条目与 331/2,551/9 三流，`source_batch: mig_9aaf422bc5ac`；随后仅以 `--library … --export-archive /tmp/…` 再导出，返回同一批次与三个文件（2,237,059 / 3,031,823 / 24,039 字节，SHA-256 分别为 `9340b7aa…` / `9def74da…` / `8eb51b64…`）；`--out/archive`、目标库隐藏目录与导出目录的三个 JSONL 哈希全部一致，导出 `manifest.json` 与目标库 `manifest.json` 哈希一致；两份源 `.db` 哈希前后不变。
- 真浏览器验收（独立 harness、真实 HTTP 路由、临时库由上述真实 CLI `--library` 导入，`ego-browser`）：迁入复核显示「总数 331」时首屏 25 行、上一页禁用、下一页可用，翻到第二页首行变化且可返回；召回日志「总数 2551」翻页首行变化，直接请求 `stream=recall_logs&offset=25&limit=25` 返回 `offset: 25`、25 行、总数 2551；任务记忆「总数 9」显示 9 行且翻页按钮均禁用；切换回流后回到第一页；展开「查看原始 JSON」可见完整行；390×844 视口下 `docScrollWidth = rootScrollWidth = 390`，归档行 `scrollWidth === clientWidth = 358`、预览 `338`，无元素超出视口。

## Alternatives considered

- **把三条流全部放进 `/wiki/migration` 复核响应** —— 331 份草稿与 2,551 条召回日志会明显放大每次打开复核的响应体与解析成本；改为独立分页路由，落选。
- **导出时重新扫描源 SQLite 或读取 CLI `--out` 目录** —— 目标库离开外部输出目录后应能自证与再导出，重新扫描还会依赖源库可用；改为只读取并核对库内归档文件，落选。
- **只解析当前页的行，不核对全部行与清单计数** —— 文件字节哈希已覆盖整份文件，但清单计数与行结构只有在读取时逐行确认才能发现清单与文件内容不一致；保留整份解析，数据量小且错误位置可定位，落选跳过整份核对。
- **为导出加 HTTP 下载路由或让浏览器写任意路径** —— 写任意输出目录属于本机 CLI 操作，放进受守卫 HTTP 路由会扩大写入面；保持 Host 函数 + CLI `--export-archive`，落选。

## Consequences

迁入复核现在可以直接在面板里分页浏览库内归档流、查看归一摘要与每一行的完整原始 JSON；`--library … --export-archive …` 可在不再打开源数据库的情况下按库内文件再导出一份与库内逐字节一致的归档副本。仍未做：模型辅助迁移建议、按需重读 `file_link` 来源文件、从导出目录重新导入归档、把完整卡片元数据写入页面 Schema、`independent` 与已确认合并撤销、跨 Host 进程文件锁（见 [TECH_DEBT.md](../../TECH_DEBT.md)）。

2026-12-22 全面审阅加固后：归档分页路由的 `limit` 上限与文档一致为 100，归档清单校验文件集合、非负整数计数与 SHA-256，重复导入会核对并修复损坏的库内归档文件，读取兼容无尾换行 JSONL，`source_batch` 改为整份清单（排除扫描时间）的摘要；见[审阅加固修复](2026-12-22-review-hardening.md)。

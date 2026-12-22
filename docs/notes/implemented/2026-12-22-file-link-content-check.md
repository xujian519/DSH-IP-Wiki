# Note: 旧 file_link 来源文件的有界只读核对

Status: implemented

## Problem

[重设计 §12.2](../../design/2026-12-22-ip-knowledge-redesign.md#12-从旧工作台和现有卡片库迁入)要求旧文件路径能打开时提供核对，找不到时保留链接和缺失状态。此前只读扫描只用 `existsSync` 把 `file_link` 标成 `present` / `missing`，复核人看不到文件类型、大小、内容哈希或开头内容，也无法区分链接指向目录、不可读文件、二进制文件和超过读取上限的大文件。

旧库里的 `file_link` 不是整齐的纯绝对路径：2026-12-22 的真实旧库 227 条链接中有 35 条 `file://` URL，另有目录和 `.docx` 等二进制文件。直接按调用方给的字符串读盘会让相对路径依赖当前工作目录、Windows 风格远程主机 URL 解析出意外目标，也可能为了展示预览把大文件整个读进内存。

## Decision

扩展 [`src/host/legacy-migration.ts`](../../../src/host/legacy-migration.ts) 的扫描期文件链接核对，并沿用迁移清单把结果送到复核界面；不新增路由、依赖、Schema、CLI 参数或 Host 配置字段：

- **有界快照**：`LegacyFileLink` 保留 `path` 与 `present` / `missing` 状态，新增可选 `check: LegacyFileLinkCheck`（兼容此前已导入、没有 `check` 的清单）。`check` 含 `status`、`size_bytes`、`sha256`、`preview`、`truncated`；`status` 取值为 `ok`、`missing`、`unreadable`、`not-file`、`too-large`、`binary`、`invalid-path`。`present` / `missing` 与 `missing_source_file` 标记的口径保持不变，`invalid-path` 计为 `missing`。
- **路径规则**：只接受绝对路径与 `file://` URL（主机为空或 `localhost`），用 `fileURLToPath` 解析；相对路径、带远程主机的 `file://` URL 和畸形 URL 记为 `invalid-path`，不再相对当前工作目录解析。符号链接按目标文件核对，不额外递归目录。
- **读取上限**：普通文件上限为 `LEGACY_FILE_LINK_READ_LIMIT_BYTES = 1_048_576`（1 MiB）；超过上限只记录 `size_bytes` 与 `too-large`，不读内容、不算哈希、不保留预览。文本文件按精确字节计算 `sha256:…`，预览保留前 `LEGACY_FILE_LINK_PREVIEW_CHARS = 2_000` 个字符并标记 `truncated`；包含 NUL 字节或不是合法 UTF-8 的文件记为 `binary`，仍记录大小与哈希但不展示预览。
- **错误分类**：`statSync` 的 `ENOENT` / `ENOTDIR` 记为 `missing`，其它 stat 失败或 `readFileSync` 失败记为 `unreadable`；非普通文件（如目录）记为 `not-file`。扫描只读，不写入或复制来源文件，也不产生告警。
- **复核视图传递**：[`src/host/wiki-migration.ts`](../../../src/host/wiki-migration.ts) 的 `LegacyMigrationFileLinkSummary` 在 `file_links[]` 中透传可选 `check`；[`src/shared/parse.ts`](../../../src/shared/parse.ts) 解析可选 `check` 与状态枚举，坏字段按既有规则点名是哪一段；[`src/client/WikiPanel.tsx`](../../../src/client/WikiPanel.tsx) 在原始记录里显示文件核对行（状态、字节数、SHA-256、是否截断）和可滚动、可换行的来源文件预览，缺失 `check` 的旧清单保持只显示路径与存在状态；[`src/client/locales.ts`](../../../src/client/locales.ts) 与 [`src/client/styles.ts`](../../../src/client/styles.ts) 补中英文文案和窄屏样式。
- **不自动落盘**：核对结果只服务复核判断，不改变独立页、合并提案、历史或暂缓四种去向，也不把来源文件内容当作 Raw 资产写入目标库。

## 验收

- 全量门禁：`pnpm run check` 通过，895 项测试通过、7 项需要本地模型或真库环境的评测跳过，全部 `src/**` 文件行、分支、函数和语句覆盖率均为 100%；`pnpm run build` 成功。
- [`tests/legacy-migration.spec.ts`](../../../tests/legacy-migration.spec.ts) 覆盖普通文本、`file://` 与 `file://localhost` URL、超长截断、缺失、`ENOTDIR`、相对路径、畸形 URL、远程主机 URL、目录、超 1 MiB、NUL 字节、非法 UTF-8、stat 不可读与读取不可读，并断言扫描前后来源文件内容未变；[`tests/wiki-migration.spec.ts`](../../../tests/wiki-migration.spec.ts) 断言核对信息经复核摘要与条目详情透传；[`tests/wiki-parse.spec.ts`](../../../tests/wiki-parse.spec.ts) 覆盖 `check` 缺省与完整解析、坏对象与坏状态点名；[`tests/wiki-panel.spec.tsx`](../../../tests/wiki-panel.spec.tsx) 覆盖缺失、可读取带预览、超长截断、旧清单无 `check` 回退，以及 `binary`、`too-large`、`not-file`、`unreadable`、`invalid-path` 中文/英文文案。
- 真实旧库只读验收（`--database patent-workbench=… --database workbench=… --out /tmp/…`）：242 个条目共 227 条链接，`ok` 177（其中 177 条带预览，最长截断到 2,000 字符）、`missing` 44、`not-file` 5、`binary` 1（`.docx`，68,968 字节），178 条带 SHA-256，核对文件总大小 25,023,733 字节；两份 `.db` 的 SHA-256 扫描前后一致。
- 真浏览器验收（独立 harness、真实 HTTP 路由、临时库导入上述真实清单，`ego-browser`）：在迁入复核中逐条选择并确认 `docx` 二进制条目显示核对状态/大小/哈希且无预览、目录条目显示「不是普通文件」、缺失条目显示「文件不存在」、小文本条目显示可读取与正文预览、超长条目显示「仅显示开头部分」且预览长度为 2,000 字符；390×844 视口下 `docScrollWidth = rootScrollWidth = 390`、详情与预览容器 `scrollWidth === clientWidth = 358`，无元素超出视口。

## Alternatives considered

- **扫描时把可打开的来源文件复制进 Raw 或直接生成知识页** —— 迁移流程要求先由人复核决定去向，复制文件会扩张 Raw 归档并需要新的来源 Schema；核对结果只随清单展示，落选。
- **只允许读取旧库或目标库目录内的路径** —— 真实旧链接多数指向用户主目录下的申请文件、案卷和配置，限制到库根会让绝大多数链接无法核对；改为只接受绝对路径与本地 `file://` URL，拒绝相对路径与远程主机，并在扫描期做有界只读读取，落选。
- **不设大小上限、整文件读取并截取预览** —— 一条几 GB 的链接会拖垮扫描甚至耗尽内存；改为 1 MiB 上限，超限只保留大小与 `too-large`，落选。
- **为 `.docx`、PDF 等二进制文件接入文本抽取** —— 需要新运行时依赖与解析器，超出本轮“核对是否存在与内容指纹”的范围；二进制文件保留大小、SHA-256 与 `binary` 标记，落选。
- **每次打开复核详情时实时重读来源文件** —— 会让已导入清单的展示随磁盘变化，且新增读取路径与请求耗时；核对作为扫描时的有界快照写入清单，需要更新时重新扫描并导入（已有决定时替换会被拒绝），落选。
- **把 `check` 设为必填并提升清单 `schema_version`** —— 会让已导入的旧清单无法打开，且现有 `readLegacyMigrationEntry` 直接透传存储记录；改为可选字段，旧清单仍可显示路径与存在状态，落选。

## Consequences

复核人现在能在迁入复核里直接看到旧链接指向的文件是否可读、是否为目录/二进制/超限文件、字节数、内容哈希和文本开头，无需离开面板打开文件；缺失链接仍保留路径和缺失状态，`missing_source_file` 标记口径不变。核对结果是扫描时的快照：文件后来被修改或删除不会自动刷新，需要重新扫描并导入无决定的清单；超限或二进制文件只保留大小与哈希；带锚点的纯文本抽取约定仍未提供。归档流导入目标库已由[旧工作台归档流导入目标库隐藏目录](2026-12-22-archive-stream-import.md)实现；把完整卡片元数据写入页面 Schema、`independent` 与已确认合并撤销仍未实现（见 [TECH_DEBT.md](../../TECH_DEBT.md)）。

2026-12-22 全面审阅加固后：`file_link` 核对改为 `openSync(..., O_RDONLY | O_NONBLOCK)` + `fstatSync` + 有界 `readSync`（仍跟随符号链接，FIFO 等非普通文件记为 `not-file`），避免 stat→read 竞态；见[审阅加固修复](2026-12-22-review-hardening.md)。

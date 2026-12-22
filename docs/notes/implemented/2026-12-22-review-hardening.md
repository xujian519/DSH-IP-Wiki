# Note: 提交 3db016b 全面审阅后的加固修复

Status: implemented

## Problem

对 v1 重设计基线提交 `3db016b` 做全面审阅后，发现若干会写错数据、让功能失效或让契约漂移的问题，集中在：

- 客户端选中项切换时旧响应覆盖新选择，提案确认还可能把决定发到错误批次；刷新或写操作触发重载时会把当前文档重新记为刚打开并改写阅读位置；出错后的错误状态跨区域串用。
- 迁移合并提案的 `before_sha256` 与 `after` 正文来自不同时刻，并发修改窗口内可能被覆盖；迁入决定写入与落盘副作用不原子，换时间戳重试会卡死；`source_batch` 只看正文哈希，元数据变化被忽略；归档重复导入不核对库内文件，清单校验偏松；`file_link` 核对存在 stat→read 竞态与无超时阻塞风险。
- 提案与标签写入口没有先恢复未完成提交；批次 `schema_snapshot` 只约束非空字符串；草稿与证据要求冲突；`relativePath` 允许反斜杠与盘符；`scope.uncertainty` / `scope.effective_to` 没有读取派生；缺失的来源清单会让整库读取失败；动作与风险重算受 YAML 键顺序和空值写法影响；Raw 核对每次读取都重复哈希全部资产。
- 文档、门禁与测试与实现存在漂移：覆盖率门禁靠正则匹配注释、lint 门禁硬编码参数、打包门禁在仓库根构建并 symlink `node_modules`、权限与时钟测试依赖环境、文档写了本机绝对路径。

## Decision

按审阅清单逐项修复，并补回归测试与决策记录，不改变 `/wiki` 路由前缀、守卫头和 Host 配置字段：

- **批次与提案**：[`wiki-store.ts`](../../../src/host/wiki-store.ts) 所有提案与标签提案写入口先恢复未完成提交；字段比较改为规范化结构比较（键顺序、空 `null`/缺省、集合字段顺序无关，`migration` 字段计入核心字段，重复标签恢复仍要求页面没有指向合并目标）；`created_at` 排序按实际时间比较；`parseJournal` 校验 `commit` 为非空对象并给出 `invalid-journal`；多文档解析错误点名目标 ID；确认提交后清理失败不再误报失败；`readStoredWikiFile()` 让合并提案从同一份读取取得前版字节；读取路径容忍不可读来源清单并把相关记录派生为 `needs_review`，`scope.uncertainty` 非空或 `effective_to` 过期也在读取时派生 `needs_review`；Raw 资产与抽取文本核对增加单次读取缓存；`StoredWikiDocument` 增加可选 `sha256` 供面板判断提案是否陈旧；提案创建与 `listWikiProposals` 的排序按时间实例。`createTagUnmergeProposal` 已生成的提案只在同一目标与来源时复用；迁入决定重试分别恢复独立页与待确认合并提案的原始时间与内容，并拒绝同一合并条目改选不同目标。
- **迁移与归档**：[`wiki-migration.ts`](../../../src/host/wiki-migration.ts) 的 `source_batch` 改为整份清单（排除扫描时间）的规范化哈希；清单与归档清单校验字段、非负整数计数、SHA-256、文件集合与原始记录正文哈希；归档清单缺文件/重复文件/未知文件/非法字段被拒绝；重复导入会校验并修复库内被损坏的归档文件，读取兼容无尾换行 JSONL；`file_link` 改为 `openSync(..., O_RDONLY | O_NONBLOCK)` + `fstatSync` + 有界 `readSync`，不再 stat 后重读；卡片目录/文件不可读报带来源的错误；SQLite 只读连接设置 `PRAGMA busy_timeout = 5000`；`scripts/legacy-migration.ts` 拒绝把输出目录写进来源/卡片库/目标库内部，已有目标文件需 `--force`，归档写入改为临时文件 + rename。
- **Schema 与契约**：[`ip-wiki-records.v1.schema.json`](../../../schemas/ip-wiki-records.v1.schema.json) 将 `schema_snapshot` 约束为 `sha256:` 哈希；`evidence` 对非 `draft` 状态要求至少一条（`draft` 可为空）；`relativePath` 拒绝反斜杠与盘符；`parseLegacyEntry` 要求 `originals` 非空。
- **Host 路由**：[`routes.ts`](../../../src/host/routes.ts) 为提案创建与确认设置 10 MiB 请求体上限并对超限返回 413，归档分页上限按文档为 100（原先被搜索的 50 截断），搜索省略 `limit` 默认最多 50 条正式命中，智能体搜索最多渲染 20 条范围外候选并附省略计数说明。
- **Client**：[`WikiPanel.tsx`](../../../src/client/WikiPanel.tsx) 所有加载器用请求序号 + `whenCurrent()` 丢弃过期响应，错误按区域分开、`reload()` 清空；刷新或写操作重载不再改写最近打开时间；提案阅读器用响应里的批次 ID 确认/拒绝，展示元信息差异与陈旧目标警告并在陈旧时禁用确认，标签目录仍展示完整 YAML；搜索打开文档与候选按实际范围/分层写入最近记录；迁入复核拆开总览/详情/目标列表错误并加原始记录空值兜底；`markdown.tsx` 只允许 http/https/mailto 与相对链接，其余协议降级为文本；`IpWikiPage.tsx` 切换模式时保留两侧已挂载状态；补充 `role="alert"`、`role="status"`、`role="group"`、`aria-busy`、`busy` 时禁用取消与窄屏换行样式。
- **门禁与文档**：[`coverage-contract.spec.ts`](../../../tests/gates/coverage-contract.spec.ts) 读取真实配置对象并带变异负控制；[`lint-contract.spec.ts`](../../../tests/gates/lint-contract.spec.ts) 断言并执行 `package.json` 的 `lint` 脚本；[`package-runtime.spec.ts`](../../../tests/gates/package-runtime.spec.ts) 在临时副本中构建与打包；权限类测试在 root 下跳过，默认确认时间改用固定时钟；文档与旧决策记录中的本机绝对路径与本机个人路径改为占位符，并补文档路径门禁。

## Alternatives considered

- **只修高危项、把其余记录到 TECH_DEBT** —— 用户明确要求全部修复；且 `schema_snapshot`、草稿证据、路径正则与 scope 派生都是契约漂移，留着会让后续实现按两套口径分叉；全部修复并配回归测试。
- **新增一套带锁的跨进程提交层** —— 跨 Host 进程文件锁仍不在本期范围，本次只修单进程内的恢复、规范化与竞态窗口，避免扩大架构范围；落选。
- **给客户端每个请求加 `AbortController` 并逐处写 stale 分支** —— 会产生大量重复分支且难覆盖；改用请求序号 + `whenCurrent()` 单点守卫并由请求乱序测试覆盖；落选。
- **在 Schema 中为 `scope.effective_to` 接受任意时间字符串** —— 保持 `date` 约束，读取派生只按日期结束时刻判断，避免松绑线上校验；落选。

## Consequences

- 全量门禁：`PATH=/opt/homebrew/bin:$PATH pnpm run check` 通过，926 项测试通过、7 项环境评测跳过，全部 `src/**` 文件的行、分支、函数、语句覆盖率 100%；`pnpm run build` 通过（`lib/index.js` 294.92 kB / 78.05 gzip，`lib/client.js` 588.55 kB / 123.07 gzip（`yaml` 内联进 Client 单文件；后续 `yaml` 改为其 browser 构建并补齐裸 `require` 构建门禁，见[客户端产物只引用 shell 模块表](2026-12-23-client-shell-module-table.md)））。
- `source_batch` 的算法变化会让相同清单在旧实现产出的批次号与新实现不同；已有库若保存旧批次号的清单，与新扫描比对时会被视为不同批次，需在新的无决定库上重新导入（当前迁入验收均使用临时库）。
- 提案正文差异现在需要 `fetchWikiDocument` 返回的 `sha256`（服务端已提供，客户端解析为可选以兼容旧响应）；旧 Host 不返回该字段时不会提前标记陈旧，确认时仍由服务端 `before_sha256` 拦截。
- 读取 `Raw/sources/<id>/source.yaml` 缺失或损坏时不再让整库读取失败，相关记录读取时派生 `needs_review`；写路径仍严格拒绝不完整来源。
- 文档现在禁止出现 `/Users/<name>/` 本机绝对路径；测试评测中的真实个人身份信息仍按 [TECH_DEBT](../../TECH_DEBT.md) 的脱敏条目待后续统一处理（本轮只处理审阅点名的路径与新增文档）。
- 真实浏览器验收（`ego-browser` + 真实 HTTP 路由与临时库，2026-12-22）：提案阅读器显示 `title`/`updated_at` 元信息变更与陈旧提示并禁用确认，切换到另一份提案后陈旧提示消失；搜索「创造性」返回 `范围外匹配（2）`，打开草稿候选后最近记录分层为 `draft`；`javascript:` 链接不生成可用 `a`，只保留安全 `https://example.com`；刷新后最近打开 `opened_at` 保持 `2026-12-22T14:57:52.105Z` 不变；注入一次检索失败后再成功检索，错误提示清零；模式切换 `卡片库` ↔ `知识库` 后当前选中文档仍是「另一页」；迁入复核显示已导入归档流与已决定计数、条目详情可加载，标签中心可加载；390×844 下提案与迁入复核 `document.documentElement.scrollWidth = innerWidth = main.clientWidth = main.scrollWidth = 390`；CLI `--export-archive` 指向库根内部被拒绝且不创建目录，首次导出成功、无 `--force` 重跑被拒绝、带 `--force` 成功写出四个文件。

# Note: 收件箱材料接入真实 DSH 讨论会话

Status: implemented

## Problem

收件箱的「开始整理」只把条目从 `received` 标为 `discussing`，人在面板点完之后仍要自己新开 DSH 会话、复制材料标题与原文路径，并手动提醒智能体先讨论、不要直接写 `Wiki/`。多选逐份开始整理也只在磁盘改阶段。设计基线要求点击开始整理后进入真实 DSH 会话讨论关键收获，再生成待确认提案，且不新增自建聊天界面。

## Decision

新增 [`src/host/wiki-inbox-discussion.ts`](../../../src/host/wiki-inbox-discussion.ts) 的 `createInboxDiscussionService()`，通过 Host 插件运行期可选解析的 `ctx.get('sessionController')` 启动真实 DSH 会话：

- 读取收件箱条目与原文详情（`readWikiInboxItem()`）；条目不存在返回 `undefined`（路由 404）。当前组合缺少 `sessionController` 时抛 `WikiInboxError`「DSH 会话服务不可用：当前组合缺少 sessionController」（路由 400）。
- 用 `sessionController.create({ cwd: root })` 新建会话，工作目录是知识库根目录，便于智能体按相对路径读取 Raw 原文；再调用 `prompt({ requestId, sessionId, mode: 'queue', content: [{ type: 'text', text }] }, signal)` 发送一条开场提示，请求 ID 由 `randomUUID()` 生成（测试可注入 `newRequestId`）。
- 开场提示由 `inboxDiscussionPrompt()` 生成：写明材料标题、来源 ID、收件箱条目 ID、相对库根的原文路径 `Raw/sources/<source_id>/extracted/content.txt`、前 4,000 字符原文摘录（`INBOX_DISCUSSION_PROMPT_CHARS`，超长注明截断与完整路径），并要求先讨论少量关键收获、未经确认不写 `Wiki/`/`Raw/` 或提交提案、同意后用 `ip_wiki_v1_propose` 生成待确认提案。
- 创建会话或发送提示失败、缺失会话 ID、返回 `accepted !== true` 时抛出带上下文的 `WikiInboxError`，阶段保持 `received`；只有提示被接受后才通过 `setWikiInboxStage()` 把条目改为 `discussing`，返回 `{ item, session_id }`。
- 新增受守卫的 POST `/wiki/inbox/discuss`（[`wire.ts`](../../../src/shared/wire.ts) 的 `WIKI_INBOX_DISCUSS_PATH` / `WIKI_INBOX_DISCUSS_URL`，[`routes.ts`](../../../src/host/routes.ts) 的 `discussInbox`），请求 `{ id }`，成功 200 `{ item, session_id }`，缺失 404，缺失/非法 `id` 与异常 400，方法不符 405；没有新增前缀、守卫头、配置字段或运行时依赖。
- [`shared/parse.ts`](../../../src/shared/parse.ts) 新增 `parseWikiInboxDiscussion()`，[`client/host-api.ts`](../../../src/client/host-api.ts) 新增 `startWikiInboxDiscussion()`；[`WikiPanel.tsx`](../../../src/client/WikiPanel.tsx) 的详情「开始整理」和多选「开始整理所选」改为调用 POST `/wiki/inbox/discuss`。多选按勾选顺序逐条启动独立会话，全部成功后只打开最后一份的 `session_id`，中途失败即停止并保留可重试选择。
- [`client/index.tsx`](../../../src/client/index.tsx) 每次点击时惰性读取 `ctx.get('uiWorkspace')`，通过 `uiWorkspace.openSession(sessionId)` 切到该会话；服务缺失时返回 `false`，面板通知附会话 ID。面板文案更新为「已创建讨论会话」/「已为所选材料创建讨论会话」与新的整理中提示，中英文同步在 [`locales.ts`](../../../src/client/locales.ts)。
- 不持久化收件箱条目与会话 ID 的映射，不自动重命名会话，也不创建面板内置聊天或专用左右分栏材料工作区；讨论使用 DSH 现有主会话视图。

## 测试与验收

`tests/wiki-inbox-discussion.spec.ts` 覆盖开场提示内容与 4,000 字符截断、以库根为 `cwd` 创建会话并发送 `queue` 提示、默认与注入请求 ID、缺失条目、缺少 `sessionController`、创建/发送失败的 Error 与非 Error、无效会话 ID、`accepted: false` 以及失败时阶段保持 `received`；`tests/wiki-routes.spec.ts` 覆盖 POST `/wiki/inbox/discuss` 的 200/400/404/405 与异常；`tests/wiki-parse.spec.ts`、`tests/host-api.spec.ts`、`tests/host-entry.spec.ts`、`tests/client-entry.spec.tsx` 与 `tests/wiki-panel.spec.tsx` 覆盖解析、请求、真实入口接线、`uiWorkspace.openSession()` 惰性调用与缺失降级、面板单条/多选开始整理与失败中断。

2026-12-22 在临时 harness 用 `ego-browser` 走真实 Chromium 与真实 HTTP 路由验收（Host 使用 stub `sessionController`，Client 走真实 `src/client/index.tsx` 入口与 stub `uiWorkspace`）：材料A「开始整理」显示「已创建讨论会话」，Host 以知识库根目录为 `cwd` 创建 `sess-1` 并发送含标题、来源 ID、`Raw/sources/<source_id>/extracted/content.txt` 与原文摘录的 `queue` 提示，面板调用 `openSession('sess-1')` 且条目变为「整理中」；`/?noWorkspace=1` 下材料B通知为「已创建讨论会话（sess-2）」且不调用 `openSession`；勾选材料C/D 点「开始整理所选（2）」按顺序创建 `sess-3`/`sess-4` 并只调用 `openSession('sess-4')`，四条均变为「整理中」；不提供 `sessionController` 的 harness 点「开始整理」显示「DSH 会话服务不可用：当前组合缺少 sessionController」，阶段保持「待整理」且没有创建会话；390×844 下 `docScroll=390`、收件箱 `scrollWidth === clientWidth`。

## Alternatives considered

- **继续只标阶段，让用户自己去 DSH 新开会话** —— 每次都要手工复制标题、来源 ID、原文路径和「不直接写 Wiki」约束，容易漏约束或让智能体直接改文件；由 Host 用真实会话服务发送固定开场提示更可靠；落选。
- **在面板内嵌自建聊天或模拟讨论** —— 会另起一套会话状态、模型调用与历史，与 DSH 真实会话割裂；设计基线明确复用真实 DSH 会话；落选。
- **把整份原文（上限 2 MiB）全部塞进开场提示** —— 会占满上下文并拖慢首轮；提示只带前 4,000 字符摘录与库根相对路径，完整原文由智能体按需读取；落选。
- **创建会话时使用 DSH 默认工作区而不是知识库根目录** —— 智能体读 Raw/Wiki 要用绝对路径，且离开库根后工具沙箱未必允许访问；cwd 设为 `libraryRoot`；落选。
- **把 `sessionController` 加进插件硬依赖 `inject`** —— 独立 harness 与未组合会话控制器的环境会装载失败；改为运行期可选解析，缺失时该路由返回明确错误，其余收件箱功能照常可用；落选。
- **多选时把多份材料合并进一个会话按顺序讨论** —— 与「逐份讨论、不自动合成共同结论」的设计基线冲突，且上下文互相污染；每份材料各自创建会话，只打开最后一份；落选。
- **把 `session_id` 写进 `.dsh-ip-wiki/inbox/<inb_id>.json`** —— 会改收件箱运行态记录格式与解析，且会话可被用户删除或归档；本期不持久化映射，重复点击会新建会话；落选。

## Consequences

「开始整理」现在会创建真实 DSH 会话（工作目录为知识库根目录）、发送带材料摘录与边界的开场提示，并把条目推进到 `discussing`；面板在 `uiWorkspace` 可用时直接切到该会话，不可用时在通知里给出会话 ID。所有写入仍只发生在 Raw 收件箱运行态与 DSH 会话日志，不碰 `Wiki/`；后续提案仍走 `ip_wiki_v1_propose` 与既有确认路由。

代价与边界：每次点击「开始整理」都会新建一个会话，不保存条目与会话的映射，也不重命名会话；`sessionController` 缺失时只能报错，无法降级为只标阶段；开场提示只内嵌前 4,000 字符，长材料依赖智能体按库根路径读取完整原文；设计基线中的专用材料工作区（左侧原文、右侧讨论/确认切换）、网页自动抓取与 PDF/Word 解析、模型辅助整理仍未实现，缺口记在 [TECH_DEBT.md](../../TECH_DEBT.md)。

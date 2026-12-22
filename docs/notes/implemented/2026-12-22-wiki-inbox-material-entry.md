# Note: 材料收件箱入口与不可变 Raw 写入

Status: implemented

## Problem

v1 知识库的 `Raw → 讨论 → 提案 → 确认` 链路只有后半段：`ip_wiki_v1_propose` 能生成待确认批次，批次提交和阅读器也能工作，但新文章、判决或决定无法从面板进入 `Raw`，知识增长只能依赖旧工作台迁入。设计基线要求人在首页「整理一份材料」后，由统一 Inbox 接收材料、识别来源与重复项，并在讨论前保持原始材料不可变；直接沿用旧 `cards/` 草稿入口或让面板直接写 `Wiki/` 都会绕过 Raw 与确认边界。

## Decision

新增 [`src/host/wiki-inbox.ts`](../../../src/host/wiki-inbox.ts) 提供材料进入闭环，边界只到让原文进入不可变 Raw 与收件箱运行态：

- 导入文本或 Markdown 材料时，按正文精确 UTF-8 字节 SHA-256 派生 `src_inb<24 hex>` 与 `as_inb<24 hex>`；写 `Raw/sources/<source_id>/assets/original.txt|md`、`extracted/content.txt` 与 `source.yaml`（`schema_version: 1`、`source_type`、`title`、`captured_at`、`confidentiality`、`origin`、`files`、`extracted_text: raw-text`）。写入前经 `validateRecord('sourceManifest', …)`，文件已存在且字节不同则拒绝覆盖，部分缺失的同内容文件补齐。同一正文再次导入时先检查确定性 `src_inb…` 来源，未命中再扫描 `Raw/sources/*/source.yaml` 的首个资产哈希与字节数，复用已有 Raw 来源（含迁入 `src_mig…`、手工来源或缺少 `extracted_text` 的来源）并只追加一条 `duplicate: true` 的收件箱记录；重复导入前会核对既有资产（缺失时按同正文补齐、存在但字节不同则拒绝）与抽取文本（`raw-text` 缺失补齐、内容不符拒绝；其他抽取器只核对文件存在），避免成功返回 `duplicate` 却留下不可读来源。
- 收件箱导入与阶段更新在单个 Host 进程内串行执行，原子写入使用带随机后缀的临时文件名，避免并发同正文导入或并发阶段更新时互相覆盖 `.tmp` 导致 `rename` 失败；阶段更新先校验来源清单再落盘阶段，来源清单缺失或损坏时磁盘记录保持不变。
- 收件箱运行态保存在 `.dsh-ip-wiki/inbox/<inb_id>.json`，只存 `source_id`、`stage`（`received` / `discussing`）、`duplicate`、`imported_at` 与当次 `origin`；列表标题、类型、保密、字节与哈希从 Raw `source.yaml` 读取。读取严格校验记录与来源清单，原文详情再核对资产字节数与 SHA-256；`source.yaml`、资产缺失或篡改都明确报错。
- 收件箱记录可移除：`removeWikiInboxItem()` 在同一个进程内互斥队列里只删除对应的 `.dsh-ip-wiki/inbox/<inb_id>.json`，不删除 `Raw/sources/<source_id>/` 中的原始材料、清单与抽取文本，也不改 `Wiki/`；同正文的其他收件箱记录继续共用该 Raw 来源，移除后再次导入同一正文仍复用原 Raw 来源并标记 `duplicate: true`。非法或不存在 ID 返回 `undefined`（路由 404），损坏记录在解析阶段报错且原文件保留。移除后重新导入不会恢复被删记录 ID 或旧阶段。
- 面板支持多选后逐份开始整理：收件箱列表每行带复选框，只有 `received` 条目可选，`discussing` 条目禁用；勾选后列表标题右侧出现「开始整理所选（N）」，点击按勾选顺序逐条调用既有 POST `/wiki/inbox/stage`（不新增路由或批量接口），全部成功后提示「已将所选材料标为整理中」并清空选择；中途某一条失败时立即停止并显示错误，已成功的条目在刷新后显示「整理中」且从选择中剔除，失败及未执行的 `received` 条目保持勾选可重试。列表重新读取后只保留仍为 `received` 的选中 ID，移除条目或单条「开始整理」也走同一剔除规则。
- 支持三种来源：粘贴原文（`origin.kind: clip`，链接可选）、本地文本/Markdown 文件（`file` + `supplied_name`，按后缀定 `text/plain` / `text/markdown`，拒绝路径分隔符与其他后缀）、网页原文快照 + 链接（`url`，只接受 http/https，暂不自动抓取网页）。材料正文上限 2 MiB，空白标题/正文拒绝，`captured_at` 可显式传入并规范为 ISO 时间。
- 来源清单 Schema 的 `origin` 规则改为仅 `url` 必填 `url`，`clip` 可省略链接以容纳粘贴原文；`file` 仍必填 `supplied_name`。现有 `allOf` 门禁补正例。
- 新增受守卫的 `/wiki/*` 路由（[`wire.ts`](../../../src/shared/wire.ts)、[`routes.ts`](../../../src/host/routes.ts)、[`index.ts`](../../../src/index.ts)）：GET `/wiki/inbox`（列表，按导入时间倒序、同时间按 id）、GET `/wiki/inbox/item?id=`（详情，缺失 404）；POST `/wiki/inbox/material`（沿用 10 MiB 请求体上限，字段级校验，枚举与 `origin.kind` 在此拒绝非法值）、POST `/wiki/inbox/stage`（`received` / `discussing`）、POST `/wiki/inbox/remove`（按 `id` 移除运行态记录，成功返回 `{ id, source_id }`，缺失 404）。**没有**新增前缀、守卫头、配置字段或运行时依赖。
- [`src/shared/parse.ts`](../../../src/shared/parse.ts) 新增 `parseWikiInboxItem()` / `parseWikiInboxItems()` / `parseWikiInboxDetail()` / `parseWikiInboxRemoveResult()`，[`src/client/host-api.ts`](../../../src/client/host-api.ts) 新增五个对应方法；[`src/client/WikiPanel.tsx`](../../../src/client/WikiPanel.tsx) 的首页增加「整理一份材料 / 选择材料」入口，侧栏增加「收件箱」，收件箱视图提供材料表单（标题、材料类型、保密等级、来源方式、链接/文本文件/原文）、材料列表（类型、保密、阶段、来源、重复芯片与 `received` 多选复选框、「开始整理所选（N）」逐份调用阶段路由）、详情元数据与原文展示，以及「开始整理」把条目从 `received` 标为 `discussing` 和「移除」操作（危险按钮 + 二次确认行，确认文案说明 Raw 原文会保留）；移除成功后提示「已从收件箱移除，Raw 原文保留」、清空选中详情并刷新列表，失败在详情区域提示；读取失败、导入校验失败、阶段更新失败与批量整理失败均在对应区域提示，列表可手动刷新，通知可关闭；文件输入在文件名变化时重新挂载，导入后可再次选择同一文件名，选择新文件会清除旧的读取错误。
- 标题、材料类型、保密等级、来源方式、原文与状态文案中英文同步在 [`locales.ts`](../../../src/client/locales.ts)，窄屏换行与原文滚动样式在 [`styles.ts`](../../../src/client/styles.ts)。

边界：本期只完成材料进入 Raw、收件箱浏览、阶段标记、多选逐份开始整理与收件箱记录移除；多选只逐条把选中的 `received` 记录标为 `discussing`，不启动智能体、不自动合成共同结论；移除只删除 `.dsh-ip-wiki/inbox/` 运行态记录，Raw 来源始终保留；不自动抓取网页、不解析 PDF/Word，也尚未把「开始整理」接到真实 DSH 讨论会话或材料工作区；智能体仍通过既有 `ip_wiki_v1_propose` 等工具基于 Raw 来源生成提案。上述缺口记在 [TECH_DEBT.md](../../TECH_DEBT.md)。

测试：`tests/wiki-inbox.spec.ts` 覆盖三种来源、去重与排序、并发同正文导入与并发阶段更新、跨已有 Raw 来源（含缺少 `extracted_text` 的来源）判重、缺失资产/抽取文本补齐与篡改拒绝、Raw 文件校验、缺失/篡改、损坏记录、阶段更新前清单校验、记录移除（保留 Raw 与同源记录、移除后重复导入仍复用来源、非法/缺失 ID、损坏记录拒绝、并发移除）与错误分支；`tests/wiki-routes.spec.ts` 覆盖新路由的守卫、方法与 400/404；`tests/wiki-parse.spec.ts`、`tests/host-api.spec.ts`、`tests/wiki-panel.spec.tsx`、`tests/host-entry.spec.ts` 与 `tests/gates/data-model-schema.spec.ts` 覆盖解析、请求、面板（含导入后重选同一文件与文件读取错误清除、移除二次确认/取消/成功通知与失败提示、多选/取消选择、`discussing` 复选框禁用、逐份调用阶段路由、批量成功通知与部分失败中断/重试状态）、真实入口接线与 `clip` Schema 正例。2026-12-22 另在独立临时 harness 用 `ego-browser` 走真实 HTTP 路由与临时库验收：首页「选择材料」进入收件箱，空态与表单校验（标题/网页链接），网页原文快照 + 链接导入，重复粘贴导入产生「同正文重复」芯片且复用同一 Raw 来源，本地 Markdown 文件导入（`note.md`、`text/markdown`、原文回显），「开始整理」把条目从「待整理」改为「整理中」并刷新后保持，以及 390×844 视口 `docScroll=390`、收件箱与正文区 `scrollWidth === clientWidth` 无横向溢出；临时库磁盘核对 `Raw/sources/src_inb…/` 的 `source.yaml`、资产、抽取文本与三条收件箱记录均符合预期。审阅修复后另用真实 Chromium 复验文件导入后的输入重置（第一次导入后 `input[type=file]` 值为空）、同名文件再次导入成功并标记「同正文重复」、390×844 无横向溢出（`docScroll=390`）；记录移除随后用真实 Chromium 走真实路由验收：两条粘贴材料中选中一条点「移除」显示二次确认，点「取消」后确认消失且详情保留，再次点「移除」并点「确认移除」后列表只剩另一条、出现「已从收件箱移除，Raw 原文保留」通知与未选中提示、刷新后仍为一条，磁盘上 `.dsh-ip-wiki/inbox/` 只剩一条记录而两份 `Raw/sources/src_inb…/assets/original.txt` 均保留，390×844 下 `docScroll=390`、收件箱 `scrollWidth === clientWidth`。多选逐份开始整理也在真实 Chromium 验收：导入三份粘贴材料后勾选首尾两条出现「开始整理所选（2）」，点击后出现「已将所选材料标为整理中」，两条变为「整理中」且复选框禁用、未选中一条仍为「待整理」可勾选，`/dsh-ip-wiki/wiki/inbox` 返回两 `discussing` 一 `received`，刷新后保持，390×844 下 `docScroll=390`、收件箱 `scrollWidth === clientWidth`。

## Alternatives considered

- **在面板里直接写 `Wiki/` 页面或复用旧 `cards/` 草稿** —— 会绕过不可变 Raw 与待确认提案层，旧卡片目录也已声明只读过渡；新资料必须先进入 Raw，再由讨论与提案决定 Wiki 更新；落选。
- **把收件箱条目摘要全部存进 `.dsh-ip-wiki/inbox/`** —— 标题/来源/类型可从 Raw 清单派生，重复保存会形成两份会漂移的事实；运行态文件只存阶段与当次导入来源，展示字段读 Raw 清单；落选。
- **用随机 ID 作为 `source_id` 并在导入时查重** —— 重试与并发导入需要扫描全部来源；按正文哈希派生确定性 ID 使同内容导入天然幂等且可核对；落选。
- **同一正文重复导入时改写 Raw 清单的来源信息** —— Raw 来源进入后不可变；重复导入只新增收件箱来源记录并标记 `duplicate`；落选。
- **在 Host 里直接抓取网页链接或解析 PDF/Word** —— 需要联网抓取、HTML 抽取与文档解析依赖，安全边界与降级规则尚未确定；先接受粘贴报文快照与本地文本/Markdown 文件，链接仅作为来源元数据；落选。
- **把「开始整理」做成内置模拟聊天或自动生成提案** —— 设计基线要求复用真实 DSH 会话与讨论后再生成批次；本期只在面板标记阶段，讨论会话接入留待下一批；落选。

## Consequences

面板现在可以把新文本材料放入不可变 Raw，按内容哈希识别重复并追加来源记录，在收件箱里查看原文、核对来源标识与哈希并把条目标为整理中；导入的 `source.yaml` 通过同一份 JSON Schema，可被快照读取与后续证据追溯核对使用。Raw 从此有两类合法写入入口（迁入独立页/合并与收件箱材料），两者都保持来源文件不可变且不直接改 `Wiki/`。

代价与边界：收件箱目前只接受文本/Markdown/粘贴原文，网页需要用户提供原文快照，PDF/Word 仍需先转文本；多选逐份开始整理只标记阶段、尚不启动讨论会话；移除只删运行态记录、Raw 来源始终保留，移除后的条目 ID 与阶段不会恢复；尚未接入真实 DSH 讨论会话与材料工作区，模型辅助整理与提案生成仍依赖智能体工具调用；没有自动语义查重，重复只按正文精确哈希识别。

# Note: 以浏览器本地偏好固定标签并分组展示

Status: implemented

## Problem

[标签中心](2026-12-22-wiki-tag-center.md)、[标签撤销合并](2026-12-22-wiki-tag-unmerge.md)与[标签改名/别名编辑](2026-12-22-wiki-tag-update.md)已经覆盖合并、恢复与改名，但标签中心仍无法把常用标签固定下来：活动标签只有一长串平铺列表，人每次都要重新扫视。数据模型规定「固定状态、最近使用和排序属于界面偏好，不写入标签事实文件」（[数据模型 §7](../../design/2026-12-22-ip-knowledge-data-model.md#7-标签目录)）。若把固定状态写进 `Wiki/tags.yaml`，会把纯界面偏好混入知识事实，并为一次点选制造标签目录提案、不可变版本与跨文件校验；若为此新增 Host 偏好文件与读取/写入路由，则会把浏览器展示偏好升级成新的 Host/Client 契约，还需要重启 Harness 才生效。

## Decision

固定标签只保存在浏览器本地，不进入 `Wiki/`、`Raw/`、`.dsh-ip-wiki/`，也不经过任何 HTTP 路由或待确认提案：

- **偏好存储**：[`src/client/wiki-prefs.ts`](../../../src/client/wiki-prefs.ts) 提供 `PINNED_TAGS_KEY = 'dsh-ip-wiki.pinned-tags.v1'`、`parsePinnedTagIds()`、`loadPinnedTagIds()` 与 `savePinnedTagIds()`。存储值是一个 JSON 字符串数组，读取时过滤非字符串与空字符串并去重，缺失、畸形 JSON、非数组、`localStorage` 不存在或访问抛错都按空列表处理；写入抛错（存储被禁用或已满）静默忽略，面板仍保留当前会话的内存状态，固定操作不报错。
- **面板交互与分组**：[`src/client/WikiPanel.tsx`](../../../src/client/WikiPanel.tsx) 在 v1 面板挂载时读取固定标签 ID，在每个活动标签行提供「固定」/「已固定」切换按钮（`aria-pressed` 反映当前状态），点击后立即写入 `localStorage`。活动标签按固定状态分组：有固定标签时先显示「已固定（N）」分组，再显示「其他活动标签（M）」分组；全部固定时只显示「已固定」分组；没有固定标签时保持原平铺列表。偏好里残留已不存在或已合并的标签 ID 时，不显示也不计数，不删除存储值。切换按钮只改本地状态，不改变当前选中标签、列表或提案。
- **样式**：[`src/client/styles.ts`](../../../src/client/styles.ts) 为已固定行加品牌色左侧标记与按钮强调，新增分组标题样式，并允许活动标签行在窄屏换行，避免新增按钮造成横向溢出。
- **测试**：新增 [`tests/wiki-prefs.spec.ts`](../../../tests/wiki-prefs.spec.ts) 覆盖合法/畸形存储值解析、去重、缺省浏览器存储与屏蔽/抛错回退；[`tests/wiki-panel.spec.tsx`](../../../tests/wiki-panel.spec.tsx) 覆盖固定/取消固定、分组标题与顺序、`localStorage` 写入、重挂载后恢复、缺失标签 ID 忽略与全部固定边界。

## 验收

除 jsdom 用例与全量覆盖率外，本次在隔离 `DSH_HOME`（临时 web profile 链接本仓库 `dsh-ip-wiki`、叠加临时库配置 patch）上启动官方 `dsh 0.2.3-alpha.3` Web 服务，用 `ego-browser` 在真实 DSH 面板席位与临时库验收（真实用户 profile 与真实知识库均未改动）：

1. 侧栏「IP 知识库」→「知识库」→「标签中心」：3 个活动标签行各显示「固定」与「编辑」，无「已固定」分组，`localStorage` 尚无固定键。
2. 点击「答复策略」行的「固定」：该行移到活动标签最前并带已固定标记，按钮变为「已固定」（`aria-pressed="true"`），出现「已固定（1）」与「其他活动标签（2）」分组，`localStorage` 值为 `["tg_reply"]`。
3. 刷新页面后重新进入标签中心：仍是「答复策略」置顶与「已固定（1）」「其他活动标签（2）」分组，按钮状态与 `localStorage` 保持一致。
4. 从 shell 重读临时库：`Wiki/tags.yaml`、知识页与来源摘要文件哈希未变，临时库没有生成 `.dsh-ip-wiki/` 目录（没有提案、批次或版本写入）。
5. 点击「已固定」取消固定：分组标题消失、按钮恢复「固定」、`localStorage` 变为 `[]`；把 3 个活动标签全部固定后只显示「已固定（3）」，没有「其他活动标签」分组。
6. 390×844 移动视口：`innerWidth` 与 `scrollWidth` 均为 390，活动标签行 `clientWidth` 与 `scrollWidth` 均为 374，按钮右边界不超过 382，无横向溢出。

临时 DSH 目录、临时库与服务器已删除。

## Alternatives considered

- **把固定状态写进 `Wiki/tags.yaml` 或生成标签目录待确认提案** —— 违反数据模型把固定状态归为界面偏好的约定，为一次点选制造知识目录版本与审阅负担；落选。
- **在 Host 增加 `.dsh-ip-wiki/preferences.json` 与读写路由** —— 需要新增 Host/Client 契约与磁盘写入，偏好只在浏览器界面使用，且 Host 改动要重启 Harness；当前用浏览器 `localStorage` 足够，后续若需要跨浏览器共享再迁移；落选。
- **只保存在 React 状态里** —— 刷新或重新打开面板就丢失，无法形成「我的常用标签」；落选。
- **在本次一并新增「我的标签」首页与最近打开/阅读位置偏好** —— 当前 v1 面板没有独立首页，最近打开和滚动位置属于另一组阅读现场需求；先让固定偏好可用，之后首页可直接读取同一存储键；落选。
- **固定状态只影响标签中心列表，不提供取消固定** —— 固定后无法恢复，且按钮状态不完整；改为固定/取消固定切换并即时持久化；落选。

## Consequences

活动标签现在可以在标签中心固定与取消固定，已固定标签优先分组显示，偏好保存在当前浏览器的 `localStorage`，刷新后仍生效，不产生任何 `Wiki/` 写入、提案或版本；容量清理、禁用存储或更换 origin 会丢失该偏好，但不会影响标签事实。独立首页「我的标签」、继续阅读与最近打开/阅读滚动位置偏好随后已由浏览器本地偏好实现（见[以浏览器本地偏好提供首页、最近打开与阅读位置](2026-12-22-wiki-home-recent-reading.md)）；合并建议仍只看名称与别名；没有可重建 SQLite/向量索引，旧数据迁入复核与落盘未实现（旧工作台只读迁移清单与归档导出随后已落地，见[旧工作台只读迁移清单与归档导出](2026-12-22-legacy-workbench-migration-inventory.md)）；`web_anchor` 核对随后已按保存的 HTML 快照补上，见[以保存的 HTML 快照核对 web_anchor 证据定位](2026-12-22-wiki-web-anchor-html-snapshot.md)）；DSH 面板席位已验收标签中心合并、撤销合并、改名/别名编辑与本次固定偏好主链路，其他面板交互仍由 jsdom 与独立 harness 覆盖；跨 Host 进程并发写仍未串行化（见 [TECH_DEBT.md](../../TECH_DEBT.md)）。

# Note: 以待确认提案编辑标签名称与别名

Status: implemented

## Problem

[标签中心](2026-12-22-wiki-tag-center.md)与[标签撤销合并](2026-12-22-wiki-tag-unmerge.md)已经覆盖合并、比较和撤销，但活动标签仍无法单独改名或维护别名：产品要求「单独改名只改显示名称，不合并页面」，标签目录 Schema 也只保存 `label` / `aliases` 事实。直接让面板拼 `Wiki/tags.yaml` 再调用 `/wiki/proposal`，会把 YAML 序列化、文件精确哈希、前后版本与校验口径复制到单文件 Client；直接改文件则绕过待确认提案与不可变版本，留下无法审阅的标签目录变化。

## Decision

[`src/host/wiki-store.ts`](../../../src/host/wiki-store.ts) 新增 `createTagUpdateProposal(root, { tag_id, label, aliases, created_at? })`，只生成待确认提案，确认前不改 `Wiki/`：

- **只编辑活动标签**：标签不存在或不是 `active` 报 `tag-update-invalid`（`path: tag_id`），已合并标签需先撤销合并再编辑。
- **名称与别名校验**：`label` 与每个别名先去除首尾空白；名称不能为空、不能与另一个活动标签规范化后重名（NFC、空白合并、忽略大小写）；别名不能为空、不能与自身名称相同、规范化后不能重复；名称与别名均未变化按无变化报 `tag-update-invalid`，不生成空提案。
- **只改标签目录**：提案只含一条低风险 `tag_catalog_change`（`target_id: tags`），`kind: manual`、`confidentiality: public`，保留标签 ID、`status: active`、`created_at` 与其他标签条目；别名列表为空时省略 `aliases` 字段。原因文字区分改名并改别名、只改名和只改别名。页面与来源摘要保持相同标签 ID，不做任何 `tag_change`。复用 `storeDraftProposal()` 与既有提交预检，确认仍走 `confirmWikiProposal()` → `commitWikiBatch()`，生成 `.dsh-ip-wiki/versions/tags/<revision_id>.yaml`。
- **HTTP 契约**：沿用 `/dsh-ip-wiki` 前缀与 `x-dsh-ip-wiki` / `Sec-Fetch-Site` 守卫（[`src/shared/wire.ts`](../../../src/shared/wire.ts) 新增 `WIKI_TAG_UPDATE_PATH` 与 `WIKI_TAG_UPDATE_URL`）。POST `/dsh-ip-wiki/wiki/tag/update` 接收 `{ tag_id, label, aliases }`（`aliases` 必须是字符串数组），返回待确认 `WikiProposal`；缺字段或类型错误返回 400 纯字符串错误，标签校验失败返回 400 并透传 `issues`，方法不符返回 405。不新增前缀、守卫头或配置字段。
- **Client 与面板**：[`src/client/host-api.ts`](../../../src/client/host-api.ts) 新增 `createWikiTagUpdate()`；[`src/client/WikiPanel.tsx`](../../../src/client/WikiPanel.tsx) 在标签中心活动标签行显示别名并增加「编辑」入口，编辑页提供名称输入框与每行一个别名的多行输入，空白行与首尾空白会被清理；名称空白、未修改或请求进行中禁用「生成更新提案」。成功后提示提案 ID 并自动打开待确认提案，失败显示错误并保留编辑现场；比较页与编辑页都保持侧栏「标签中心」高亮。[`src/client/styles.ts`](../../../src/client/styles.ts) 为活动标签行按钮与编辑表单补充样式。
- **测试**：新增 [`tests/wiki-tag-update.spec.ts`](../../../tests/wiki-tag-update.spec.ts) 覆盖真实临时库上的目录提案与确认、只改名/只改别名/清空别名、默认时间戳，以及缺失或已合并标签、空名称、重名、空别名、别名等同名称、重复别名和无变化逐项报错；[`tests/wiki-routes.spec.ts`](../../../tests/wiki-routes.spec.ts)、[`tests/host-entry.spec.ts`](../../../tests/host-entry.spec.ts)、[`tests/host-api.spec.ts`](../../../tests/host-api.spec.ts)、[`tests/client-entry.spec.tsx`](../../../tests/client-entry.spec.tsx)、[`tests/wiki-panel.spec.tsx`](../../../tests/wiki-panel.spec.tsx) 覆盖真实 socket 更新并确认、方法/字段校验、`apply()` 接线、Client 请求与面板编辑/返回/校验禁用/失败/写入中确认。

## 验收

除 jsdom 用例与全量覆盖率外，本次在隔离 `DSH_HOME`（临时 web profile 链接本仓库 `dsh-ip-wiki`、叠加临时库配置 patch）上启动官方 `dsh 0.2.3-alpha.3` Web 服务，用 `ego-browser` 在真实 DSH 面板席位与临时库验收（真实用户 profile 与真实知识库均未改动）：

1. 侧栏「IP 知识库」→「知识库」→「标签中心」：活动标签行显示「别名：创造性判断」与「编辑」按钮；点开「编辑」后标题为「编辑标签：创造性」，名称与别名预填，未修改时「生成更新提案」禁用。
2. 把名称改成已存在的「创造性判断」提交：面板显示服务端错误「活动标签名称已存在：创造性判断」，编辑现场保留。
3. 改为「创造性（修订）」、别名填两行并夹空行，提交后提示「已生成标签更新提案，请在待确认提案中确认 bt_…」并自动打开待确认批次，标签目录正文与更新原因正确；确认前从 shell 重读 `Wiki/tags.yaml` 仍为旧名称与旧别名。
4. 点击「确认写入」后提示「已确认批次 … · 1 份文档」；从 shell 重读 `Wiki/tags.yaml` 已更新名称与别名且保留 `created_at`，知识页与来源摘要文件哈希完全未变，`.dsh-ip-wiki/batches/` 新增 `manual` 已提交批次（单条 `tag_catalog_change`），`.dsh-ip-wiki/versions/tags/` 留下前后两版，待确认提案目录清空。
5. 390×844 移动视口打开编辑页：`innerWidth` 与 `scrollWidth` 均为 390，编辑表单宽 358、位于视口内，无横向溢出。

临时 DSH 目录、临时库与服务器已删除。

## Alternatives considered

- **让面板或外部脚本直接构造标签目录提案调用 `/wiki/proposal`** —— 需要在 Client 或调用方复制 YAML 序列化、文件精确哈希、校验和标签目录规则，容易与 Host 口径漂移；改为 Host `createTagUpdateProposal()` 复用 `storeDraftProposal()` 与提交预检；落选。
- **把改名实现成「合并到新名称」** —— 会改写页面标签并留下合并历史，违背「单独改名只改显示名称，不合并页面」，也制造无谓的页面版本；落选。
- **对空白、重复或与名称相同的别名静默去重/忽略** —— 用户看不到自己填写的内容为何没有生效，容易误以为保存成功；改为逐项报错并保留表单；落选。
- **同时允许直接编辑已合并标签** —— 已合并标签的状态与 `merged_into` 由合并历史约束，直接改名会混淆是历史标签还是当前标签；当前要求先撤销合并再编辑，界面只对活动标签提供入口；落选。
- **把固定标签等界面偏好一起写进 `tags.yaml`** —— 数据模型规定固定状态、最近使用与排序属于界面偏好，不写入标签事实文件；固定偏好随后在客户端 `localStorage` 落地（见[以浏览器本地偏好固定标签并分组展示](2026-12-22-wiki-tag-pinned-preference.md)），不污染标签目录；落选。

## Consequences

活动标签现在可以在标签中心直接改名与维护别名，变化仍以低风险标签目录待确认提案审阅，确认后才写入 `Wiki/tags.yaml` 并留下不可变版本；改名不触碰任何页面或来源摘要。已合并标签仍需先撤销合并再编辑。固定偏好随后已落地（见[以浏览器本地偏好固定标签并分组展示](2026-12-22-wiki-tag-pinned-preference.md)），「我的标签」首页与最近打开/阅读位置偏好随后已落地（见[以浏览器本地偏好提供首页、最近打开与阅读位置](2026-12-22-wiki-home-recent-reading.md)），合并建议仍只看名称与别名；没有可重建 SQLite/向量索引，旧数据迁入复核与落盘未实现（旧工作台只读迁移清单与归档导出随后已落地，见[旧工作台只读迁移清单与归档导出](2026-12-22-legacy-workbench-migration-inventory.md)）；`web_anchor` 核对随后已按保存的 HTML 快照补上，见[以保存的 HTML 快照核对 web_anchor 证据定位](2026-12-22-wiki-web-anchor-html-snapshot.md)）；DSH 面板席位已验收标签中心合并、撤销合并与本次改名/别名编辑主链路，其他面板交互仍由 jsdom 与独立 harness 覆盖；跨 Host 进程并发写仍未串行化（见 [TECH_DEBT.md](../../TECH_DEBT.md)）。

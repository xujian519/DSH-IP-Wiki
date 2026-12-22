# Note: 在 v1 标签中心提供合并建议、比较页与待确认合并提案

Status: implemented

## Problem

v1 标签目录已经能通过确认批次合并，但面板只按活动标签筛选文档，人看不到哪些标签可能重复、各自有多少页面、最近一次使用和代表页面，也没有入口生成合并提案。产品基线要求标签中心主动列出「待合并建议」，比较页展示页面数、最近使用与代表页面，并且进入比较时不预先选择保留名称（见[设计基线](../../design/2026-12-22-ip-knowledge-redesign.md)与[标签中心原型](../../design/mockups/ip-wiki-tag-manager.html)）。此前 [v1 面板提案正文差异与 modified 修改](2026-12-22-wiki-panel-proposal-edit.md) 与[标签目录批次](2026-12-22-wiki-tag-catalog-batch.md)分别留下了「标签中心尚未实现」和「合并/恢复没有面板入口」的缺口。

## Decision

新增受守卫的标签中心读写能力，面板提供合并建议、比较页与「生成合并提案」，合并仍经待确认提案由人确认后才写 `Wiki/`。

- **只读视图**：[`src/host/wiki-read.ts`](../../../src/host/wiki-read.ts) 新增 `wikiTagCenter(library)`，从同一份校验后的快照和磁盘正文派生 `WikiTagCenter`：
  - `tags[]` 按目录顺序列出活动标签：`counts` 沿用活动标签按知识页状态的计数，同时给出 `page_count`（各状态合计）、`source_count`（带该标签的来源摘要数）、`recent_used_at`（带该标签知识页的最大 `updated_at`，无页面为 `null`）和最多 3 个 `sample_pages`（按最近更新排序的 `WikiListRow`）。
  - `merged[]` 列出 `status: merged` 的标签、原别名、`merged_into`、目标活动标签名 `merged_into_label` 与 `merged_at`。
  - `suggestions[]` 按目录顺序枚举活动标签对，满足任一条件即建议：规范化名称（NFC、压缩空白、转小写）较短者长度大于 1 且被较长者包含时 `reason: label_contains`；或一侧名称等于另一侧别名、或两侧共享同一别名时 `reason: alias_match`。每条建议附带 `shared_pages`（同时带两个标签的知识页数）；不按页面共现单独建议，避免把经常同时出现但语义不同的标签误报为重复。
- **合并提案生成**：[`src/host/wiki-store.ts`](../../../src/host/wiki-store.ts) 的 `createTagMergeProposal(root, { keep_tag_id, merge_tag_id, created_at? })` 在单个串行事务里加载当前库、校验两个标签都存在、都是活动标签且不相同，然后构造一份完整的 after-snapshot：
  - 保留标签的 `aliases` 合并原有别名、被合并标签的 `label` 与其 `aliases`，去重并排除保留标签自身的 `label`。
  - 被合并标签保留原 `id / label / aliases`，改为 `status: merged`、`merged_into: keep.id`、`merged_at: created_at`，不写 `created_at`。
  - 所有知识页与来源摘要中引用被合并标签的文档，`tags` 替换为保留标签并去重，`updated_at` 设为 `created_at`，正文原样保留；frontmatter 由 YAML 重新序列化，再经同一套单记录 Schema、跨文件、追溯与动作语义预检。
  - 批次包含一条 `action: tag_catalog_change`、`target_id: tags` 和每条被改写文档一条 `action: tag_change`，全部为低风险 `low`，`kind: manual`，`confidentiality` 取受影响文档中的最高等级（无受影响文档时为 `public`）。哈希、`bt_` / `chg_` ID 与 `schema_snapshot` 由抽出的 `storeDraftProposal()` 派生，只写 `.dsh-ip-wiki/proposals/`，确认仍走既有 `confirmWikiProposal()` → `commitWikiBatch()`。
  - 失败以 `tag-merge-invalid` 报出并点名 `keep_tag_id` 或 `merge_tag_id`，不创建提案目录。
- **HTTP 契约**：沿用 `/dsh-ip-wiki` 前缀与 `x-dsh-ip-wiki` 守卫头（`src/shared/wire.ts` 新增 `WIKI_TAG_CENTER_PATH`、`WIKI_TAG_MERGE_PATH` 及对应 URL 常量）：
  - GET `/dsh-ip-wiki/wiki/tag-center` 返回 `WikiTagCenter`。
  - POST `/dsh-ip-wiki/wiki/tag/merge` 接收 `{ keep_tag_id, merge_tag_id }`，返回生成的待确认 `WikiProposal`；缺字段或类型错误返回 400 纯字符串错误，标签校验失败返回 400 并透传 `issues`，方法不符返回 405。两条路由此前未改配置字段或守卫头。
- **Client 与面板**：[`src/shared/parse.ts`](../../../src/shared/parse.ts) 新增 `parseWikiTagCenter()` 逐字段解析并检查建议原因枚举；[`src/client/host-api.ts`](../../../src/client/host-api.ts) 新增 `fetchWikiTagCenter()` 与 `createWikiTagMerge()`。[`src/client/WikiPanel.tsx`](../../../src/client/WikiPanel.tsx) 侧栏增加「标签中心」入口与建议数量：
  - 总览列出合并建议（两侧名称、原因、共同页面数）、活动标签（页面数与来源摘要数）与已合并标签（合并目标与时间）；加载中、读取失败和空状态各有提示。
  - 「比较并合并」进入双卡比较页：每侧显示名称、别名、页面数、来源摘要数、最近使用与代表页面（非可用状态带状态芯片）；单选保留名称初始不选中，「生成合并提案」在选择前禁用；选择后显示合并后页面数（两侧页面数之和减去共同页面数）与成为别名的一方。
  - 「生成合并提案」调用 `POST /wiki/tag/merge`，成功后显示提示并自动打开刚生成的待确认提案；人在提案阅读器里确认后才会落盘，同时复用既有差异预览、`modified` 修改与拒绝能力。空结果或旧建议引用已不存在标签时用 `usageFor()` 回退占位，不崩溃。
  - 窄屏（≤720px）下 `.iw-body` 改为纵向堆叠，左栏占满宽度并限制高度为 42vh，比较页卡片改为单列；桌面仍保持左树右阅读区与双列比较卡。
- **测试**：新增 [`tests/wiki-tag-merge.spec.ts`](../../../tests/wiki-tag-merge.spec.ts) 覆盖真实临时库上的合并提案、未使用标签的仅目录合并、无别名默认、保密等级取最高、拒绝/冲突/自身合并不产生提案；[`tests/wiki-read.spec.ts`](../../../tests/wiki-read.spec.ts) 覆盖标签使用统计、代表页截断与排序、合并历史缺失目标、两类建议与共同页面；[`tests/wiki-parse.spec.ts`](../../../tests/wiki-parse.spec.ts)、[`tests/host-api.spec.ts`](../../../tests/host-api.spec.ts)、[`tests/wiki-routes.spec.ts`](../../../tests/wiki-routes.spec.ts)、[`tests/host-entry.spec.ts`](../../../tests/host-entry.spec.ts) 分别覆盖解析、Client 请求、真 socket 路由与 `apply()` 接线；[`tests/wiki-panel.spec.tsx`](../../../tests/wiki-panel.spec.tsx) 覆盖总览、未预选比较页、切换保留名称、生成提案后自动打开、旧建议回退、空状态、加载/失败、合并失败与写入中禁用。

## 验收

除 jsdom 用例与全量覆盖率外，本次用 `ego-browser` 在真实 Chromium 中打开临时 harness：页面通过 [`createHostApi(fetch)`](../../../src/client/host-api.ts) 调用真实的 [`createHandler()`](../../../src/host/routes.ts) 与 [`wiki-store`](../../../src/host/wiki-store.ts)，后端是临时库副本（未触碰真实知识库）。实测步骤与结果：

1. 侧栏显示「标签中心 合并建议 1」；打开总览看到「名称包含 · 共同页面 1」、活动标签 3 与「历史标签 合并到 创造性」。
2. 进入比较页时两个保留名称单选框都未选中，生成按钮禁用；代表页中的待整理页面显示「待整理」芯片，最近使用与别名可见。
3. 选择「创造性」后预览显示「合并后保留：创造性」「合并后页面 3 · 共同页面 1 · 创造性判断 成为别名」；点击「生成合并提案」后提示 `bt_…` 并打开待确认批次，包含标签目录与 `ss_01JABC` / `kp_01JABC` 两项标签变化。
4. 确认前从 shell 重读 `Wiki/tags.yaml` 与 `Wiki/pages/kp_01JABC.md`，`tg_judge` 仍是活动标签、页面仍带两个标签，`.dsh-ip-wiki/proposals/` 下出现待确认目录。
5. 点击「确认写入」后界面显示「已确认批次 `bt_…` · 3 份文档」；从 shell 重读文件确认 `tg_judge` 变为 `merged_into: tg_creative`，保留标签别名增加「创造性判断」，页面与来源摘要的标签都只剩 `tg_creative`，提案目录已移走，正式批次记录存在。
6. 刷新后侧栏标签数为 2；再次打开标签中心显示「暂无合并建议」、活动标签 2、已合并标签 2；打开被改写的知识页，标签芯片只显示「创造性」。
7. 另在 390×844 移动视口打开桩页面验证响应式：左栏宽 390、高 336px，比较页两张卡片纵向堆叠（x=16，宽 358，y=486 与 635），页面 `scrollWidth` 为 390，无横向溢出。

临时 harness、临时库与服务器已删除。

## Alternatives considered

- **只按页面共现或嵌入相似度生成合并建议** —— 经常同时出现的主题并不一定重复，容易把相关但独立的概念推成合并候选；只用名称包含、名称与别名交叉匹配、共享别名做确定性提示，并单独展示共同页面数供人判断；落选。
- **新增路由直接提交合并批次** —— 会绕过待确认提案、无法先看标签目录与页面差异、也不留下拒绝入口；改为只生成待确认提案，复用既有确认/拒绝与差异预览；落选。
- **由 Client 读取快照后自行拼 `tags.yaml` 与页面正文再调用 `/wiki/proposal`** —— 需要把 YAML 序列化、文件精确哈希、Schema 与跨文件校验复制到单文件 Client，且容易与 Host 口径漂移；改为 Host `createTagMergeProposal()` 复用 `storeDraftProposal()` 与预设提交校验；落选。
- **对页面 Markdown 做字符串替换来改 `tags`** —— 对 flow/block YAML、注释与转义容易出错；改为解析成记录、校验后重新序列化，并让整批 after-snapshot 通过同一套 Schema 与跨文件校验；落选。
- **在面板内直接按快照计算标签建议** —— 需要面板额外拉取全量快照并在 Client 重写统计与建议逻辑；改为 Host `wikiTagCenter()` 派生并通过受守卫只读路由提供，和文档读取共用同一套校验库；落选。

## Consequences

标签中心现在能列出确定性的合并建议、比较页面数/最近使用/代表页面，并把合并生成待确认提案；确认前不改 `Wiki/`，合并批次与页面改标签原子提交，结果可在既有提案阅读器里查看差异、改标签目录 YAML 或拒绝。标签目录与页面版本仍按原提交路径保存，历史合并可由新批次恢复。

仍有限制：固定偏好界面随后已由浏览器本地 `localStorage` 提供（见[以浏览器本地偏好固定标签并分组展示](2026-12-22-wiki-tag-pinned-preference.md)），标签改名与别名编辑也已落地（见[以待确认提案编辑标签名称与别名](2026-12-22-wiki-tag-update.md)）；建议只看名称与别名，不接语义模型；标签中心的最近使用取知识页 `updated_at`，来源摘要只计数量；每次读取仍全量扫描磁盘，没有可重建 SQLite/向量索引；DSH 面板席位随后已在隔离 `DSH_HOME` + 临时 profile + 临时库上用官方 `dsh 0.2.3-alpha.3` 与 `ego-browser` 验收合并/撤销合并主链路（见[标签撤销合并](2026-12-22-wiki-tag-unmerge.md) 验收）。「撤销合并」自动反向批次随后已落地（见[以已提交合并批次生成标签撤销合并待确认提案](2026-12-22-wiki-tag-unmerge.md)），合并后被改动或缺少可用前版的页面会被报告并跳过。

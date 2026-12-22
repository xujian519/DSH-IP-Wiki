# Note: 以已提交合并批次生成标签撤销合并待确认提案

Status: implemented

## Problem

[标签中心](2026-12-22-wiki-tag-center.md)已经能生成并确认标签合并提案，但合并之后的标签只能经新提案手工恢复：标签目录把旧标签标为 `merged`，schema 又禁止直接改 `merged_into`，面板没有入口；直接改 `Wiki/tags.yaml` 和页面标签会绕过待确认提案、文件哈希与同批原子校验。合并批次与不可变版本已经保存在 `.dsh-ip-wiki/`，但缺少把这些历史还原成一份可审阅反向提案的能力，也缺少对「合并后页面又被编辑」或「前版版本缺失」这类冲突的保守处理。

## Decision

[`src/host/wiki-store.ts`](../../../src/host/wiki-store.ts) 新增 `createTagUnmergeProposal(root, { merge_tag_id, created_at? })`，从已提交批次与不可变版本构造一份待确认反向提案，确认前不改 `Wiki/`：

- **定位合并批次**：读取 `.dsh-ip-wiki/batches/` 中形如 `bt_*.json` 的记录并做 `changeBatch` 校验，忽略 `rejected` 批次，按 `created_at` 倒序扫描带 `tags` 变更的批次。用变更的前后文件哈希读取 `.dsh-ip-wiki/versions/tags/<revision_id>.yaml` 并核对哈希，选择最近一个「合并前该标签尚未合并到当前保留标签、合并后为 `merged_into` 当前保留标签」的提交。标签不存在或不是 `merged` 状态报 `tag-unmerge-invalid`；找不到合并批次、或批次的前后标签目录版本缺失/内容与哈希不符也报 `tag-unmerge-invalid`（无合并历史）或 `tag-unmerge-conflict`（合并历史不完整）；合并前标签不是活动状态或合并前保留标签缺失/不活动报 `tag-unmerge-conflict` 并点名 `merge_tag_id` / `keep_tag_id`。
- **恢复标签目录**：被合并标签恢复为 `active`，保留当前 `label` / `aliases`（保留合并后的改名或别名编辑），`created_at` 取合并前标签目录版本里的原值；保留标签只移除「合并后相对合并前新增」的别名，因此之后再合并进同一保留标签的别名会保留；其他标签条目不动。恢复后别名列表为空时省略 `aliases` 字段。
- **恢复页面标签分布**：只处理该合并批次里的 `tag_change` 目标。当前文件字节仍等于合并批次 `after_sha256` 且前版版本存在、哈希匹配并可通过记录校验时，把该页/来源摘要的 `tags` 恢复为合并前的标签列表、`updated_at` 设为本次提案的 `created_at`，正文原样保留；当前文件缺失、合并后被改动或前版版本缺失/损坏时不改动该页，并在返回值的 `skipped` 中记录 `missing_current` / `modified_after_merge` / `missing_before_version`，同时在标签目录变化项的 `reason` 中列出跳过的目标 ID。
- **提案形态**：批次 `kind: rollback`，`confidentiality` 取实际恢复文档的最高等级（没有恢复文档时为 `public`），变化项固定为一条低风险 `tag_catalog_change`（`target_id: tags`）加每条恢复文档一条低风险 `tag_change`，复用 `storeDraftProposal()` 写入 `.dsh-ip-wiki/proposals/`，确认仍走 `confirmWikiProposal()` → `commitWikiBatch()`，同样受 Schema、前后哈希、动作语义与跨文件校验约束。
- **HTTP 契约**：沿用 `/dsh-ip-wiki` 前缀与 `x-dsh-ip-wiki` / `Sec-Fetch-Site` 守卫（[`src/shared/wire.ts`](../../../src/shared/wire.ts) 新增 `WIKI_TAG_UNMERGE_PATH` 与 `WIKI_TAG_UNMERGE_URL`）。POST `/dsh-ip-wiki/wiki/tag/unmerge` 接收 `{ merge_tag_id }`，返回 `{ proposal, skipped }`；缺字段或类型错误返回 400 纯字符串错误，标签/历史校验失败返回 400 并透传 `issues`，方法不符返回 405。路由只做请求校验与转调，不新增前缀、守卫头或配置字段。
- **Client 与面板**：[`src/shared/parse.ts`](../../../src/shared/parse.ts) 新增 `parseWikiTagUnmergeResult()` 逐字段解析提案与跳过原因枚举；[`src/client/host-api.ts`](../../../src/client/host-api.ts) 新增 `createWikiTagUnmerge()`。[`src/client/WikiPanel.tsx`](../../../src/client/WikiPanel.tsx) 在标签中心「已合并标签」每行增加「撤销合并」按钮，请求期间禁用所有标签中心操作；成功后提示新提案 ID（有跳过时附「跳过冲突页面 N」）并自动打开待确认提案，复用既有差异预览、`modified` 修改与拒绝能力；失败显示错误并保留现场。[`src/client/styles.ts`](../../../src/client/styles.ts) 为 `.iw-banner .iw-chip` 允许换行，避免长提案 ID 与跳过计数在窄屏撑宽页面。
- **测试**：新增 [`tests/wiki-tag-unmerge.spec.ts`](../../../tests/wiki-tag-unmerge.spec.ts) 覆盖真实临时库上的完整反向提案与确认、合并后改动/缺少当前页/缺少或损坏前版的跳过与报告、保密等级、保留后续合并别名、缺失/活动/无历史标签与各类历史缺口，以及保留标签在合并前不存在/不活动、标签合并前缺失、已合并到别处、无前版目录、损坏批次记录、历史中无标签/非合并状态批次、恢复合并前无标签页面等边界；[`tests/wiki-routes.spec.ts`](../../../tests/wiki-routes.spec.ts)、[`tests/host-entry.spec.ts`](../../../tests/host-entry.spec.ts)、[`tests/host-api.spec.ts`](../../../tests/host-api.spec.ts)、[`tests/wiki-parse.spec.ts`](../../../tests/wiki-parse.spec.ts)、[`tests/client-entry.spec.tsx`](../../../tests/client-entry.spec.tsx)、[`tests/wiki-panel.spec.tsx`](../../../tests/wiki-panel.spec.tsx) 分别覆盖真实 socket 先合并后撤销并确认、`apply()` 接线、Client 请求、解析与面板按钮/跳过提示/失败/写入中禁用。

## 验收

除 jsdom 用例与全量覆盖率外，本次用 `ego-browser` 在真实 Chromium 中打开临时 harness：页面通过 [`createHostApi(fetch)`](../../../src/client/host-api.ts) 调用真实的 [`createHandler()`](../../../src/host/routes.ts) 与 [`wiki-store`](../../../src/host/wiki-store.ts)，后端是临时库副本（未触碰真实知识库）。实测步骤与结果：

1. 桌面视口从标签中心比较「创造性」与「创造性判断」，选定保留「创造性」并生成合并提案；确认前从 shell 重读 `Wiki/tags.yaml` 确认 `tg_judge` 仍为 `active`。确认后界面显示「已确认批次 … · 4 份文档」，再打开标签中心看到「已合并标签（1）」与「撤销合并」按钮。
2. 点击「撤销合并」后提示「已生成撤销合并提案，请在待确认提案中确认 bt_…」，自动打开「回滚 · 4 变化」待确认批次；标签目录正文中 `tg_judge` 恢复为 `active` 并带回原 `created_at`，`tg_creative` 别名恢复为合并前的「创造性判断」。确认前从 shell 重读 `Wiki/tags.yaml` 与 `Wiki/pages/kp_01JABC.md`，`tg_judge` 仍为 `merged_into: tg_creative`、页面仍只有 `tg_creative`。
3. 点击「确认写入」后显示「已确认批次 … · 4 份文档」；从 shell 重读确认 `Wiki/tags.yaml` 中 `tg_judge` 恢复 `active`、`tg_creative` 别名只剩「创造性判断」，`kp_01JABC` 恢复 `['tg_creative', 'tg_judge']`、`ss_01JABC` 恢复 `['tg_judge']`，`.dsh-ip-wiki/batches/` 新增 `rollback` 已提交批次，待确认提案目录清空，标签中心恢复两条活动标签与一条合并建议。
4. 再次合并并在 shell 里给 `Wiki/pages/kp_01JXYZ.md` 追加一行后点击「撤销合并」：提示「… · 跳过冲突页面 1」，打开的待确认批次只有 3 项变化，标签目录变化原因写明「跳过 1 个冲突页面：kp_01JXYZ」；确认后从 shell 重读确认 `kp_01JXYZ` 仍是外部编辑后的内容且标签只保留 `tg_creative`，其他页面与标签目录正常恢复，正式 `rollback` 批次记录只含恢复的三份文档。
5. 在 390×844 移动视口验证标签中心与待确认提案页：左栏纵向堆叠（宽 390、高 355），修复前带跳过计数的提示条因 `.iw-chip` 不换行把布局视口撑到 570px；给 `.iw-banner .iw-chip` 增加换行后，提示条宽 366、高 33，页面 `scrollWidth` 为 390，无横向溢出。
6. 隔离 `DSH_HOME`（临时 web profile 链接本仓库 `dsh-ip-wiki`、叠加临时库配置 patch）启动官方 `dsh 0.2.3-alpha.3` Web 服务，用 `ego-browser` 在真实 DSH 面板席位完成验收：侧栏「IP 知识库」打开旧卡片面板初始视图并显示临时库卡片树，切到「知识库」后进入 v1 阅读器；标签中心比较并生成合并提案、确认前 shell 重读 `Wiki/tags.yaml` 仍为活动标签、确认后出现「已撤销合并」按钮；点击「撤销合并」生成 `回滚` 待确认提案、确认前 shell 重读仍为 `merged`、确认后 shell 重读目录与页面标签恢复并留下 `manual` 与 `rollback` 批次记录，切回「卡片库」旧面板仍正常渲染。真实用户 profile 与真实知识库均未改动。

临时 harness、临时库、隔离 DSH 目录与服务器已删除。

## Alternatives considered

- **面板或客户端直接拼反向 `tags.yaml` 与页面正文再调用 `/wiki/proposal`** —— 需要把 YAML 序列化、文件精确哈希、批次历史读取与 Schema 校验复制到单文件 Client，且容易与 Host 口径漂移；改为 Host `createTagUnmergeProposal()` 复用 `storeDraftProposal()` 与既有提交预检；落选。
- **直接按当前带保留标签的页面推断并恢复** —— 无法区分页面合并前只带被合并标签、还是同时带两个标签，也不知道合并前的别名与创建时间；改为读取合并批次的 `tag_change` 列表与前后标签目录版本；落选。
- **把 `Wiki/tags.yaml` 整份回滚到合并前版本** —— 会丢掉合并之后对标签目录的其他修改，例如把另一个标签再合并进同一保留标签；改为只撤销本次合并的增量（被合并标签状态、保留标签新增的别名、批次列出的页面）；落选。
- **只要有一页合并后被改动或前版版本缺失就拒绝生成整份提案** —— 一次后续编辑会让撤销合并永远无法进行；改为保守跳过该页并结构化报告 `skipped`，同时恢复标签目录与其余页面，跳过页留给后续人工处理；落选。
- **在 Schema 中给已合并标签增加批次引用或撤销标记** —— 需要修改已发布的记录契约与全部校验路径；改为从现有批次记录与不可变版本派生，不引入新字段；落选。
- **提供自动撤销「撤销合并」或级联反向批次** —— 会把一次审阅变成可递归的回滚链，且同样要处理后续编辑冲突；当前每次撤销都只生成一份等待人确认的普通反向提案，之后可按需要再合并或手动调整；落选。

## Consequences

标签中心的「已合并标签」现在可以直接生成反向待确认提案：Host 从已提交合并批次与不可变版本恢复标签目录和未改动的页面标签，合并后被改动或缺少可用前版的页面被列为冲突并跳过，确认后留下新的 `rollback` 批次记录与版本，仍可再次合并。合并与撤销都经过待确认提案，确认前不改 `Wiki/`。

仍有限制：自动反向只处理标准合并批次里的 `tag_change` 文档，被跳过页面不会自动修复；合并后对已合并标签自身的 `label` / `aliases` 编辑会保留，但其 `merged_at` 历史不重写；撤销本身没有自动“恢复上一版”入口。标签改名/别名编辑与固定偏好随后已落地（见[以待确认提案编辑标签名称与别名](2026-12-22-wiki-tag-update.md) 与[以浏览器本地偏好固定标签并分组展示](2026-12-22-wiki-tag-pinned-preference.md)），合并建议只看名称与别名；没有可重建 SQLite/向量索引，旧数据迁入复核与落盘未实现（旧工作台只读迁移清单与归档导出随后已落地，见[旧工作台只读迁移清单与归档导出](2026-12-22-legacy-workbench-migration-inventory.md)）；`web_anchor` 核对随后已按保存的 HTML 快照补上，见[以保存的 HTML 快照核对 web_anchor 证据定位](2026-12-22-wiki-web-anchor-html-snapshot.md)）；DSH 面板席位已验收标签中心合并/撤销合并主链路，其他面板交互仍由 jsdom 与独立 harness 覆盖；跨 Host 进程并发写仍未串行化（见 [TECH_DEBT.md](../../TECH_DEBT.md)）。

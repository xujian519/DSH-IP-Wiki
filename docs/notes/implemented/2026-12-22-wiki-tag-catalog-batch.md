# Note: 以确认批次原子写入标签目录

Status: implemented

## Problem

`Wiki/tags.yaml` 保存标签身份、别名和合并关系，但批次提交入口此前只接受 `kp_` 知识页和 `ss_` 来源摘要。合并标签时既要更新目录，也要把引用旧标签的页面改为保留标签；两者若分两次写，中途失败会留下页面引用已合并标签或目录找不到对应标签的半成品。直接把 YAML 当普通附件写入，又无法复用批次的风险、决定、版本和中断恢复。

## Decision

标签目录作为与页面相同的批次变更项参与 `commitWikiBatch()`：`changes[]` 使用 `action: tag_catalog_change`、`target_id: tags`，after-image 是完整 `tags.yaml` 内容（`documents` 中 `target_id: tags`），`before_sha256` / `after_sha256` 是文件精确 UTF-8 字节哈希。[`ip-wiki-records.v1.schema.json`](../../../schemas/ip-wiki-records.v1.schema.json) 为动作枚举加入该动作，并把 `target_id` 模式扩展为页面、来源摘要 ID 或 `tags`。

创建提案与提交时都复用同一份规划校验：标签目录 YAML 先按 `tagCatalog` Schema 校验；前后哈希必须匹配，`tags.yaml` 不存在时允许 `before_sha256: null`，存在时不允许，after 与 before 字节相同按 `no-op-change` 拒绝；动作与目标必须配对。服务端还核对已有标签记录：已有标签 ID 不能从目录中删除，活动标签的 `created_at` 不可改，已合并标签的 `merged_into` 不可直接改写，必须先通过新批次恢复为活动标签再重新合并。标签目录变更可以标为 `low`（整批确认）或 `key`（逐项决定）。提交后的完整 after-snapshot 仍交给 `validateModelSnapshot()`：页面只能引用活动标签，所以合并标签必须把相关页面的 `tag_change` 放在同一批次，否则整批被 `inactive-tag` 拦下；不需要单独维护合并与页面的中间状态。

目录写入继续使用现有不可变版本、暂存、恢复日志和批次标记：`tags.yaml` 的版本保存在 `.dsh-ip-wiki/versions/tags/<revision_id>.yaml`，批次结果以 `target_id: tags`、`path: Wiki/tags.yaml` 返回。待确认提案把标签目录正文存为 `documents/tags.yaml`，确认时可以沿用 `modified` 决定替换完整 YAML。读取层不改变标签口径，多条标签仍默认取交集。

[`wiki-tag-catalog.spec.ts`](../../../tests/wiki-tag-catalog.spec.ts) 在临时库上验证从无到有创建 `tags.yaml`、前后版本、低风险与关键决定、陈旧哈希/无效 YAML/无效动作/空与不匹配前版、删除与创建时间/合并目标保护、合并与页面改标签的原子快照及半批拒绝；[`proposals.spec.ts`](../../../tests/proposals.spec.ts) 覆盖标签目录提案的保存与确认；[`data-model-schema.spec.ts`](../../../tests/gates/data-model-schema.spec.ts) 覆盖 `tag_catalog_change` 和非法目标路径。

## Alternatives considered

- **在批次记录上增加独立的 `tag_catalog` 字段** —— 需要另造一套变更 ID、决定、文档收集和提案覆盖逻辑，还要放宽 `changes[]` 的最少一项约束；复用 `changes[]` 让风险、决定、拒绝和正文覆盖只有一条路径；落选。
- **每个标签作为一个 `tg_…` 变更项** —— 一次合并或改名写入的是同一个 `tags.yaml` after-image，拆成多个变更项会重复声明同一文件，也无法保证同一文件的多个变更同时生效；落选。
- **标签目录单独成批，不与页面改标签同批** —— 合并所需的 after-snapshot 跨记录校验会看到中间状态，前写目录留下孤立引用、前写页面留下未知标签；落选。
- **允许删除标签、修改创建时间或直接改已合并目标** —— 破坏稳定身份和合并历史，并让已迁移页面究竟属于哪个标签变得含糊；要求先恢复再合并；落选。

## Consequences

标签目录现在可以经人工确认批次与页面一起原子变更，旧版保留为不可变版本，拒绝与中断恢复沿用同一套日志。Schema 文件字节随本改动变化，`currentSchemaSnapshot()` 随之变化，旧 Schema 下生成的待确认提案会在确认时被 `schema-snapshot-mismatch` 拒绝并需要重新生成。标签目录的变更历史、别名维护和合并/恢复最初只有 Host 与[Wiki HTTP 路由](2026-12-22-wiki-http-routes.md)服务，v1 智能体工具见[v1 智能体工具入口](2026-12-22-wiki-agent-tools.md)，面板标签中心随后补上合并建议、比较页与待确认合并提案（见[在 v1 标签中心提供合并建议、比较页与待确认合并提案](2026-12-22-wiki-tag-center.md)），自动撤销合并随后由 `createTagUnmergeProposal()` 与 POST `/wiki/tag/unmerge` 补上（见[以已提交合并批次生成标签撤销合并待确认提案](2026-12-22-wiki-tag-unmerge.md)），标签改名/别名编辑随后由 `createTagUpdateProposal()` 与 POST `/wiki/tag/update` 补上（见[以待确认提案编辑标签名称与别名](2026-12-22-wiki-tag-update.md)），固定偏好随后由浏览器本地 `localStorage` 提供（见[以浏览器本地偏好固定标签并分组展示](2026-12-22-wiki-tag-pinned-preference.md)），旧数据迁入复核与落盘仍未实现（旧工作台只读迁移清单与归档导出随后已落地，见[旧工作台只读迁移清单与归档导出](2026-12-22-legacy-workbench-migration-inventory.md)）；跨 Host 进程并发写仍由第一期范围排除，保密等级模型路由与结果过滤按用户要求暂缓。

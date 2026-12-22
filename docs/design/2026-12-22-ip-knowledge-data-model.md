# IP 知识库页面与数据字段

> 状态：字段契约、机器 Schema、跨文件校验、运行时文件读取、待确认提案层、批次提交入口（含标签目录）、来源追溯、读取时 `needs_review` 派生、受守卫的 v1 HTTP 路由、只读视图（标签计数、标签中心建议与合并历史、范围列表、全文检索、反向关系）、Client v1 响应解析、面板中的 v1 阅读器、材料收件箱（粘贴原文/文本文件/网页链接快照导入不可变 Raw、内容哈希去重、阶段标记、多选逐份整理、记录移除、按需语义近似重复提示与接入真实 DSH 讨论会话）、首页（我的标签/继续阅读/最近主题/待确认批次）与浏览器本地最近打开、筛选范围、阅读滚动位置偏好、标签中心（合并建议/比较页/待确认合并提案/活动标签改名与别名编辑/固定标签偏好/已合并历史撤销合并）、提案正文差异与 `modified` 修改/确认/拒绝界面，以及四个 `ip_wiki_v1_*` 智能体工具、旧工作台只读迁移清单与迁入复核（四种去向落盘）已实现（旧卡片面板保留并仍为初始视图）。上游产品约束见[设计基线](2026-12-22-ip-knowledge-redesign.md)，机器契约见 [`ip-wiki-records.v1.schema.json`](../../schemas/ip-wiki-records.v1.schema.json)，单记录正负样本见[数据模型门禁](../../tests/gates/data-model-schema.spec.ts)，跨文件校验见 [`data-model.ts`](../../src/host/data-model.ts) 与[跨文件用例](../../tests/data-model-validator.spec.ts)，写入链路见[批次提交记录](../notes/implemented/2026-12-22-wiki-batch-commit.md)、[待确认提案记录](../notes/implemented/2026-12-22-wiki-proposal-inbox.md)、[标签目录批次记录](../notes/implemented/2026-12-22-wiki-tag-catalog-batch.md)与[Wiki HTTP 路由](../notes/implemented/2026-12-22-wiki-http-routes.md)，读取视图与路由见[阅读视图、范围过滤与 Client 字段解析](../notes/implemented/2026-12-22-wiki-read-views.md)与[只读阅读路由](../notes/implemented/2026-12-22-wiki-read-routes.md)，面板接线见[在面板里接入 v1 阅读器与提案确认](../notes/implemented/2026-12-22-wiki-panel.md)，智能体工具见[v1 智能体工具入口](../notes/implemented/2026-12-22-wiki-agent-tools.md)，面板提案差异与修改见[在 v1 面板里预览提案正文差异并支持 modified 修改](../notes/implemented/2026-12-22-wiki-panel-proposal-edit.md)，标签中心见[在 v1 标签中心提供合并建议、比较页与待确认合并提案](../notes/implemented/2026-12-22-wiki-tag-center.md)，标签撤销合并见[以已提交合并批次生成标签撤销合并待确认提案](../notes/implemented/2026-12-22-wiki-tag-unmerge.md)，标签改名/别名编辑见[以待确认提案编辑标签名称与别名](../notes/implemented/2026-12-22-wiki-tag-update.md)，标签固定偏好见[以浏览器本地偏好固定标签并分组展示](../notes/implemented/2026-12-22-wiki-tag-pinned-preference.md)，网页锚点核对见[以保存的 HTML 快照核对 web_anchor 证据定位](../notes/implemented/2026-12-22-wiki-web-anchor-html-snapshot.md)，首页与阅读位置偏好见[以浏览器本地偏好提供首页、最近打开与阅读位置](../notes/implemented/2026-12-22-wiki-home-recent-reading.md)，旧工作台只读迁移清单见[旧工作台只读迁移清单与归档导出](../notes/implemented/2026-12-22-legacy-workbench-migration-inventory.md)，迁入复核与四种去向落盘见[旧工作台迁入复核与四种去向落盘](../notes/implemented/2026-12-22-legacy-migration-review.md)。

## 1. 目标与边界

字段设计要保证五件事：机器能够稳定引用，人能够在 Obsidian 或文本编辑器里直接读懂，原始依据可以精确回到位置，人工确认和版本可以恢复，SQLite 被删除后知识本身不丢失。

知识页采用 Markdown 正文加 YAML frontmatter。Markdown 中的字段是长期事实；运行队列、使用日志和搜索缓存不写进知识正文。字段缺省必须有清楚语义，不能靠模型猜。

第一期单用户，因此没有 `owner`、`role`、`permissions`。`confidentiality` 管材料用途和模型路由，不等同于账号权限。

## 2. 稳定身份与文件

所有跨对象引用都使用稳定 ID，不使用标题、文件路径或标签名。ID 由系统生成，后续不可变。

| 对象 | 前缀 | 说明 |
| --- | --- | --- |
| 原始来源 | `src_` | 一份进入 Raw 的材料 |
| 来源摘要 | `ss_` | Wiki 中对应某份来源的摘要页 |
| 知识页 | `kp_` | 主题、子主题、方法或实例页 |
| 标签 | `tg_` | 标签目录中的稳定身份 |
| 证据引用 | `ev_` | 页面内引用一段来源原文的身份 |
| 关系 | `rel_` | 一条有方向的关系 |
| 批次 | `bt_` | 一次提议、确认、拒绝或恢复 |
| 版本 | `rv_` | 一次提交后形成的不可变页面版本 |

原始附件用内容地址 `sha256` 保存；页面和批次用随机 ID，不把内容哈希当实体 ID，因为同一页面会持续修改。

文件只使用少量稳定目录：

```text
Raw/
  sources/<source_id>/source.yaml      来源清单与文件哈希
  sources/<source_id>/assets/          原始文件或网页剪藏附件
  sources/<source_id>/extracted/       派生文本，可重新生成
Wiki/
  sources/<source_id>.md               来源摘要
  pages/<page_id>.md                   知识页
  tags.yaml                            标签、别名与合并记录
Schema/
  wiki.md                              当前有效规则入口
  schemas/data-model.md                字段契约
.dsh-ip-wiki/
  proposals/<batch_id>/batch.json      待确认批次（pending）
  proposals/<batch_id>/documents/      待确认变更的完整 after Markdown
  batches/<batch_id>.json              已确认或已拒绝批次与人的决定
  versions/<page_id>/<revision_id>.md  不可变版本
  versions/tags/<revision_id>.yaml     tags.yaml 不可变版本
  transactions/<batch_id>/journal.json 待恢复提交及其提交标记
  transactions/<batch_id>/staged/      提交前暂存的新内容与前版备份
  logs/                                使用与系统事件
```

文件名可以为了阅读而调整；路径不是身份。`extracted/`、搜索索引和向量都可以重建。

## 3. 页面类型

系统只强制两个 `record_type`：

- `source_summary`：一份原始材料的来源摘要，属于资料来源层。
- `knowledge_page`：主题、子主题、方法、清单或实例，属于正式知识层。

不再强制 `experience / decision / snippet` 等业务类型。旧类型保留在迁移来源中，不参与新页面必填字段。

### 3.1 状态

`status` 只有以下值：

| 值 | 含义 | 是否进入默认浏览和正式回答 |
| --- | --- | --- |
| `draft` | 尚未确认 | 否 |
| `available` | 人已确认，可以在写明范围内使用 | 是 |
| `needs_review` | 曾可用，但依据、范围、来源或外部修改需要复核 | 否 |
| `superseded` | 已被另一页替代 | 历史入口可见，默认不读 |
| `archived` | 人主动退出使用，但未指定新页替代 | 历史入口可见，默认不读 |

待整理、正在讨论和待确认属于 Inbox 与批次状态，不写进正式页面状态。时间过期由 `scope.effective_to` 与查询时间计算，不把页面文件改成过期；当前实现在读取派生时把 `scope.uncertainty` 非空或 `effective_to` 已过的 `available` 页面/来源摘要标成 `needs_review`，不改写磁盘。

## 4. 原始来源与证据

### 4.1 原始来源清单 `source.yaml`

清单说明原始文件是什么、从哪里来以及怎样核对。它和 `assets/` 一起进入后不修改；材料处理到哪一步属于 Inbox 运行态。

| 字段 | 必填 | 类型 | 说明 |
| --- | --- | --- | --- |
| `schema_version` | 是 | 整数 | 字段契约版本 |
| `id` | 是 | `src_…` | 来源 ID |
| `source_type` | 是 | 枚举 | `article / judgment / decision / statute / guideline / review / note / webpage / other` |
| `title` | 是 | 文本 | 标题；无法识别时保留原文件名 |
| `captured_at` | 是 | 时间 | 进入本机的时刻 |
| `published_at` | 否 | 日期或时间 | 原文发布日期；未知留空，不猜 |
| `issuer` | 否 | 文本 | 法院、机关、作者或发布机构 |
| `jurisdiction` | 否 | 代码 | 例如 `CN` |
| `confidentiality` | 是 | 枚举 | `public / internal / confidential`，按未知时最严原则默认 |
| `origin` | 是 | 对象 | 文件、网页链接、浏览器剪藏或复盘导出及原始引用；`file` 必须带 `supplied_name`，`url` 必须带合法 `url`，`clip` 可省略 `url`（粘贴原文） |
| `files` | 是 | 列表 | 资产 ID、相对路径、媒体类型、字节数、SHA-256 |
| `extracted_text` | 否 | 列表 | 派生文本路径、抽取器与版本；可重新生成 |
| `version_of` | 否 | `src_…` | 同一材料的另一版本；新版本仍是新来源，不覆盖旧来源 |

来源清单不保存客户、案卷状态或案件阶段等案件管理字段。需要说明背景时写一段非结构化 `capture_note`，并按保密等级处理。

### 4.2 证据引用 `evidence[]`

证据属于知识页，保存“这段结论对应哪份原始材料的哪一段”。同一条原文可以被多页分别引用；重复保存小段原文换取页面自包含与路径独立。

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `id` | 是 | 本页内唯一的 `ev_…`，正文用 `[^ev_…]` 引用 |
| `source_id` | 是 | 指向原始来源 |
| `role` | 是 | `supports / contradicts / limits / context`，说明这段证据怎样影响当前判断 |
| `quote` | 是 | 逐字摘录；不能由模型改写 |
| `quote_sha256` | 是 | 对统一换行与空白后的引文计算，用来发现引文被改动 |
| `locator` | 是 | 页码、章节、段落、字符范围或网页锚点；能确定多少写多少 |
| `source_description` | 否 | 对版本、程序或上下文的一句固定说明 |

`quote_sha256` 对引文做 Unicode NFC、把 `CRLF/CR` 统一为 `LF`、把连续空白折叠为一个 ASCII 空格并去掉首尾空白，再按 UTF-8 计算 SHA-256。写入和校验必须复用[同一个函数](../../src/host/data-model.ts)，不能各写一遍规范化规则。

`locator` 按来源清单声明的 `extracted_text` 纯文本核对：换页符 `\f` 分割页码（第 1 页从开头到第一个 `\f`）；段落按空行或换页符分块并忽略空块，从 1 开始计数；章节以 `#` 到 `######` 开头的 Markdown 标题界定，范围到下一个同级或更高级标题为止；`start_char` 与 `end_char` 是原始解码文本按 Unicode 码点计的 0 起始半开区间，区间规范化后必须等于引文。多个 locator 字段同时出现时，页码/章节/段落/字符范围必须在同一份抽取文本中同时成立，`web_anchor` 也必须同时成立。`web_anchor` 按来源清单 `files[]` 中媒体类型为 `text/html` 或 `application/xhtml+xml` 的保存快照核对：去掉首尾空白与可选前导 `#` 后匹配元素 `id` 或 `name` 属性（属性名不区分大小写，属性值区分大小写并解码常见 HTML 实体），引文规范化后必须出现在该元素的文本中；注释、声明、处理指令、CDATA、`script`/`style` 内容忽略，空元素与自闭合元素文本为空，嵌套标签按结构匹配，不推断 HTML5 可选结束标签（锚点元素需显式闭合）。缺少 HTML 快照、锚点不存在或元素文本不含引文都按 locator 不一致报出。详见[以保存的 HTML 快照核对 web_anchor 证据定位](../notes/implemented/2026-12-22-wiki-web-anchor-html-snapshot.md)。

证据的 `role` 与页面关系的类型分开：证据说明一段原文如何被使用，关系说明两个知识页之间有什么联系。

## 5. 知识页 `knowledge_page`

以下字段写在 Markdown frontmatter。正文保持自由，根据内容写当前认识、条件、例外和争议，不把段名当硬编码枚举。

| 字段 | 必填 | 类型 | 说明 |
| --- | --- | --- | --- |
| `schema_version` | 是 | 整数 | 字段契约版本 |
| `id` | 是 | `kp_…` | 稳定页面 ID |
| `record_type` | 是 | `knowledge_page` | 与来源摘要区分 |
| `title` | 是 | 文本 | 当前规范标题 |
| `aliases` | 否 | 文本列表 | 旧标题或搜索别名，不承担页面身份 |
| `status` | 是 | 枚举 | 见 3.1 |
| `confidentiality` | 是 | 枚举 | 沿用材料三级；页面不得低于最敏感依据的等级 |
| `scope` | 是 | 对象 | 适用范围，见下 |
| `tags` | 否 | `tg_…` 列表 | 只保存规范标签 ID；显示名来自标签目录 |
| `evidence` | 是 | 列表 | 至少一条；正式页没有证据不能为 `available` |
| `relations` | 否 | 列表 | 本页主动建立的关系；反向入口由索引计算 |
| `created_at` | 是 | 时间 | 首次形成页面 |
| `updated_at` | 是 | 时间 | 最近一次确认修改 |
| `migration` | 否 | 对象 | 旧系统或当前卡片库的来源记录 |

不再把 `confidence`、`quality` 数字作为正式知识字段。旧库的数字只作迁移参考；是否可用由状态、依据、范围和人确认决定，不由数字阈值决定。

### 5.1 `scope`

`scope` 只保存可稳定筛选的条件，不重复正文里的完整适用说明。辖区、程序和日期是受控字段，不由页面随意输入；界面用中文名称、下拉和自动补全呈现，底层保存稳定代码。

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `jurisdictions` | 是 | 列表；空列表表示没有限定到某个辖区，不表示未知 |
| `procedures` | 是 | 例如 `examination / reexamination / invalidation / litigation`；空列表表示未限定程序 |
| `effective_from` | 否 | 规则开始适用的已知日期；未知留空，不推断 |
| `effective_to` | 否 | 结束日期；没有明确结束留空 |
| `uncertainty` | 否 | 对范围本身仍有疑问时的一句说明；存在时读取派生为待复核（不改写文件） |

辖区和程序的取值来自 Schema；新增值通过 Schema 版本确认后生效，界面不把中文名称当作身份。日期使用明确日期，未知不填，不能以今天或猜测值代替。主题、业务领域和临时归类继续使用自由标签，不放入 `scope`。

客户保密或只允许在特定情境使用，通过 `confidentiality`、标签和正文条件表达，不建设客户或案卷外键。

### 5.2 `evidence[]` 最低要求

正式知识页至少有一条证据。个人经验和复盘也能成为证据：把复盘记录或旧条目本身作为 `source_type: note/review` 的原始来源，再引用其中对应段落。这样“凭经验”仍然可以追溯当时原话，不需要造一个虚假的权威来源。

来源文件缺失时仍可保留引文和历史，但证据标记为无法核对当前原始文件，相关页进入或保持待复核；不能继续显示“原文可核对”。

### 5.3 `relations[]`

每条关系从“拥有该列表的页面”出发，指向一页目标。

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `id` | 是 | `rel_…` |
| `type` | 是 | `contradicts / limits / supersedes / related` |
| `target_id` | 是 | 目标 `kp_…` |
| `rationale` | 条件必填 | 冲突、限制和替代必须至少有说明或证据，一般关联可省略 |
| `evidence_refs` | 否 | 引用本页 `evidence[].id` |
| `state` | 条件必填 | 冲突使用 `open / resolved`；已解决时写 `resolution_note` |

`supersedes` 存放在新页并指向旧页；旧页状态由确认后的事务同步为 `superseded`。两个字段若不一致，检查报严重错误，不静默决定哪边正确。依据本身通过 `evidence[]` 保存，不另造页面到来源的关系表。

### 5.4 `migration`

迁移页保留来源，但不继续污染新标签和分类：

```yaml
migration:
  system: patent-workbench
  source_batch: mig_20261222_01
  original_id: "a8f1…"
  original_records:
    - database: workbench-a
      kind: lesson
      tags: ["答复策略", "审查尺度"]
    - database: workbench-b
      kind: lesson
      tags: ["答复策略"]
  imported_at: 2026-12-22T18:00:00+08:00
```

旧标签作为别名或历史信息迁移，是否进入新标签目录由标签合并流程决定。

## 6. 来源摘要页 `source_summary`

来源摘要只负责说明“这份材料是什么、讲了什么、有哪些可取之处”，不替代原始来源，也不把每个观点拆成新主题。

它使用与知识页相同的稳定 ID、标题、状态、隐私、标签和版本基础字段，另外增加：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `record_type` | 是 | 固定为 `source_summary` |
| `source_id` | 是 | 唯一对应一份 `src_…` |
| `evidence` | 是 | 摘要中引用的原文段落；可以只有一条对应全文的锚点 |
| `scope` | 否 | 只有来源本身需要按辖区、程序或时间检索时才填写 |
| `relations` | 否 | 与相关知识页的一般关联；主要影响通过普通 Wiki 批次写入知识页 |

一份 Raw 只有一份当前来源摘要。重新整理同一来源时更新摘要并形成版本；原始文件变化必须创建新 `source_id`，旧摘要保留历史。

## 7. 标签目录

页面只保存标签 ID，标签名称、别名和合并只在一个目录维护。`tags.yaml` 的逻辑结构如下：

```yaml
schema_version: 1
tags:
  - id: tg_01J...
    label: 创造性
    aliases: ["创造性判断"]
    status: active
    created_at: 2026-12-22T10:00:00+08:00
  - id: tg_01K...
    label: 创造性判断
    status: merged
    merged_into: tg_01J...
    merged_at: 2026-12-22T18:10:00+08:00
```

`label` 只要求唯一且非空；`aliases` 是合并或明确认同的旧名。固定状态、最近使用和排序属于界面偏好，不写入标签事实文件。固定标签当前由 [`src/client/wiki-prefs.ts`](../../src/client/wiki-prefs.ts) 以 `dsh-ip-wiki.pinned-tags.v1` 保存在浏览器 `localStorage`，只在标签中心用于固定/取消固定与置顶分组，读取畸形或存储不可用时回退为空，不生成提案、批次或版本，详见[标签固定偏好](../notes/implemented/2026-12-22-wiki-tag-pinned-preference.md)。

合并时，相关页面中的旧标签 ID 统一替换为保留 ID；标签目录把旧 ID 标为 `merged` 并写 `merged_into`。历史版本保留合并前内容，撤销通过新批次恢复：`createTagUnmergeProposal()` 从已提交合并批次与不可变版本还原标签目录和未改动页面的标签分布，合并后被改动或缺少可用前版的页面跳过并报告，生成 `kind: rollback` 的待确认提案，详见[标签撤销合并](../notes/implemented/2026-12-22-wiki-tag-unmerge.md)。标签中心由 [`wikiTagCenter()`](../../src/host/wiki-read.ts) 从快照和正文派生活动标签使用、已合并历史与按名称包含/别名匹配得到的合并建议；`createTagMergeProposal()` 生成待确认批次（目录变更与所有相关页面的 `tag_change` 同批、均为低风险、保密等级取受影响文档最高），人在提案阅读器确认后才落盘，详见[标签中心](../notes/implemented/2026-12-22-wiki-tag-center.md)。`createTagUpdateProposal()` 只改活动标签的名称与别名（校验非空、活动名称唯一、别名去重且不重复名称），生成仅含 `tag_catalog_change` 的低风险待确认提案，不改页面与来源摘要的标签，详见[标签改名/别名编辑](../notes/implemented/2026-12-22-wiki-tag-update.md)。

标签目录只通过确认批次写入：`changes[]` 使用 `action: tag_catalog_change`、`target_id: tags`，after-image 是完整 `tags.yaml` 内容，前后哈希都是文件精确 UTF-8 字节的 SHA-256；`tags.yaml` 尚不存在时允许空 `before_sha256`。目录变更可以标为 `low`（整批确认）或 `key`（逐项决定）。服务端保留已有标签 ID 和活动标签的 `created_at`，已合并标签的 `merged_into` 必须先恢复为活动标签再通过新批次修改。跨记录校验要求页面只引用活动标签，因此合并必须与相关页面的 `tag_change` 处于同一批次 after-snapshot 中。`tags.yaml` 的不可变版本保存在 `.dsh-ip-wiki/versions/tags/<revision_id>.yaml`。

## 8. 批次、决定与版本

批次与版本不是一个知识页的当前状态，所以保存在 `.dsh-ip-wiki/`，但它们必须是持久文件，不能只放 SQLite。一次批次保存以下信息：

| 字段 | 说明 |
| --- | --- |
| `id / schema_version / status` | `bt_…`、字段版本、`pending / committed / rejected / reverted` |
| `kind` | `ingest / lint / migration / manual / rollback` |
| `source_ids` | 促成这次变更的原始来源 |
| `schema_snapshot` | 生成这次变更时使用的 Schema 版本或哈希 |
| `confidentiality` | 本批最敏感等级，限制模型路由 |
| `changes[]` | 每项包含目标页、动作、风险级别、修改前后哈希和原因 |
| `decisions[]` | 每项关键变化由谁接受、修改或拒绝；低风险项记整批确认 |
| `created_at / confirmed_at` | 提议与确认时间；拒绝和恢复另有时间 |

页面动作至少有 `create / update / merge / retitle / archive / relation_change / tag_change`；标签目录变更使用同一 `changes[]` 结构，动作 `tag_catalog_change`、目标 `tags`，规则见上一节。每项风险为 `key` 或 `low`：关键变化必须单独决定；低风险变化在整批确认时一起接受。拒绝的项不进入提交。提交时服务端按前后记录差异重算风险等级：新建页面、状态、保密等级、范围、证据、非一般关联关系和正文变化属于关键变化，标签、标题、别名和一般关联可由提议方标为低风险；声明为 `low` 而重算为关键变化的变更会被拒绝。服务端同时核对 `action` 与实际差异：`retitle` 只能改标题、别名和时间，`tag_change` 只能改标签和时间，`relation_change` 只能改关系和时间，`archive` 必须把状态改为 `archived`，不符报 `action-mismatch`。

确认后，每张被修改的页面形成不可变版本，保存完整 Markdown、前版哈希、提交批号和原因。恢复旧版不从历史中删除后续版本，而是把旧内容作为一次新的 `rollback` 批次写回，形成新版本。

`revision_id` 由“页面稳定 ID + 文件精确字节哈希”确定，同一页面的相同字节只存一份；`.dsh-ip-wiki/versions/<page_id>/<revision_id>.md` 是完整 Markdown。前版哈希、提交批号和原因保存在对应批次的变化项里，不重复写进版本正文。

批次的变化项、版本号和 `schema_snapshot` 使用文件精确 UTF-8 字节的 SHA-256；`schema_snapshot` 就是随插件发布的 v1 JSON Schema 文件哈希。证据引文的哈希仍走另一条规则：先做前面 4.2 节的文本规范化，再计算 SHA-256。两条哈希不能互换。

待确认提案保存在 `.dsh-ip-wiki/proposals/<batch_id>/batch.json` 和 `documents/<target_id>.md`（标签目录为 `documents/tags.yaml`），只保存 `pending` 批次且不写 `Wiki/`、`Raw/`、`batches/` 或 `versions/`。创建提案时复用同一套提交预检（不要求关键决定），`batch.json` 最后原子写入作为完整标记；读取和列表忽略缺少标记、已有正式批次标记或非法的目录。`confirmWikiProposal()` 合并逐项决定与可选改后正文后调用批次提交：改后字节变化必须对应 `modified` 决定并由服务端重算 `after_sha256`，被拒绝的变更不提供正文；确认失败时提案保持 pending。`rejectWikiProposal()` 把批次标为 `rejected` 写入 `.dsh-ip-wiki/batches/<batch_id>.json` 并删除待确认副本，不生成版本。

## 9. 运行态与派生数据

以下内容不属于知识真源：

- Inbox 处理阶段、当前讨论、待确认列表及其错误重试；当前材料收件箱运行态在 `.dsh-ip-wiki/inbox/<inb_id>.json`（`source_id`、`stage: received|discussing`、`duplicate`、`imported_at` 与当次 `origin`），展示字段从对应 `Raw/sources/<source_id>/source.yaml` 读取；「开始整理」与多选开始整理经 POST `/wiki/inbox/discuss` 按条目顺序为每份材料在知识库根目录创建独立 DSH 会话并发送开场提示，提示被接受后才把阶段置为 `discussing`，会话 ID 只作为本次响应返回、不写入收件箱记录；移除条目只删除该运行态记录并保留 Raw 来源；语义近似重复检查是派生结果，经 GET `/wiki/inbox/neighbors` 按需计算（复用本地 `embedding` 配置，余弦阈值与候选数由常量给出，向量只在当前 Host 进程内存缓存，不写库、不新增持久记录，未配置/缺 key/端点失败返回不可用原因），决策见[材料收件箱入口](../notes/implemented/2026-12-22-wiki-inbox-material-entry.md)与[收件箱材料接入真实 DSH 讨论会话](../notes/implemented/2026-12-22-wiki-inbox-dsh-discussion.md)。
- 搜索结果、BM25/向量缓存、关系反向索引、标签页面计数和全文索引。
- 固定标签偏好（保存在浏览器 `localStorage` 的 `dsh-ip-wiki.pinned-tags.v1`，不进入知识真源）、最近打开、筛选范围与阅读滚动位置（保存在 `dsh-ip-wiki.recent-docs.v1`）等界面偏好，详见[以浏览器本地偏好提供首页、最近打开与阅读位置](../notes/implemented/2026-12-22-wiki-home-recent-reading.md)。
- 召回、打开、引用和模型实际使用版本的使用记录。

SQLite 中的主要派生表可以对应为：页面摘要、全文索引、证据和来源、出边关系、计算出的反向关系、标签与页面关联、向量位置。它们都能从 Markdown、Raw 和批次文件重建。当前不建 SQLite，[`wiki-read.ts`](../../src/host/wiki-read.ts) 每次读取都从校验后的快照与磁盘正文派生标签计数、标签中心使用与合并建议、范围列表、全文检索与反向关系：列表默认只含 `available` 知识页，多个标签取交集，来源摘要与非可用状态作为候选单独计数；这些视图经受守卫的 `/wiki/tag-center`、`/wiki/tags`、`/wiki/pages`、`/wiki/search`、`/wiki/document` 只读路由提供给 Client，合并提案经 POST `/wiki/tag/merge` 生成待确认提案，标签更新经 POST `/wiki/tag/update` 生成只改目录的待确认提案，撤销合并经 POST `/wiki/tag/unmerge` 生成反向待确认提案，Client 在 [`shared/parse.ts`](../../src/shared/parse.ts) 逐字段解析 v1 快照、标签中心、提案与阅读视图响应。

审计与使用日志可以保存在本机追加记录中，但不得反向成为知识页字段，也不能把问题原文自动变成知识。

## 10. 完整示例

### 10.1 来源清单

```yaml
schema_version: 1
id: src_01JABC
source_type: judgment
title: 关于创造性与技术启示的裁判观点（示例）
captured_at: 2026-12-22T16:30:00+08:00
published_at: 2026-10-18
issuer: 某审判机关
jurisdiction: CN
confidentiality: public
origin:
  kind: file
  supplied_name: sample-judgment.pdf
files:
  - asset_id: as_01JABC
    path: sources/src_01JABC/assets/sample-judgment.pdf
    media_type: application/pdf
    bytes: 412340
    sha256: sha256:…
extracted_text:
  - path: sources/src_01JABC/extracted/page-text.txt
    extractor: pdf-text
    extractor_version: 1
```

### 10.2 知识页

```markdown
---
schema_version: 1
id: kp_01JABC
record_type: knowledge_page
title: 创造性判断
aliases: ["创造性三步法"]
status: available
confidentiality: public
scope:
  jurisdictions: [CN]
  procedures: [examination, reexamination, invalidation]
  effective_from: null
  effective_to: null
tags: [tg_creative]
evidence:
  - id: ev_01JABC
    source_id: src_01JABC
    role: supports
    quote: "确定最接近的现有技术后，应当依据区别特征在要求保护的发明中所能达到的技术效果，重新确定发明实际解决的技术问题。"
    quote_sha256: sha256:…
    locator:
      page: 12
      section: "二"
      paragraph: 3
relations:
  - id: rel_01JABC
    type: limits
    target_id: kp_01JXYZ
    rationale: 技术启示只处理动机判断的一个环节，不替代完整顺序。
    evidence_refs: [ev_01JABC]
created_at: 2026-12-22T16:35:00+08:00
updated_at: 2026-12-22T16:50:00+08:00
---

# 创造性判断

## 当前认识

判断要求保护的技术方案是否显而易见，需要依次核对区别特征、实际解决的技术问题和技术启示。[^ev_01JABC]

……
```

正文中的 `[^ev_01JABC]` 由阅读器映射到独立证据区，不在页尾再复制一遍来源。普通 `[[页面名]]` 仍可点击，但不承担类型化关系。

## 11. 最低完整性与提交规则

页面成为 `available` 至少需要：稳定 ID、标题、`record_type`、状态、适用范围、隐私等级、时间、至少一条有效证据或可追溯的经验来源。标签和关系均可为空。

证据引用的来源必须存在且哈希可核对；引文必须与来源对应位置一致。来源缺失时页面可以保存，但不能继续标为“原文可核对”。

关系目标必须存在；冲突、限制、替代缺少理由或证据时不能提交；两个页面同一对方向不能出现含义冲突的重复关系。`supersedes` 与目标页的 `superseded` 状态必须一致。

这些跨记录规则由 [`validateModelSnapshot`](../../src/host/data-model.ts) 统一检查：记录 ID 与标签 ID 唯一、活动标签名规范化后唯一、合并只能指向活动标签、页面只引用活动标签、证据来源存在且引文哈希一致、页面隐私不低于证据来源、来源摘要的证据属于其来源、每份来源至多一份可用摘要、关系目标与本地证据存在、禁止自关联和重复关系、`supersedes` 与目标状态双向一致。JSON Schema 先检查单记录形状，跨文件校验器不重复做结构验证。

保存批次时先在内存中完成单记录 Schema 校验和整份 after-snapshot 的跨文件校验；提交 `available` 页面时还会核对 Raw 资产文件字节数/SHA-256、引文在抽取文本中逐字出现以及 locator 位置是否一致，再把新正文、前版备份、不可变版本与批次记录暂存到 `.dsh-ip-wiki/transactions/`。只有暂存完整后才写恢复日志；正文替换期间进程退出，下一次读取会依据日志恢复前版；`.dsh-ip-wiki/batches/<batch_id>.json` 最后出现并作为提交标记，此后中断的清理只会完成剩余写入。恢复遇到无法识别的手工修改时停止并报告冲突，不覆盖。

读取统一走 `readWikiSnapshot()` 或 `readWikiDocuments()`，它会先恢复未完成的提交，再校验磁盘快照，并对每个 `available` 知识页和来源摘要执行同一套 Raw 核对（`web_anchor` 含保存的 HTML 快照核对）；单次读取内按来源缓存资产与抽取文本核对结果。资产缺失、字节数/SHA-256 不符、引文缺失或 locator 不一致、来源清单缺失或不可读、`scope.uncertainty` 非空以及 `effective_to` 日期已过时，只在返回值中把状态派生为 `needs_review`，不改写磁盘正文；源文件恢复后重新核对可回到 `available`。`draft`、`superseded` 和 `archived` 不因这项派生改变状态。当前串行化只覆盖单个 Host 进程；同一库由多个 Host 进程同时写入不在本期范围。索引失败不回滚已确认文件，而是把索引标为过期并重建。

## 12. 与现有卡片字段的关系

现有 `cards/` 继续只读过渡。迁移时保留 `id / title / type / domain_l1 / domain_l2 / concept / confidence / quality / source / related_concepts / wiki_links / status / superseded_by` 的原值到来源报告或 `migration`，不把它们直接映射成新的必填字段。

旧 `status: confirmed` 只说明旧界面曾翻过状态，不自动等于新系统已核对证据与范围。所有迁入知识先为待复核；确认后 `status` 才为 `available`。旧 `confidence`、`quality` 不进入新页面正式字段。

旧 `related_concepts` 只能用于提出关系建议；没有依据或说明时先成为普通关联候选，不能直接变成新系统的冲突、限制或替代。

## 13. 可用状态的必要条件

正式知识页至少有一条证据或可追溯的经验来源，才能进入 `available`。这项条件阻止没有依据的模型综合直接成为可引用知识；个人经验通过复盘材料、旧条目或专门保存的经验记录作为来源，不要求外部法条或判决。

没有可追溯依据的草稿可以保存和讨论（Schema 允许 `status: draft` 使用空证据列表），但不能成为正式知识。原先可用的页面在最后一条证据被清除或来源失效后进入 `needs_review`，直到补充新依据或明确归档。

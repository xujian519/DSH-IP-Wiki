# dsh-ip-wiki

DeepSeek Harness 的 **IP 知识库面板**插件：把本地卡片库搬到 Harness 里看——卡片树、卡片阅读、整理报告，一个屏幕看完，不再为了看一眼卡片去开 Obsidian 或文件管理器。

目标用户：专利代理人、专利律师、知识产权从业者（首期自用）。

## 它做什么

侧边栏出现「IP 知识库」入口，点开是主面板：

| 区域 | 内容 |
|---|---|
| 顶部状态条 | 默认一行：卡片总数、未确认（有则）、索引是否与卡片一致、待审（有则）。「详情」里是卡型分项、整理报告数、已确认数与索引生成时间。库根路径在标题行 |
| 左栏检索框 | **提问式检索**，占位「提问检索」。每条命中是一张独立的卡：标题、状态、卡型以及缩进在其下的域、片段；出处默认折起；分数一位小数；这条命中的排序级别（关键词 / 语义 / 语义+精排）写在卡上。检索进行中用单独的「检索中」样式，不复用空列表。降级原因（如未读到本地 key）直接显示。结果只替换左栏滚动区，钉头仍是提问框和标题筛选两个框；结果态里标题筛选停用，框旁写明「结果中不可用」 |
| 左栏卡片树 | 按卡型（概念卡 / 规则卡 / 案例卡 / 法条卡）→ 业务域分组，点开即读。「筛选标题（本树）」与检索框一起钉在左栏顶部，滚动时仍可见。域分组默认收起。另有「待确认清单」（低置信卡片） |
| 左栏报告 | `reports/` 下的整理报告（映射、去重、lint），表格按原样渲染 |
| 右栏阅读器 | 卡片正文（Markdown；标题 / 列表 / 引用 / 代码 / 表格 / `[[双链]]` 均可读）、卡型 / 域 / 概念 / 状态 / 置信度 / 质量 / 辖区 / 法条依据 / 来源路径 |

标题行右侧的「知识库」按钮可切换到 v1 知识库阅读器：进入后默认落在首页，显示最近打开文档的「继续阅读」卡片（标题、当前认识摘要、标签与上次阅读位置）、「我的标签」（只列已固定的活动标签及计数，点击进入该标签）与「最近主题」（最多 5 条其他最近文档），只有存在待确认提案时才显示「待确认批次」数量与「进入待确认」；打开文档会记录最近打开、当时侧栏标签交集与分层以及阅读滚动位置，继续阅读或重新打开时恢复这些现场，偏好只保存在当前浏览器 `localStorage`（`dsh-ip-wiki.recent-docs.v1`），不写 `Wiki/`、不生成提案或版本。左栏按活动标签（多选取交集）和可用知识 / 待整理 / 待复核 / 来源摘要分层列出文档，搜索默认限定当前标签并可一键扩大到全库，范围外匹配单独折叠；右栏显示正文、依据与本页指向 / 指向本页关系；待确认提案逐项显示正文与元信息差异（frontmatter 字段变更列出变更名），目标页哈希变化时标记陈旧并禁用确认，可在面板里修改正文（知识页与来源摘要保留原 frontmatter、标签目录编辑完整 YAML）并按 `modified` 决定提交，也可逐项接受或拒绝变化、整批确认写入或拒绝。旧卡片面板仍是初始视图，「卡片库」按钮切回。标签中心已接入：侧栏提供「标签中心」入口，按名称包含或别名交叉匹配列出待合并建议，比较页展示两个标签的页面数、来源摘要数、最近使用与代表页面且不预先选择保留名称；选定保留名称后生成待确认合并提案，确认前不改 `Wiki/`，确认后在提案阅读器里看到标签目录与页面标签变化。活动标签行显示别名并提供「编辑」，可生成只改标签目录的名称/别名待确认提案（名称重名、空别名等由服务端拒绝，确认前不改 `Wiki/`，确认后页面标签保持不变）。活动标签行还提供「固定」/「已固定」切换，已固定标签按「已固定（N）」置顶分组，其余进入「其他活动标签（M）」，偏好只保存在当前浏览器 `localStorage`（`dsh-ip-wiki.pinned-tags.v1`），不写 `Wiki/tags.yaml`、不生成提案或版本，刷新页面后仍保留。已合并标签行提供「撤销合并」，按已提交合并批次与不可变版本生成反向待确认提案，合并后被改动、当前文件缺失或前版版本不可用的页面会跳过并计为冲突。v1 证据的 Raw 资产字节数/SHA-256、抽取文本引文、page/section/paragraph/字符范围定位以及保存 HTML 快照上的 `web_anchor` 元素定位都会在提交前核对；读取时核对失败会把页面派生为待复核，修复 Raw 后重新读取可恢复。v1 数据契约与交互决定见[页面与数据字段](docs/design/2026-12-22-ip-knowledge-data-model.md)、[v1 面板阅读器与提案确认](docs/notes/implemented/2026-12-22-wiki-panel.md)、[面板提案正文差异与 modified 修改](docs/notes/implemented/2026-12-22-wiki-panel-proposal-edit.md)、[标签中心](docs/notes/implemented/2026-12-22-wiki-tag-center.md)、[标签撤销合并](docs/notes/implemented/2026-12-22-wiki-tag-unmerge.md)、[标签改名/别名编辑](docs/notes/implemented/2026-12-22-wiki-tag-update.md)、[标签固定偏好](docs/notes/implemented/2026-12-22-wiki-tag-pinned-preference.md)、[网页锚点核对](docs/notes/implemented/2026-12-22-wiki-web-anchor-html-snapshot.md)与[首页与最近阅读偏好](docs/notes/implemented/2026-12-22-wiki-home-recent-reading.md)；v1 智能体工具（`ip_wiki_v1_search` / `ip_wiki_v1_read` / `ip_wiki_v1_propose` / `ip_wiki_v1_review`）已接入。旧工作台迁移先提供只读清单与归档导出工具，保留两份活动数据库的原始条目、正文差异、旧标签、使用统计与历史流（见[旧工作台只读迁移清单与归档导出](docs/notes/implemented/2026-12-22-legacy-workbench-migration-inventory.md)），并支持把清单显式导入库根后在侧栏「迁入复核」按旧标签或来源库分组逐条决定去向（见[旧工作台迁入复核与四种去向落盘](docs/notes/implemented/2026-12-22-legacy-migration-review.md)）；当前 IP 卡片库也可经 `--card-library` 只读扫描进入同一份复核清单，保留卡片路径、类型、状态、领域、概念、置信/质量与旧关系（见[当前 IP 卡片库只读迁入清单与复核元数据](docs/notes/implemented/2026-12-22-card-library-migration-inventory.md)）。

## 面板界面

界面只消费主题令牌（`--dsw-*`），不引图标库、不写死颜色，亮暗两套配色共用一份样式：

- **中性面从墨水派生**：亮色下 `bg-base` / `bg-layer-1` / `bg-layer-2` 三个令牌同为白色，所以悬停底、表头、按钮底一律用 `--dsw-alias-interactive-bg-hover` 或 `color-mix(… label-primary N%)`；树栏与标题行用 `--dsw-specific-sidebar-fill`，两栏因此在亮色下也有分界。
- **色相只留给状态**：卡片状态、门禁档位、差异行用「色点 / 描边 / 行底」表达色相，文字回到主色——亮色下 warn 2.15:1、success 2.28:1，当文字色不合格。
- **正文有版心**：散文块 `40em`（表格与代码块满宽横滚）。卡片阅读器的芯片行、删除行、二次确认和「元信息」用同一版心，宽窗下头区不比正文更宽。标题三档，正文字号跟随客户端的内容字号偏好。
- **树行单行 30px**：1,137 张的列表是拿来扫的——行内 meta 只留状态，概念与相关条数在行的 `title` 悬停里，标题截断，行高恒定。有严重或警告的卡在状态旁多一个 6px 色点（有严重为 error，否则为 warn），色点 `title` 是「严重 N · 警告 M」；建议和库级问题不画点，行内没有数字徽标。
- **互链可达**：正文 `[[页面名]]` 与「相关卡片」（按 id）都能点开。正文里解析不到的双链保持纯文本。相关卡片是与目录同族的边框盒，标题为「相关卡片 · N」（英文 Related · N）；解析不到的是灰字并标「不在库内」，不可点。没有相关项时不显示这块。
- **树先给你地图**：域分组默认收起，`Shift+X` 全展/全收，节标题旁有组数。语义检索与「筛选标题（本树）」钉在左栏顶部，滚动树时仍可见；筛选只匹配本树标题（纯前端、不发请求），命中时用扁平列表替换分组视图。检索结果只替换滚动区里的树，两个框还在；结果态里标题筛选停用，框旁写明不可用。
- **卡片头只讲一次**：卡型与状态只出现一次，置信度/辖区/法条/来源/id/path 收进可折叠的「元信息」；正文首个与标题相同的 `#` 不再重复渲染。目录只在至少两个可跳标题时出现，包在默认展开的可折叠块里，每一项都能真的跳。有严重或警告时，芯片行多一枚「门禁 · 严重 N」或「门禁 · 警告 M」（有严重只写严重），点击打开质量门禁。
- **删除是唯一不可撤销的动作**：卡片标题行右侧「删除」是 danger 变体，忙碌时禁用；二次确认在芯片行下方展开，问句在上、按钮行右对齐，文案写明"此操作不可回滚"。确认后**先清掉其它卡里指向它的关联、再删文件**，最后重建索引，横幅报「已删除 X / N 处关联已清掉」。它没有对应的智能体工具——永久删除只在面板里发生。
- **危险操作分档**：读与导航是 `.iw-btn-quiet`（无底、次级墨），落库是 `.iw-btn-primary`，「作废」「回滚」「删除」是 `.iw-btn-danger`——它们不该和「刷新」长得一样。
- **批量确认先问后写**：`全部确认（N）` 先展开确认行，执行中状态条报 `正在落库 N/总数`；近千次写库不该藏在一句「正在读取…」后面。
- **失败可重试**：错误横幅自带「重试」，重跑树 / 草稿 / 门禁三个读取。

取舍、负控制与未做的部分见 [面板视觉与安全一轮](docs/notes/implemented/2026-09-29-panel-visual-and-safety-pass.md)、[卡片阅读器方案 A](docs/notes/implemented/2026-11-02-card-reader-scheme-a.md)、[卡片树与状态条方案 A](docs/notes/implemented/2026-11-02-tree-status-scheme-a.md)、[检索结果方案 A](docs/notes/implemented/2026-11-02-search-results-scheme-a.md) 与 [门禁色点方案 B2-A](docs/notes/implemented/2026-11-02-lint-badge-scheme-b2-a.md)。

## 检索

三级管线、逐级降级：**关键词 BM25**（内存现建）→ **本地嵌入** `bge-m3-mlx-fp16` → **本地精排** `BAAI-bge-reranker-v2-m3-mlx-fp16`。任一级不可用或报错就退回上一级，并在结果里写明原因；请求不会失败。

**嵌入一次，之后都从缓存来**：整库按 32 张一批嵌入，向量缓存在**库外**（`embedding.apiKeyFile` 同目录，默认 `~/.dsh/ip-wiki/vectors.json`，float32，真库 6.4 MB），插件装载时后台预热，不阻塞检索。真库实测：冷启动那一轮的 20 题验收跑 **498.5 秒**，有缓存之后同一轮 **79.7 秒**；20 题在部署的 20 秒超时下全部走到精排级（修复前每一题都会退回关键词）。面板「检索」档位旁会显示「预热 N/M」，全部就绪时不显示。

智能体工具（同一套实现，模型与面板不会给出不同答案）：

| 工具 | 用途 |
|---|---|
| `ip_wiki_search` | 检索卡片库：命中卡片 + 片段 + 出处（法条 / 来源路径）+ 实际检索级别 |
| `ip_wiki_get` | 按路径读一张卡的完整正文 |
| `ip_wiki_cite` | **逐字核对**一处引用是否真在卡里，命中给上下文，不命中报"没有这段原文" |
| `ip_wiki_v1_search` | v1 Wiki 检索：标签交集 / 状态 / 类型，正式命中与范围外候选分开计数 |
| `ip_wiki_v1_read` | v1 Wiki 阅读：按稳定 ID 读正文、证据与双向关系，或列活动标签 / 范围页面 |
| `ip_wiki_v1_propose` | 生成待确认 v1 提案：服务端派生 ID、Schema 快照与前后文件哈希，只写待确认区 |
| `ip_wiki_v1_review` | v1 提案列表 / 正文差异查看 / 确认（含 `modified` 改写）/ 拒绝 |

实测验收（20 题真实业务问题、真端点 + 真库 139 张：117 在用 / 22 已废弃）：**命中@1 = 17/20，命中@3 = 19/20**，全部由精排级排序。金标以**合并卡**为正解（20 题里有 4 题原本指向的卡已被合并取代；同一轮沿用旧金标实测为 14/20、16/20——两个数并列记录，不当成“修好了涨 3 分”的证据）。复跑：`DSH_IP_WIKI_EVAL=1 pnpm exec vitest run tests/p1-eval.spec.ts`。

**导入 Wiki 批次后**（真库 1,137 张：117 已确认 / 998 未确认 / 22 已废弃）同一套 20 题的实测是 **命中@1 = 13/20，命中@3 = 16/20**，声明线（14/18）仍红着：多出来的 998 张里有大量同主题材料，精排给它们的分数确实更高，而验收的金标全在整理层。逐题的走线证据、被否掉的几种修法（同主题限席 / 排名融合 / 整理层整层优先）见设计文档 §23–§24 与决策记录 `docs/notes/implemented/2026-09-29-pool-size-and-near-duplicates.md`——**声明线与金标都没动**。

每个阶段给下一级 **40 个候选**，其中每个召回阶段保底 20 席（`STAGE_SLOTS`）。库到 1,137 张后，关键词侧一次给出一千多个候选、归一化分又都贴近 1，20 席的池子会被它占满，向量级排第 5 的卡就进不了精排——实测有一题的金标因此在关键词级第 20、向量级第 19 处被挡在池外；池子放到 40 后它进池并被精排排到第 2。

**已废弃卡不抢答**：被合并取代的卡仍会被返回（可能有人记得旧措辞），但排在**所有在用卡之后**，只有命中不足时才露头；结果头写明本次扫描里有多少张已废弃（工具写「已废弃 N 张排在末尾」，面板写「已废弃 N」）。翻旧措辞的入口是合并卡正文末尾的「合并说明」表和面板卡片树。

**近似重复的卡也只占一个位置**：与列表里更靠前的某张卡余弦 ≥ 0.97 的候选（同一问题被改写出来的多张卡最典型；实测同题改写 0.97–1.00，而同一页的不同章节碎片只有 0.87–0.96）会被排到末尾，仍在结果里、只是不再连续占位；数量写进结果头（工具写「与前一张重复 N 张排在末尾」，面板写「近似重复 N」）。在用卡与已废弃卡各自做一遍再拼接，所以它不会把在用卡排到已废弃卡后面。判定用的是嵌入向量，语义阶段不可用时这条规则不生效（两者都降级为纯分数排序）。

## 质量门禁（整理质量可量化）

确定性规则跑一遍，分三档给结论；面板「质量门禁」、工具 `ip_wiki_lint`、路由 `GET /dsh-ip-wiki/lint?failOn=` 同一套实现：

| 规则 | 档位 | 判据 |
|---|---|---|
| `missing-title` / `empty-body` | critical | 卡片不可用 |
| `broken-link` | warning | `related_concepts` 指向库里不存在的卡片（按卡片 id 或迁移前的 `from_id` 解析） |
| `duplicate-title` | warning | 标题归一后重复（抓逐字/近同题，给去重提供锚点）；只比较**在用**卡，被合并取代的卡不算重复 |
| `index-drift` / `index-missing` | warning | 派生索引与磁盘不一致 / 不可读 |
| `unclassified` / `missing-concept` / `low-confidence` | suggestion | 未归类、无概念标签、置信度 < 0.8 |
| `orphan-card` | suggestion | 既没有关联、也没被关联 |
| `wanted-card` | suggestion | `wiki_links` 里被 10 张以上卡提到、却仍没有对应卡的目标（按被提到次数降序，就是「下一步该建哪些卡」的清单） |
| `island-domain` | suggestion | 某个业务域（≥5 张在用卡）与其它域**双向零互链**——一个外部进不去的孤岛 |

`failOn`（默认 `warning`）决定哪一档算失败；结论是 `pass` / `fail`。

**试点期实测（30 张卡）**：0 critical；77 条 finding —— 断链 57、未分类 10、低置信 6、标题重复 4。其中标题重复 4 条正是迁移已记录的**两对逐字同题**（2 对 × 2 张），门禁独立复现了它；断链 57 条来自 30 张试点卡的交叉引用大量指向**尚未迁移的 100 张卡**——这条数字本身就是"该做全量迁移"的证据。

**全量库实测（139 张）**：0 critical、0 warning，61 条 suggestion（未分类 31、低置信 29、孤立卡 1），`failOn=warning` 判 **pass**。复跑：`DSH_IP_WIKI_EVAL=1 pnpm exec vitest run tests/p3-eval.spec.ts`。

## 去重与合并（保留原文、可回滚）

```
ip_wiki_lint（读 duplicate-title 命中）→ ip_wiki_draft(supersedes=[重复卡…])
   → 面板看合并卡差异 + 「将弃用」清单（可点开被弃用的卡对照）
   → 确认：写入合并卡，并把被弃用的卡改成 status: "deprecated" + superseded_by: "<合并卡路径>"
   → 回滚：合并卡删除/还原，被弃用的卡按字节恢复
```

被弃用的卡**原文一字不改**（只在 frontmatter 上加两行），并且不再计入“重复标题 / 孤立卡”规则——否则合并解决了问题，门禁却永远红着。它们也不再抢答：检索把已废弃卡排在所有在用卡之后。

**真库实测**：全量库 9 组 22 张逐字同题一次合完（先在真库副本预演，2026-09-29 在面板确认落库）：重复标题 finding **22 → 0**，22 张转 `deprecated`（正文逐字节未变，只改 `status` 一行 + 加 `superseded_by` 一行），索引 139/139 无漂移，`broken-link` 仍为 0；9 份整批回滚后**树哈希逐字节复原**。落库后真库 139 张：117 在用 / 22 已废弃。

### 批量合并现成的重复组

`scripts/merge-duplicates.ts` 把库里一组组重复卡各收成一张合并卡（**只生成草稿**，从不写卡片）：

```sh
tsx scripts/merge-duplicates.ts --root <库根> --dry                        # 只打印方案
tsx scripts/merge-duplicates.ts --root <库根>                              # 逐字同题的组
tsx scripts/merge-duplicates.ts --root <库根> --groups <分组表.json> --dry  # 相似度量出来的组
```

不指定 `--groups` 时，组来自"标题归一后相同"（就是门禁 `duplicate-title` 报的那些）。**那条规则只是候选生成器**：它把"的"抹掉，于是 `方法专利延伸保护` 与 `方法专利的延伸保护`、`权利要求解释` 与 `权利要求的解释` 也算同题——真库里这 4 组实测**都不是重复**（组内余弦 < 0.95、覆盖率 < 0.5、J < 0.15），按标题合并会弃用内容不同的真卡。跨标题的重复要由相似度仪表给组：库侧 `tools/near_duplicates.py` 算三个信号（嵌入余弦 / 正文 5-gram 精确 J / **覆盖率**），合并判据是**覆盖率 ≥ 0.90 且 J ≥ 0.30**（被吸收的那张至少九成内容在留存卡里），输出 `reports/near-duplicates.md|json`，再由它导出 `{"groups":[{"title","paths"}]}`。`--groups` 只换组的来源，组装、备份、回滚、`supersedes` 语义一字不动。

合并卡是**组装**出来的，不是重写的：正文取该组 `quality` 最高的一版（并列时取已归入业务域的那一版），frontmatter 沿用该版并追加 `supersedes`（全部成员 id，含正文来源那张）、`merged_from`（成员路径）、`merged_at`、`merge_note`，正文末尾追加一张「合并说明」表列出每个成员的质量分与处置。组内**每一张**（含正文来源那张）都被弃用——否则重复标题还在。没有文本被删掉：被弃用的卡原文留在库内。

**真库实测（2026-09-29，覆盖率判据）**：1,137 张量出 20 组 41 张冗余卡（覆盖率 0.90–1.00；9 组是"主内容 + 它的拆分片段"、8 组是 vault 两棵树各存一份同文、3 组是同目录同文两页），已写成 20 份合并草稿等面板确认。已落库的 9 组是这台仪表的正控制（9/9 召回）。

### 批量导入 vault 的 Wiki 页

`scripts/import-wiki.ts` 把 vault 编译好的 `Wiki/` 页收成卡片（**只生成草稿**，从不写卡片）：

```sh
tsx scripts/import-wiki.ts --root <库根> --dry --report <报告路径>   # 方案 + 全量报告
tsx scripts/import-wiki.ts --root <库根> --batch 1                   # 写这批草稿，等你在面板确认
```

判定与映射（决策记录：`docs/notes/implemented/2026-09-29-wiki-import-mapping.md`）：

- **按内容量测，不按文件名**：导航/元数据页（`index.md`、`All-Concepts*` 等）不收；正文 < 200 字的壳页（拆分家族的索引壳、书籍骨架、只有 frontmatter 的 stub）不收。正文量计入普通段落、长引用块（条文原文在引用块里）、长标题行（个人笔记把整段写在 `###` 行），并先剥掉 frontmatter。
- **正文逐字节相同的页只留一张**（按 sha256 去重并报告）。
- **标题三级回落**：`# ` 标题 → 通用小节名（决定要点/裁判规则/核心要点…）或**被多页共用**（系列名）时回落文件名 → 去掉尾部 `（N）` 复制标记。
- **正文原样搬运**（组装，不重写），因此 `ip_wiki_cite` 能逐字核对；`concept` 取 vault 自己的 `wiki-concept-index.json`；`law_refs` 从页内 `《…》第…条` 抽取；`source.kind = "vault-wiki"` 记原始路径。
- **`related_concepts` 由页内 `[[…]]` 解析而来，且在整批内解析**：所以整批**一次落库**，`broken-link` 保持 0；解析不出的目标记在 `wiki_links`，不进门禁。
- **幂等**：时间戳取源文件 mtime，草稿 id 由"目标路径 + 卡片全文"决定，同一份 vault 重跑不重复排队。
- **落库即 `status: "draft"`**：落库 ≠ 有人读过；之后用 `ip_wiki_confirm` 排队确认。

### 材料收件箱（v1）

v1 面板首页提供「整理一份材料 / 选择材料」入口，侧栏提供「收件箱」。可粘贴原文、选择本地文本/Markdown 文件，或粘贴网页原文快照并记录 http(s) 链接；导入时按正文精确 SHA-256 派生 `src_inb…` 并写入不可变 `Raw/sources/<source_id>/`（`assets/original.txt|md`、`extracted/content.txt`、`source.yaml`），同正文重复导入复用已有 Raw 来源（含迁入来源）并只追加一条标记「同正文重复」的收件箱记录（`.dsh-ip-wiki/inbox/<inb_id>.json`）；重复导入会核对并补齐缺失的 Raw 资产/抽取文本，发现内容不一致时明确拒绝；导入与阶段更新在 Host 进程内串行执行。收件箱列表显示材料类型、保密等级、阶段、来源与重复芯片，详情显示来源 ID、时间、字节数、SHA-256 与原文；可点「开始整理」在知识库根目录创建真实 DSH 讨论会话并发送开场提示（写明标题、来源 ID、原文相对路径与前 4,000 字符摘录，要求先讨论且未经确认不写 `Wiki/`），随后把阶段从「待整理」标为「整理中」并切换到该会话，`uiWorkspace` 服务缺失时在通知里给出会话 ID；也可勾选一条或多条待整理材料后点「开始整理所选（N）」按顺序逐份各创建一个独立会话（全部成功后打开最后一份，遇到失败即停止并保留可重试选择），或点「移除」并二次确认删除该条收件箱运行态记录（Raw 原文始终保留，同正文的其他记录不受影响）；详情页还可点「检查近似重复」，复用本地 `embedding` 配置与 key 将选中材料与可读 Raw 来源分批嵌入，按余弦 ≥ 0.90 列出最多 5 条相似来源（分数、标题、来源 ID，并可从对应收件箱记录跳转），未配置、缺 key 或端点失败时显示不可用原因且不影响其余功能；本地文件导入后可再次选择同名文件，选择新文件会清除旧的读取错误。受守卫路由：GET `/wiki/inbox`、GET `/wiki/inbox/item?id=`、GET `/wiki/inbox/neighbors?id=`、POST `/wiki/inbox/material`、POST `/wiki/inbox/stage`、POST `/wiki/inbox/remove`、POST `/wiki/inbox/discuss`；材料正文上限 2 MiB，请求体上限沿用 10 MiB；当前仅支持文本/Markdown/粘贴原文，不自动抓取网页、不解析 PDF/Word；详见[材料收件箱入口](docs/notes/implemented/2026-12-22-wiki-inbox-material-entry.md)与[收件箱材料接入真实 DSH 讨论会话](docs/notes/implemented/2026-12-22-wiki-inbox-dsh-discussion.md)。

### 旧数据迁移：只读清单、导入与迁入复核

`scripts/legacy-migration.ts` 以只读方式扫描两份活动旧工作台数据库与当前 IP 卡片库，把待复核条目、旧标签计数与历史归档写到指定输出目录；加上 `--library` 时同时把同一份清单导入该库的隐藏目录，供面板复核，不修改源库或卡片库数据，也不自动确认或合并任何旧条目：

```sh
tsx scripts/legacy-migration.ts \
  --database patent-workbench=<patent-workbench.db 路径> \
  --database workbench=<workbench.db 路径> \
  --card-library card-library=<当前 IP 卡片库根> \
  --out /tmp/ip-wiki-migration \
  --library <IP-wiki 库根>

# 只按库内归档文件再导出（不打开源数据库）
tsx scripts/legacy-migration.ts \
  --library <IP-wiki 库根> \
  --export-archive /tmp/ip-wiki-archive
```

`--database` 与 `--card-library` 可单独或组合使用；`--export-archive` 与扫描参数互斥，只读取并核对目标库 `.dsh-ip-wiki/migration/archive/` 下的三份 JSONL 与 `manifest.json`，再逐字节写出一份副本，输出 `library_archive_export`。输出目录不能位于来源库/卡片库/目标库根内部；目标文件已存在时需显式加 `--force`；归档文件以临时文件 + rename 写入。输出目录包含 `inventory.json`（按正文精确哈希归并的待复核条目、原始记录、重复/同题异文/来源缺失/案件绑定/替代等标记、旧标签计数与召回使用统计；卡片库条目另保留原路径、类型、状态、领域、概念、置信/质量、来源与旧关系）、`archive/drafts.jsonl`、`archive/recall-logs.jsonl`、`archive/task-memories.jsonl` 与带文件哈希的 `manifest.json`（卡片库不产生归档流行）。导入只写 `.dsh-ip-wiki/migration/inventory.json`；清单批次号由整份清单（排除扫描时间）的规范化摘要派生，同一清单重复导入是幂等操作，已有决定时不能替换成另一份清单；读取会校验清单结构、原始记录字段与正文哈希。带 `--library` 时还会把草稿、召回日志与任务记忆三份原始 JSONL 及带字节数/SHA-256 的 `manifest.json` 导入 `.dsh-ip-wiki/migration/archive/`，与 `--out` 目录同名字节一致，复核页顶部显示三类计数与导入时间；同样幂等，已有决定后归档内容冻结，不再替换；重复导入会核对库内归档文件，发现损坏时用声明一致的文件修复，清单结构、文件集合、非负整数计数、字节数、SHA-256 与行数不符都会被拒绝。复核页归档摘要下提供「浏览归档流」：按草稿/召回日志/任务记忆切换并分页读取库内归档文件（每页 25 行），展示归一字段与「查看原始 JSON」，读取时核对清单文件项、字节数、SHA-256、行数与逐行来源库字段；`--library … --export-archive …` 可按库内文件再导出逐字节一致的三个 JSONL 与 `manifest.json`。v1 面板侧栏「迁入复核」按旧标签或来源库分组并可按标题/旧标签筛选，卡片库条目在列表显示已确认卡/未确认卡/已废弃卡芯片，条目详情显示旧库原文、每份原始记录、文件核对状态（有界只读读取：`open`+`fstat` 最多读 1 MiB+1 字节，记录字节数、SHA-256、文本开头预览，以及缺失/目录/二进制/超限/不可读/无效路径分类；跟随符号链接，FIFO 等非普通文件记为 `not-file`）与召回/引用统计，以及卡片路径、类型、状态、领域、概念、置信/质量与旧关系；每条默认未处理，由人选择：确认为独立知识页（写不可变 Raw 来源并经批次提交可用知识页）、合并到已有主题（写 Raw 来源并生成待确认合并提案，确认仍走提案阅读器）、仅保留为历史资料（只留决定记录）或暂缓处理（留在分组中可再选）。决定记录在 `.dsh-ip-wiki/migration/decisions.json`，不能直接改选其他去向（暂缓除外）；历史决定与未确认合并决定可在复核界面「撤销决定」回到待复核，待确认合并提案会同时被拒绝，再次合并生成带 `r2` 等后缀的新提案 ID，独立页与已确认合并不可撤销。设计决定与边界见[旧工作台只读迁移清单与归档导出](docs/notes/implemented/2026-12-22-legacy-workbench-migration-inventory.md)、[当前 IP 卡片库只读迁入清单与复核元数据](docs/notes/implemented/2026-12-22-card-library-migration-inventory.md)、[旧工作台迁入复核与四种去向落盘](docs/notes/implemented/2026-12-22-legacy-migration-review.md)、[撤销迁入决定与合并提案被拒绝后的重选](docs/notes/implemented/2026-12-22-legacy-migration-reopen.md)、[旧 file_link 来源文件的有界只读核对](docs/notes/implemented/2026-12-22-file-link-content-check.md)、[旧工作台归档流导入目标库隐藏目录](docs/notes/implemented/2026-12-22-archive-stream-import.md)与[归档流分页浏览与按库内文件再导出](docs/notes/implemented/2026-12-22-archive-stream-browse-export.md)。

## 索引重建（门禁报的漂移，面板里一键修）

派生索引 `index/card-index.json` 只由卡片决定，所以：

- **写卡片时自动跟上**：每次确认 / 回滚后重建索引，且**重建前把旧索引字节并入这次草稿的备份**（`.dsh-ip-wiki/backups/<草稿 id>/index/card-index.json`）。
- **回滚就是把旧字节放回去**（不是"再重建一次"）——所以 confirm→revert 之后库**逐字节复原**，真库哈希实测如此。重建只覆盖 9 个字段（`schema_version / library / generated_at / total_cards / by_type / by_domain / cards[]`），迁移写的 `source_index_last_updated` 等字段**原样保留**，卡片条目字段与迁移完全一致。
- **外部改过卡片**（脚本 / 手工）：门禁会报 `index-drift`，面板「质量门禁」里有「重建索引」按钮，工具/路由是 `POST /dsh-ip-wiki/index/rebuild`。

## 素材 → 卡片（草稿 + 差异预览 + 确认）

```
素材（PDF / 图片 OCR / 网页 / 会话）→ 归纳成卡片文本 → 草稿区 .dsh-ip-wiki/drafts/
   → 面板里看差异（+/- 逐行） → 你点「确认落库」 → 写进 cards/ → 出现在检索结果里
                              → 你点「作废」，再点「继续」 → 只进 archive/，cards/ 不变
   → 落库后想撤：「回滚」把被替换的卡片按字节恢复，或删掉这次新建的卡片
```

| 谁做 | 做什么 |
|---|---|
| 智能体（`ip_wiki_draft` / `ip_wiki_confirm` / `ip_wiki_review`） | 把素材归纳成卡片文本、提交草稿；提交状态确认草稿；`review` 支持 list / view / confirm / discard / revert |
| 你（面板） | 看差异、点确认或作废；落库后可一键回滚（单份或整批） |
| 插件不做的 | 不自己抓网页、不做 OCR、不做摘要 —— 抽取由本机工具与模型完成，插件只管**草稿、差异、门禁、审计、回滚** |

**未确认的草稿对模型不可见**：读取与检索只扫 `cards/`，草稿在 `.dsh-ip-wiki/` 里，这是结构性的（有测试钉住）。

**来源分级**（`sourcePolicy`，默认 `clientMaterial: local-only`）：客户材料默认只允许本地模型。声明 `generatedBy: "dsh-model"` 的客户材料草稿会被**拒绝**——插件拦不住模型已经看过素材，但能拒绝把"云端生成"写进库。

**审计**：`.dsh-ip-wiki/log.md` 只追加（时间 / 动作 / 草稿 id / 目标 / 来源与策略 / 结果）。

**写入面**：`cards/` 只被 `confirm` 写，且先备份到 `.dsh-ip-wiki/backups/<草稿 id>/`。库内不留插件的其他产物——检索的关键词索引只在进程内存里，向量缓存则落在**库外**（`embedding.apiKeyFile` 同目录下的 `vectors.json`，默认 `~/.dsh/ip-wiki/`），所以库本身在任何机器上都能原样搬走。

## 确认入库（把已入库的「未确认」卡变成「已确认」）

迁移与批量整理写进来的卡片，frontmatter 是 `status: draft`——意思是**还没有人确认过它**。确认也是一次写库，所以走同一条路：

```
ip_wiki_confirm（工具：paths 指名，或 scope="all-draft" 全库）
   → 为每张卡生成一份「状态确认」草稿（.dsh-ip-wiki/drafts/）
   → 面板「待确认草稿」逐份看差异 → 点「确认落库」（单份）或「全部确认（N）」（整批：先展开确认行，点「继续」才开写，执行中状态条报「正在落库 N/总数」）
   → 卡片变为 status: confirmed，检索结果与卡片头显示「已确认」
   → 想撤：草稿页的「回滚」，或落库后横幅里的「回滚」（整批按相反顺序逐份还原）
```

- **确认只改一行**：草稿与卡片的差异只有 `status` 一行，其余逐字相同（有测试钉住）。
- **从磁盘现算，不吃旧文本**：确认时按卡片**当时**的内容只翻 `status`，所以草稿排队期间正文被改过，也不会被草稿里的旧正文覆盖；卡片已被删则**响亮拒绝**。
- **不是质量结论**：确认只回答"这张卡我看过了、允许它进正式库"，门禁 finding 计数不受影响（真库实测确认前后一致）。
- **未确认 ≠ 不可检索**：检索照常返回未确认卡，并在结果里标出「状态：未确认」，由使用者决定是否引用。
- **已废弃 ≠ 被隐藏**：检索仍会返回被合并取代的卡，但排在所有在用卡之后（见「检索」）。
- **批量可回滚**：真库副本实测 139 张里 117 张放回 `status: draft` 再 117 份提交 → 117 份确认 → 117 份回滚，**树哈希逐字节复原**（索引字节也一并放回）。130 张的迁移后状态（2026-09-29）走的就是这条路。

## 安装

作为 bundle 装进当前 profile（需要 `plugin_manager` 权限）：

```
plugin_manager { action: "install_bundle", target: "/path/to/dsh-ip-wiki" }
```

装完侧边栏出现入口；面板在**主区域**打开（与「工作台」「插件」同一套面板席位）。

## 配置

库根是**必填**配置项，写在 bundle 的 `cordis.patch.yml` 行里：

```yaml
- insert:
    - id: dsh-ip-wiki
      name: 'dsh-ip-wiki'
      config:
        libraryRoot: /path/to/llm-wiki-card
        embedding:
          enabled: true
          baseUrl: http://127.0.0.1:8000
          embedModel: bge-m3-mlx-fp16
          rerankModel: BAAI-bge-reranker-v2-m3-mlx-fp16
          apiKeyFile: ~/.dsh/ip-wiki/config.json
          timeoutMs: 20000
          rerank: true
```

| 字段 | 默认 | 说明 |
|---|---|---|
| `libraryRoot` | 无（必填） | 卡片库绝对路径；缺/空/相对路径 → 加载时**响亮失败**（不会静默指向错的目录） |
| `embedding.enabled` | `true`（有配置块时） | 关闭则只用关键词 |
| `embedding.baseUrl` | `http://127.0.0.1:8000` | OpenAI 兼容端点 |
| `embedding.embedModel` / `rerankModel` | `bge-m3-mlx-fp16` / `BAAI-bge-reranker-v2-m3-mlx-fp16` | **必须是端点里的全名**（短名会 `not_found_error`） |
| `embedding.apiKeyFile` | `~/.dsh/ip-wiki/config.json` | 内容 `{"apiKey":"…"}`，**库外**；读不到只降级、不报错 |
| `minScore` | `0.25` | 语义候选的相关度下限 |

## 库约定

```
<库根>/
├── cards/{concept,rule,case,statute}/*.md   # 卡片：YAML frontmatter + Markdown 正文
├── index/card-index.json                    # 派生索引（面板只用来对照，不当作真源）
├── reports/*.md                             # 整理报告
└── raw/                                     # 原始素材留档（插件不读不写）
```

- **真源是 `cards/` 下的文件**：面板直接扫盘，索引只作交叉核对，因此索引过期会显示成「索引计数与卡片不符」而不是显示错数据。
- **卡片类型**：`type` 为 `concept` / `rule` / `case` / `statute` 之一；缺 `type` 或类型未知的文件被当作非卡片跳过。
- **缺省值**：无 `domain_l1`/`domain_l2` → `未分类`；无 `status` → `draft`；无 `title` → 取正文第一个一级标题。
- **待确认清单**：`confidence < 0.8` 的卡片，按置信度升序（同分按标题）。

## 边界与限制（诚实列出）

1. **写入只有两条路**：草稿只落 `.dsh-ip-wiki/`；`cards/` 只在确认时被写，且可回滚。卡片互链的落库仍待做。
2. **改代码要重启**。宿主半边是启动时载入模块的：换了 `lib/` 需要重启 Harness（或重载 profile）才生效；客户端半边刷新页面即可。
3. **`[[双链]]` 能跳，但只在解析得出时**。正文里的双链在「卡片 id / 标题 / 文件名 / 页名」里找目标，找到就是可点的控件，找不到保持纯文本——不装作能点。`[[页名#小节|显示文字]]` 这种 Obsidian 写法按页名解析、按显示文字呈现；**锚点只用来认出是哪一页，不做滚动**（跳到卡，不滚到小节）。真库 5,513 条正文双链里按这个口径有 4,125 条可跳，其余的多半正是 `wiki_links` 记下的那批「该建卡」。
4. **浏览器真机验证范围**。v1 首页（我的标签/继续阅读/最近主题/待确认批次）、最近打开与阅读位置恢复、标签中心、合并/撤销合并、活动标签改名/别名编辑、固定/取消固定（刷新后偏好保留）、迁入复核（分组筛选、合并→确认写入、独立页、暂缓后再选历史、历史决定撤销、待确认合并提案撤销并拒绝、收件箱拒绝后撤销重选 `r2` 提案、独立页与已确认合并锁定提示、卡片库状态芯片与元数据、归档流分页浏览与原始 JSON 查看、刷新保持、390×844 无横向溢出）与 DSH 面板席位挂载已在真实 Chromium 与隔离 `DSH_HOME` 的临时库里验证；固定与阅读偏好只在当前浏览器 origin 的 `localStorage` 有效，换 origin 或清除存储会丢失；最近记录保存上次打开时的标题/摘要/标签快照，文件被删除后继续入口会读取失败；旧卡片面板交互仍由 jsdom 测试覆盖（见 `docs/TECH_DEBT.md` 与相关决策记录）。2026-12-22 审阅加固后另在真实 Chromium 复验提案元信息差异/陈旧提示、搜索候选分层、安全链接过滤、刷新保留最近打开时间、检索失败后重试清错、模式切换保留当前文档、迁入复核与标签中心加载，以及 390×844 提案与迁入复核无横向溢出（见[审阅加固修复](docs/notes/implemented/2026-12-22-review-hardening.md)）。材料收件箱随后在真实 Chromium 走真实路由与临时库验收首页入口、表单校验、网页原文快照/重复粘贴/Markdown 文件导入、开始整理、刷新保持、文件输入重置与同名文件再次导入，以及 390×844 无横向溢出；记录移除也已用真实 Chromium 验收二次确认、取消保留、确认后列表/通知与刷新保持，并核对磁盘只删收件箱记录而 Raw 原文保留；多选逐份开始整理也已用真实 Chromium 验收勾选两条后的「开始整理所选（2）」、状态更新、未选中条目保持待整理与刷新保持；按需语义近似重复提示也在真实 Chromium（临时 harness + 本地假嵌入端点）验收材料A检查只列出材料B（`0.960`）并可跳转、跳转后清空旧结果、再检查材料B列出材料A、GET `/wiki/inbox/neighbors` 返回阈值 0.9 与收件箱记录 ID、390×844 无横向溢出，以及未配置 `embedding` 时显示「语义检查不可用」原因（见[材料收件箱入口](docs/notes/implemented/2026-12-22-wiki-inbox-material-entry.md)）。收件箱讨论会话随后在真实 Chromium（临时 harness：Host 使用 stub `sessionController`，Client 走真实入口与 stub `uiWorkspace`）验收：材料A「开始整理」显示「已创建讨论会话」、以知识库根目录为 cwd 创建 `sess-1`、发送含标题/来源 ID/`Raw/sources/<source_id>/extracted/content.txt` 与原文摘录的 `queue` 提示并调用 `openSession('sess-1')`，阶段变为「整理中」；`/?noWorkspace=1` 下材料B通知为「已创建讨论会话（sess-2）」且不调用 `openSession`；勾选材料C/D 批量「开始整理所选（2）」依次创建 `sess-3`/`sess-4` 并只打开 `sess-4`，四条均为「整理中」；缺少 `sessionController` 的 harness 点「开始整理」显示「DSH 会话服务不可用：当前组合缺少 sessionController」、阶段保持「待整理」且未创建会话；390×844 下 `docScroll=390`、收件箱 `scrollWidth === clientWidth`（见[收件箱材料接入真实 DSH 讨论会话](docs/notes/implemented/2026-12-22-wiki-inbox-dsh-discussion.md)）。客户端模块表漂移修复后在隔离 `DSH_HOME` 的临时 profile 重新加载页面，侧边栏「IP 知识库」面板正常打开且没有页面同步错误（见[客户端产物只引用 shell 模块表](docs/notes/implemented/2026-12-23-client-shell-module-table.md)）。
5. **库根不可写时不影响面板**：根不存在时状态条给出明确原因，而不是空白。
6. **预热进度是快照**：面板打开时读一次 `/search-status`，不轮询，靠「刷新」更新。向量缓存被同一台机器上的多个库共用——键里含库内相对路径与内容哈希，不会串味，但两个库交替使用会让缓存来回重写。
7. **旧数据迁移由人逐条复核**。`scripts/legacy-migration.ts` 只读扫描两份活动数据库与当前 IP 卡片库，归档原始条目、旧标签、召回统计与草稿/召回日志/任务记忆；`--library` 只导入隐藏清单，不修改源库或卡片库数据，也不自动确认或合并任何旧条目。迁入复核与四种去向已落地：独立页默认按最严等级 `confidential` 写 Raw 来源并提交可用知识页，合并只生成待确认提案且会同步提升目标页保密等级，历史与暂缓只写决定记录；历史决定与未确认合并决定可撤销回待复核（待确认提案同时被拒绝，再次合并使用 `r2` 等新提案 ID），独立知识页与已确认合并仍不可撤销；卡片库经 `--card-library` 只读进入同一复核清单并保留卡片元数据，当前卡片库在切换前继续只读；旧 `file_link` 在扫描期做有界只读核对（只接受绝对路径与本地 `file://` URL，文件上限 1 MiB，文本预览前 2,000 字符并记录 SHA-256；目录、二进制、超限、缺失与无效路径只记录状态），核对结果是扫描时快照，需重新扫描并导入无决定的清单才能刷新；草稿、召回日志与任务记忆归档流经 `--library` 导入目标库隐藏目录 `.dsh-ip-wiki/migration/archive/`（与 `--out` 同名文件逐字节一致，带哈希清单，复核页显示计数；已有迁入决定后不替换），复核页可按流分页浏览并查看每行原始 JSON，`--library … --export-archive …` 可按库内文件再导出逐字节副本（不打开源数据库）；模型辅助迁移建议与按需重读 `file_link` 仍未实现。SQLite WAL 只读连接会触碰 `-shm` 共享内存索引文件（字节与时间戳都可能变化），`.db` 与 `-wal` 内容不变；只读连接带 `busy_timeout = 5000`。
8. **材料收件箱只收文本类材料**。首期接受粘贴原文、本地文本/Markdown 文件与网页原文快照（链接只作来源元数据），不自动抓取网页、不解析 PDF/Word；导入时同正文按精确 SHA-256 判重，语义近似重复是详情页按需检查（复用本地 `embedding` 配置，默认阈值 0.90、最多 5 条，不自动运行也不拦截导入，未配置/缺 key/端点失败只显示不可用原因，向量仅在当前 Host 进程内缓存）；收件箱阶段只有 `received` / `discussing`，「开始整理」与多选逐份开始整理会在知识库根目录创建真实 DSH 讨论会话并发送开场提示后再标为 `discussing`，面板在 `uiWorkspace` 服务可用时切换到该会话，会话 ID 不写入收件箱记录、重复点击会新建会话，专用左右分栏材料工作区尚未实现；「移除」只删除 `.dsh-ip-wiki/inbox/` 运行态记录并保留不可变 Raw 原文，不提供整条原材料的物理删除。

完整台账——已验收批次、未决事项与事故记录——见 [docs/TECH_DEBT.md](docs/TECH_DEBT.md)。

## 开发

```sh
pnpm install
pnpm run check      # 五道门禁：typecheck + lint + 每文件 100% 覆盖 + 文档链接 + 笔记格式
pnpm run build      # lib/index.js（Host，ESM）+ lib/client.js（Client，CJS）
```

门禁与命令见 [docs/development.md](docs/development.md)，常驻规则与边界见 [AGENTS.md](AGENTS.md)，证据标准见 [docs/testing.md](docs/testing.md)。`scripts/` 下是一次性维护工具（见上），由 `tsc` 一起类型检查，需要 `tsx` 运行。

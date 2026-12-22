# Note: 以受守卫的只读路由暴露 v1 阅读视图

Status: implemented

## Problem

`wiki-read.ts` 已能从磁盘派生标签计数、范围列表、全文检索和双向关系，`shared/parse.ts` 也能逐字段解析快照与提案，但 Client 没有入口读取这些视图和页面正文。把派生计算放到 Client 会与 Host 口径漂移；另起前缀或放开旧卡片路由会破坏“前缀与守卫只有一个家”的约束。读取路由需要明确的查询参数语义和统一的 400/404/405 错误。

## Decision

在现有 `/dsh-ip-wiki` 前缀、`x-dsh-ip-wiki` 请求头与 `Sec-Fetch-Site` 守卫下新增四条 GET 路由；路径、URL 与查询参数名集中在 [`src/shared/wire.ts`](../../../src/shared/wire.ts)（`WIKI_QUERY`、`wikiDocumentUrl()`、`wikiPagesUrl()`、`wikiSearchUrl()`），Host 在 [`src/host/routes.ts`](../../../src/host/routes.ts) 匹配同一组常量并转调 [`src/host/wiki-read.ts`](../../../src/host/wiki-read.ts)：

| 方法 | 路径 | 查询参数 | 成功返回 |
| --- | --- | --- | --- |
| GET | `/dsh-ip-wiki/wiki/tags` | — | `{ tags: WikiTagSummary[] }` |
| GET | `/dsh-ip-wiki/wiki/pages` | `tags?`、`statuses?`、`kinds?` | `{ pages: WikiListRow[] }` |
| GET | `/dsh-ip-wiki/wiki/search` | `q`、`tags?`、`statuses?`、`kinds?`、`limit?` | `WikiSearchResult` |
| GET | `/dsh-ip-wiki/wiki/document` | `id` | `{ document: { record, body }, relations: WikiRelations }`；缺失返回 404 `{ error }` |

查询参数规则：列表参数用逗号分隔，逐项去空白并忽略空段；`tags` 多个值取交集；`statuses` 只接受 `draft / available / needs_review / superseded / archived`，`kinds` 只接受 `knowledge_page / source_summary`，未知值返回 400 `{ error }`；`limit` 必须是正整数，按既有 `MAX_LIMIT`（50）封顶，非法值返回 400；缺少 `q` 按空查询处理并返回空结果与生效范围。默认范围沿用阅读视图：`available` 知识页，来源摘要与非可用状态作为候选单独计数。方法不符返回 405，`WikiStoreValidationError` 仍以 400 `{ error, issues }` 透传，其余错误返回 400 `{ error }`。

[`wiki-read.ts`](../../../src/host/wiki-read.ts) 增加 `readWikiDocument(library, id)`，返回单个文档正文与复用同一套计算的双向关系；[`src/client/host-api.ts`](../../../src/client/host-api.ts) 增加 `fetchWikiTags()`、`fetchWikiPages(scope?)`、`fetchWikiSearch(query, options?)`、`fetchWikiDocument(id)`；[`src/shared/parse.ts`](../../../src/shared/parse.ts) 增加 `parseWikiTags`、`parseWikiPages`、`parseWikiSearchResult`、`parseWikiRelations` 与 `parseWikiDocumentDetail`，沿用逐字段校验与逐段点名报错。

[`wiki-routes.spec.ts`](../../../tests/wiki-routes.spec.ts) 在真实 socket 与临时库上覆盖四条路由的读取、范围过滤、标签交集、搜索候选分离、`limit`、404、400 与 405；[`host-entry.spec.ts`](../../../tests/host-entry.spec.ts) 验证 `apply()` 把四条路由接到真实 Host 服务；[`host-api.spec.ts`](../../../tests/host-api.spec.ts) 与 [`wiki-parse.spec.ts`](../../../tests/wiki-parse.spec.ts) 覆盖 Client URL 构造、读取方法、解析与畸形载荷报错。

## Alternatives considered

- **合成一条 `/wiki/read?kind=…` 路由** —— 查询参数语义与错误定位会混在一起，方法-资源对应变弱；按资源拆成四条 GET，路由数多但边界清楚；落选。
- **返回整份库快照与正文，再由 Client 计算标签计数、反向关系与搜索** —— Client 会复制一套派生口径，且列表读取携带全库正文；派生留在 Host，Client 只解析视图响应；落选。
- **用 POST 承载搜索查询** —— 读取路由统一 GET；搜索条件放进查询参数并在服务端校验；落选。
- **未知的状态/类型值静默忽略** —— 调用方会误以为过滤生效；改为 400 并点出非法值，`limit` 也按正整数校验后封顶；落选。

## Consequences

Client 现在可以通过受守卫 HTTP 读取 v1 标签计数、范围列表、搜索与单个文档（含正文和双向关系），解析器已逐字段就绪；面板已在后续接线中接入 v1 阅读器与提案确认/拒绝（见[在面板里接入 v1 阅读器与提案确认](2026-12-22-wiki-panel.md)），旧卡片面板继续读 `cards/` 并仍为初始视图；标签中心只读/合并提案路由随后补上（见[在 v1 标签中心提供合并建议、比较页与待确认合并提案](2026-12-22-wiki-tag-center.md)），撤销合并提案路由后续也补上（见[以已提交合并批次生成标签撤销合并待确认提案](2026-12-22-wiki-tag-unmerge.md)）。可重建 SQLite/向量索引与保密等级过滤仍未实现（`web_anchor` 核对随后已按保存的 HTML 快照补上，见[以保存的 HTML 快照核对 web_anchor 证据定位](2026-12-22-wiki-web-anchor-html-snapshot.md)）；每次读取仍全量扫描磁盘。

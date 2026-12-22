# Note: 以保存的 HTML 快照核对 web_anchor 证据定位

Status: implemented

## Problem

`evidence.locator` 的 Schema 与 Client 解析早已支持 `web_anchor`，但 [`traceability.ts`](../../../src/host/traceability.ts) 只核对 `extracted_text` 上的页码、章节、段落和字符范围，把 `web_anchor` 当成保留字段直接跳过。证据引文即使仍在抽取文本里，锚点写错、指向别的元素，或引文已经不在该锚点元素内，提交与读取仍会把它当作可用依据。[数据模型](../../design/2026-12-22-ip-knowledge-data-model.md)与交接文档都把这个缺口列为待办：网页锚点需要保存网页 HTML 快照或带锚点的抽取文本后才能核对。

## Decision

网页锚点按来源清单中声明的 HTML 快照核对，不修改 Schema、不新增运行时依赖、不改变现有 HTTP 路由或写入路径：

- **快照来源**：来源清单 `files[]` 中媒体类型为 `text/html` 或 `application/xhtml+xml` 的资产视为保存的网页 HTML 快照；媒体类型按小写去参数比较（例如 `text/html; charset=utf-8`）。核对复用检查资产字节数/SHA-256 时已读取的字节，不重复读盘，也不要求修改 `source.yaml` 的字段结构。
- **锚点匹配**：`web_anchor` 去掉首尾空白并允许一个前导 `#`；HTML 中 `id` 或 `name` 属性值等于锚点名的元素即命中（属性名不区分大小写，属性值区分大小写，属性值支持常见 HTML 实体解码）。同一快照里多个元素命中时，只要任一元素的文本包含规范化引文即通过。
- **HTML 扫描规则**：[`src/host/html-anchor.ts`](../../../src/host/html-anchor.ts) 的 `extractAnchoredTexts()` 按标签嵌套扫描：跳过注释、声明、处理指令、CDATA、`<script>` 与 `<style>` 内容；空元素与自闭合标签不建立捕获范围（命中锚点时文本为空）；结束标签回退到最近的同名开始标签；嵌套锚点各自收集文本；实体按常见命名实体与十进制/十六进制数字引用解码，非法码点保留原文。不推断 HTML5 可选结束标签，锚点元素需要显式闭合；未闭合时不产生锚点文本。
- **核对顺序与报错**：引文仍必须先在 `extracted_text` 中逐字找到，并且与同一 locator 中的 page/section/paragraph/char-range 同时成立；随后若存在 `web_anchor`，在所有 HTML 快照中查找锚点：
  - 快照或锚点不存在：`网页锚点未在 HTML 快照中找到：<web_anchor>`；
  - 找到锚点但引文不在其元素文本中：`引文与网页锚点不一致`。
  失败仍由 `findUnverifiedEvidence()` 返回，读取时只在返回值中把 `available` 记录派生为 `needs_review`，提交时按 `evidence-unverified` 拒绝，不改写磁盘正文；补齐或修复 HTML 快照及清单哈希后重新读取即可回到 `available`。
- **测试**：新增 [`tests/html-anchor.spec.ts`](../../../tests/html-anchor.spec.ts) 覆盖 id/name、前导 `#`、引号/无引号/实体属性、命名与数字实体、非法实体码点、script/style 跳过与未闭合原始文本、空元素与自闭合标签、嵌套锚点、错配结束标签、游离 `<`、注释/CDATA/声明跳过和多元素命中；[`tests/traceability.spec.ts`](../../../tests/traceability.spec.ts) 覆盖 `text/html`（带参数）与 `application/xhtml+xml` 快照通过、组合 locator、锚点缺失、引文在锚点外、空锚点与无 HTML 快照；[`tests/wiki-read.spec.ts`](../../../tests/wiki-read.spec.ts) 在真实临时库上验证 `web_anchor` 失败时快照与文档同时派生 `needs_review`，修复 HTML 与清单哈希后恢复 `available`；[`tests/wiki-store.spec.ts`](../../../tests/wiki-store.spec.ts) 在真实提交上验证锚点不匹配时 `commitWikiBatch()` 报 `evidence-unverified`，修复 HTML 与清单后提交成功。

## 验收

- 全量 Vitest：847 项通过，7 项需要本地模型或真库环境评测跳过；`src/**`（含新增 `html-anchor.ts` 与修改后的 `traceability.ts`）的行、分支、函数和语句覆盖率均为 100%。
- `tsc --noEmit` 与 type-aware `oxlint --deny-warnings` 通过；`docs-links` 与 `notes` 门禁通过。
- 核对行为通过真实临时库和真实 `readWikiLibrary()` 入口验证：同一份知识页在 `web_anchor` 指向不存在元素时 `status` 派生为 `needs_review`，修复 HTML 快照与清单后重新读取回到 `available`；source summary 不受该页锚点失败影响。
- Schema 文件未变，`currentSchemaSnapshot()` 不变；不新增依赖、路由或配置字段。改动位于 `src/host/**`，Harness 需要重启后加载新模块；未改动真实知识库与浏览器界面。

## Alternatives considered

- **把锚点信息写进 `extracted_text`（例如约定一套 `[[anchor:...]]` 行标记）** —— 需要所有网页抽取器同时遵守新格式，旧抽取文本无法直接核对；保存网页 HTML 快照本身就是 Raw 的原始附件，`files[]` 与资产哈希已经存在，复用现有契约更直接；落选。
- **引入 HTML 解析库（parse5 等）** —— 会新增 Host 运行时依赖并扩大打包体积；当前目标只需按 `id`/`name` 定位元素文本，`src/host/html-anchor.ts` 的小型结构扫描足以覆盖保存快照并保持零依赖、可完整单测；落选。
- **没有 HTML 快照时继续跳过 `web_anchor`** —— 会让错误锚点继续悄悄通过核对，无法兑现“可追溯”；改为明确报“网页锚点未在 HTML 快照中找到”，提示补充快照或修正 locator；落选。
- **只在提交时核对、读取时不派生 `needs_review`** —— 与现有 Raw 核对口径不一致，外部修改 HTML 后已确认页面不会提示复核；沿用同一 `findUnverifiedEvidence()`，读取和提交都走同一规则；落选。
- **推断 HTML5 可选结束标签与完整浏览器容错** —— 需要实现完整 HTML 解析规则并引入大量边界；显式闭合的 HTML 快照可稳定核对，未闭合锚点保守地视为未找到；当前接受这一限制；落选。

## Consequences

`web_anchor` 现在和页码、章节、段落、字符范围一样会被真实核对：网页来源在 `files[]` 中保存 HTML 快照并列入清单哈希后，证据锚点与引文位置可以被提交门禁和读取派生共同校验；锚点缺失或引文不在锚点元素内时，提交被 `evidence-unverified` 拦住，读取把记录标为 `needs_review`。依赖保存的 HTML 快照为结构完整的 HTML（锚点元素显式闭合）；纯文本抽取仍是引文核对的前提，网页来源仍需同时保留抽取文本。独立首页「我的标签」与最近打开/阅读位置偏好随后已由浏览器本地偏好实现（见[以浏览器本地偏好提供首页、最近打开与阅读位置](2026-12-22-wiki-home-recent-reading.md)）；仍缺可重建 SQLite/向量索引；旧工作台只读迁移清单与归档导出、显式导入与迁入复核（四种去向落盘）随后已落地（见[旧工作台只读迁移清单与归档导出](2026-12-22-legacy-workbench-migration-inventory.md)与[旧工作台迁入复核与四种去向落盘](2026-12-22-legacy-migration-review.md)）；模型路由与检索/工具结果按保密等级过滤已明确暂缓；同一库跨 Host 进程并发写仍未串行化（见 [TECH_DEBT.md](../../TECH_DEBT.md)）。

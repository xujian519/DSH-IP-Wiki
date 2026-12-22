# Note: 在 v1 面板里预览提案正文差异并支持 modified 修改

Status: implemented

## Problem

v1 面板此前只逐项显示提案的 `action`、`target_id`、风险和原因，不展示正文差异；评审必须切到智能体工具或外部编辑器才能判断正文改了什么。面板也没有 `modified` 修改入口，需要改后正文的提案只能由智能体在确认时提供替换正文。此前[在面板里接入 v1 阅读器与提案确认](2026-12-22-wiki-panel.md)明确把正文编辑留到后续流程，现在需要补上这个缺口。

## Decision

[`src/client/WikiPanel.tsx`](../../../src/client/WikiPanel.tsx) 的 `ProposalReader` 现在对每一项变化显示正文差异与修改入口；Host 路由、`HostApi` 方法与守卫契约保持不变，确认仍使用既有 `confirmWikiProposal()` 的第四个 `documents` 参数。

- **差异预览**：打开提案时，对 `action` 不是 `create` 且 `target_id` 不是 `tags` 的变化调用既有 `fetchWikiDocument()` 读取当前正文；读取失败记为不可用并显示提示，`create` 以空正文比较，`tags` 不请求当前正文。非标签正文用 `parseFrontmatter()` 取 Markdown body，经 `src/shared/diff.ts` 的 `diffLines()`/`diffCounts()` 显示逐行 `+ / - / 空格` 差异与增删行数；正文完全相同时显示「正文没有变化」；`tags` 目标显示完整 `tags.yaml` 文本；提案缺少对应正文时显示「提案缺少该目标的正文」。
- **修改正文**：每项有正文的变化提供「修改正文」按钮。对知识页/来源摘要，编辑框只编辑 Markdown body，应用时通过 `replaceDocumentBody()` 用 `parseFrontmatter()` 切出的原始前缀把 frontmatter 字节原样拼回；对 `tags` 编辑完整 YAML。应用后文本与原提案不同则记为 `{ decision: 'modified', content: 完整改后内容 }`，界面显示「已修改正文」并按改后内容重算差异；改回原提案文本时不保留覆盖并把先前的 `modified` 退回 `accepted`；「取消编辑」关闭编辑框，「还原提案」把该项退回 `accepted` 并清除覆盖。
- **提交**：`collectedDecisions()` 把 `accepted` / `rejected` / `modified` 一并写入既有决定结构；`collectedDocuments()` 只收集 `modified` 项的完整改后内容，没有覆盖时向 `confirmWikiProposal()` 传 `undefined`。低风险项可以不决定；关键项仍须逐项决定后才能确认。拒绝整批仍只提交决定，不提交正文覆盖。
- **测试**：[`tests/wiki-panel.spec.tsx`](../../../tests/wiki-panel.spec.tsx) 新增三组 jsdom 用例，覆盖更新/新建/正文无变化/标签目录/当前正文不可用/提案缺正文六种预览、正文编辑后改后差异与 frontmatter 逐字节保留、无改动应用、再次编辑取消、还原提案与回退回 `accepted`、修改后确认提交 `modified` 决定与 `documents`、未决定低风险项不提交、以及标签目录完整 YAML 修改；[`tests/dom.tsx`](../../../tests/dom.tsx) 的 `type()` 支持 `textarea`。

## 验收

除 jsdom 用例与 100% 覆盖率外，本次用 `ego-browser` 在独立桩页面（真实 Chromium，非 DSH 插件席位）打开了 `WikiLibraryPanel`：点击 `bt_browser` 后看到正文差异 `+1 / -1` 与 `- 当前正文。` / `+ 提案新正文。`；点击「修改正文」编辑并「应用修改」后出现「已修改正文」、改后差异与「还原提案」；点击「还原提案」后标记消失；再次修改并点击「确认写入」后，桩接口收到 `decisions` 为 `modified`、`documents` 保留原 frontmatter 字节且正文为浏览器输入内容，界面显示「已确认批次 bt_browser · 1 份文档」。临时桩页面与服务已删除；完整 DSH 面板席位仍待真机验收。

## Alternatives considered

- **只显示提案正文原文而不做差异** —— 评审需要自己对照当前正文才能判断改动，易漏看；改为用共享 `diffLines()` 显示相对当前正文的差异；落选。
- **在同一个编辑框里编辑完整 Markdown（含 frontmatter）** —— 容易误改 YAML 字段或破坏 frontmatter，而面板的职责是改正文；正文编辑保留 frontmatter 原字节，只有标签目录编辑完整 YAML；落选。
- **新增 Host 差异预览路由** —— 会新增 Host/Client 契约并复制差异口径；改用现有 `/wiki/document` 读取当前正文加 Client 共享 `diffLines()`；落选。
- **直接把阅读区改成可编辑（contenteditable）** —— 与 Markdown 渲染器耦合且容易产生隐性格式改动；用显式文本编辑框、应用/取消与改后差异预览；落选。

## Consequences

评审现在可以在面板里直接看正文改了什么、修改正文、还原提案，并以 `modified` 决定提交改后正文；修改后的 frontmatter 保持原样，`tags` 可整体编辑 YAML。这调整了[在面板里接入 v1 阅读器与提案确认](2026-12-22-wiki-panel.md)中暂不提供正文编辑的决定。面板不做 Schema/跨文件预检，错误仍由确认时 Host 返回；标签 YAML 也只在确认时校验。标签中心随后已落地（见[在 v1 标签中心提供合并建议、比较页与待确认合并提案](2026-12-22-wiki-tag-center.md)），DSH 面板席位也在隔离 `DSH_HOME` 与临时库上验收标签中心合并/撤销合并主链路（见[标签撤销合并](2026-12-22-wiki-tag-unmerge.md) 验收）；提案正文编辑等交互仍在独立 harness 与 jsdom 覆盖，可重建 SQLite/向量索引仍未完成。

2026-12-22 全面审阅加固后：提案阅读器展示元信息变更字段、目标哈希变化时标记陈旧并禁用确认，所有加载器丢弃过期响应，刷新重载不改写最近打开时间；见[审阅加固修复](2026-12-22-review-hardening.md)。

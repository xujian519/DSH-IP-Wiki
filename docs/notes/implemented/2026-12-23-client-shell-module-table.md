# Note: 客户端产物只引用 shell 模块表

Status: implemented

## Problem

DSH 页面同步报错：

```text
client-modules: require("process") missed the module table — not a materialized module,
and no registered package factory (a build-time externals drift, or a dynamic dependency
that did not arrive)
```

`lib/client.js` 里出现了 `require("process")`（3 处，来自 `yaml/dist/log.js`、`composer.js`、`parser.js`）和 `require("buffer")`（1 处，来自 `yaml/dist/schema/yaml-1.1/binary.js`）。原因是 tsdown 对 CJS 产物强制按 `platform: "node"` 解析，`yaml` 的 `exports` 因此命中 Node 构建；它的 Node 构建在模块初始化时懒加载 `process` / `buffer`，而 DSH 的模块表只提供 shell 共享的 React 入口。

原有 `client-shape` 插件只拦截兄弟 chunk 与 `require("./x.js")`，没有检查裸 `require("…")`，所以这处 externals 漂移从 `368125a` 引入 `yaml` 起一直没被构建拦下。

## Decision

- [`tsdown.config.ts`](../../../tsdown.config.ts) 的 client 配置把 `yaml` 别名到其 browser 构建（从 `yaml/package.json` 定位 `browser/index.js`）。browser 构建没有 `process` / `buffer` 调用，解析语义保持一致；Host 侧仍使用 `yaml` 的 Node 构建。
- `clientBundleProblems()` 扫描产物中所有裸 `require("…")`：只允许 `CLIENT_EXTERNALS`（`react`、`react/jsx-runtime`、`react-dom`、`react-dom/client`）；相对路径报「would not resolve in the browser」，其他模块报「is not in the shell module table」。`client-shape` 插件遇到第一条问题即抛错中止构建。
- 新增 [`tests/gates/client-contract.spec.ts`](../../../tests/gates/client-contract.spec.ts) 作为门禁负控制：合法 shell 模块表通过，`require("process")`、`require("buffer")` 与相对 `require("./chunk.js")` 必须被逐条点名；[`tests/gates/package-runtime.spec.ts`](../../../tests/gates/package-runtime.spec.ts) 在临时副本真实构建后读取 `lib/client.js` 断言 `clientBundleProblems()` 为空。
- 不新增运行时依赖，不改 Host/Client 路由、守卫头或配置字段。

## 测试与验收

- 负控制三步：临时移除 `yaml` 的 browser 别名 → `pnpm run build` 变红并报 `client bundle: require("process") is not in the shell module table` → 恢复别名后构建通过；`clientBundleProblems()` 的变异单测同时钉住 `process`、`buffer` 与相对 chunk 三种漂移。
- `pnpm run build` 通过后，`lib/client.js` 中只剩 `require("react")` 与 `require("react/jsx-runtime")`，`require("process")` / `require("buffer")` 计数为 0；`lib/client.js` 为 590.01 kB / 123.79 gzip。
- `pnpm run check` 全量门禁通过；`package-runtime.spec.ts` 在临时副本中真实构建、打包、解包并校验产物只引用 shell 模块表。
- 真实 DSH 验收（2026-12-23，隔离 `DSH_HOME`、临时 profile 链接本仓库、临时库，`dsh --profile ipwiki-test --no-open --port 43211` + `ego-browser`）：页面加载后没有「插件未能完成同步」或 `client-modules` 报错，侧边栏出现「IP 知识库」，点击后面板显示「知识库 / 卡片」切换与「卡片树（1 组）」。

## Alternatives considered

- **在 Client 里改用 `shared/frontmatter.ts` 的 subset 解析器替代 `yaml`** —— 能去掉依赖，但该解析器只覆盖卡片使用的 YAML 子集，提案 frontmatter 的引号转义、流式集合与嵌套值可能与 `yaml` 解析结果不同，会改变元信息差异展示；落选。
- **让 tsdown 在 CJS 下也使用 browser 解析条件** —— tsdown 对 `format: 'cjs'` 固定传 `platform: 'node'`，没有稳定公开的逐配置覆盖入口；用 `alias` 明确指出唯一需要浏览器构建的依赖更可控；落选。
- **给 `process` / `buffer` 提供浏览器 polyfill 内联** —— shell 模块表里没有这些模块，polyfill 会额外扩大单文件产物，且掩盖了「客户端不该依赖 Node 构建」的契约；落选。
- **只在构建后脚本里 grep 产物** —— 仍然能发现，但把契约检查放在 `client-shape` 插件里可以在同一构建失败时给出模块名，并让打包门禁复用同一函数；落选。

## Consequences

`lib/client.js` 只从 shell 模块表取 React 两个入口，不再包含 Node 内建模块的 `require`，DSH 页面同步恢复正常。构建门禁补齐了裸 `require` 维度：后续任何把 Node 构建或未知外部模块带进 Client 单文件的改动都会在 `pnpm run build`（及 CI 的 `package-runtime.spec.ts`）里失败。

代价：Client 构建对 `yaml` 的解析路径由 `tsdown.config.ts` 显式固定，升级 `yaml` 时需要确认其 `browser/index.js` 入口仍存在（构建会直接报错，不会静默回退到 Node 构建）。

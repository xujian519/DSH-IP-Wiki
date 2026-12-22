# Note: 先以 JSON Schema 钉住新的知识数据契约

Status: implemented

## Problem

新知识库要同时保存原始来源、来源摘要、知识页、证据、标签、类型化关系、批次和权限信息。旧卡片只有少量平铺字段，而且项目没有通用 YAML 或 JSON Schema 校验。若先写新的读取器与写入器，再补校验，字段一旦被实现细节带着走，就会出现“Schema 写一套、解析写一套、测试再写一套”的漂移。

## Decision

[`ip-wiki-records.v1.schema.json`](../../../schemas/ip-wiki-records.v1.schema.json) 成为 v1 durable records 的机器契约，覆盖 `sourceManifest`、`sourceSummary`、`knowledgePage`、`tagCatalog` 和 `changeBatch`。它使用 JSON Schema 2020-12，约束稳定 ID、日期与时间、SHA-256、相对路径、受控枚举、证据定位、关系理由、状态和批次确认时间。

[`data-model-schema.spec.ts`](../../../tests/gates/data-model-schema.spec.ts) 用 Ajv 严格模式编译 Schema，读取真实 YAML 样本并验证五类合法记录，再对合法样本做字段级变异。缺少证据、空证据、无定位证据、未知隐私等级、非法标签 ID、错误哈希、无状态冲突、无理由限制、旧 `confidence` 字段、绝对路径、父目录穿越、缺来源 ID、缺标签时间或合并目标、未记录确认时间的 committed 批次和未知风险等级都必须被拒绝。`related` 是正控制：不需要理由或证据也能通过。

Ajv、Ajv formats 与 YAML 只加入开发依赖，用于门禁和样本读取，不进入 Host 或 Client 包。现有卡片解析和写入路径没有改动；没有把新 Schema 伪装成已经接通的运行时校验。

## Alternatives considered

- **只写 TypeScript 类型，不写运行时 Schema** —— 类型会在构建后消失，无法验证外部 YAML、智能体输出或迁移文件，因此落选。
- **继续手写字段读取器作为校验合同** —— 旧卡片的有限 frontmatter 解析器无法覆盖嵌套证据与条件关系，继续手写会制造第二套字段解释，因此落选。
- **把 Ajv 和 YAML 加入运行时依赖并立即改造现有写入器** —— 本轮只确定契约与证据，旧卡库仍在并行过渡；提前改运行时会把尚未迁移的数据拖入半成品路径，因此落选。
- **等新写入器出现后再补 Schema** —— 那时测试只能描述已经写出的实现，无法先钉住“无证据不能可用、无理由不能限制”这些应由契约先决定的行为，因此落选。

## Consequences

合法 YAML 的形状现在可被机器验证；19 类关键错误组合有可读的必要性证明，Schema 严格编译失败也会让门禁变红。开发依赖增加了 3 个包，但不进入运行包。

JSON Schema 只负责单记录结构与条件字段；证据哈希是否匹配原文、证据引用是否存在、关系目标是否存在、标签 ID 是否有效、`supersedes` 与目标状态是否一致，仍需下一层跨文件校验器在确认批次时检查。本轮没有实现该跨文件校验器，也没有改动真实卡片库。

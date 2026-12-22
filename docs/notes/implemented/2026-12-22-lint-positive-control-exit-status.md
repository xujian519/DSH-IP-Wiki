# Note: lint 正向控制以退出码为准

Status: implemented

## Problem

`lint-contract.spec.ts` 要求 `oxlint --type-aware --deny-warnings src` 在干净运行时输出固定句子 “Found 0 warnings and 0 errors”。当前锁定的 oxlint 在无诊断时保持静默并退出 0，所以这个正向控制即使源代码没有错误也会失败；真正证明门禁有牙的三个坏文件测试仍然按预期失败。

## Decision

正向控制只断言真实命令的退出码为 0。`--deny-warnings` 下，任何 warning 或 error 都会让 oxlint 返回非零；因此退出码才是命令结果，成功摘要不是契约。三个坏文件仍由非零退出和规则名共同断言，没有放宽。

## Alternatives considered

- **强制启用彩色或 TTY 输出以获得摘要** —— 依赖终端呈现而不是工具结果，在其他执行面仍会漂移，因此落选。
- **让 oxlint 继续运行后解析“零错误”文字** —— 当前成功运行没有文字，解析空串会误判；固定文字也会跟随工具文案变化，因此落选。
- **删除正向控制** —— 只剩坏文件会失败，可能放行一种更坏的门禁；保留退出码 0 可以证明同一套参数在真实 `src` 上通过，因此未采用。

## Consequences

正向控制不再耦合 CLI 的成功文案，仍会因任何实际告警失败。工具版本变化时，三个负控制继续证明规则名仍被正确报告；本轮没有改变 lint 规则、阈值或源代码。

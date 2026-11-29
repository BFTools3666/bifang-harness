---
name: desktop-add-cli-adapter
description: 为共享 Rust core 接入可非交互调用的 CLI，明确参数、结构化输出、退出码和真实二进制测试。
---

# 接入 Rust CLI

先读 [CLI 行为契约](references/cli-contract.md)。以项目已确认的 CLI 范围、命令和公开参数为准。新项目先处理 `rust.core`，既有项目沿用当前 core 及二进制名称。

1. 将每条命令对应到一个 core 用例和至少一条核心回归。CLI 负责参数形状、标准流和退出码。值域、业务默认值、权限和调用编排由 core 处理。
2. 中性初始化可复用 [CLI member](assets/example_tool_cli/)。按项目 ID 改名、登记 workspace member 和接口。参考 [模板依赖](assets/workspace-dependencies.toml) 将所需条目合入根 `[workspace.dependencies]`，复用 core workspace 中的 `tokio` 和成员路径。原有工具链和依赖先按 `rust.dependency-review` 复核。异步入口保持 current-thread，网络、进程和 I/O 在异步边界处理。
3. 实现可稳定解析的 `--json`、独立标准错误和有意义的退出码。`--help` 可以离线调用，`--version` 从权威版本拼接一次 `v`，常规操作允许非交互调用。
4. 检查真实二进制的核心映射、成功与失败 JSON、标准流、稳定退出码、`--help` 和 `--version`。新项目的中性命令只返回脚手架状态。

交回命令到 core 的对应关系、实际运行的测试和宿主证据。

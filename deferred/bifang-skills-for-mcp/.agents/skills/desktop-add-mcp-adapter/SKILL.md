---
name: desktop-add-mcp-adapter
description: 为共享 Rust core 接入 stdio MCP 服务，定义工具 schema、领域错误映射和目标 MCP 宿主测试。
---

# 接入 Rust stdio MCP

先读 [MCP 基线](references/mcp-baseline.md)。确认目标宿主、授权范围和工具需要覆盖的业务闭环。沿用项目现有核心、工具链及具名入口。

1. 用清晰稳定的名称、说明及输入输出 schema 定义每个工具。每项工具对应一个 core 用例。格式与协议由适配器校验，业务值域、权限、幂等性及状态由 core 校验。风险注解提供说明，授权由实际宿主与项目边界保证。
2. 在独立 member 中接入项目采用的 Rust SDK 和 async stdio 传输，沿用 `rust.dependency-review` 的版本和 feature 检查。root workspace 记录已选择的 MCP 接口。只在协议 stdout 写入消息，诊断写 stderr。
3. 测试工具发现，schema 不合法和协议合法但业务无效的两条路径，成功的用例映射、适用的取消/超时以及 EOF 后干净退出。在实际可用的目标 MCP 客户端复核。

交回工具与 core 的映射、模式定义来源、实际运行的命令与宿主。涉及网络传输或额外 MCP 能力时按项目明确需求单独处理。

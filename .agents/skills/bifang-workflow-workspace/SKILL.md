---
name: bifang-workflow-workspace
description: 创建毕方 Workspace、按选择添加子项目和 Skill，或升级下游工程层并复核已安装入口及项目接线。
---

# Workspace 与子项目

从 `form workspace` 核对 Workspace 名称，用 `create --root <Workspace>` 预览空的 Workspace。确认后应用创建。根目录的 `workspace.json` 记录各子项目，根 `package.json` 提供列表、开发和调试入口。

追加子项目先确认其用途、技术类型、目标和所需能力。用 `form add --select <能力 ID>` 取得所选适配器的输入，复用已确认的值。用 `add --root <Workspace>` 按子项目的选择及前置关系组装 Skill。

在 Workspace 根运行 `pnpm run projects` 查看目录和开发入口，使用 `pnpm run dev <项目 ID> [开发入口]` 或 `pnpm run debug <项目 ID> [开发入口]`。用 `pnpm run test <项目 ID>` 运行所选子项目的单元测试。依赖、端口和其他运行设置沿用该子项目配置。版本、Git、发布和打包指向对应的子项目根。

已有项目用 `upgrade --root <子项目根>` 检查工程层更新。追加能力时传入 `--select <能力 ID>`，Harness 合并已确认选择。审阅预览后按摘要应用，从 `verification` 读取实际安装的 Skill、受管脚本和适配器检查结果。校验失败时按错误定位接线并重新预览。

命令和请求示例见 [Workspace 创建与追加](https://github.com/BFTools3666/bifang-harness/blob/main/README.md#workspace-创建与追加) 和 [按需安装与升级](https://github.com/BFTools3666/bifang-harness/blob/main/README.md#按需安装与升级)。

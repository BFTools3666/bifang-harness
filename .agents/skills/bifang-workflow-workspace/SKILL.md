---
name: bifang-workflow-workspace
description: 创建毕方 Workspace、组织 framework 业务库，或为既有项目下移和下游升级扫描技术栈并提交接入 Plan。
---

# Workspace 与子项目

从 `form workspace` 核对 Workspace 名称，用 `create --root <Workspace>` 预览空的 Workspace。确认后应用创建。根目录的 `workspace.json` 记录各子项目，根 `package.json` 提供列表、开发、调试和测试入口。

同一 Workspace 的子项目和 `framework/` 库按 `{项目名}-{类型}-{其他附加}` 命名。`{项目名}` 取该下游项目自己的名称，`{类型}` 取实际宿主或库类型，`{其他附加}` 用于标明用途或区分同类型成员。例如，在 `quick-start` 项目中可用 `quick-start-nsh-desktop`、`quick-start-go-server-api` 和 `framework/quick-start-rust-rules`。在要求 `snake_case` 的 `projectId` 字段中填写对应形式，例如 `quick_start_go_server_api`。

追加子项目先确认其用途、技术类型、目标和所需能力。用 `form add --select <能力 ID>` 取得所选适配器的输入，复用已确认的值。用 `add --root <Workspace>` 按子项目的选择及前置关系组装 Skill。

在 Workspace 根运行 `pnpm run projects` 查看目录和开发入口，使用 `pnpm run dev <项目 ID> [开发入口]` 或 `pnpm run debug <项目 ID> [开发入口]`。用 `pnpm run test <项目 ID>` 运行所选子项目的单元测试。依赖、端口和其他运行设置沿用该子项目配置。版本、Git、发布和打包指向对应的子项目根。

各端把业务规则、领域模型、用例、计算逻辑和业务测试放在根 `framework/<库名>/`。用 Node 包、Rust crate、Go module 等语言原生清单声明库，应用成员通过相对于清单的路径引用。拒绝本机绝对路径，跨成员本地依赖解析到当前 Workspace 的 `framework/`。产品发布记录中的共享库摘要随产品提交一并核对。

下游项目升级用 `upgrade --root <项目根> --format markdown`。首次接入既有项目时加 `--adopt`，按扫描证据和适配器检查生成接入建议。追加或调整能力时传入 `--select <能力 ID>` 或 `--selection <文件>`，已受管的项目复用已确认的选择。

用 Plan 核对技术栈、迁移路径、Git 状态、能力包版本、待补接线和文件变化。独立项目原路径成为 Workspace，原项目和 Git 整体下移。同属一个 Workspace 的成员按所在目录登记或升级。先按实际业务边界审查要提取的库及调用方，用 `--framework-plan <迁移.json>` 提交库的移动、文件更新和回归用例。

把当前 Plan 提交给用户，收到明确确认后用同一组参数加 `--apply <摘要>`。扫描证据或变更清单变化时再提交新版。应用后从回执的 `root` 进入子项目，从 `verification` 核对 Skill、适配器和共享库。基础接入可用 `verify` 检查清单，接线满足适配器条件后用 `upgrade --select` 提交启用 Plan。

命令和请求示例见 [Workspace 创建与追加](https://github.com/BFTools3666/bifang-harness/blob/main/README.md#workspace-创建与追加) 和 [按需安装与升级](https://github.com/BFTools3666/bifang-harness/blob/main/README.md#按需安装与升级)。

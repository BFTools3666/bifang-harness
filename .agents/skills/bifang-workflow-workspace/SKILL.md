---
name: bifang-workflow-workspace
description: 创建毕方 Harness Monorepo、确定 Workspace 项目范围、组织 framework 业务库并为下游升级或接入提交 Plan。
---

# Workspace 与子项目

用 `form workspace` 取得项目展示名。用户只提供中文名时，保留展示名并译成英文，据此建议小写连字符目录名。例如，「毕方测试项目」可用 `bifang-test-project`。单独确认用户提供的外部保存位置。若用户只给了上级目录，把建议的英文目录名接在该目录下。用户给出的路径任一级含中文时，请其另选位置。将展示名和英文名分别写入 `name` 和 `nameEn`，用 `create --root <最终 Workspace 目录> --request <名称 JSON>` 预览空的 Monorepo，展示两个名称和实际路径。用户确认后，以预览的 `root` 绝对路径作为 `--root`，沿用其余参数并加 `--apply`。应用后 Git 位于 Workspace 根。根 `workspace.json` 记录各子项目，根 `package.json` 提供列表、开发、调试和测试入口。

同一 Workspace 的子项目和 `framework/` 库按 `{项目名}-{类型}-{其他附加}` 命名。`{项目名}` 取该下游项目英文名对应的目录名，`{类型}` 取实际宿主或库类型，`{其他附加}` 用于标明用途或区分同类型成员。例如，在 `quick-start` 项目中可用 `quick-start-nsh-desktop`、`quick-start-go-server-api` 和 `framework/quick-start-rust-rules`。在要求 `snake_case` 的 `projectId` 字段中填写对应形式，例如 `quick_start_go_server_api`。

用 `form add` 先确认成员名称，再单独确认用户指定的已有下游 Workspace。根据成员英文名拟定项目标识，沿用用户已提供的有效标识，然后收集其余身份、用途、需求和框架选择。用 `form add --select <能力 ID>` 读取该框架的目标、功能和参数，复用已确认的值。用 `add --root <已有下游 Workspace>` 预览最终成员目录 `<Workspace>/<projectId>`。用户确认后，以预览的 `workspace` 绝对路径作为 `--root`，沿用其余参数并加 `--apply`。需要创建独立项目时用 `form create` 确认名称和外部最终目录，按 `create` 的同一流程预览和执行。独立项目的目录名须与 `projectId` 一致。

用 `scope --root <Workspace> --project <ID>` 解析本轮范围，跨项目变更重复传入 `--project`。用相同的范围运行 `load --role developer`、`test` 或 `verify`。根目录可用 `pnpm run projects` 查看入口，使用 `pnpm run dev <项目 ID> [开发入口]` 或 `pnpm run debug <项目 ID> [开发入口]`。依赖、端口和其他运行设置沿用成员配置。从根操作 Git，版本和打包按所选成员运行。用 `workflow.records` 记录本轮 Plan、ADR 和 ChangeLog。

各端把业务规则、领域模型、用例、计算逻辑和业务测试放在根 `framework/<库名>/`。用 Node 包、Rust crate、Go module 等语言原生清单声明库，应用成员通过相对于清单的路径引用。拒绝本机绝对路径，跨成员本地依赖解析到当前 Workspace 的 `framework/`。产品发布记录中的共享库摘要随产品提交一并核对。

下游项目升级用 `upgrade --root <项目根> --format markdown`。首次接入既有项目时加 `--adopt`，按扫描证据和适配器检查生成接入建议。追加或调整能力时传入 `--select <能力 ID>` 或 `--selection <文件>`，已受管的项目复用已确认的选择。

用 Plan 核对技术栈、迁移路径、Git 状态、能力包版本、待补接线和文件变化。存量独立项目沿用接入迁移规则，原项目和 Git 整体下移以保留历史和工作状态。同属一个 Workspace 的成员按所在目录登记或升级。先按实际业务边界审查共享库及调用方，用 `--framework-plan <迁移.json>` 提交库移动、文件更新和回归用例。

把当前 Plan 提交给用户，收到明确确认后用同一组参数加 `--apply <摘要>`。扫描证据或变更清单变化时再提交新版。应用后从回执的 `root` 进入子项目，从 `verification` 核对 Skill、适配器和共享库。基础接入可用 `verify` 检查清单，接线满足适配器条件后用 `upgrade --select` 提交启用 Plan。

命令和请求示例见 [Workspace 创建与追加](https://github.com/BFTools3666/bifang-harness/blob/main/README.md#workspace-创建与追加) 和 [按需安装与升级](https://github.com/BFTools3666/bifang-harness/blob/main/README.md#按需安装与升级)。

# 提取范围

能力与模板源自同一工作区的 `agent-first-harness-template` 提交 `01977a7`。提取后按照能力所属项目维护文件。原有 Skill 的入口名在仍适用时保留。

| 旧模板来源 | 提取结果 |
| --- | --- |
| Harness 工程方法、实施及交付流程 | [入口](https://github.com/BFTools3666/bifang-harness/blob/main/AGENTS.md) 与 [工作流程](https://github.com/BFTools3666/bifang-harness/blob/main/WORKFLOWS.md) |
| Tauri 适配器、插件 Skill、前端基线、支持页、结构验收 | [bifang-skills-for-tauri](https://github.com/BFTools3666/bifang-skills-for-tauri) |
| NSH Mixed、运行时、目标模板和随附官方 Skills | [bifang-skills-for-nsh](https://github.com/BFTools3666/bifang-skills-for-nsh) |
| Rust 工程骨架、Cargo 依赖与锁策略、文件与进程、边界检查 | [bifang-skills-for-rust](https://github.com/BFTools3666/bifang-skills-for-rust) 提供共用标准与工具。Tauri 和 NSH 保有各自宿主接线和候选记录 |
| Rust CLI 的接口、样板、MCP stdio 工具合同 | 暂停加载，仅保留能力包清单，见 [deferred](https://github.com/BFTools3666/bifang-harness/blob/main/deferred/README.md) |
| Mantine 桌面列表与表格样板、指南和测试 | [bifang-skills-for-tauri](https://github.com/BFTools3666/bifang-skills-for-tauri) 的 `tauri.list-view` |
| 跨框架 UI 标准、应用身份、Logo 与图标生成、品牌资料 | Harness 内置的 `ui.*` |
| Git 本地身份、提交模板、主分支保护与推送建 PR | [bifang-skills-for-git](https://github.com/BFTools3666/bifang-skills-for-git) 提供 `git.commits`、`git.release` |
| 产品版本与组合项目一致性 | [bifang-skills-for-version](https://github.com/BFTools3666/bifang-skills-for-version) 提供 `version.project` |
| 源码发布、双语更新日志及后续交付 | [bifang-skills-for-release](https://github.com/BFTools3666/bifang-skills-for-release) 提供 `release.workflow` |
| Workspace 项目范围、Plan、ADR、ChangeLog 和评审交接 | Harness 内置的 `workflow.workspace`、`workflow.records` 与六个角色 |

Web、扩展与 Go 服务来自 [Web / Extension Harness 模板的 ba9f7d1 提交](https://github.com/BFTools3666/bifang-web-extension-harness-template/tree/ba9f7d1be6b33c6f6b80e172f24cd6b3ae8114c1)。

| 来源 | 提取结果 |
| --- | --- |
| React 状态、组件、HTTP、接口、会话、存储与 i18n | [bifang-skills-for-react](https://github.com/BFTools3666/bifang-skills-for-react)，Tauri、React Web 与 Plasmo Extension 复用 |
| Vite 工程、Web 列表与静态制品 | [bifang-skills-for-react-web](https://github.com/BFTools3666/bifang-skills-for-react-web)，列表通过 `react-web.list-view` 加载 |
| Plasmo、Chrome MV3、Firefox MV2、扩展存储、兼容审查和 ZIP | [bifang-skills-for-plasmo-extension](https://github.com/BFTools3666/bifang-skills-for-plasmo-extension) |
| Go、Gin、基础设施选型、GraphQL、持久化、测试与交付 | [bifang-skills-for-go-server](https://github.com/BFTools3666/bifang-skills-for-go-server) |

这些适配器可分别创建为同一 Workspace 的根级成员。需求、目录约定、受管层和源码发布使用同一套 Harness 流程。宿主模板和构建打包由包内接线负责。旧模板的业务组合按当前项目的领域需求单独接入。源快照与选型范围见各包 README。

按需初始化、下游工程层升级、源码发布及后续交付已接到 [生命周期入口](https://github.com/BFTools3666/bifang-harness/blob/main/README.md#下游生命周期)。`git`、`version`、`release` 三个能力包均已登记远端 GitHub 仓库并作为强制内置能力随适配器自动启用；这三项能力不再保留拆分前的 Harness 内置兜底。各端适配器须在 `pack.json` 声明成员元数据与 `sharedFields`，Harness 不再识别未声明这些元数据的旧版能力包。双语更新日志继续使用 schema 2 校验。

需要升级受管层时，先用 `packs sync --root <项目根>` 同步所选能力包，再用返回的缓存目录运行 `upgrade --root <项目根>` 预览并按确认的摘要应用（本地联调时可传 `--packs-dir <共同父目录>`）。Workspace 成员从 Workspace 根用 `--project <ID>` 指定。

已有选择中的 `react-web.http-service`、`react-web.api-contract`、`react-web.api-documentation`、`react-web.i18n`、`react-web.auth-session`、`react-web.access-control`、`react-web.write-recovery` 和 `react-web.event-stream` 会解析为对应的 `react.*` 能力。已有项目可直接预览 `upgrade`，升级受管层时安装共用 Skill 和本地引用。

独立项目用 `upgrade --adopt` 生成接入 Plan，已受管项目用 `upgrade`。独立项目以原路径作为 Workspace 入口，原项目和 Git 随目录下移。核对扫描出的适配器配置、业务库拆分、依赖相对路径及测试后，按确认的摘要应用，在成员的 `.harness/bifang/SKILLS.md` 打开能力入口。已有 Workspace 的成员按所在目录登记或升级。

新建 Workspace 采用根 Git 的 Monorepo，可选择一个或多个成员执行日常变更。存量接入保留已有 Git 布局。创建先读取 Harness 通用表单，再读取框架随包提供的 `creationForm`。Tauri、NSH 等适配器保留实际接线和宿主配置，由 Harness 分发 Logo 和品牌资料，统一维护工程记录、发布元数据及 Git。各端的打包指南和表单随适配器装入下游。

创建空 Workspace 的调用须传入 `create --empty-workspace --root <目录>`。新建含成员的 Workspace 时，用 `form create --workspace-members` 收集所选能力，再将选择与请求传给 `create --workspace-members`。向已有 Workspace 创建根级成员时，使用 `form add --workspace-members` 和 `add --workspace-members`。不带 `--workspace-members` 的 `create` 仍用于创建独立项目；`add` 只接受 `--workspace-members`。

`--workspace-members` 请求必须通过 `adapterPlatforms` 按包 ID 指定每个成员的平台，不再接受 `targetPlatforms`。请求也不再接受可推导的 `framework`、`frameworks` 字段，所选适配器以 `--select` 为准。

## 将已有项目选择带入新入口

| 项目事实 | 能力选择 |
| --- | --- |
| Cargo `interfaces` 包含 `cli` 或 `mcp` | 对应适配器已暂停加载 |
| Cargo `interfaces` 包含 `gui`，框架为 Tauri 或历史缺省 | `tauri.adapter`，加已启用的桌面选项 |
| Cargo `interfaces` 为顶层 `nsh` | 按 `nsh-targets` 选 `nsh.desktop`、`nsh.mobile`、`nsh.web`、`nsh.tui` |
| 桌面 profile 中的 `single_instance`、`deep_link` | 选择对应宿主的 `.single-instance`、`.deep-link` |
| Vite React Web 成员 | `react-web.adapter` |
| Plasmo Extension 成员 | `plasmo-extension.adapter` |
| Go/Gin 服务成员 | `go-server.adapter` |

以 [能力地图](https://github.com/BFTools3666/bifang-harness/blob/main/CAPABILITIES.md) 复核其他桌面选项。Tauri 的固定基线随适配器展开。NSH 的多窗口随 desktop 使用，初始生成的自启、通知和全局快捷键按原基线关闭。新项目用完整能力计划推导 profile；既有项目先审阅原配置再迁移选项。

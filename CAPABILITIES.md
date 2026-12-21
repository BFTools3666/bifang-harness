# 能力地图

用 `node scripts/harness.mjs map --published --format markdown` 生成发布版，收录内置包和已登记的能力包。
使用同级本地包时传 `--packs-dir <共同父目录>`。新建项目使用远端包时，用 `packs sync --pack <包 ID>` 同步所选能力包。多个包重复传入 `--pack`。查看全部远端能力时用 `packs sync`，按主题用 `discover --query <检索词>`。
各端能力包声明原生构建命令和产物。Harness 通过 `build` 统一执行构建、验证和制品归档。Git、版本管理、测试验收和源码发布由对应能力包提供。
按[工程与设计专项](https://github.com/BFTools3666/bifang-harness/blob/main/WORKFLOWS.md#工程与设计专项)使用 `load --task` 加载 T01 至 T06 和 D01 至 D06。专项参考沿用已选能力，测试人员通过 `qa.verify` 取用例。
项目适配器默认带入 `qa.verify`、`release.workflow`、`git.commits`、`git.cleanup`、`git.release`、`version.project` 和 `ui.identity`。选定一个或多个方案后，读取各所选端的创建表单。
“前置”和“随附”会自动加载。“显式同选”需要写入选择。“互斥”按本次实际加载集合检查；多成员创建（--workspace-members）按单个成员分别检查。

## 角色

按 [角色与工作流程](https://github.com/BFTools3666/bifang-harness/blob/main/WORKFLOWS.md) 使用 `load --role <ID>` 读取当前角色。

| 角色 ID | Skill | 随角色加载 |
| --- | --- | --- |
| `product-manager` | [产品经理](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-role-product-manager/SKILL.md) | — |
| `designer` | [设计人员](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-role-designer/SKILL.md) | — |
| `project-manager` | [项目经理](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-role-project-manager/SKILL.md) | — |
| `developer` | [开发人员](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-role-developer/SKILL.md) | — |
| `tester` | [测试人员](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-role-tester/SKILL.md) | `qa.verify` |
| `operations` | [运维人员](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-role-operations/SKILL.md) | — |

## [Rust CLI](https://github.com/BFTools3666/bifang-skills-for-cli)

| 能力 | 实施入口 | 阶段 | 前置 | 随附 | 显式同选 | 互斥 |
| --- | --- | --- | --- | --- | --- | --- |
| `cli.adapter` | [Rust 命令行项目适配器](https://github.com/BFTools3666/bifang-skills-for-cli/blob/main/.agents/skills/desktop-add-cli-adapter/SKILL.md) · [创建表单](https://github.com/BFTools3666/bifang-skills-for-cli/blob/main/.agents/skills/desktop-add-cli-adapter/references/creation-form.json) | 实施 | `rust.core`、`rust.dependency-review` | `cli.package` | — | — |
| `cli.package` | [Rust CLI 本机二进制打包](https://github.com/BFTools3666/bifang-skills-for-cli/blob/main/.agents/skills/bifang-package-rust-cli/SKILL.md) · [表单](https://github.com/BFTools3666/bifang-skills-for-cli/blob/main/.agents/skills/bifang-package-rust-cli/references/package-form.json) | 交付 | `cli.adapter` | — | — | — |

## [Git 工程流程](https://github.com/BFTools3666/bifang-skills-for-git)

| 能力 | 实施入口 | 阶段 | 前置 | 随附 | 显式同选 | 互斥 |
| --- | --- | --- | --- | --- | --- | --- |
| `git.commits` | [Git 提交模板与消息验证](https://github.com/BFTools3666/bifang-skills-for-git/blob/main/.agents/skills/desktop-configure-git-commits/SKILL.md) | 准备 | — | — | — | — |
| `git.cleanup` | [清理已合并 Git 分支](https://github.com/BFTools3666/bifang-skills-for-git/blob/main/.agents/skills/bifang-git-cleanup/SKILL.md) | 交付 | — | — | — | — |
| `git.release` | [Git 源码发布与渠道引用](https://github.com/BFTools3666/bifang-skills-for-git/blob/main/.agents/skills/bifang-git-release/SKILL.md) | 交付 | `git.commits`、`git.cleanup`、`workflow.forms`、`workflow.stages`、`version.project` | — | — | — |

## [Go Server](https://github.com/BFTools3666/bifang-skills-for-go-server)

| 能力 | 实施入口 | 阶段 | 前置 | 随附 | 显式同选 | 互斥 |
| --- | --- | --- | --- | --- | --- | --- |
| `go-server.adapter` | [Go Server 项目适配器](https://github.com/BFTools3666/bifang-skills-for-go-server/blob/main/.agents/skills/go-implement-service/SKILL.md) · [创建表单](https://github.com/BFTools3666/bifang-skills-for-go-server/blob/main/.agents/skills/go-implement-service/references/creation-form.json) | 实施 | — | `go-server.package`、`go-server.persistence`、`go-server.app-update` | — | — |
| `go-server.local-build` | [编译 Go 本地制品](https://github.com/BFTools3666/bifang-skills-for-go-server/blob/main/.agents/skills/go-build-local/SKILL.md) | 交付 | `go-server.adapter` | — | — | — |
| `go-server.test` | [Go 服务行为与联调验证](https://github.com/BFTools3666/bifang-skills-for-go-server/blob/main/.agents/skills/go-test-service/SKILL.md) | 验证 | `go-server.adapter` | — | — | — |
| `go-server.graphql` | [Go GraphQL 查询与 REST 边界](https://github.com/BFTools3666/bifang-skills-for-go-server/blob/main/.agents/skills/go-implement-graphql/SKILL.md) | 实施 | `go-server.adapter` | `go-server.test` | — | — |
| `go-server.persistence` | [Go 数据库与仓储](https://github.com/BFTools3666/bifang-skills-for-go-server/blob/main/.agents/skills/go-implement-persistence/SKILL.md) | 实施 | `go-server.adapter` | — | — | — |
| `go-server.file-operations` | [Go 文件操作](https://github.com/BFTools3666/bifang-skills-for-go-server/blob/main/.agents/skills/go-implement-file-operations/SKILL.md) | 实施 | `go-server.adapter` | — | — | — |
| `go-server.external-command` | [Go 外部进程](https://github.com/BFTools3666/bifang-skills-for-go-server/blob/main/.agents/skills/go-implement-external-command/SKILL.md) | 实施 | `go-server.adapter` | — | — | — |
| `go-server.email-verification` | [Go 邮箱验证码与真实投递](https://github.com/BFTools3666/bifang-skills-for-go-server/blob/main/.agents/skills/go-implement-verification/SKILL.md) | 实施 | `go-server.adapter` | — | — | — |
| `go-server.app-update` | [Go 应用更新服务与制品验证](https://github.com/BFTools3666/bifang-skills-for-go-server/blob/main/.agents/skills/go-server-app-update/SKILL.md) | 实施 | `go-server.adapter` | — | — | — |
| `go-server.package` | [配置并打包 Go 服务](https://github.com/BFTools3666/bifang-skills-for-go-server/blob/main/.agents/skills/go-configure-release/SKILL.md) · [表单](https://github.com/BFTools3666/bifang-skills-for-go-server/blob/main/.agents/skills/go-configure-release/references/package-form.json) | 交付 | `go-server.adapter`、`release.workflow` | — | — | — |

## [Rust MCP](https://github.com/BFTools3666/bifang-skills-for-mcp)

| 能力 | 实施入口 | 阶段 | 前置 | 随附 | 显式同选 | 互斥 |
| --- | --- | --- | --- | --- | --- | --- |
| `mcp.adapter` | [Rust stdio MCP 项目适配器](https://github.com/BFTools3666/bifang-skills-for-mcp/blob/main/.agents/skills/desktop-add-mcp-adapter/SKILL.md) · [创建表单](https://github.com/BFTools3666/bifang-skills-for-mcp/blob/main/.agents/skills/desktop-add-mcp-adapter/references/creation-form.json) | 实施 | `rust.core`、`rust.dependency-review` | `mcp.package` | — | — |
| `mcp.package` | [构建 Rust stdio MCP 原生制品](https://github.com/BFTools3666/bifang-skills-for-mcp/blob/main/.agents/skills/bifang-package-rust-mcp/SKILL.md) · [表单](https://github.com/BFTools3666/bifang-skills-for-mcp/blob/main/.agents/skills/bifang-package-rust-mcp/references/package-form.json) | 交付 | `mcp.adapter` | — | — | — |

## [NSH](https://github.com/BFTools3666/bifang-skills-for-nsh)

| 能力 | 实施入口 | 阶段 | 前置 | 随附 | 显式同选 | 互斥 |
| --- | --- | --- | --- | --- | --- | --- |
| `nsh.rust-core` | [NSH Rust 工作区与核心 crate](https://github.com/BFTools3666/bifang-skills-for-nsh/blob/main/.agents/skills/bifang-nsh-rust-core/SKILL.md) | 准备 | `rust.core` | — | — | `tauri.rust-core` |
| `nsh.file-operations` | [文件读写与数据保留](https://github.com/BFTools3666/bifang-skills-for-nsh/blob/main/.agents/skills/bifang-nsh-file-operations/SKILL.md) | 实施 | `nsh.rust-core`、`rust.file-operations` | — | — | — |
| `nsh.external-process` | [受限外部进程](https://github.com/BFTools3666/bifang-skills-for-nsh/blob/main/.agents/skills/bifang-nsh-external-process/SKILL.md) | 实施 | `nsh.rust-core`、`rust.external-process` | — | — | — |
| `nsh.dependency-review` | [Cargo 依赖与锁文件准入](https://github.com/BFTools3666/bifang-skills-for-nsh/blob/main/.agents/skills/bifang-nsh-dependency-review/SKILL.md) | 准备 | `nsh.rust-core`、`rust.dependency-review` | — | — | — |
| `nsh.core-review` | [Core 与适配器边界审查](https://github.com/BFTools3666/bifang-skills-for-nsh/blob/main/.agents/skills/bifang-nsh-core-review/SKILL.md) | 验证 | `nsh.rust-core`、`nsh.dependency-review`、`rust.core-review` | — | — | — |
| `nsh.adapter` | [NSH Mixed 适配器生成器](https://github.com/BFTools3666/bifang-skills-for-nsh/blob/main/.agents/skills/desktop-add-nsh-adapter/SKILL.md) · [创建表单](https://github.com/BFTools3666/bifang-skills-for-nsh/blob/main/.agents/skills/desktop-add-nsh-adapter/references/creation-form.json) | 实施 | `nsh.rust-core`、`nsh.dependency-review` | `nsh.package`、`nsh.app-update` | — | `tauri.adapter` |
| `nsh.desktop` | [NSH 桌面与多窗口](https://github.com/BFTools3666/bifang-skills-for-nsh/blob/main/.agents/skills/bifang-nsh-desktop/SKILL.md) | 实施 | `nsh.adapter`、`ui.foundation`、`ui.identity` | — | — | — |
| `nsh.mobile` | [NSH 移动端与安全区](https://github.com/BFTools3666/bifang-skills-for-nsh/blob/main/.agents/skills/bifang-nsh-mobile/SKILL.md) | 实施 | `nsh.adapter`、`ui.foundation` | — | — | — |
| `nsh.web` | [NSH 浏览器目标](https://github.com/BFTools3666/bifang-skills-for-nsh/blob/main/.agents/skills/bifang-nsh-web/SKILL.md) | 实施 | `nsh.adapter`、`ui.foundation` | — | — | — |
| `nsh.tui` | [NSH 终端视图](https://github.com/BFTools3666/bifang-skills-for-nsh/blob/main/.agents/skills/bifang-nsh-tui/SKILL.md) | 实施 | `nsh.adapter` | — | — | — |
| `nsh.tray` | [NSH 托盘与关闭隐藏](https://github.com/BFTools3666/bifang-skills-for-nsh/blob/main/.agents/skills/bifang-nsh-tray/SKILL.md) | 实施 | — | — | `nsh.desktop` | — |
| `nsh.single-instance` | [NSH 单实例与打开已有窗口](https://github.com/BFTools3666/bifang-skills-for-nsh/blob/main/.agents/skills/bifang-nsh-single-instance/SKILL.md) | 实施 | — | — | `nsh.desktop` | — |
| `nsh.deep-link` | [NSH 恢复主窗口的 URL Scheme](https://github.com/BFTools3666/bifang-skills-for-nsh/blob/main/.agents/skills/bifang-nsh-deep-link/SKILL.md) | 实施 | — | — | `nsh.single-instance` | — |
| `nsh.about` | [NSH 关于页与嵌入式更新日志](https://github.com/BFTools3666/bifang-skills-for-nsh/blob/main/.agents/skills/bifang-nsh-about/SKILL.md) | 实施 | `ui.brand-support` | — | `nsh.desktop` | — |
| `nsh.sponsor` | [NSH 本地赞助页与媒体](https://github.com/BFTools3666/bifang-skills-for-nsh/blob/main/.agents/skills/bifang-nsh-sponsor/SKILL.md) | 实施 | `ui.brand-support` | — | `nsh.desktop` | — |
| `nsh.app-update` | [NSH 应用更新、整包与 OTA](https://github.com/BFTools3666/bifang-skills-for-nsh/blob/main/.agents/skills/bifang-nsh-app-update/SKILL.md) | 实施 | `nsh.adapter` | — | — | — |
| `nsh.verify` | [NSH 按目标运行验证](https://github.com/BFTools3666/bifang-skills-for-nsh/blob/main/.agents/skills/desktop-test-nsh-initialization-e2e/SKILL.md) | 验证 | `nsh.adapter` | — | — | — |
| `nsh.package` | [NSH 针对目标打包](https://github.com/BFTools3666/bifang-skills-for-nsh/blob/main/.agents/skills/bifang-package-nsh/SKILL.md) · [表单](https://github.com/BFTools3666/bifang-skills-for-nsh/blob/main/.agents/skills/bifang-package-nsh/references/package-form.json) | 交付 | `nsh.adapter` | — | — | — |

## [Plasmo Extension](https://github.com/BFTools3666/bifang-skills-for-plasmo-extension)

| 能力 | 实施入口 | 阶段 | 前置 | 随附 | 显式同选 | 互斥 |
| --- | --- | --- | --- | --- | --- | --- |
| `plasmo-extension.adapter` | [Plasmo Extension 项目适配器](https://github.com/BFTools3666/bifang-skills-for-plasmo-extension/blob/main/.agents/skills/bifang-plasmo-extension-app/SKILL.md) · [创建表单](https://github.com/BFTools3666/bifang-skills-for-plasmo-extension/blob/main/.agents/skills/bifang-plasmo-extension-app/references/creation-form.json) | 实施 | `ui.identity`、`react.foundation` | `plasmo-extension.compatibility`、`plasmo-extension.package` | — | — |
| `plasmo-extension.compatibility` | [Chrome MV3 与 Firefox MV2 兼容性](https://github.com/BFTools3666/bifang-skills-for-plasmo-extension/blob/main/.agents/skills/web-review-extension-compatibility/SKILL.md) | 验证 | `plasmo-extension.adapter` | — | — | — |
| `plasmo-extension.browser-storage` | [浏览器与扩展存储](https://github.com/BFTools3666/bifang-skills-for-plasmo-extension/blob/main/.agents/skills/bifang-plasmo-browser-storage/SKILL.md) | 实施 | `plasmo-extension.adapter`、`react.browser-storage` | — | — | — |
| `plasmo-extension.package` | [打包 Plasmo 浏览器扩展](https://github.com/BFTools3666/bifang-skills-for-plasmo-extension/blob/main/.agents/skills/bifang-package-plasmo-extension/SKILL.md) · [表单](https://github.com/BFTools3666/bifang-skills-for-plasmo-extension/blob/main/.agents/skills/bifang-package-plasmo-extension/references/package-form.json) | 交付 | `plasmo-extension.adapter` | — | — | — |

## [毕方 QA 测试与证据验收](https://github.com/BFTools3666/bifang-skills-for-qa)

| 能力 | 实施入口 | 阶段 | 前置 | 随附 | 显式同选 | 互斥 |
| --- | --- | --- | --- | --- | --- | --- |
| `qa.verify` | [测试人员验收、测试执行与证据复核](https://github.com/BFTools3666/bifang-skills-for-qa/blob/main/.agents/skills/bifang-qa/SKILL.md) | 验证 | — | — | — | — |

## [共用 React 标准](https://github.com/BFTools3666/bifang-skills-for-react)

| 能力 | 实施入口 | 阶段 | 前置 | 随附 | 显式同选 | 互斥 |
| --- | --- | --- | --- | --- | --- | --- |
| `react.foundation` | [React 组件、状态与验证](https://github.com/BFTools3666/bifang-skills-for-react/blob/main/.agents/skills/bifang-react-foundation/SKILL.md) | 准备 | `ui.foundation` | — | — | — |
| `react.http-service` | [真实 HTTP 服务接线](https://github.com/BFTools3666/bifang-skills-for-react/blob/main/.agents/skills/web-connect-http-service/SKILL.md) | 实施 | `react.api-contract` | — | — | — |
| `react.api-contract` | [REST / GraphQL 契约核对](https://github.com/BFTools3666/bifang-skills-for-react/blob/main/.agents/skills/web-review-api-contract/SKILL.md) | 准备 | `react.foundation` | — | — | — |
| `react.api-documentation` | [导出 API 与业务文档](https://github.com/BFTools3666/bifang-skills-for-react/blob/main/.agents/skills/web-document-api/SKILL.md) | 交付 | `react.api-contract` | — | — | — |
| `react.i18n` | [提取 React 国际化文案](https://github.com/BFTools3666/bifang-skills-for-react/blob/main/.agents/skills/web-extract-i18n-strings/SKILL.md) | 实施 | `react.foundation` | — | — | — |
| `react.auth-session` | [前端身份会话](https://github.com/BFTools3666/bifang-skills-for-react/blob/main/.agents/skills/web-implement-auth-session/SKILL.md) | 实施 | `react.api-contract`、`react.browser-storage` | — | — | — |
| `react.access-control` | [前端访问控制](https://github.com/BFTools3666/bifang-skills-for-react/blob/main/.agents/skills/web-implement-access-control/SKILL.md) | 实施 | `react.api-contract` | — | — | — |
| `react.write-recovery` | [前端写操作恢复](https://github.com/BFTools3666/bifang-skills-for-react/blob/main/.agents/skills/web-implement-write-recovery/SKILL.md) | 实施 | `react.api-contract` | — | — | — |
| `react.event-stream` | [前端事件流](https://github.com/BFTools3666/bifang-skills-for-react/blob/main/.agents/skills/web-implement-event-stream/SKILL.md) | 实施 | `react.api-contract` | — | — | — |
| `react.list-page` | [共用 React 列表页模板](https://github.com/BFTools3666/bifang-skills-for-react/blob/main/.agents/skills/bifang-react-list-page/SKILL.md) | 实施 | `react.foundation` | — | — | — |
| `react.browser-storage` | [React 应用与浏览器存储](https://github.com/BFTools3666/bifang-skills-for-react/blob/main/.agents/skills/web-implement-browser-storage/SKILL.md) | 实施 | `react.foundation` | — | — | — |

## [React Web](https://github.com/BFTools3666/bifang-skills-for-react-web)

| 能力 | 实施入口 | 阶段 | 前置 | 随附 | 显式同选 | 互斥 |
| --- | --- | --- | --- | --- | --- | --- |
| `react-web.adapter` | [React Web 项目适配器](https://github.com/BFTools3666/bifang-skills-for-react-web/blob/main/.agents/skills/bifang-react-web-app/SKILL.md) · [创建表单](https://github.com/BFTools3666/bifang-skills-for-react-web/blob/main/.agents/skills/bifang-react-web-app/references/creation-form.json) | 实施 | `ui.identity`、`react.foundation` | `react-web.build` | — | — |
| `react-web.identity-session` | [React Web 身份认证接入](https://github.com/BFTools3666/bifang-skills-for-react-web/blob/main/.agents/skills/react-web-identity-session/SKILL.md) | 实施 | `react-web.adapter`、`react.auth-session` | — | — | — |
| `react-web.list-view` | [React Web 列表与表格](https://github.com/BFTools3666/bifang-skills-for-react-web/blob/main/.agents/skills/web-implement-list-view/SKILL.md) | 实施 | `react-web.adapter`、`react.api-contract`、`react.list-page`、`ui.foundation` | — | — | — |
| `react-web.build` | [构建 Vite Web 静态制品](https://github.com/BFTools3666/bifang-skills-for-react-web/blob/main/.agents/skills/bifang-build-react-web/SKILL.md) · [表单](https://github.com/BFTools3666/bifang-skills-for-react-web/blob/main/.agents/skills/bifang-build-react-web/references/package-form.json) | 交付 | `react-web.adapter` | — | — | — |

## [产品发布与交付流程](https://github.com/BFTools3666/bifang-skills-for-release)

| 能力 | 实施入口 | 阶段 | 前置 | 随附 | 显式同选 | 互斥 |
| --- | --- | --- | --- | --- | --- | --- |
| `release.workflow` | [测试、候选和正式渠道发布与交付](https://github.com/BFTools3666/bifang-skills-for-release/blob/main/.agents/skills/bifang-release-workflow/SKILL.md) | 交付 | `git.release`、`version.project`、`workflow.forms`、`workflow.stages` | — | — | — |

## [共用 Rust 标准](https://github.com/BFTools3666/bifang-skills-for-rust)

| 能力 | 实施入口 | 阶段 | 前置 | 随附 | 显式同选 | 互斥 |
| --- | --- | --- | --- | --- | --- | --- |
| `rust.best-practices` | [Rust 写法与代码质量](https://github.com/BFTools3666/bifang-skills-for-rust/blob/main/.agents/skills/bifang-rust-best-practices/SKILL.md) | 准备 | — | — | — | — |
| `rust.core` | [Cargo 工作区与共享核心](https://github.com/BFTools3666/bifang-skills-for-rust/blob/main/.agents/skills/bifang-rust-core/SKILL.md) | 准备 | `rust.best-practices` | — | — | — |
| `rust.dependency-review` | [Cargo 依赖与锁策略](https://github.com/BFTools3666/bifang-skills-for-rust/blob/main/.agents/skills/bifang-rust-dependency-review/SKILL.md) | 准备 | `rust.core` | — | — | — |
| `rust.file-operations` | [Rust 文件操作与数据保留](https://github.com/BFTools3666/bifang-skills-for-rust/blob/main/.agents/skills/bifang-rust-file-operations/SKILL.md) | 实施 | `rust.core` | — | — | — |
| `rust.external-process` | [Rust 外部进程生命周期](https://github.com/BFTools3666/bifang-skills-for-rust/blob/main/.agents/skills/bifang-rust-external-process/SKILL.md) | 实施 | `rust.core` | — | — | — |
| `rust.migration` | [迁移到 Rust 与行为对照](https://github.com/BFTools3666/bifang-skills-for-rust/blob/main/.agents/skills/bifang-rust-migration/SKILL.md) | 实施 | `rust.best-practices` | — | — | — |
| `rust.review` | [Rust 代码审查](https://github.com/BFTools3666/bifang-skills-for-rust/blob/main/.agents/skills/bifang-rust-review/SKILL.md) | 验证 | `rust.best-practices` | — | — | — |
| `rust.core-review` | [Rust Core 与适配器边界审查](https://github.com/BFTools3666/bifang-skills-for-rust/blob/main/.agents/skills/bifang-rust-core-review/SKILL.md) | 验证 | `rust.core`、`rust.dependency-review` | — | — | — |

## [Rust Server](https://github.com/BFTools3666/bifang-skills-for-rust-server)

| 能力 | 实施入口 | 阶段 | 前置 | 随附 | 显式同选 | 互斥 |
| --- | --- | --- | --- | --- | --- | --- |
| `rust-server.adapter` | [Rust HTTP 服务项目适配器](https://github.com/BFTools3666/bifang-skills-for-rust-server/blob/main/.agents/skills/rust-server-adapter/SKILL.md) · [创建表单](https://github.com/BFTools3666/bifang-skills-for-rust-server/blob/main/.agents/skills/rust-server-adapter/references/creation-form.json) | 实施 | `rust.best-practices` | `rust-server.package`、`rust-server.app-update`、`rust-server.graphql`、`rust-server.persistence`、`rust-server.mongodb`、`rust-server.cache`、`rust-server.message-queue`、`rust-server.object-storage`、`rust-server.grpc`、`rust-server.logging`、`rust-server.http-middleware` | — | — |
| `rust-server.local-build` | [构建 Rust Server 本机开发二进制](https://github.com/BFTools3666/bifang-skills-for-rust-server/blob/main/.agents/skills/rust-server-build-local/SKILL.md) | 交付 | `rust-server.adapter`、`rust.dependency-review` | — | — | — |
| `rust-server.test` | [Rust 服务行为与联调验证](https://github.com/BFTools3666/bifang-skills-for-rust-server/blob/main/.agents/skills/rust-server-test/SKILL.md) | 验证 | `rust-server.adapter` | — | — | — |
| `rust-server.graphql` | [Rust GraphQL 查询与 REST 边界](https://github.com/BFTools3666/bifang-skills-for-rust-server/blob/main/.agents/skills/rust-server-graphql/SKILL.md) | 实施 | `rust-server.adapter` | `rust-server.test` | — | — |
| `rust-server.persistence` | [Rust SeaORM 持久化与数据库迁移](https://github.com/BFTools3666/bifang-skills-for-rust-server/blob/main/.agents/skills/rust-server-persistence/SKILL.md) | 实施 | `rust-server.adapter` | — | — | — |
| `rust-server.mongodb` | [Rust Server MongoDB 文档仓储](https://github.com/BFTools3666/bifang-skills-for-rust-server/blob/main/.agents/skills/rust-server-mongodb/SKILL.md) | 实施 | `rust-server.adapter` | — | — | — |
| `rust-server.cache` | [Rust Server 内存与 Redis 缓存](https://github.com/BFTools3666/bifang-skills-for-rust-server/blob/main/.agents/skills/rust-server-cache/SKILL.md) | 实施 | `rust-server.adapter` | — | — | — |
| `rust-server.message-queue` | [Rust Server 消息队列](https://github.com/BFTools3666/bifang-skills-for-rust-server/blob/main/.agents/skills/rust-server-message-queue/SKILL.md) | 实施 | `rust-server.adapter` | — | — | — |
| `rust-server.object-storage` | [Rust Server 对象存储](https://github.com/BFTools3666/bifang-skills-for-rust-server/blob/main/.agents/skills/rust-server-object-storage/SKILL.md) | 实施 | `rust-server.adapter` | — | — | — |
| `rust-server.grpc` | [Rust Server gRPC 服务端流](https://github.com/BFTools3666/bifang-skills-for-rust-server/blob/main/.agents/skills/rust-server-grpc/SKILL.md) | 实施 | `rust-server.adapter` | — | — | — |
| `rust-server.logging` | [Rust Server 结构化日志](https://github.com/BFTools3666/bifang-skills-for-rust-server/blob/main/.agents/skills/rust-server-logging/SKILL.md) | 实施 | `rust-server.adapter` | — | — | — |
| `rust-server.http-middleware` | [Rust Server HTTP 中间件](https://github.com/BFTools3666/bifang-skills-for-rust-server/blob/main/.agents/skills/rust-server-http-middleware/SKILL.md) | 实施 | `rust-server.adapter` | — | — | — |
| `rust-server.file-operations` | [Rust 服务端文件操作](https://github.com/BFTools3666/bifang-skills-for-rust-server/blob/main/.agents/skills/rust-server-file-operations/SKILL.md) | 实施 | `rust-server.adapter`、`rust.file-operations` | — | — | — |
| `rust-server.external-command` | [Rust 服务端外部进程](https://github.com/BFTools3666/bifang-skills-for-rust-server/blob/main/.agents/skills/rust-server-external-command/SKILL.md) | 实施 | `rust-server.adapter`、`rust.external-process` | — | — | — |
| `rust-server.email-verification` | [Rust 邮箱验证码与真实投递](https://github.com/BFTools3666/bifang-skills-for-rust-server/blob/main/.agents/skills/rust-server-email-verification/SKILL.md) | 实施 | `rust-server.adapter` | — | — | — |
| `rust-server.app-update` | [Rust 应用更新服务与制品验证](https://github.com/BFTools3666/bifang-skills-for-rust-server/blob/main/.agents/skills/rust-server-app-update/SKILL.md) | 实施 | `rust-server.adapter` | — | — | — |
| `rust-server.package` | [配置并打包 Rust Server](https://github.com/BFTools3666/bifang-skills-for-rust-server/blob/main/.agents/skills/rust-server-package/SKILL.md) · [表单](https://github.com/BFTools3666/bifang-skills-for-rust-server/blob/main/.agents/skills/rust-server-package/references/package-form.json) | 交付 | `rust-server.adapter`、`rust.dependency-review`、`release.workflow` | — | — | — |

## [Tauri](https://github.com/BFTools3666/bifang-skills-for-tauri)

| 能力 | 实施入口 | 阶段 | 前置 | 随附 | 显式同选 | 互斥 |
| --- | --- | --- | --- | --- | --- | --- |
| `tauri.rust-core` | [Tauri Rust 工作区与核心 crate](https://github.com/BFTools3666/bifang-skills-for-tauri/blob/main/.agents/skills/bifang-tauri-rust-core/SKILL.md) | 准备 | `rust.core` | — | — | `nsh.rust-core` |
| `tauri.file-operations` | [文件读写与数据保留](https://github.com/BFTools3666/bifang-skills-for-tauri/blob/main/.agents/skills/bifang-tauri-file-operations/SKILL.md) | 实施 | `tauri.rust-core`、`rust.file-operations` | — | — | — |
| `tauri.external-process` | [受限外部进程](https://github.com/BFTools3666/bifang-skills-for-tauri/blob/main/.agents/skills/bifang-tauri-external-process/SKILL.md) | 实施 | `tauri.rust-core`、`rust.external-process` | — | — | — |
| `tauri.dependency-review` | [Cargo 依赖与锁文件准入](https://github.com/BFTools3666/bifang-skills-for-tauri/blob/main/.agents/skills/bifang-tauri-dependency-review/SKILL.md) | 准备 | `tauri.rust-core`、`rust.dependency-review` | — | — | — |
| `tauri.core-review` | [Core 与适配器边界审查](https://github.com/BFTools3666/bifang-skills-for-tauri/blob/main/.agents/skills/bifang-tauri-core-review/SKILL.md) | 验证 | `tauri.rust-core`、`tauri.dependency-review`、`rust.core-review` | — | — | — |
| `tauri.adapter` | [Tauri 2 桌面适配器](https://github.com/BFTools3666/bifang-skills-for-tauri/blob/main/.agents/skills/desktop-add-gui-adapter/SKILL.md) · [创建表单](https://github.com/BFTools3666/bifang-skills-for-tauri/blob/main/.agents/skills/desktop-add-gui-adapter/references/creation-form.json) | 实施 | `tauri.rust-core`、`ui.foundation`、`ui.identity`、`tauri.dependency-review`、`react.foundation` | `tauri.system-locale`、`tauri.window-state`、`tauri.dialog`、`tauri.support-surfaces`、`tauri.package`、`tauri.app-update` | — | `nsh.adapter` |
| `tauri.system-locale` | [系统语言探测](https://github.com/BFTools3666/bifang-skills-for-tauri/blob/main/.agents/skills/desktop-add-gui-system-locale/SKILL.md) | 实施 | `tauri.adapter` | — | — | — |
| `tauri.window-state` | [窗口状态恢复](https://github.com/BFTools3666/bifang-skills-for-tauri/blob/main/.agents/skills/desktop-add-gui-window-state/SKILL.md) | 实施 | `tauri.adapter` | — | — | — |
| `tauri.dialog` | [系统对话框](https://github.com/BFTools3666/bifang-skills-for-tauri/blob/main/.agents/skills/desktop-add-gui-dialog/SKILL.md) | 实施 | `tauri.adapter` | — | — | — |
| `tauri.single-instance` | [单实例与主窗口恢复](https://github.com/BFTools3666/bifang-skills-for-tauri/blob/main/.agents/skills/desktop-add-gui-single-instance/SKILL.md) | 实施 | `tauri.adapter` | — | — | — |
| `tauri.deep-link` | [恢复主窗口的深链接](https://github.com/BFTools3666/bifang-skills-for-tauri/blob/main/.agents/skills/desktop-add-gui-deep-link/SKILL.md) | 实施 | `tauri.adapter` | — | `tauri.single-instance` | — |
| `tauri.system-tray` | [托盘与关闭隐藏](https://github.com/BFTools3666/bifang-skills-for-tauri/blob/main/.agents/skills/desktop-add-gui-system-tray/SKILL.md) | 实施 | `tauri.adapter`、`tauri.system-locale` | — | — | — |
| `tauri.system-notifications` | [系统通知](https://github.com/BFTools3666/bifang-skills-for-tauri/blob/main/.agents/skills/desktop-add-gui-system-notifications/SKILL.md) | 实施 | `tauri.adapter` | — | — | — |
| `tauri.autostart` | [开机自启](https://github.com/BFTools3666/bifang-skills-for-tauri/blob/main/.agents/skills/desktop-add-gui-autostart/SKILL.md) | 实施 | `tauri.adapter` | — | — | — |
| `tauri.global-shortcut` | [全局快捷键](https://github.com/BFTools3666/bifang-skills-for-tauri/blob/main/.agents/skills/desktop-add-gui-global-shortcut/SKILL.md) | 实施 | `tauri.adapter` | — | — | — |
| `tauri.support-surfaces` | [标题、侧栏、设置与本地支持界面](https://github.com/BFTools3666/bifang-skills-for-tauri/blob/main/.agents/skills/desktop-prepare-gui-support-surfaces/SKILL.md) | 实施 | `tauri.adapter`、`ui.brand-support` | — | — | — |
| `tauri.about` | [关于页与离线更新日志](https://github.com/BFTools3666/bifang-skills-for-tauri/blob/main/.agents/skills/bifang-tauri-about/SKILL.md) | 实施 | `tauri.support-surfaces` | — | — | — |
| `tauri.sponsor` | [本地赞助页与媒体](https://github.com/BFTools3666/bifang-skills-for-tauri/blob/main/.agents/skills/bifang-tauri-sponsor/SKILL.md) | 实施 | `tauri.support-surfaces` | — | — | — |
| `tauri.list-view` | [Tauri Mantine 列表与表格](https://github.com/BFTools3666/bifang-skills-for-tauri/blob/main/.agents/skills/desktop-implement-list-view/SKILL.md) | 实施 | `tauri.adapter`、`react.list-page` | — | — | — |
| `tauri.i18n` | [React 与 Rust 用户文案国际化](https://github.com/BFTools3666/bifang-skills-for-tauri/blob/main/.agents/skills/desktop-extract-i18n-strings/SKILL.md) | 实施 | `tauri.adapter`、`react.i18n` | — | — | — |
| `tauri.app-update` | [Tauri 应用更新与整包](https://github.com/BFTools3666/bifang-skills-for-tauri/blob/main/.agents/skills/bifang-tauri-app-update/SKILL.md) | 实施 | `tauri.adapter` | — | — | — |
| `tauri.verify` | [Tauri 桌面接线与真实启动验证](https://github.com/BFTools3666/bifang-skills-for-tauri/blob/main/.agents/skills/desktop-test-gui-initialization-e2e/SKILL.md) | 验证 | `tauri.adapter` | — | — | — |
| `tauri.package` | [Tauri 本机安装包](https://github.com/BFTools3666/bifang-skills-for-tauri/blob/main/.agents/skills/desktop-build-tauri-local-install/SKILL.md) · [表单](https://github.com/BFTools3666/bifang-skills-for-tauri/blob/main/.agents/skills/desktop-build-tauri-local-install/references/package-form.json) | 交付 | `tauri.adapter` | — | — | — |

## [共用 UI 规范与品牌资产](https://github.com/BFTools3666/bifang-harness)

| 能力 | 实施入口 | 阶段 | 前置 | 随附 | 显式同选 | 互斥 |
| --- | --- | --- | --- | --- | --- | --- |
| `ui.foundation` | [跨框架界面基座、业务页面、配置页与数据网格](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-ui-foundation/SKILL.md) | 准备 | — | — | — | — |
| `ui.visual-design` | [跨平台视觉与交互设计](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-ui-visual-design/SKILL.md) | 准备 | `ui.foundation` | — | — | — |
| `ui.identity` | [共用 Logo、应用身份与图标生成](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-ui-identity/SKILL.md) | 准备 | — | — | — | — |
| `ui.brand-support` | [双语品牌与本地支持页资产](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-ui-brand-support/SKILL.md) | 准备 | — | — | — | — |

## [项目版本管理](https://github.com/BFTools3666/bifang-skills-for-version)

| 能力 | 实施入口 | 阶段 | 前置 | 随附 | 显式同选 | 互斥 |
| --- | --- | --- | --- | --- | --- | --- |
| `version.project` | [项目版本与镜像一致性](https://github.com/BFTools3666/bifang-skills-for-version/blob/main/.agents/skills/bifang-workflow-version/SKILL.md) | 准备 | — | — | — | — |

## [门户网站](https://github.com/BFTools3666/bifang-skills-for-web-portal)

| 能力 | 实施入口 | 阶段 | 前置 | 随附 | 显式同选 | 互斥 |
| --- | --- | --- | --- | --- | --- | --- |
| `web-portal.adapter` | [门户网站项目适配器](https://github.com/BFTools3666/bifang-skills-for-web-portal/blob/main/.agents/skills/website-initialize/SKILL.md) · [创建表单](https://github.com/BFTools3666/bifang-skills-for-web-portal/blob/main/.agents/skills/website-initialize/references/creation-form.json) | 实施 | `ui.identity` | `web-portal.define`、`web-portal.content`、`web-portal.design`、`web-portal.implement`、`web-portal.navigation`、`web-portal.content-list`、`web-portal.download`、`web-portal.seo`、`web-portal.contact`、`web-portal.connect`、`web-portal.verify`、`web-portal.launch`、`web-portal.update-content`、`web-portal.maintain` | — | — |
| `web-portal.define` | [确定门户需求、建站方式与语言](https://github.com/BFTools3666/bifang-skills-for-web-portal/blob/main/.agents/skills/website-define/SKILL.md) | 准备 | — | — | — | — |
| `web-portal.content` | [规划门户栏目、区块与内容素材](https://github.com/BFTools3666/bifang-skills-for-web-portal/blob/main/.agents/skills/website-content/SKILL.md) | 准备 | — | — | — | — |
| `web-portal.design` | [门户视觉与响应式设计](https://github.com/BFTools3666/bifang-skills-for-web-portal/blob/main/.agents/skills/website-design/SKILL.md) | 准备 | — | — | — | — |
| `web-portal.implement` | [实现 Hugo 或纯静态网站](https://github.com/BFTools3666/bifang-skills-for-web-portal/blob/main/.agents/skills/website-implement/SKILL.md) | 实施 | — | — | — | — |
| `web-portal.navigation` | [共享导航、移动菜单与语言选择](https://github.com/BFTools3666/bifang-skills-for-web-portal/blob/main/.agents/skills/website-navigation/SKILL.md) | 实施 | — | — | — | — |
| `web-portal.content-list` | [内容列表、搜索和分页](https://github.com/BFTools3666/bifang-skills-for-web-portal/blob/main/.agents/skills/website-content-list/SKILL.md) | 实施 | — | — | — | — |
| `web-portal.download` | [下载页与安装指引](https://github.com/BFTools3666/bifang-skills-for-web-portal/blob/main/.agents/skills/website-download/SKILL.md) | 实施 | — | — | — | — |
| `web-portal.seo` | [搜索优化与站点地图](https://github.com/BFTools3666/bifang-skills-for-web-portal/blob/main/.agents/skills/website-seo/SKILL.md) | 实施 | — | — | — | — |
| `web-portal.contact` | [公开联系方式与展示位置](https://github.com/BFTools3666/bifang-skills-for-web-portal/blob/main/.agents/skills/website-contact/SKILL.md) | 实施 | — | — | — | — |
| `web-portal.connect` | [表单、预约与分析接入](https://github.com/BFTools3666/bifang-skills-for-web-portal/blob/main/.agents/skills/website-connect/SKILL.md) | 实施 | — | — | — | — |
| `web-portal.verify` | [网站本地与生产候选验收](https://github.com/BFTools3666/bifang-skills-for-web-portal/blob/main/.agents/skills/website-verify/SKILL.md) | 验证 | — | — | — | — |
| `web-portal.launch` | [网站上线与回滚](https://github.com/BFTools3666/bifang-skills-for-web-portal/blob/main/.agents/skills/website-launch/SKILL.md) | 交付 | — | — | — | — |
| `web-portal.update-content` | [更新已发布栏目的内容](https://github.com/BFTools3666/bifang-skills-for-web-portal/blob/main/.agents/skills/website-update-content/SKILL.md) | 实施 | — | — | — | — |
| `web-portal.maintain` | [网站维护与工程层升级](https://github.com/BFTools3666/bifang-skills-for-web-portal/blob/main/.agents/skills/website-maintain/SKILL.md) | 实施 | — | — | — | — |

## [Harness Workspace、记录、表单与阶段规则](https://github.com/BFTools3666/bifang-harness)

| 能力 | 实施入口 | 阶段 | 前置 | 随附 | 显式同选 | 互斥 |
| --- | --- | --- | --- | --- | --- | --- |
| `workflow.records` | [Workspace Plan、ADR 与 ChangeLog](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-workflow-records/SKILL.md) | 准备 | — | — | — | — |
| `workflow.forms` | [创建、发布和打包表单](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-workflow-forms/SKILL.md) | 准备 | — | — | — | — |
| `workflow.workspace` | [Workspace 创建、既有项目接入与下游升级](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-workflow-workspace/SKILL.md) | 准备 | `workflow.forms` | — | — | — |
| `workflow.stages` | [开发、测试与发布门禁](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-workflow-stages/SKILL.md) | 准备 | — | — | — | — |
| `workflow.self-update` | [Harness 与 Skills 上游升级、合规整改与二次复检](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-workflow-self-update/SKILL.md) | 准备 | — | — | — | — |

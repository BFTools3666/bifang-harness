# 毕方 Harness 使用指南

示例中的 `node scripts/harness.mjs` 命令从 Harness 仓库根目录执行。标为 Workspace 命令的步骤从项目的 Workspace 根目录执行。 [准备 Node.js 和 Git](README.md#快速开始)

## 远端能力包

新建项目从内置基础表单开始，选定框架后在 Harness 目录用 `node scripts/harness.mjs packs sync --pack <包 ID>` 同步对应的能力包。需要查看完整能力地图时可用 `packs sync` 同步全部包。各包的 GitHub 源文件和表单见 [能力地图](CAPABILITIES.md)。

| 项目 | 仓库 |
| --- | --- |
| Harness | [bifang-harness](https://github.com/BFTools3666/bifang-harness) |
| Rust Server | [bifang-skills-for-rust-server](https://github.com/BFTools3666/bifang-skills-for-rust-server) |
| NSH | [bifang-skills-for-nsh](https://github.com/BFTools3666/bifang-skills-for-nsh) |
| Plasmo Extension | [bifang-skills-for-plasmo-extension](https://github.com/BFTools3666/bifang-skills-for-plasmo-extension) |
| React Web | [bifang-skills-for-react-web](https://github.com/BFTools3666/bifang-skills-for-react-web) |
| 门户网站 | [bifang-skills-for-web-portal](https://github.com/BFTools3666/bifang-skills-for-web-portal) |
| Rust CLI | [bifang-skills-for-cli](https://github.com/BFTools3666/bifang-skills-for-cli) |
| Rust stdio MCP | [bifang-skills-for-mcp](https://github.com/BFTools3666/bifang-skills-for-mcp) |
| 共用 Rust | [bifang-skills-for-rust](https://github.com/BFTools3666/bifang-skills-for-rust) |
| 共用 React | [bifang-skills-for-react](https://github.com/BFTools3666/bifang-skills-for-react) |

NSH 的 Cargo 和 Core 使用 Rust 共用包，界面使用 NSH 自有 TSX。Mixed 项目优先用端内 TypeScript 实现当前宿主合同支持的客户端业务逻辑。Rust Server、Rust CLI 与 Rust stdio MCP 也复用共用 Rust 包。React Web 与 Plasmo Extension 需要 React 共用包。选择适配器后，Harness 自动加载所需标准，并在创建或升级时把适用的 Skill 装入下游工程层。

```sh
node scripts/harness.mjs packs sync --pack cli --pack mcp
```

将返回的 `cache` 路径传给后续命令的 `--cache-dir`，用 `--select cli.adapter` 或 `--select mcp.adapter` 加载或创建项目。也可同时选择两项，在同一 Workspace 中创建两个成员。已有的全量缓存可用 `packs sync` 刷新。

Workspace 根可用 `pnpm --silent run dev <CLI成员ID> cli-run "--" scaffold status --json` 执行 CLI 子命令，stdout 可直接交给 JSON 解析器。PowerShell 调用 `pnpm.ps1` 时请保留 `"--"` 的引号。用 `pnpm run dev <MCP成员ID> mcp-stdio` 可启动本地 stdio 服务，接入客户端时按 MCP Skill 从 Cargo 构建报告取得实际二进制路径。CLI 与 MCP 默认均采用单 Crate 扁平结构并保留各自的进程集成测试；仅当两端属于同一产品、需要 Rust 实现且需共享领域逻辑时，再按 [CLI 与 MCP 按需共用领域库](https://github.com/BFTools3666/bifang-skills-for-cli/blob/main/.agents/skills/desktop-add-cli-adapter/references/cli-mcp-shared-core.md) 将共享库提取到 `framework/` 并一同测试。

Rust 服务端与客户端（含本地 SQLite）统一按 SeaORM Entity 模式访问关系型数据库，用 SeaQuery 构造查询。仅当复杂查询难以表达或实测需要性能优化时，才考虑直接使用 SQLx。TLS 统一用 Rustls。用 `node scripts/harness.mjs load --root <Workspace> --project <ID> --task "数据库查询 Rustls"` 加载所选成员的[共用 Rust 技术标准](https://github.com/BFTools3666/bifang-skills-for-rust/blob/main/.agents/skills/bifang-rust-dependency-review/references/technology-standards.md)。

Rust 共用 Core 带入 BeautifulRust 写法指引。专项审查与迁移可通过 `rust.review`、`rust.migration` 选择。React 共用包维护组件、状态、请求和验证等实现契约。

## 共用治理能力包

Git、测试验收、版本和发布流程分别由独立远端能力包提供。同步适配器时，`packs sync` 自动获取这些包，成员受管层锁定对应提交。初始化表单无需选择。本地联调时直接给命令传 `--packs-dir ..`。

| 能力包 | 职责 |
| --- | --- |
| [bifang-skills-for-git](https://github.com/BFTools3666/bifang-skills-for-git) | 仓库身份、提交模板和基线，以及编码前同步主线、下游主分支保护、工作分支推送建 PR 和远端引用复核 |
| [bifang-skills-for-qa](https://github.com/BFTools3666/bifang-skills-for-qa) | 测试执行、验收计划、证据复核与逐目标报告 |
| [bifang-skills-for-version](https://github.com/BFTools3666/bifang-skills-for-version) | 产品版本格式校验、阶段版本读取和跨适配器一致性 |
| [bifang-skills-for-release](https://github.com/BFTools3666/bifang-skills-for-release) | 从最新远端主分支执行检查并发布源码，同步目标渠道和标签 |

```sh
node scripts/harness.mjs packs sync --pack git --pack qa --pack version --pack release
```

`react-web.adapter`、`react-web.list-view`、`react-web.build` 是 Web 专用入口。需要真实 HTTP、会话或事件流时按能力地图选择对应的 `react.*` 能力。

## 角色协作

产品经理提出并澄清需求，设计人员交付可审阅的原型，项目经理把规划、原型和实施材料提交用户确认。确认后由开发人员按各端 Skill 实施，测试和发布阶段由测试人员通过 QA 验收。项目经理根据测试反馈组织修正和复测。用户明确要求打包时，运维通过 Harness `build` 从已发布标签构建所选目标，交回最终制品和清单。 [角色与工作流程](WORKFLOWS.md)

```sh
node scripts/harness.mjs load --role project-manager
node scripts/harness.mjs load --role developer --root /path/to/workspace --project portal --project api
```

`map` 列出六个角色 ID。`plan --role <ID>` 返回角色入口和本次能力步骤，`load --role <ID>` 还返回 Skill 正文。正文较长时加 `--summary`，只返回各 Skill 与任务指南的用途和文件路径，再读取本轮需要的文件。指定多个成员时，Harness 分别读取每个成员自己的能力选择与锁定版本。`--focus` 用于已安装相应能力的成员。

### 从新建项目到页面验收

1. 从 `form create --workspace-members` 或 `form add --workspace-members` 开始。`base` 和 `capabilities` 阶段不传 `--select`。远端包按所选项的 `pack` 同步，本地包从 `capabilities` 起沿用相同的 `--packs-dir`。从 `details` 起把 `value` 传给 `--select`。每个成员默认加载 `qa.verify`，无需询问用户或在请求里填写 QA。空 Workspace 在追加成员时才安装成员能力。
2. 产品经理写明角色、初始数据、操作范围和预期变化。设计人员用这些用例制作交互原型。项目经理汇总原型、Plan、适用的接口与 ADR，用户确认后交给开发人员。
3. 设计和测试沿用同一份业务描述。在 Harness 根目录执行下面的命令，替换 Workspace 路径和成员 ID。使用定向同步时，给每条命令追加 `--cache-dir <同步返回的 cache 路径>`。

```sh
node scripts/harness.mjs load --root /path/to/workspace --project portal --role designer --task "订单管理页的列表筛选、分页和权限配置表单"
node scripts/harness.mjs load --root /path/to/workspace --project portal --role tester --task "订单管理页的列表筛选、分页和权限配置表单"
```

图形界面成员的 `taskGuides` 应包含业务页面、数据网格和配置页三份指南。读取指南不会选装列表组件。测试人员按同一组用例走查成品，记录实际结果、失败恢复和未覆盖项，交项目经理安排修复与复测。模板单测通过只证明模板已覆盖的行为。发布阶段再确认本次是否执行 E2E 和语义审查。详见 [业务页面设计与验收](WORKFLOWS.md#业务页面设计与验收)。

### 测试人员与 QA

在 Harness 根目录运行以下命令。第一条加载成员已锁定的 `qa.verify` 和匹配的专项指南。第二条运行成员登记的单元测试。

```sh
node scripts/harness.mjs load --role tester --root /path/to/workspace --project portal --task "专项回归和测试报告"
node scripts/harness.mjs test --root /path/to/workspace --project portal
```

按[工程与设计专项](WORKFLOWS.md#工程与设计专项)描述现象和验收范围。例如 `--task "窗口缩小后按钮被挤掉，布局验收"`。选中 QA 后从其 Skill 目录运行 `node scripts/qa.mjs cases --topic D04` 获取候选步骤和通过条件。

`--focus` 可以收窄端侧能力范围，测试人员仍会加载 QA。查看 `steps` 中 `qa.verify` 的 `skill` 和 `resources`，从该 Skill 目录使用 `node scripts/qa.mjs discover` 盘点成员、`preflight` 核对资源预算或 `evaluate` 复核已有批次。测试人员按 [QA 工作能力](https://github.com/BFTools3666/bifang-skills-for-qa/blob/main/.agents/skills/bifang-qa/SKILL.md) 报告实测、缺口和复测范围。报告与发布请求中本次选定的门禁分别记录。

单独加载测试人员时，先用 `node scripts/harness.mjs packs sync --pack qa`，再用 `node scripts/harness.mjs load --role tester`。已有项目缺少 QA 时按 [检查与更新 Skill](#检查与更新-skill) 同步成员依赖并预览升级，确认后应用。仅接入工作流程且不选适配器时，定向同步请同时指定 `--pack git --pack qa`。执行 `app-update check` 或 `migration check` 时，规则在 Workspace 根的项目可加 `--project <ID>` 使用该成员锁定的 QA 版本，规则路径仍按 Workspace 根解析。独立规则目录使用已同步的 QA 包或指定的能力包缓存。

## Harness 工程规则

含项目适配器（`projectEntry: true`）的计划自动加载 `qa.verify`、`release.workflow`、`version.project`、`git.release`（含 `git.commits` 和 `git.cleanup`）、`ui.identity` 以及表单和阶段前置能力，初始化时不询问。Workspace 成员创建和 `upgrade` 自动纳入 `workflow.records`，`workflow.workspace` 在 `upgrade --adopt` 或按需选择时加载。

| 能力 | 加载方式 | 能力职责 | 项目与适配器提供 |
| --- | --- | --- | --- |
| `workflow.forms` | 随适配器自动加载 | 基础信息、开发能力多选、详细表单、Logo 和创建汇总，以及发布和打包表单 | 选定框架提供平台、功能、适配参数和交付目标 |
| `workflow.workspace` | `adopt` 或按需加载 | 创建 Monorepo、登记子项目、解析本轮成员范围，生成接入和升级 Plan | 各项目的用途、技术栈、开发入口及已确认的接入范围 |
| `workflow.records` | 成员创建/升级自动加载 | 为所选成员生成 Plan、ADR 与 ChangeLog | 实施步骤、决策证据、用户确认和验收结果 |
| `workflow.stages` | 随适配器自动加载 | 应用分层、四阶段调度与门禁选择 | 模块边界、各子项目的阶段配置和当次门禁选择 |
| `qa.verify` | 随适配器和测试人员角色加载 | 执行单元测试和已选 E2E，复核初始化、审查、更新与迁移证据 | 测试命令、目标环境、验收标准和实测记录 |
| `workflow.self-update` | 按需加载（「更新Harness」触发，兼容「检查更新」） | 检查上游 Harness 与全部 Skills 版本并升级；升级后依据最新 Skills 与门禁检查项目结构、脚本合规性与引用关系，整改通过后由新版 Skill 二次复检 | 上游仓库、能力包缓存或本地包目录、现有 Workspace/项目路径 |
| `version.project` | 强制内置自动加载 | 发布版本格式、组合项目一致性、发布与交付复核 | 实际版本源、平台镜像及读取实现 |
| `git.commits`、`git.release`、`git.cleanup` | 强制内置自动加载 | 下游 Workspace 根 Git、提交模板、基线、非空远端主分支保护、工作分支推送创建 PR、发布分支与标签的引用复核 | 实际仓库状态、远端主分支和发布渠道 |
| `release.workflow` | 强制内置自动加载 | 在所选远端主分支的最新提交上执行发布检查，同步本地及远端的目标渠道和标签 | 发布渠道、源提交和本次门禁选择 |

## 共用 UI
- 共用 UI 包括主题与控件规范、数据网格，以及关于页与赞助页可复用的双语文案和本地品牌素材。适配器按需加载 `ui.foundation` 和 `ui.brand-support`。
- 设计人员用 `load --role designer --select ui.visual-design` 制定或复核 Web、桌面和移动 GUI 的视觉与交互，按项目规范选用 Taste Skill 的方法。Web 设计可结合随角色分发的 ECC `frontend-design-direction` 制定设计方向并核对渲染证据。 [ECC Skill 与版本来源](.agents/skills/bifang-role-designer/references/frontend-design-direction/README.md)
- Logo、应用身份及多格式图标统一从 `ui.identity` 进入。Harness 留存所选母版及摘要并派发生成的图标，各端负责配置引用、资源落点和显示验证。NSH 的支持页资料默认直接使用内置 `bifang` 预设（无需询问）；如需覆盖，可通过顶层 `brandSupportRoot` 指定已确认的资料目录。[Logo 与图标生成](.agents/skills/bifang-ui-identity/SKILL.md)
- Mantine 列表页模板、列表状态纯函数和契约测试统一由共用 React 包的 `react.list-page` 提供；React Web 通过 `react-web.list-view` 加载它，并补充路由、数据接线与设计约束。交付时由 Harness 调用所选端的原生打包命令。

## 查看、选择和加载

需要 Node.js 24 LTS（`^24.22.3 || >=26.0.0`）和 Git。在 Harness 目录执行。

```sh
node scripts/harness.mjs map
node scripts/harness.mjs discover --query "浏览器存储" --pack react
node scripts/harness.mjs plan --select react-web.adapter
node scripts/harness.mjs load --select nsh.desktop --select nsh.single-instance
```

`discover` 按能力 ID、Skill 名称、标题、描述和包登记的检索词搜索。支持中英文连写，如 `TSX开发`。用空格或顿号组合多个主题，如 `TSX NSHM 升级逻辑`。同一包内的多个能力可按精确关键词共同命中，完整命中优先。可用 `--pack` 和 `--phase` 筛选。未同步远端缓存前，`discover` 仍会检索内置能力与 `catalog.json` 中的外部包摘要，并返回对应的 `syncCommand`。执行该同步命令后，把返回的 `cache` 路径通过 `--cache-dir` 传给后续的 `plan` 或 `load`，并用结果中的能力 `id` 作为 `--select` 的值。计划会展开前置能力和固定随附项。

用 `load --task` 加载具体指南。能力包通过 `references/task-guides.json` 的 `triggers` 登记短语，用可选的 `topics` 登记需要独立出现的主题。例如“验证升级、NSHM 以及 TSX 的开发标准”会加载应用更新、验收和开发指南。“NSH 升级”指向框架升级，“升级依赖”不会触发应用更新。

### 应用架构设计

从[应用分层与共享边界](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-workflow-stages/references/application-boundaries.md)开始。执行以下命令时，`--packs-dir ..` 读取同级源码包。使用缓存时改传已同步的 `--cache-dir`。已有项目按成员运行 `load --root <Workspace> --project <ID>` 并追加对应的角色和任务。

```sh
node scripts/harness.mjs load --select workflow.stages --role project-manager --task "应用分层"
node scripts/harness.mjs load --select workflow.stages --role developer --task "Archify 架构图"
node scripts/harness.mjs load --packs-dir .. --select nsh.desktop --role developer --task "无界面 TS 服务、写入回执、共享客户端协议"
node scripts/harness.mjs load --packs-dir .. --select nsh.mobile --role tester --task "订阅与首读、写后回读"
```

跨页面操作见[无界面 TS 服务](https://github.com/BFTools3666/bifang-skills-for-nsh/blob/main/.agents/skills/desktop-add-nsh-adapter/references/headless-services.md)，写后状态见[回执与回读](https://github.com/BFTools3666/bifang-skills-for-nsh/blob/main/.agents/skills/desktop-add-nsh-adapter/references/write-receipts.md)。多个程序只共用通信契约时，见[按需拆包与共享客户端协议](https://github.com/BFTools3666/bifang-skills-for-rust/blob/main/.agents/skills/bifang-rust-core/references/client-protocol.md)。

需要交互图时，按 [Archify 使用指南](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-workflow-stages/references/archify.md)选择图型、核对源码和检查 HTML。指南随 `workflow.stages` 分发，绘图工具使用本机安装的 Archify Skill。

### 复用 npm 库

从[选型与替换示例](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-workflow-stages/references/npm-library-reuse.md)核对现有能力和必须保留的行为。使用同一个任务短语，按已选成员加载 NSH 宿主、React 组件或浏览器构建指南。用验收任务选取适用的用例。

```sh
node scripts/harness.mjs load --packs-dir .. --select nsh.desktop --role developer --task "复用 npm 库"
node scripts/harness.mjs load --packs-dir .. --select react-web.adapter --role developer --task "复用 npm 库"
node scripts/harness.mjs load --packs-dir .. --select react-web.adapter --role tester --task "npm 库替换验收"
```

### 选择与加载范围

`map` 展示可选项和依赖。`plan` 输出执行步骤，`load` 还返回正文和可从当前检出读取的 `resources`。JSON 输出的 `source.url` 是源文件链接，`skill` 和 `resources[].file` 是本机使用路径。

确定技术栈后，按成员读取所选包、依赖和共用能力。即使使用全量缓存或 `--packs-dir`，其他端的表单、Skill 和检测器也不会随成员加载。`--focus` 同时收窄任务指南的检索范围，同一端的专项指南仍可按任务命中。验收按已登记的适配器生成检查项，其他端的线索只供核实。

选型前的开发能力表单、无成员范围的全局检索、全量校验和未指定能力的首次接入仍可查看可用技术栈。已接入项目的升级只检查原有及本次明确增加的技术栈。

创建或升级下游项目时，Skill 和参考资料中指向本次随附文件或目录的仓库链接使用受管层内的相对路径。未装入该项目的资料保留上游链接。能力地图仍提供对应版本的 Git 来源。

将选择交给项目时，可先用 `select` 输出 JSON 供审阅，确认后用 `--out` 写入外部选择文件（目录需已存在），供 `create`、`add` 或 `upgrade --selection` 消费。成员状态目录中已安装的 `bifang/capabilities.json` 属于受管只读清单并受完整性校验保护，**请勿直接手工编辑**；调整已受管项目的能力请使用 `upgrade --select` 或 `upgrade --deselect`。

```sh
node scripts/harness.mjs select --select nsh.desktop --select nsh.web --out /path/to/capabilities.json
node scripts/harness.mjs plan --selection /path/to/capabilities.json
node scripts/harness.mjs load --selection /path/to/capabilities.json --focus nsh.web
node scripts/harness.mjs load --root /path/to/workspace --project demo_nsh --role developer --focus nsh.web
```

`--focus` 从已启用的能力取子集，仍会补齐前置和固定随附。需要显式同选的能力须出现在完整选择中。已有项目的接口、目标和产品设置由原有权威配置决定，选择文件供 Harness 重放已确认的能力 ID。接线、运行和发布由对应流程与 Skill 处理。

## 检查与更新 Skill

```sh
node scripts/harness.mjs self-update [--root /path/to/workspace] [--format markdown]
node scripts/harness.mjs self-update [--root /path/to/workspace] --apply '<预览 sha256>'
node scripts/harness.mjs self-update --recheck [--root /path/to/workspace] [--format markdown]
node scripts/harness.mjs packs status --root /path/to/workspace --project portal
node scripts/harness.mjs packs sync --root /path/to/workspace --project portal
node scripts/harness.mjs upgrade --root /path/to/workspace --project portal
```

0. **更新 Harness 与全量合规复检（`self-update`）**：当用户说「更新Harness」（兼容「更新 Harness」「检查更新」）时，使用 `self-update` 检查上游 `bifang-harness` 工程版本与各登记 Skills 能力包（默认远端缓存，传 `--packs-dir ..` 检查并更新本地同级包仓库），并在提供 `--root <Workspace或项目根>` 时同步检查 Workspace 运行脚本、成员受管层、项目结构、脚本合规性（含 Python 脚本及私自修改 Rust 构建目录检测）和文件引用关系。预览返回确定性 `sha256` 摘要；凭 `--apply <sha256>` 执行安全快进替换（Harness 更新后自动拉起新进程加载新版脚本与 `catalog.json`）、同步全部 Skills、升级现有受管项目并执行 `verify`、运行合规检查并触发新版 Harness 的自动二次复检。若检出不合规脚本、私自修改 Rust 构建目录、结构偏差或失效引用，需先完成清理/转换与文件引用重构并重新通过 `self-update --recheck` 二次复检，方算升级完成。本地工作区脏、分支不匹配、分叉或受管层被手动修改时会安全阻断并如实报告。 [更新 Harness Skill](.agents/skills/bifang-workflow-self-update/SKILL.md)
1. `packs status` 比对已缓存的提交与登记分支的最新提交，报告可更新、缺失或远端不可达的包。传入 `--root <Workspace> --project <ID>`（或独立项目根）时只核对该成员实际锁定的能力包。
2. `packs sync` 检出各包的精确提交，核对仓库身份、Skill 入口、表单和依赖关系，通过后激活缓存并自动复用本地已验证快照。新建项目用 `packs sync --pack <包 ID>` 同步所选包及前置包；已有项目用 `packs sync --root <Workspace> --project <ID>` 按需同步该项目依赖的包（可同时加 `--pack` 追加新包）；查看全量地图时用 `packs sync`。将命令输出的 `cache` 路径原样传给后续每条命令的 `--cache-dir`，包括 `finalize`。指定 `--pack` 时返回的是 `.bifang-pack-scopes/` 下的子目录，不要改传上级目录。同步后的缓存支持离线加载（默认位于 `~/.cache/bifang-harness/packs`，可用 `--cache-dir` 或 `BIFANG_PACKS_CACHE` 指定）。无外部依赖的角色和能力可直接使用 `plan`、`load` 或 `discover`。
3. 已有项目的受管清单（`inventory.json`）仅锁定本成员实际使用的能力包提交，默认从 `--root <Workspace> --project <ID>` 识别。`upgrade` 支持 `--select` 追加能力与 `--deselect` 移除不再需要的可选能力，预览列出文件差异和提交变更，确认后按摘要应用并复核实际安装与接线。
4. 换设备或缺少项目锁定版本时，执行 `packs restore --root /path/to/workspace --project <ID>` 仅取回该项目实际依赖的原提交。

使用定向缓存升级时，先运行 `packs sync --root <Workspace> --project <ID>`（需新增其他包的能力时附带 `--pack <新包 ID>`），再将返回的 `cache` 路径传给 `upgrade --cache-dir`。

## Workspace 创建与追加

新 Workspace 是一个 Monorepo，由根目录的 Git 仓库管理。`workspace.json` 登记每个子项目的 ID、目录、名称、用途、技术栈和开发入口。根 `package.json` 提供统一启动脚本，`framework/` 放业务库和业务测试。各成员有自己的子目录、依赖和版本，能力选择以成员状态目录中的 `bifang/capabilities.json` 为准。

创建表单的 `projectId` 是 `snake_case` 基础标识。Harness 为各端在标识后加 `_nsh`、`_server`、`_web`、`_extension`、`_cli`、`_mcp` 或 `_portal`，用作成员 ID 和目录名。各端的目录直接位于 Workspace 根下。Workspace 目录可根据英文名使用小写连字符形式，例如 `example-app`。

用户说「创建项目」时从 `form create --workspace-members` 开始，新建包含所选成员的 Workspace。用户指定已有下游 Workspace，或继续之前已为同一请求创建 Workspace 的流程时，用 `form add --workspace-members` 并复用已确认的信息。仅在用户明确要求创建空 Workspace 时使用 `form workspace`。名称尚未确认就先问「您要创建的项目名称叫什么？」。保留用户提供的展示名，沿用已有英文名，只有中文名时由助手译成英文。再单独收集用户指定的保存位置。每轮只问一个适用且尚未确认的问题。

三种创建表单的 `root` 都传给命令行的 `--root`。新建 Workspace 时，填写已有项目之外的最终目录。如果用户只给了上级目录，把建议的目录名接在该目录下。追加子项目时，填写用户指定的已有下游 Workspace 根目录。在最终汇总中展示 Workspace 和各端的实际目录。路径及解析后的实际路径各级目录均不得含中文。用户提供的目录含中文时，请其另选位置。路径支持 `~`，相对路径以运行命令时的工作目录为基准。

创建项目时，根据英文名拟定基础标识，沿用用户已提供的有效标识。位置确认后，继续询问尚未确认的负责人。收齐身份、位置和负责人后，用 `--phase capabilities` 一次展示表单中的所有选项和用途，用户可以选择一项或多项。默认选项包括 NSH 全端应用、React Web、Plasmo 浏览器扩展、Rust 后端服务、Rust CLI、Rust stdio MCP 与门户网站。表单为每项提供能力包和能力 ID，互斥约束按成员检查。

本地联调时，运行 `node scripts/harness.mjs form create --workspace-members --phase capabilities --packs-dir ..`，追加成员时将 `create` 换成 `add`。表单只展示该目录中实际存在的项目适配器，包括尚未登记的本地适配器。将所需的依赖包也放在同一目录，跳过 `packs sync`，后续加载、填写表单和创建时沿用相同的 `--packs-dir`。

选择完成后分别加载各成员的 Skill，再用 `--workspace-members` 读取所选端的详细表单，展示各端可用的起步能力并补齐适用配置。用途和需求只记录用户主动提供的内容，省略用途时用各端的开发能力名称登记。NSH 可选择桌面、移动端、Web 或终端界面中的一个或多个目标。NSH 可以暂不接入后端、接入已有服务或接入同批新建的 Rust Server。已有服务填写可访问的 HTTP(S) 开发地址。React Web 默认生成空白页面，可选身份认证接入指导和列表与表格能力，支付暂无创建预设。

门户网站适合企业官网、营销型网站、产品网站、博客站和营销单页。选择 `web-portal.adapter` 后，按 [门户表单](https://github.com/BFTools3666/bifang-skills-for-web-portal/blob/main/.agents/skills/website-initialize/references/creation-form.json) 设置 `adapterPlatforms` 中的 `"web-portal": ["web"]`，在 `adapterOptions` 中记录已确认的选项，例如 `"web-portal": {"siteType":"corporate","method":"hugo"}`。纯静态用 `plain-static`，未定的建站方式可省略。建站工具使用主 Harness 的 Node.js 环境和标准库。同选 React Web 会分别生成 `_portal` 和 `_web` 两个成员。

创建后从门户成员的 `site/WEBSITE.md` 继续配置、内容规划、设计与实现。按站点的 `docs/site/runtime.md` 构建后，在 Workspace 根运行 `pnpm run dev <成员 ID>` 预览。工程检查通过后，仍须按 `website-verify` 检查页面和交互，完成本地验收。

创建或追加实际成员时，用 `--phase logo` 读取选图步骤。结合已确认的双语项目名、设计规划及用户主动提供的需求、用途和品牌视觉偏好，调用图像生成能力分别生成三张不同的正方形 PNG。Codex 中优先使用内置图像生成工具。按 `candidate-1`、`candidate-2`、`candidate-3` 的顺序一次展示三张完整预览，请用户选定一张或重新生成。图像生成能力不可用时，创建停在 Logo 阶段。只创建服务成员也经过选图，同批成员共用一张选中的母版。

创建请求顶层必须提交 `logoCandidates`，以三个候选编号为键填写 PNG 路径。`logoMaster` 填用户选中的同一路径。绝对路径和相对于请求文件所在目录的路径均可使用。将三张候选保存在目标目录之外，Harness 只安装选中的母版及派生资源，并在创建记录中保留摘要。服务端与 CLI/MCP 成员同样留存选中母版，产品功能可在后续使用它。已有成员继续使用当前 Logo。 [Logo 选图流程](.agents/skills/bifang-ui-identity/SKILL.md)

创建空 Workspace 时，用 `form workspace` 确认名称和保存位置，跳过 Logo 阶段。根据英文名建议小写连字符目录名。例如，将「毕方测试项目」译为 `Bifang Test Project` 后，可在用户选定的保存位置下使用 `bifang-test-project`。将 `{"nameZh":"毕方测试项目","nameEn":"Bifang Test Project"}` 保存为创建请求，用 `create --empty-workspace --root /path/to/bifang-test-project --request /path/to/workspace.json` 核对路径，以「创建空 Workspace」为标题展示双语名称和实际路径。

确认后，首次运行时先执行 `node scripts/harness.mjs packs sync --pack git`，记下返回的 `cache` 路径。沿用预览参数，增加 `--cache-dir "<返回的 cache 路径>" --apply`。看到 `status: created` 后，在目标目录的 `workspace.json` 检查 `projects` 为空数组。命令行省略展示名时，默认取目录名。空 Workspace 会初始化空的根 Git 仓库，首个提交在追加实际成员并执行 `finalize` 后建立。

### 创建 Rust Server

```sh
node scripts/harness.mjs form add --workspace-members
node scripts/harness.mjs form add --workspace-members --phase capabilities
node scripts/harness.mjs packs sync --pack rust-server
```

把上一步的 `cache` 路径赋给 `pack_cache`，加载所选 Skill 和详细表单。收齐详细设置后进入 Logo 阶段。

```sh
node scripts/harness.mjs load --select rust-server.adapter --cache-dir "$pack_cache"
node scripts/harness.mjs form add --workspace-members --phase details --select rust-server.adapter --cache-dir "$pack_cache"
node scripts/harness.mjs form add --workspace-members --phase logo --select rust-server.adapter --cache-dir "$pack_cache"
```

生成并展示三张候选，用户选定后读取汇总表单。

```sh
node scripts/harness.mjs form add --workspace-members --phase review --select rust-server.adapter --cache-dir "$pack_cache"
```

按汇总表单生成创建请求。例如，用户选了第二张时，将以下内容保存到项目目标目录之外的 `/path/to/billing_api.json`。平台和适配参数沿用已确认的详细表单答案。

```json
{
  "projectId": "quick_start_billing",
  "nameZh": "账单服务",
  "nameEn": "Billing API",
  "owner": "Sample Team",
  "adapterPlatforms": { "rust-server": ["server"] },
  "adapterOptions": {
    "rust-server": {
      "serverDatabase": "sqlite",
      "serverCache": "memory",
      "serverProtocols": [],
      "serverStorage": "local"
    }
  },
  "logoCandidates": {
    "candidate-1": "/path/to/billing-logos/candidate-1.png",
    "candidate-2": "/path/to/billing-logos/candidate-2.png",
    "candidate-3": "/path/to/billing-logos/candidate-3.png"
  },
  "logoMaster": "/path/to/billing-logos/candidate-2.png"
}
```

运行 `add --workspace-members` 核对请求。以「创建项目」为标题向用户展示完整信息和实际创建路径，包括 `quick_start_billing_server/`。用户确认后，用返回的 Workspace 绝对路径作为 `--root`，沿用其余参数并加 `--apply`。执行后核对成员目录、`server/Cargo.toml`、`server/src/main.rs` 和 `workspace.json` 的成员登记。

```sh
node scripts/harness.mjs add --workspace-members --root /path/to/quick-start --request /path/to/billing_api.json \
  --select rust-server.adapter --cache-dir "$pack_cache"
```

Workspace 统一接线使用 `workspace.json` 中 `backend.member` 指定的服务成员。

数据库、推送、缓存、存储和高级选项的填写顺序、默认值、启动与检查方式由能力包维护。 [Rust Server 创建与配置](https://github.com/BFTools3666/bifang-skills-for-rust-server#创建服务) · [共用 Rust 技术标准](https://github.com/BFTools3666/bifang-skills-for-rust/blob/main/.agents/skills/bifang-rust-dependency-review/references/technology-standards.md)

### 同时创建 NSH、Web 和后端

从基础表单确认名称、位置和负责人。接着在开发能力表单中一次选中 NSH 全端应用、React Web 和 Rust 后端服务。用同一组能力选择读取详情，展示三张 Logo 候选，由用户选定三端共用的一张母版，再汇总为一份创建请求。

```sh
node scripts/harness.mjs form create --workspace-members
node scripts/harness.mjs form create --workspace-members --phase capabilities
node scripts/harness.mjs packs sync --pack nsh --pack react-web --pack rust-server
```

将返回的 `cache` 路径赋给 `pack_cache`。按成员分别加载 Skill，使用完整选择读取详细表单。选定 NSH 目标后，将相应能力补进后续调用。例如，下面的创建命令选择了 NSH 桌面目标。

```sh
node scripts/harness.mjs load --cache-dir "$pack_cache" --select nsh.adapter
node scripts/harness.mjs load --cache-dir "$pack_cache" --select react-web.adapter
node scripts/harness.mjs load --cache-dir "$pack_cache" --select rust-server.adapter
node scripts/harness.mjs form create --workspace-members --phase details --cache-dir "$pack_cache" \
  --select nsh.adapter --select react-web.adapter --select rust-server.adapter
```

`--phase logo` 和 `--phase review` 沿用确认后的能力和缓存。最终请求的 `projectId` 填写 `example_app`，所选适配器由 `--select` 决定，无需在请求中重复填写。用 `adapterPlatforms` 按包 ID 记录各端已确认的平台，例如 `{"nsh":["macos"],"react-web":["web"],"rust-server":["server"]}`。在 `adapterOptions` 中按包 ID 分别记录各端设置，例如 `{"nsh":{"serverMode":"none"},"react-web":{"serverMode":"create"}}`。这组设置让 NSH 先离线起步，Web 连接同批创建的 Rust 服务。

将创建请求存到目标目录之外，用以下命令核对请求和实际目录。用户确认后，用返回的 Workspace 绝对路径作为 `--root`，沿用其他参数并加 `--apply`。

```sh
node scripts/harness.mjs create --workspace-members --root /path/to/example-app \
  --request /path/to/example_app.json --cache-dir "$pack_cache" \
  --select nsh.adapter --select nsh.desktop --select react-web.adapter --select rust-server.adapter
```

创建后，NSH、Rust Server 和 React Web 各自作为根级成员登记。Rust 服务的清单位于 `example_app_server/server/Cargo.toml`，Web 的清单位于 `example_app_web/package.json`。升级与打包从所选成员进入。

```text
example-app/
├── AGENTS.md
├── example_app_nsh/
├── example_app_server/
├── example_app_web/
├── framework/
│   └── example_app_domain/
├── Cargo.toml
└── workspace.json
```

### 统一 Cargo 工作区

Workspace 初始化时在根目录生成唯一的 `Cargo.toml` 工作区，根 `.gitignore` 忽略 `/target/` 与 `/Cargo.lock`。追加 NSH、Rust Server 等 Rust 子项目时，Harness 把适配器生成的项目工作区并入根清单，成员目录不再保留自己的 `[workspace]`：

- 成员 crate 与 `framework/` 下的 Rust 库登记到根 `members`。
- 第三方 crate、`framework/` 库和成员之间的 crate 都在根 `[workspace.dependencies]` 只登记一次，`edition` 与 `rust-version` 统一在根 `[workspace.package]`。
- 成员清单只写 `<crate>.workspace = true`，可附加 `features` 或 `optional`。成员内声明 `version`、`path`、`git` 等来源时，适配器检查会拒绝。
- 各子项目的 Harness 元数据位于 `[workspace.metadata.bifang-harness.projects.<目录>]`，产品版本写在各自 crate 的 `[package]`。

同名 crate 在新成员中的写法与根清单登记不一致时，追加会在写入前停止。先统一根清单的登记，再重新追加。经接入登记的既有 Rust 成员保留自己的 Cargo 工作区，Cargo 不把它们视为根工作区成员。

在 NSH 成员中新建、更新或移除 Rust NSHM 时，用成员的 `nsh:add`、`nsh:update` 和 `nsh:remove` 入口同步 Cargo 工作区。随变更提交根目录的 `.harness/nsh-modules.json` 记录或其删除。 [TSX 与 NSHM 开发标准](https://github.com/BFTools3666/bifang-skills-for-nsh/blob/main/.agents/skills/desktop-add-nsh-adapter/references/tsx-and-nshm.md)

### 共享资源与 key

多个子项目共用的图片、字体等资源放在 Workspace 根 `assets/`。允许提交到 Git 的 key 文件可放在根 `keys/`，例如公开的验签公钥。私钥和访问令牌等敏感凭据保存在仓库之外。两个目录按需创建。

### Workspace Agent 规则

Workspace 根只生成一份 `AGENTS.md`。所有成员从这里读取共用规则，再按需要加载自身能力 Skill。成员或源码目录独有的规则写在同一文件内，并标明适用路径。Rust 的 deslop-please 安装、执行与诊断处理规则也写在根文件中。使用兼容的独立项目创建入口时，从项目 README 进入 `docs/AGENT_POLICY.md`。

开发人员角色默认随下游受管层分发 Ponytail 指引。可用 `load --role developer` 读取实现与变更复查规则，明确需要代码库审计时按确认范围使用 Audit。所有验证沿用项目既有门禁。 [ponytail](.agents/skills/bifang-role-developer/references/ponytail/ponytail/SKILL.md) · [ponytail-review](.agents/skills/bifang-role-developer/references/ponytail/ponytail-review/SKILL.md) · [ponytail-audit](.agents/skills/bifang-role-developer/references/ponytail/ponytail-audit/SKILL.md)

### 选择本轮项目

```sh
node scripts/harness.mjs scope --root /path/to/quick-start \
  --project quick_start_billing_server --project quick_start_portal_web
node scripts/harness.mjs load --root /path/to/quick-start --role developer \
  --project quick_start_billing_server --project quick_start_portal_web
node scripts/harness.mjs test --root /path/to/quick-start \
  --project quick_start_billing_server --project quick_start_portal_web
```

涉及共享库时，将实际受影响的消费方列入本轮。Plan、ADR 和 ChangeLog 分别放在 Workspace 根 `docs/work_plan/`、`docs/adr/` 和 `docs/changelog/` 下。单成员记录进入成员 ID 子目录，跨成员记录进入 `_shared/`。同一需求或 Bug 沿用事项 ID，与其他事项分开记录。

多人并行时，各自在分支新增记录。文件名包含事项 ID、正文 SHA-256 的前 16 位和 14 位时间戳，即使同一秒补充同一事项，两份不同的正文也分别落盘。可通过 `author` 署名，通过 `refs` 引用已有工程记录的 Workspace 根相对路径。修订已确认的记录时新增一份并引用原文，PR 可关联本次记录与验证证据。Work Plan、ADR 和 ChangeLog 随代码合入主分支，发布标签保留该提交的记录。使用 `release-notes.json` 展示关于页信息或将其作为构建资源的项目，须先将对应的双语发布说明通过 PR 合入，再打标签。 [工程记录](.agents/skills/bifang-workflow-records/SKILL.md)

在 Workspace 根查看清单并启动。

```sh
pnpm run projects
pnpm run dev quick_start_billing_server
pnpm run debug quick_start_nsh
pnpm run dev quick_start_web
pnpm run test quick_start_billing_server
```

单个子项目有多个开发入口时，通过 `pnpm run projects` 查看入口 ID，再传入 `pnpm run dev <项目 ID> <入口 ID>`。`debug` 沿用该端开发命令并提供 Rust 调试栈输出。各子项目按自身清单准备依赖。并行启动使用各项目的开发端口，例如在支持 POSIX 环境变量赋值的终端运行 `BIFANG_LISTEN_ADDR=127.0.0.1:8081 pnpm run dev quick_start_billing_server server`。

### framework 业务库

各端默认在端内实现业务：NSH 优先在客户端 TSX 或本地 NSHM（`ext/`）中实现，Web/扩展在前端实现，CLI/MCP/Server 采用单 Crate 扁平结构实现。**仅当业务需要实现为独立共享库并且会被多个成员或程序复用时（例如客户端与 CLI、MCP 或服务端共用同一份 Rust 业务规则）**，才将其领域模型、核心业务规则、用例、计算逻辑和对应测试提取到 `framework/<库名>/`。独立维护的业务库沿用 `{项目名}-{类型}-{其他附加}` 命名，例如 `quick-start-rust-rules`。共享库使用自己的清单，多个子项目可直接使用同一版本的源码。

以声明该依赖的文件所在目录为基准计算相对路径。下面的例子假设清单位于 Workspace 的直接子项目内。

| 清单 | 本地依赖 |
| --- | --- |
| `package.json` | `"@product/quick-start-node-rules": "file:../framework/quick-start-node-rules"` |
| `Cargo.toml` | Workspace 根 `[workspace.dependencies]` 登记 `quick-start-rust-rules = { path = "framework/quick-start-rust-rules" }`，成员写 `quick-start-rust-rules.workspace = true` |

Workspace 启动、测试和 Harness 验证检查依赖声明、锁文件的本地路径及路径别名。所有本地依赖声明使用相对路径。跨成员共享依赖解析到当前 Workspace 的 `framework/`，本机磁盘绝对路径和解析到范围外的引用会被拒绝。如果成员包含显式提取的中性 `_core` 模板，Workspace 流程可按需将其迁入根 `framework/` 并在成员内保留转发门面；默认新项目不生成多余的 `_core` 或门面 crate。

## 下游生命周期

| 命令 | 处理结果 |
| --- | --- |
| `form workspace` | 读取空 Workspace 的名称和保存目录字段 |
| `form create --workspace-members [--phase <阶段>] [--select <能力 ID>]` | 读取新建 Workspace 与其成员的基础、开发能力、详情、Logo 或汇总表单 |
| `form add --workspace-members [--phase <阶段>] [--select <能力 ID>]` | 读取向已有 Workspace 追加根级成员的对应表单 |
| `scope --root <Workspace> --project <ID>` | 确认本轮一个或多个项目 |
| `record <plan\|adr\|changelog> --root <Workspace> --project <ID> --request <JSON> [--timestamp <YYYYMMDDHHmmss>]` | 按所选成员与事项预览独立的工程记录，加 `--apply` 创建 |
| `form release --root <项目根或 Workspace> [--project <ID> ...]` | 选择发布成员，读取本轮共用门禁与源码发布字段 |
| `form package --root <项目根或 Workspace> [--project <ID> ...]` | 选择构建成员，读取每个所选成员的打包目标和核对项 |
| `form package --root <项目根或 Workspace> --commit <SHA> --stage release [--project <ID> ...]` | 从选定提交读取成员、打包目标和阶段配置 |
| `version --root <项目根> [--stage test\|beta\|release] [--expect <x.y.z>]` | 读取所选成员在指定发布阶段的实际版本。加 `--next` 查看上一标签、合入的变更类别与建议版本 |
| `create --workspace-members --root <外部 Workspace 目录> --request <项目.json> --selection <能力.json>` | 核对 Workspace 与各成员的路径和设置。确认后加 `--apply` 创建 Workspace 并登记成员 |
| `create --empty-workspace --root <外部 Workspace 目录>` | 核对空 Workspace 的路径。确认后加 `--apply` 创建 |
| `add --workspace-members --root <外部已有 Workspace> --request <项目.json> --selection <能力.json>` | 核对各根级成员的路径和设置。确认后加 `--apply` 创建并登记成员 |
| `verify --root <项目根>` | 检查受管层、所选适配器和共享库路径。初始化收尾前可加 `--snapshot` 取得源码摘要 |
| `finalize --root <Workspace> --project <ID> [--evidence <证据.json>]` | 在根仓库提交所选成员的初始化基线。使用 `--apply <sha256>` 应用，可附已有证据 |
| `test --root <项目根>` | 执行各适配器单元测试，每条已登记的单元测试命令须报告非空通过结果 |
| `branch start --root <项目根> --type <类别> [--summary <简述>] [--date YYYY-MM-DD] [--remote <远端名>] [--base <main\|master>]` | 预览分类分支，应用后从所选远端主分支建立工作分支 |
| `branch sync --root <Git 项目根或 Workspace> [--project <ID> ...] [--remote <远端名>] [--base <main\|master>]` | 编码前直接获取最新远端主线并合入当前分支 |
| `branch clean --root <项目根> [--remote <远端名>]` | 列出已合入主分支的清理候选和保留原因，按预览摘要删除符合条件的本地与远端引用 |
| `push --root <Workspace> --project <ID> [--remote <远端名>] [--base <基线分支>] [--pr-title <标题>] [--pr-body <正文>] [--preview]` | 先拉取并同步远端主分支最新代码，运行单元测试；选择了 `rust.best-practices` 的成员再在 Cargo 工作区根运行 `deslop-please` 结构检查（有 `deslop-allow.txt` 时只拦新增问题），通过后直接推送工作分支、创建或更新 PR 并尝试自动合并（不具备相应权限时略过合并），完成后切回主分支并清理业务分支（已合并 PR 时同时清理远端业务分支）。加 `--preview` 可仅核对计划 |
| `upgrade --root <项目根> [--adopt] [--select <能力 ID>] [--deselect <能力 ID>]` | 为下游升级、增删可选能力或既有项目接入生成 Plan。审阅时可用 `--format markdown`，确认后用摘要应用。Monorepo 成员共用根目录的运行脚本，升级多个成员时逐个预览并应用，前一个应用后再预览下一个 |
| `self-update [--root <Workspace或项目根> ...] [--project <ID> ...] [--format json\|markdown] [--apply <摘要> \| --recheck]` | 检查上游 Harness 与全部 Skills 更新，安全替换并执行合规审计与二次复检，全部通过方算升级完成 |
| `release --root <项目根> --request <发布.json>` | 读取并复核最新远端主分支以预览发布。应用时运行检查，同步目标渠道分支和标签至本地及远端 |
| `build --root <项目根> --tag <标签> --stage <阶段> --capability <能力 ID> --target <目标 ID> [--e2e]` | 用户明确要求打包时，从已发布标签构建所选制品。加 `--e2e` 执行已配置的制品 E2E |
| `build --root <项目根> --local <能力 ID>` | 按已选开发能力构建当前工作树的本机制品 |
| `build --root <项目根或 Workspace> --commit <SHA> --stage release ...` | 在本机从提交快照打包，逐成员选择已登记的能力与目标 |
| `ship --root <项目根>` | 按发布标签中记录的交付动作预览和执行 |

`branch start`、`branch clean`、`upgrade`、`release`、`build` 和 `ship` 默认预览，应用时传入 `--apply <sha256>`。普通工作分支 `push` 默认执行。创建表单沿用能力选择，加 `--phase review` 读取最终请求字段。`--workspace-members` 表单使用 `adapterPlatforms` 按包 ID 指定各成员平台，用 `adapterOptions` 记录各端适配参数。不带 `--workspace-members` 的 `create` 创建独立项目，请求用 `targetPlatforms` 填写平台，`--root` 末段须与项目 ID 一致。向 Workspace 追加成员只用 `add --workspace-members`。

Workspace 根配合 `--project <ID>` 或直接指定子项目目录，均可运行成员命令。`plan`、`load`、`discover`、`test`、`verify` 及 Monorepo `finalize`、`push` 支持同时选择多个成员。初始化基线一起选择尚未提交登记的成员，包括通过 `upgrade --adopt` 接入的成员。基线包含共享库改动时，同时选择受影响的消费方。已有基线的消费方仅计入本轮范围，其成员文件和验证记录留在原处。有可比较的远端分支时，单成员工程记录按目录中的登记成员 ID 识别推送范围。首次推送分支，以及变更涉及 `_shared/` 记录、旧版平铺记录或其他无法归属成员的根级文件时，选择所有登记成员。发布和构建复用用户指定的成员。明确指定「全部」时选用全部登记成员。用户未指定范围时，发布或打包表单先列出 Workspace 登记成员，由用户一次多选。仅支持单选的界面可让用户在一条回复中给出多个编号、名称或 ID。对所选成员重复传入 `--project <ID>` 读取表单，按各成员的版本、适用目标分别执行 `release` 和后续交付。Monorepo 各成员共享 `test`、`beta`、`release` 三个渠道分支，每个成员有独立的默认标签，例如 `portal/v1.0.0-20261130`。从成员状态目录的 `bifang/SKILLS.md` 打开角色和适用能力。

既有 Monorepo 可在 `workspace.json` 的成员条目声明 `"stateDirectory": ".harness/projects/<ID>"`，集中保存该成员的 `bifang/`、`stages.json`、`creation.json`、`verification.json` 和 `release-context.json`。目录里的 ID 取自成员登记，适用于成员目录名与 ID 不同的工程。现有集中目录也会自动识别。每个成员只保留一份状态。独立项目及未声明集中目录的成员使用成员内 `.harness/`。

受管清单和发布快照按文件原始字节计算摘要。新 Monorepo 的根 `.gitattributes` 为受管层、发布上下文、成员更新说明和共享库源码禁用 Git 换行转换。接入既有项目时，将适用规则合入已有属性文件，并在 `core.autocrlf=true` 的全新检出中对接入的成员运行 `verify`。已登记交付动作的发布标签可用 `ship` 预览复核当时的发布上下文和共享库快照。

```gitattributes
/*/.harness/bifang/** -text
/.harness/projects/*/bifang/** -text
/*/.harness/release-context.json -text
/.harness/projects/*/release-context.json -text
/*/release-notes.json -text
/framework/** -text
```

NSH 成员可将应用的 `Cargo.toml`、`nsh.json` 和入口放在成员根，业务核心放在 Workspace 根 `framework/` 并通过根工作区的登记引用。项目级非路径类 Cargo 选项（如自定义别名、目标链接参数）可置于 Workspace 根 `.cargo/`，但**严禁**在项目或 Workspace 的 `.cargo/config(.toml)` 中覆盖 `build.target-dir`、`build.build-dir`（及 NSH 宿主构建的 `build.target`），构建输出目录必须严格沿用宿主全局 Cargo 配置。产品源码、运行入口、版本和 `release-notes.json` 仍由成员维护。

Rust 库移到根 `framework/` 后仍可属于原产品的 Cargo workspace。例如外置 crate 声明 `[package]` 下的 `workspace = "../../my-app"` 和 `version.workspace = true` 时，发布快照从 `my-app/Cargo.toml` 的 `[workspace.package].version` 取值。独立定版的共享库保留自己的清单版本。产品升版时按该成员的规则同步平台版本、构建号和受跟踪的锁文件。

### 按需安装与升级

对既有项目改造或下游升级，先指定实际项目根。Harness 只读扫描项目清单、锁文件、工作区和宿主配置，列出技术栈、成员目录、开发与阶段入口及其依据。当前识别 React/Vite、Plasmo、Rust Server、NSH、Rust CLI 与 Rust stdio MCP，以及 React 和 Rust 共用能力。独立项目的原路径成为 Workspace 入口，原 Git 仓库、项目源码和本地改动移入同名子目录，Agent 规则迁入 Workspace 根文件。已位于 Workspace 内的项目在原成员目录登记或升级。新建项目走 [Workspace 创建与追加](#workspace-创建与追加)，Harness 源码维护走本仓 [入口](AGENTS.md)。

接入、升级和自更新会检查所选成员源码目录中的 `AGENTS.md` 及大小写变体，并把变更列入 Plan。应用时保留现有 Workspace 规则，将相同的成员规则合写一份并记录全部适用路径，将不同的规则按来源保留。按原文件所在目录理解规则内的相对路径，随库迁移的文件按 Plan 中的实际新位置读取。根文件保存并核对后才移除原文件，应用失败会回退本轮规则变更。扫描范围避开依赖、构建产物、缓存和嵌套独立 Git 仓库。独立项目接入或升级成为成员时，原规则也按此方式归入新 Workspace。

首次接入 React Web 项目时，先从 Harness 根目录运行 `node scripts/harness.mjs packs sync --pack react-web`。在下方前两条命令中，用返回的 `cache` 替换示例缓存路径，用已有项目的实际根目录替换示例项目路径。先运行第一条查看识别到的技术栈、文件变更和摘要，确认 Plan 后再用第二条应用。如果要从全部登记框架中识别适配器，先运行不带 `--pack` 的 `packs sync`，再使用返回的缓存。同步需要读取对应 Git 仓库的权限，以及本地缓存目录的写权限。

```sh
node scripts/harness.mjs upgrade --root "/path/to/existing-project" --adopt --cache-dir "/path/to/pack-cache" --format markdown
node scripts/harness.mjs upgrade --root "/path/to/existing-project" --adopt --cache-dir "/path/to/pack-cache" --apply "<用户确认的 Plan 摘要>"

node scripts/harness.mjs upgrade --root /path/to/web_portal --select react-web.list-view --format markdown
node scripts/harness.mjs upgrade --root /path/to/web_portal --select react-web.list-view --apply '<用户确认的 Plan 摘要>'
```

既有项目按以下事实映射到能力选择，其他桌面选项以 [能力地图](CAPABILITIES.md) 复核：

| 项目事实 | 能力选择 |
| --- | --- |
| Cargo `interfaces` 包含 `cli`，且对应的 `<projectId>_cli` 二进制成员通过检查 | `upgrade --adopt` 自动选择 `cli.adapter` |
| Cargo `interfaces` 包含 `mcp`，且使用 `rmcp` 的 `<projectId>_mcp` 成员通过检查 | `upgrade --adopt` 自动选择 `mcp.adapter` |
| 既有 Cargo 项目有唯一的 Clap 二进制或通过源码和依赖识别出唯一的 `rmcp` stdio 二进制 | 接入 Plan 分别建议 `cli.adapter` 或 `mcp.adapter`，保留实际包名、二进制名和清单路径 |
| Cargo `interfaces` 为顶层 `nsh` | 按 `nsh-targets` 选 `nsh.desktop`、`nsh.mobile`、`nsh.web`、`nsh.tui` |
| 桌面 profile 中的 `single_instance`、`deep_link` | 选择对应宿主的 `.single-instance`、`.deep-link` |
| Vite React Web 成员 | `react-web.adapter` |
| Plasmo Extension 成员 | `plasmo-extension.adapter` |
| Axum/Tokio 成员在项目根或 `server/` 的 Cargo 包中声明 `[package.metadata.bifang-harness]` 下的 `adapter = "rust-server"`，且唯一二进制通过检查 | `upgrade --adopt` 自动选择 `rust-server.adapter` |

NSH 的多窗口随 desktop 使用，自启、通知和全局快捷键默认关闭。Harness 写入的 Cargo 工作区级元数据在独立项目中使用项目根 `Cargo.toml` 的 `[workspace.metadata.bifang-harness]`，在 Monorepo Workspace 中使用 Workspace 根 `Cargo.toml` 的 `[workspace.metadata.bifang-harness.projects.<目录>]`。成员需要新版能力包时先 `packs sync` 再预览 `upgrade`。

`--adopt` 自动建议符合接线条件的适配器。仅识别出技术栈时，Plan 可以建议安装通用工作流和适用 Skill，并列出待补条件。发现多个同类成员或互斥宿主时，用实际成员目录或显式宿主选择确认范围。`--select` 可重复使用，也可用 `--selection <能力.json>` 提供确定的选择。下游升级把新增能力与已有选择合并。基础接入后可用 `verify` 核对清单，具备适配器条件后用 `upgrade --select` 提交启用 Plan。

既有 Rust CLI 或 MCP 项目有多个候选，或 MCP 的二进制入口将 stdio 启动委托给子模块时，用 `--adoption-bindings <映射.json>` 指定 Cargo 清单、包名、实际 `bin` 和目标平台。二进制的识别规则由各适配器在 `pack.json` 的 `cargoBinary` 中声明，例如 MCP 的 `rmcp` 依赖须启用 `transport-io`。预览只读取源码和 Cargo 元数据，应用后将映射随成员状态登记。版本更新以所选 Cargo 包为单位。选中包使用继承版本时，升版会把该包明确写为新版本，以便其他包保留自己的版本。

```json
{
  "schemaVersion": 1,
  "adapters": {
    "cli.adapter": {
      "manifestPath": "tools/command/Cargo.toml",
      "package": "command-tools",
      "binary": "examplectl",
      "targetPlatforms": ["macos", "linux"]
    }
  }
}
```

基础接入的成员可在各自的 `stages.json` 中登记 `test.unit` 命令，随已启用适配器的成员一起执行普通分支 `push`。推送前，Harness 核对每个已启用适配器的接线，并运行每个所选成员的单测。每个成员至少需要一个单测入口，每条命令都须报告实际通过的用例。

Markdown 与默认 JSON 使用同一个 Plan 摘要。摘要绑定迁移路径、Git 状态、扫描证据、能力包版本、共享库源码和文件变更。用同一组选择和摘要应用用户确认的版本。应用回执的 `root` 是子项目的新路径，`migration.workspaceRoot` 是入口。应用失败会回退目录、受管层与本次库变更。进程中断或回退未完成时，保留迁移暂存目录和其中的 `recovery.json`，先按记录定位原项目再重试。

既有业务先按实际职责列出模块、调用方和测试，再随 `--framework-plan <迁移.json>` 提交审阅。标准桌面模板的原版 Core 可由 Harness 自动生成迁移方案。自定义业务按项目评审准备库目录、接线文件和测试。以下请求将已抽取的 Node 包移入共享目录，并更新消费方清单。

```json
{
  "schemaVersion": 1,
  "moves": [{ "from": "packages/billing-rules", "name": "quick-start-node-billing-rules" }],
  "edits": [
    {
      "path": "package.json",
      "content": "{\"name\":\"quick-start-react-web-billing\",\"dependencies\":{\"@product/quick-start-node-billing-rules\":\"file:../framework/quick-start-node-billing-rules\"}}\n"
    }
  ],
  "tests": ["订单总额和税额的原有用例"]
}
```

`from` 和 `edits[].path` 相对于原项目根，`name` 是目标库目录名。文件写入使用完整内容，`null` 表示删除该文件。用 `afterMove: true` 在库移出后向原目录写入薄接口文件。按实际依赖清单填写并同步锁文件。Plan 绑定修改前后的内容摘要和待回归用例。应用后从 `verification` 查看工程接线和引用的共享库。从 Workspace 根运行已登记的开发和测试入口。产品单元测试、运行验收和 E2E 由 [阶段与门禁](#阶段与门禁) 执行。

### React Web、Plasmo Extension 与 Rust Server

可分别选择 `react-web.adapter`、`plasmo-extension.adapter`、`rust-server.adapter`，也可在同一次创建中组合。各自生成独立的 `<projectId>_web`、`<projectId>_extension`、`<projectId>_server` 成员，入口与开发命令在成员 README。服务使用 Rust Server 能力包声明的工具链。

React Web 与 Plasmo 扩展成员各自持有 `package.json` 和锁文件，Node.js、pnpm 与 TypeScript 版本以成员清单为准。启用 `typescript-eslint` 或依赖旧版编译器 API 时，按 [React 基础规范](https://github.com/BFTools3666/bifang-skills-for-react/blob/main/.agents/skills/bifang-react-foundation/SKILL.md)选择兼容版本。

例如，向已有 Workspace 追加 Web 和 Rust Server 时，用 `packs sync --pack react-web --pack rust-server` 同步对应能力包，把返回的 `cache` 路径赋给 `pack_cache`。读取详情后按 Logo 阶段生成并展示三张候选，取得选择后再提交创建请求。

```sh
node scripts/harness.mjs form add --workspace-members --phase details --cache-dir "$pack_cache" \
  --select react-web.adapter --select rust-server.adapter
node scripts/harness.mjs add --workspace-members --root /path/to/product_workspace \
  --request /path/to/sample_app.json --cache-dir "$pack_cache" \
  --select react-web.adapter --select rust-server.adapter
```

Harness 依据请求中的基础项目 ID 生成各成员目录。扩展在 `adapterPlatforms` 的 `plasmo-extension` 数组中填写 `chrome-mv3`、`firefox-mv2` 或两者（双目标）。核对请求和实际路径后，沿用 `add` 参数并加 `--apply` 创建。

```json
{
  "projectId": "sample_app",
  "nameZh": "示例应用",
  "nameEn": "Sample App",
  "owner": "Sample Team",
  "purpose": "提供由本地服务支持的 Web 应用",
  "adapterPlatforms": {
    "react-web": ["web"],
    "rust-server": ["server"]
  },
  "adapterOptions": {
    "react-web": { "serverMode": "create" },
    "rust-server": { "serverDatabase": "sqlite" }
  },
  "logoCandidates": {
    "candidate-1": "/path/to/sample-app-logos/candidate-1.png",
    "candidate-2": "/path/to/sample-app-logos/candidate-2.png",
    "candidate-3": "/path/to/sample-app-logos/candidate-3.png"
  },
  "logoMaster": "/path/to/sample-app-logos/candidate-1.png"
}
```

前端服务模式为 `none`、`existing` 或 `create`。同一 Workspace 接入同一服务端时，无论 `dev`、`test`、`beta`、`release`，服务地址在 NSH、Web、Extension 等各端只需配置一次，记录在 `workspace.json` 的 `backend.baseUrls`。同批其他端、后续新增端以及发布和打包流程默认沿用已有地址。同选或 Workspace 已有后端成员（`workspaceRole: "backend"`）且接入该后端时，开发地址默认沿用已有配置或 `http://127.0.0.1:8080`，仍可显式覆盖。独立前端默认纯本地。可在创建请求中通过顶层 `serviceUrls` 或 `testBaseUrl`、`betaBaseUrl`、`releaseBaseUrl` 预设阶段地址。后续需要新增或更换时，在工作分支用 `node scripts/harness.mjs backend --root <Workspace> --stage <阶段> --url <地址> --apply` 同步到所有接入端，提交后经 PR 合入。发布检查发现需变更地址时，按修复 PR 流程处理。首次接入已有服务的创建请求须提供 `devBaseUrl`。Harness 统一校验地址，HTTP(S) 地址须省略凭据、查询参数或片段，`beta` 和 `release` 的远端须为 HTTPS。 [能力地图](CAPABILITIES.md)

React Web 选择「接入同一 Workspace 的后端」时，Web 使用通用 HTTP 客户端连接 Rust Server，并自动生成 Vite 开发代理，以 Web 成员 `.env.dev` 中的 `VITE_API_BASE_URL` 为转发目标。浏览器访问开发站点的同源 API，发布站点读取所选阶段的 API 地址。产品页面继续按实际接口合同实现。

Harness 的 `version`、`release` 和 `ship` 都按所选成员读取版本。Web 和扩展使用成员 `package.json.version`，Rust Server 使用服务 crate 的 `package.version`。同级成员各自维护版本和发布记录。本节涉及的交付能力为 `react-web.build`、`plasmo-extension.package` 和 `rust-server.package`。

### 阶段与门禁

维护本 Harness 仓库时，复核能力地图和直接受影响的自动化测试。E2E、语义审查和终端打包由具体任务决定。Workspace 中的下游项目按下表执行。

| 阶段 | 门禁和 Git 行为 |
| --- | --- |
| `dev` | 启动、调试、接线验证和本地提交。可延后单元测试、E2E 与宿主验收，交接时记录待验证项。 |
| `test` | 各所选适配器至少有一条单元测试入口，且登记的命令都要通过并报告实际用例。工作分支推送前执行单元测试。发布到 `test` 时执行选定门禁，默认标签为 `v<x.y.z>-test.<YYYYMMDD>`。 |
| `beta` | 候选发布。本次所选成员共用一次 E2E 和语义审查选择。渠道为 `beta`，标签为 `v<x.y.z>-beta.<YYYYMMDD>`。Monorepo 的默认标签加 `<项目ID>/` 前缀。 |
| `release` | 正式发布。本次所选成员共用一次 E2E 和语义审查选择。渠道为 `release`，标签为 `v<x.y.z>-<YYYYMMDD>`，可沿用已发 test 或 beta 的产品版本。Monorepo 使用同一成员标签前缀规则。 |

Harness 用 `BIFANG_STAGE` 把阶段传给开发、测试、发布和打包进程。先将要发布的工作通过 PR 合入远端 `main` 或 `master`。`release --apply` 从干净的工作区同步本地主分支，检查同一远端提交。检查通过后打标签，更新用户指定的本地及远端渠道分支，并复核分支和标签。产品版本、配置和工程记录随日常工作合入主分支。

Rust 构建门禁在 Cargo 编译前严格读取宿主全局 Cargo、Rustup 与 `sccache` 配置（含 `$CARGO_HOME/config.toml`、`target-dir`、`build-dir`、`rustc-wrapper`、`profile`、`RUSTFLAGS` 等），并在脚本指定的 `manifestPath` 与 `buildDirectory` 下核对解析出的共享输出路径，不猜测或硬编码默认目录。直接调用 Cargo 的阶段命令和 NSH 受管构建都适用。通过其他封装命令编译 Rust 时，须在阶段或开发入口登记 `"cargo": { "manifestPath": "path/to/Cargo.toml", "buildDirectory": "path/to/cargo-cwd" }`，路径相对于项目根。即使在临时源码目录或隔离环境中构建，子进程也须先完整继承宿主的 Cargo、Rustup 与 `sccache` 配置。严禁任何辅助脚本、项目 `.cargo/config(.toml)`、环境变量或命令行 `--target-dir` 私自修改 Rust 构建目录；缺少宿主全局共享目录或构建配置冲突时，门禁会在编译前立即停止。

开发人员在下游开始工作时，按用户请求创建分支。日期取本地日历日，分支中的日期为 `YYYYMMDD`。

| 用户请求 | 分支示例 | `version --next` 给出的升版建议 |
| --- | --- | --- |
| 新增功能 | `feature-20261201-订单导出` | 一个或多个功能合计升到 1.3.0，即使同时包含修复 |
| 修复 Bug | `fixed-20261201-空订单表头` | 只有修复，或修复与重构并存，升到 1.2.6 |
| 重构 | `reconstructor-20261201` | 只有重构时建议保持 1.2.5 |

例如，运行 `branch start --root <Workspace> --project <ID> --type feature --summary 订单导出` 取得摘要，再加 `--apply <摘要>` 创建分支。默认远端为 `origin`。首次使用空仓库时先推送主分支基线；随后每次建分支都会从选定远端的主分支起步，在新分支执行快进拉取，并同时将本地主分支（`main` 或 `master`）与远端对齐（若本地主分支包含未合入远端的提交则拒绝并提示先处理）。同一天同名分支已有工作时应先查看并复用，或为另一项需求提供准确简述。

每轮改动源码前，运行 `node scripts/harness.mjs branch sync --root <Git 项目根或 Workspace>`。新建工作分支后、续做已有分支和发布修复都要执行。Monorepo 可直接指定 Git 根，也可重复传入 `--project <ID>`，同一仓库只同步一次。分仓 Workspace 每次传入一个 `--project <ID>`。默认选择 `origin` 或唯一的远端，并识别其 `main` 或 `master`，需要时通过 `--remote` 和 `--base` 指定。

下游启用 `rust.best-practices` 时，Harness 在本地仓库安装 `pre-commit`。钩子保存在 Git 本地目录中，不随克隆传递。Git 支持配置式钩子时，登记在本地配置中，用 `git config --local --get-regexp '^hook\.'` 查看，`.git/hooks/` 中没有文件属于正常情况。检查脚本位于 `.git/bifang-rust-check/`。新克隆或旧项目在新版 Harness 目录分别更新 `branch sync` 优先读取的两个单包缓存，再同步下游主线并补装钩子。

```sh
node scripts/harness.mjs packs sync --pack git
node scripts/harness.mjs packs sync --pack rust
node scripts/harness.mjs branch sync --root /path/to/workspace
```

使用同级源码包时跳过前两步，给 `branch sync` 传 `--packs-dir ..`。

只有暂存区改动包含 `.rs` 或 `Cargo.toml` 时，`git commit` 才运行 `deslop-please`。检查读取临时导出的完整暂存快照和其中的 `deslop-allow.txt`。已有基线时只阻断未列入基线的诊断。缺少工具、检查失败或发现新问题时保留工作区和暂存区，处理后重试提交。Harness `push` 仍会独立复查。

`branch sync` 使用当前 Git 能力包。先用 `packs sync --pack git` 更新缓存；本地联调时跳过 `packs sync`，给 `branch sync` 传 `--packs-dir ..`。项目继续使用原有版本锁。命令在本地 `main` 或 `master` 仅执行快进，工作分支通过合并保留已有提交。如果远端提交已经包含在当前分支，保留现有工作区改动。远端不可达、非空远端缺少主线、工作区有改动且需要合并，或合并冲突时，先处理阻断原因再重新同步。无远端或已确认远端为空时仅可继续首次初始化。

用户说「提交」时，在工作分支提交本轮变更，已有本轮提交时直接沿用，随后运行 `push`。命令先同步远端主分支，通过检查后推送工作分支、创建或更新面向主分支的 PR 并尝试自动合并。默认执行时若发现远端主分支前进，自动重新同步并运行门禁，最多三次尝试。按 `--apply` 摘要执行时遇到主分支移动，需重新预览。默认使用 `origin` 或唯一已配置的远端。空远端先推送初始主分支，之后在工作分支上创建 PR。明确要求「仅本地提交」时，完成本地提交后结束。

PR 的创建与合并不经过 GitHub Actions 或其他 CI/CD。检查全部由 `push` 在本机执行，通过后立即直接合并。「自动合并」指由 `push` 发起的这次直接合并。不为 PR 新增工作流，不触发或等待远端检查，禁止使用 `gh pr merge --auto`。仓库规则强制要求远端检查时，禁止用 `--admin` 绕过，保留 PR 并报告实际状态，由仓库管理员调整规则后再重跑合并。

GitHub 使用已登录的 `gh` 创建 PR，HTTPS Gitea 使用 Git 已保存的 HTTPS 凭据调用原生 API。其他远端由用户在托管平台创建可评审的 PR，再通过 `BIFANG_PR_CLI` 提供兼容 `gh` 的命令复用和合并。建 PR 和合并均遵守远端权限及仓库规则。交付时读取 `pullRequest`、`merge` 和 `cleanup`，给出提交 SHA、PR 链接及合并与清理结果。`refs-verified` 仅确认推送的引用，只有 `merge.status` 为 `merged` 才能报告已合并。非空远端缺少可评审的 PR 时，保留本地和远端工作分支以便接续。PR 就绪后自动切回并同步本地主分支，合并后可清理两端工作分支。进入合并队列或受权限和分支规则限制时，保留远端工作分支并报告实际状态。

提交仅创建或更新可供评审的 PR。推送前核对同仓库、同一源分支指向所有目标分支的打开 PR。发现草稿或无法确认状态时停止推送，保留原 PR 和工作分支。创建或更新后再次复核状态，服务端确认合并后才清理远端工作分支。GitHub 创建时显式使用 `--draft=false`。`gh` 兼容 CLI 的列表须提供 `baseRefName`、`isCrossRepository` 和 `isDraft`，合并后须提供 `state`、`headRefOid`、`mergeCommit` 和 `isDraft`。Gitea 使用 API 的 `draft` 字段。

已接入的项目沿用锁定的 Git 能力版本。`push` 要求该版本支持新版草稿 PR 检查。按[按需安装与升级](#按需安装与升级)更新项目的受管层后重新推送。

遇到文件合并冲突时，在原工作分支用 `git status --short` 和 `git diff --cc` 定位，按需用 `git show :1:<路径>`、`git show :2:<路径>`、`git show :3:<路径>` 核对共同版本和双方改动。结合两边意图解决后，逐个 `git add -- <已解决路径>`，用 `git merge --continue` 完成合并，再直接重跑同一个 `push`，沿用原分支和已有 PR。只有无法从现有需求与证据确定业务取舍时才停下来，保留现场并请用户确认该取舍。

用户要求清理时运行 `branch clean`。当前工作树或其他工作树检出的分支、主分支、发布渠道及存在未合入提交或本地与远端不一致的分支会保留。

`version --next` 按成员可达的上一发布版本提供建议。同批变更最多推进一次，patch 和 minor 均在 99 后向上进位。若要采用建议版本，先在工作分支更新并通过 PR 合入。正式发布读取远端主分支中的实际版本。同一候选版本晋级到另一渠道时可沿用已验证的版本。

渠道分支通常按快进更新。若渠道包含远端主分支尚未合入的代码改动，先通过保留提交历史的 PR 处理，再重新预览发布。

阶段配置位于成员状态目录的 `stages.json`。其中 `test.unit` 登记 `capability`、相对子项目根的 `cwd`、`command`、`args` 和 `reporter`。内置报告格式包括 `cargo`、`vitest-json` 和 `tap`。Vitest 命令应启用 JSON reporter。Node 的 TAP 命令应显式列出测试文件，QA 会扣除仅按文件计为通过的空用例。已有子项目可通过 Harness 命令使用已识别适配器的默认测试入口，也可登记自己的阶段配置。

在 `test.e2e`、`beta.e2e` 与 `release.e2e` 分别登记所需命令，每条填写 `cwd`、`command` 和 `args`。选择 E2E 后必须有对应命令。源码发布只执行源码 E2E，`BIFANG_ARTIFACTS` 为 JSON 空数组。依赖制品的检查通过独立的 `build --e2e` 执行。源码检查通过后才更新渠道和标签。若检查发现需修改源码，从最新远端主分支建立 `fixed` 分支（同时对齐本地主分支），修复、复测并提交，再直接运行 `push` 拉取主分支、推送、创建 PR 并尝试自动合并，随后切回主分支并清理业务分支。PR 已自动合并时可直接重新运行发布；未自动合并时本次发布结束，用户合并后重新运行发布。网络、凭据或环境问题按其实际原因处理。

### 验证证据与发布请求

可在 `dev` 收尾附上已有证据。单成员证据 JSON 包含 `sourceSha256` 和 `checks`；多成员使用 `sourceSha256` 与按成员 ID 索引的 `projects`，每个值为该成员的检查列表。检查项使用 `capability`、`kind`、`file`（实际日志的绝对路径）、`sha256` 和 `summary`。选择记录完整初始化证据时，每个适配器各提供一项 `tests` 与 `native`。已有有效 Git 身份会复用，缺失时可以按 Git Skill 传入 `--fallback-username`。

发布 JSON 的必填字段为 `channel`，取值为 `test`、`beta` 或 `release`。可选的 `targetBranch` 须与渠道同名。`remote` 指定已配置的远端，默认使用 `origin` 或唯一已配置的远端。`branch` 可明确指定远端 `main` 或 `master`。省略时自动识别远端主分支。`version` 读取自待发布提交，显式填写时须与该提交的版本相同。默认标签由版本、渠道和中国标准时间的日期生成，可用 `date` 传入 `YYYY-MM-DD`。如果同名标签已用于其他提交，指定一个未占用的 `tag`。自定义标签须包含版本，Monorepo 标签还须以本成员的 `<成员 ID>/` 开头。

```json
{"channel":"beta","remote":"origin"}
```

对已明确请求的发布，直接核对预览中的源提交、目标渠道和标签，再用 `release --apply <摘要>` 执行。如果命令以非零状态退出并返回 `needs-fix`，使用返回的 `fixed` 分支。若通过人工审查发现需改代码，用 `branch start --type fixed --remote <远端> --base <主分支>` 创建修复分支（同时对齐本地主分支）。修改前用 `branch sync` 指定同一仓库、远端和主分支。提 PR 时将该主分支传给 `push --base`，完成后会自动尝试合并、切回主分支并清理业务分支。修复 PR 合入后（自动或人工合并），重新预览并执行发布。

表单用一个问题收齐 E2E 和语义审查选择，复用本轮已明确的答案。用户可启用两项、只启用一项，或明确跳过两项。将这次回答分别写入所有所选成员的 `gates.e2e.enabled` 和 `gates.semanticReview.enabled`。每个成员执行已选检查并提供自己的证据。可在选择中附 `reason` 和 `risk`。启用语义审查时，`gates.semanticReview.evidence` 提供审查文件绝对路径 `file`、`sha256`、被审查的源码提交 `sourceHead` 及 `summary`。QA 复核文件和源码身份，从发布回执的 `verification` 查看结果。

Monorepo 发布使用 Workspace 根 Git 提交和所选成员的版本与门禁。同一提交包括该成员源码及其引用的共享库。换机器或在 CI 构建时，可直接检出发布标签。按提交 SHA 或发布渠道检出时，确保对应标签已取回且指向当前提交。存量独立仓库按原布局提供成员源码和共享库。

### 应用更新与整包升级

新项目先确定首发整包的能力、更新方式和分发范围。按客户端、更新服务和管理端成员运行 `load --root <Workspace> --project <ID> --role <角色> --task "应用更新"`。NSH 项目用 `--task "Mixed 项目 TSX 优先"` 核对端内业务逻辑与原生边界。用 `--task "OTA"` 核对签发和激活。Rust 服务端用 `--task "OTA 分发策略"` 核对宿主筛选、强更和增量签发前回放。用 `app-update check --root <规则所在仓库根> --request <证据JSON文件>` 复核规则出处、实际证据和正式发布授权。服务端公开验证资源按适用能力的打包指南随二进制归档交付。 [应用更新流程](WORKFLOWS.md#应用更新与整包升级) · [检查请求格式](https://github.com/BFTools3666/bifang-skills-for-qa/blob/main/.agents/skills/bifang-qa/references/app-update-check.md)

### 数据库迁移证据检查

涉及生产数据库迁移时，按项目规则和本次授权收集证据。用 `node scripts/harness.mjs migration check --root <规则所在仓库根> --request <证据JSON文件>` 复核第二版请求中的只读目标核对、规则出处、备份、隔离演练、授权、切换和上线后证据。实际变更使用项目的部署或迁移入口。 [数据库迁移 SOP](WORKFLOWS.md#数据库迁移) · [检查请求格式](https://github.com/BFTools3666/bifang-skills-for-qa/blob/main/.agents/skills/bifang-qa/references/database-migration-check.md)

### 打包指引表单

Workspace 构建先用 `form package --root <Workspace>` 确认成员。已给定本地提交时，表单加 `--commit <完整 SHA> --stage release`，从该提交读取成员。用户已指定成员或明确选择「全部」时直接沿用。范围未定时，只展示无默认项的成员多选题，等答复后再读成员表单。独立项目直接用 `form package --root <项目根>`。

按确认的顺序处理成员。例如，用户选择 Web 和服务端时，依次用实际成员 ID `--project portal`、`--project api` 读取表单。只复用用户明确关联到当前成员的目标。该成员有多个适用目标时，在一轮中只展示它的 `fields` 中 `id` 为 `targets` 的多选题，等答复再处理下一成员。唯一适用目标直接采用，缺少适用目标时报告对应成员及阻塞原因。选择全部成员时，仍按各自表单确定目标。表单按项目已启用的打包能力列出目标，按端指南核对所选目标的宿主和架构。交互验证专用目标按端指南验收。

目标确认后，复用已确认的阶段和版本，再核对宿主、架构、输出位置和用途。各端提供格式、签名、阶段配置及制品验收要求。源能力地图和下游成员状态目录的 `bifang/SKILLS.md` 都可打开端侧表单数据文件。`load` 也会返回对应能力的 `packageForm`。

```sh
node scripts/harness.mjs load --role operations --root /path/to/workspace --project portal --focus react-web.build
```

从已发布标签检出源码，将表单中的打包能力和目标分别传给 `--capability` 和 `--target`。按每个所选成员和目标分别用 `build` 预览标签、构建命令和归档位置，再凭各自的摘要执行。用户选定制品 E2E 时加 `--e2e`。Harness 将制品副本的绝对路径数组通过 `BIFANG_ARTIFACTS` 传给 E2E。验收通过后，`build` 返回制品及清单的最终归档位置。

```sh
node scripts/harness.mjs build --root /path/to/workspace --project portal \
  --tag portal/v1.0.0-20261130 --stage release --capability react-web.build --target web
node scripts/harness.mjs build --root /path/to/workspace --project portal \
  --tag portal/v1.0.0-20261130 --stage release --capability react-web.build --target web \
  --apply '上一步返回的 sha256'
```

各适配器声明自己的发布构建目标。项目表单仅展示该成员适用的目标。

| 打包能力 | 项目可选目标与交付物 |
| --- | --- |
| `react-web.build` | `web` 的完整 Vite 静态站点目录 |
| `plasmo-extension.package` | `chrome-mv3`、`firefox-mv2` 对应的扩展 ZIP |
| `rust-server.package` | 当前宿主对应的 `macos`、`linux` 或 `windows` 搭配 `arm64` 或 `x64`，交付服务 ZIP 并启动归档副本验证健康探针 |
| `nsh.package` | `macos`、`windows`、`linux`、`android`、`ios-simulator`、`ios`、`web`。具体原生包或静态目录由选定目标、SDK 和签名配置决定 |
| `cli.package` | `cli-macos`、`cli-windows`、`cli-linux` 对应原生 CLI 可执行文件 |
| `mcp.package` | `mcp-macos`、`mcp-windows`、`mcp-linux` 对应原生 stdio MCP 可执行文件 |

CLI 与 MCP 的制品验收在归档副本上运行。产品用各自能力包声明的冒烟配置登记一条只读操作。MCP 同时检查本地 stdio 协议，客户端兼容性以目标客户端实测为准。历史项目沿用其能力包锁定版本。升级至支持冒烟配置的能力包后，制品清单会分别标记已执行和缺少项目配置的检查。

NSH 的 `tui` 用于终端交互验证。

成员受管层缺少 Rust 构建门禁时，Harness 从已同步的 Rust 能力包加载宿主门禁。需要同步时运行 `packs sync --pack rust`。

### 从本地 Git 提交构建 Release 制品

用 `form package --commit <完整 SHA> --stage release` 读取所选提交中的成员、阶段配置和目标。单次单目标将所选打包能力传给 `--local`，目标传给 `--target`。独立项目直接指定项目根，Monorepo 从 Workspace 根指定成员。构建进程收到 `BIFANG_STAGE=release` 和 `BIFANG_SOURCE_HEAD`。每个目标使用选定提交的独立源码快照，未提交文件和工作区中的旧产物不参与本轮构建。

```sh
source_sha=$(git -C /path/to/workspace rev-parse HEAD)
node scripts/harness.mjs build --root /path/to/workspace --project portal \
  --commit "$source_sha" --stage release --local react-web.build --target web
```

Workspace 有多项构建时，用 `--request /path/to/build.json` 批量提供成员、能力及目标。每个不同的 `(project, capability, target)` 组合填写一项，因此同一成员的不同目标可分别列入。所有目标沿用命令指定的同一提交、阶段和 `--e2e` 选择。此处示例使用本机 Apple Silicon 对应的 Rust Server 目标，其他宿主按打包表单选择。

```json
{
  "schemaVersion": 1,
  "projects": [
    { "project": "portal", "capability": "react-web.build", "target": "web" },
    { "project": "api", "capability": "rust-server.package", "target": "macos/arm64" }
  ]
}
```

```sh
node scripts/harness.mjs build --root /path/to/workspace \
  --commit "$source_sha" --stage release --request /path/to/build.json
```

在相同命令加 `--apply <sha256>` 执行预览。依赖依据提交中的锁文件准备，单元测试通过后打包。选择 `--e2e` 时，在归档副本上执行成员登记的制品 E2E。用 `projects[].manifest` 读取每项构建的清单。已完成构建的制品会保留，后续目标失败时错误会列出已完成的清单。源码的发布渠道和标签由 `release` 管理。

React Web 能力核对归档站点实际使用的阶段 API 配置。Rust Server 会启动归档副本并检查健康探针。NSH 能力在编译前校验 `workspace.json` 等根级输入，自定义二次暂存入口应调用受管的复制和核对脚本。

### 构建本机服务开发制品

用户要求当前工作树的本机开发制品时，先确认成员，再从该成员表单的 `localBuilds` 读取已启用的 `rust-server.local-build` 能力。用 `--local` 预览和构建当前源码，无需发布记录或产品版本。归档目录中阶段为 `dev`、版本位置为 `working-tree`，开发制品清单省略 `tag` 和 `releaseHead`。该命令跳过发布门禁。

```sh
node scripts/harness.mjs build --local rust-server.local-build --root /path/to/workspace --project api
node scripts/harness.mjs build --local rust-server.local-build --root /path/to/workspace --project api --apply '上一步返回的 sha256'

node scripts/harness.mjs build --local rust-server.local-build --root /path/to/workspace --project billing_api_server
node scripts/harness.mjs build --local rust-server.local-build --root /path/to/workspace --project billing_api_server --apply '上一步返回的 sha256'
```

### 构建产物的位置

Workspace 成员的交付目录位于 Workspace 根，独立项目的交付目录位于项目根。每次成功构建分别保存到 `release/artifacts/<成员>/<阶段>/<版本>/<能力>/<目标>/build-<唯一标识>/`。例如，连续两次为同一版本构建 Web 站点，会得到两个独立目录。

- `files/` 保存该轮交付的完整文件或目录。macOS 的 `.dmg` 与 Windows 的 `.exe` 安装包一律命名为 `{应用英文名}_v{版本}_{arch} for {操作系统}.{dmg|exe}`，例如 `ExampleApp_v1.2.3_arm64 for macOS.dmg`、`ExampleApp_v1.2.3_x64 for Windows.exe`。应用英文名取 Workspace 根 `workspace.json` 顶层的 `nameEn`，独立项目取 `creation.json` 的 `project.nameEn`；`arch` 为构建宿主的 `arm64` 或 `x64`。规则由 Harness 收集时统一执行，能力包不能改写或跳过。缺少英文名、版本或架构不受支持时，构建在执行前停止；同一批次出现同名安装包时停止。其他制品保留原生名称。
- `manifest.json` 记录发布身份、验证结果，以及每项制品的原始路径、改名前的原生文件名（`sourceName`）、归档相对路径、类型、字节数与 SHA-256。单文件采用文件摘要，目录采用包含文件内容和相对路径的树摘要。

`build --apply` 在构建成功后收集制品。发布打包时，Harness 对副本执行已选制品 E2E。命令成功时返回 `artifacts`（最终制品的绝对路径数组）和 `manifest`（清单路径）。交付时使用这两个字段定位本轮结果。

从提交构建时，制品归档到 `release/artifacts/<成员>/release/<完整 SHA>/<能力>/<目标>/`。清单同时记录 `source: "commit"`、`sourceHead`、产品版本、平台目标和实际验收状态。能力提供验签证据时，清单的签名状态来自归档副本。

## 能力归属与跨仓协作

改动前先按下表确定归属。技术栈的规则、脚本和用例放在对应能力包，Harness 通过能力 ID 和约定文件加载。

| 内容 | 归属 |
| --- | --- |
| 角色、表单、Workspace 与成员登记、阶段调度、受管层、共用 UI | Harness |
| 根 Cargo 工作区的合并与校验（`workspace-cargo.mjs`） | Harness。它随运行脚本装入每个 Workspace，未选 Rust 时也会使用 |
| Rust 写法、Core 与 Cargo 门禁、`deslop-please` 结构检查 | [rust](https://github.com/BFTools3666/bifang-skills-for-rust) |
| NSH 应用、NSHM 生命周期，以及从零验证的模块用例和检索对照 | [nsh](https://github.com/BFTools3666/bifang-skills-for-nsh)。Harness 负责暂存快照与执行 |
| 各端的创建选项、模板、开发入口和打包 | 对应端的能力包。CLI 与 MCP 共用领域库的指南位于 [cli](https://github.com/BFTools3666/bifang-skills-for-cli/blob/main/.agents/skills/desktop-add-cli-adapter/references/cli-mcp-shared-core.md) |
| 提交、分支、PR 与钩子安装 | [git](https://github.com/BFTools3666/bifang-skills-for-git) |
| 版本、验收、源码发布 | [version](https://github.com/BFTools3666/bifang-skills-for-version)、[qa](https://github.com/BFTools3666/bifang-skills-for-qa)、[release](https://github.com/BFTools3666/bifang-skills-for-release) |

能力包之间按以下方式配合。

- **依赖其他包**时，在 `pack.json` 用 `requires` 或 `includes` 声明能力 ID，用 `skillResource(id, path)` 读取对方资源。`packs sync --pack <包 ID>` 会一并取得依赖包。
- **提供下游 Agent 规则**时，在 Skill 的 `references/agent-rules.json` 登记 `[{ "file": "规则.md", "satisfiedBy": ["正则"] }]`。`file` 相对该 JSON。Harness 创建、追加和接入项目时把规则写入根 `AGENTS.md`，多个成员的相同规则只写一份。既有内容匹配全部 `satisfiedBy` 时视为已有等价规则。没有等价规则需要识别时省略 `satisfiedBy`。规则对整个 Workspace 生效，只适用于部分目录时在规则正文写明路径。既有项目通过 `upgrade` 预览并补入。
- **提供任务指南**时，在 `references/task-guides.json` 登记检索词。供 `discover` 查找的词写入 `pack.json` 的 `keywords`，并同步到 Harness [能力包登记](scripts/catalog.json) 中同一包的 `keywords`，`validate --packs-dir .. --check-map` 会列出遗漏。中文检索词达到五个字时，可在更长的问法中命中，只登记核心短语。调整 NSH 检索词时，同步更新 NSH 能力包的 `test/guide-cases.mjs`。
- **调整 Rust 结构检查**时，保持 `scripts/deslop.mjs` 的文件名和 `checkDeslop` 参数稳定，Harness `push` 与 Git 钩子共用该入口。

**跨仓修改**时，先在同级目录检出相关仓库并各自执行 `branch sync`，用 `--packs-dir ..` 联调。全部暂存后再依次提交。先合并能力包，再合并依赖它的 Harness 改动。受管成员沿用锁定的能力包版本，锁定版本缺少新增的 Rust 检查脚本时，Harness 使用当前 Rust 能力包。当前包也没有时，按提示运行 `packs sync --pack rust`。

## 登记能力包

远端能力包在 [能力包登记](scripts/catalog.json) 声明 GitHub 仓库和跟踪分支。包根的 `pack.json` 包含 `schemaVersion: 1`、`id`、`title` 和 `capabilities` 数组。远端包额外声明匹配的 `repository.url` 和 `repository.branch`。每项能力声明 `id`（`<id>.<能力名>`）、`title`、`phase` 和包内 `.agents/skills/.../SKILL.md` 的 `skill` 路径。Skill 的 `name` 与目录同名，`description` 用实际触发场景说明用途。远端来源使用 GitHub 文件地址，本地包的资源使用相对路径。

| 字段 | 解析行为 |
| --- | --- |
| `phase` | 按 `prepare`、`implement`、`verify`、`deliver` 安排交接 |
| `keywords` | 可选的常用术语、别名或产品入口名称，供 `discover` 搜索 |
| `requires` | 自动加载的前置能力，排在本能力之前 |
| `includes` | 自动加载的固定随附能力，顺序由阶段和前置关系决定 |
| `requiresSelection` | 需要显式选择的前置能力，排在本能力之前 |
| `conflicts` | 组合在同一次计划中会被拒绝的能力 ID。目标包已安装时校验其 ID |

适配器声明 `projectEntry: true`，并必须同时声明 `memberSuffix`（成员目录后缀）、`workspaceLayout`（`flat` 或 `nested`）、`hooks.initialize`、`hooks.check`、`hooks.detect`；可选 `workspaceRole: "backend"`（后端成员）、`memberProjectId: true`（初始化时以成员 ID 作为项目 ID）、`supersedes`（接入扫描时本宿主命中后不再检测的适配器，例如桌面宿主覆盖其内置的 Web 前端）和相对 Skill 的 `creationForm`，提供该框架的平台选项、专属字段和适用条件；互斥能力须在两端 `pack.json` 中对称声明 `conflicts`（`validate` 会自动校验）。包级可选 `scanProbes` 声明已选成员接入扫描需要的线索（`node`、`rust`、`nsh`、`axum`、`plasmo`），所用能力包都未声明时读取全部线索；`developmentEnv` 用 `env` 和 `debug` 声明开发入口的环境变量，Harness 登记入口时写入 `workspace.json` 的 `env` 与 `debugEnv`，`debug` 的值可由宿主环境覆盖。能力可用 `addWhenDetected` 声明接入扫描发现哪些技术时自动纳入该能力，仅在成员已使用其能力包或首次自动接入时生效。可按 Cargo 二进制接入的适配器用 `cargoBinary` 声明 Cargo 依赖名、所需 `features`、源码特征 `source`（配合 `sourceRequiredWith` 时仅在存在这些依赖时检查）和 `priority`，打包能力用 `cargoBinaryOf` 指向同包适配器以复用其映射。成员后缀、布局、角色与互斥只以 `pack.json` 为准，Harness 的 `catalog.json` 仅登记同步前展示用的 `order`、`adapter`、`label` 和 `description`。Harness 在 `form create` 或 `form add` 的详情中按成员合成共用字段，按包 ID 把答案放入 `adapterOptions`。包可用 `sharedFields` 声明下列能力。

| 声明 | Harness 合成的字段 |
| --- | --- |
| `backend` | `serverMode` 和 `devBaseUrl`，沿用规则见上文前端服务模式说明。可用 `preferWorkspaceBackend: true` 把接入同 Workspace 后端设为建议值。声明 `backend` 的适配器须同时提供 `hooks.inspectBackend` 与 `hooks.renderBackend`。 |
| `primaryColor: true` | `primaryColor`，默认使用 `#5B5BD6`。 |
| `sidebarMode` | `sidebarMode`，可用 `when.capabilities` 限定适用目标。 |

包内 `fields` 只保留端侧字段并显式声明 `required`，共用字段只由 Harness 生成。初始化模块可导出只读的 `validateOptions({ options, backend, plan, identity, skillResource })`，在创建预览阶段校验端侧参数、身份与平台约束；`options` 只含端侧参数，声明 `backend` 的端另收到 Harness 规范化后的 `backend: { serverMode, baseUrls }`，端内不再解析或校验服务地址。后端适配器的 `initialize` 收到 `backendClients`。

`check` 核对实际接线，必须返回 `workspace`（技术栈与开发入口）和 `unit`（单元测试入口），由 Harness 登记启动与测试入口；可选返回 `rustCore`（宿主依赖的核心 crate 目录，迁入 `framework/` 后改用共享库）、`packageManager`（需要由该包管理器管理的项目，例如 `pnpm`）和 `ready: { version, package }`（版本读取或打包入口尚未就绪时为 `false`）。`hooks.detect` 收到扫描证据（`technologies`、`configPaths`、`cargoFacts`、`manifest`、`dependencies`、`files`），不适用时返回 `null`。

`hooks.inspectBackend({ root, plan })` 返回成员已配置的原始地址 `{ connected, baseUrls, sources }`（`sources` 为成员内相对路径），`hooks.renderBackend({ root, plan, baseUrls })` 按完整地址表返回需写入的 `[{ path, content }]`。`backend --apply` 由 Harness 统一校验地址、比对内容并原子写入，端负责自己的文件布局（例如 `.env.*`、`backend.config.json`、CSP 或网络权限）。

创建表单可用 `requirePlatformsFor` 登记必须各选一个适用平台的目标，Harness 在核对创建请求时校验。需要品牌资料的能力通过 `requires: ["ui.brand-support"]` 声明，省略 `brandSupportRoot` 时默认派发内置 `bifang` 预设，不单独询问。

版本来源通过 `hooks.version` 提供。交付能力声明 `hooks.ship` 和相对 Skill 的 `packageForm`。版本与交付 Hook 的 `stage` 参数为当次发布阶段。在 `ship` 路由中声明 `cwd`、`command` 和 `args`。原生工具生成固定路径时，通过 `artifact`、`artifacts` 或既有的 `output` 声明。支持绝对路径或相对 `cwd` 的路径，Harness 会复核已有产物在本次构建中得到更新。需要从输出中识别制品时，可在同一模块导出 `collectArtifacts({ route, stdout, stderr, buildOutput })` 返回本轮实际路径数组。要使用临时输出目录，在路由的 `buildOutputEnv` 指定以 `BIFANG_` 开头的环境变量名，Harness 将本轮目录传给该变量和收集钩子的 `buildOutput`。此时 `args` 中的独立参数 `{buildOutput}` 也会展开为该目录。支持此约定的工具可直接写入每次独立的输出位置。Harness 负责执行命令、复制文件或目录、核对摘要和运行已选制品 E2E。

提交打包时，`ship` 另收到 `source: "commit"` 与 `sourceHead`，并可返回 `prepare: { cwd, command, args }`，仅在应用预览时用于准备依赖。受管 Monorepo 的 `ship` 另收到 `workspaceRoot`。路由可声明 `workspaceInputs`，列出相对该根目录的必需文件。Harness 检查源码中的文件，在 `BIFANG_WORKSPACE_INPUTS` 中传递路径数组。实际创建二次暂存的适配器负责保留相对路径、核对文件字节，并在启动编译前报告缺失输入。

同一 `ship` 模块可导出 `verifyArtifacts({ root, route, identity, artifacts })`。`artifacts` 是待归档副本的绝对路径数组。返回的证据写入 `verification.artifacts`，抛错会中止归档。返回 `signing.status` 时，该状态同步写入清单的 `signingStatus`。

本机开发制品通过能力的 `hooks.build` 登记。模块导出 `build({ root, plan, stage })`，其中 `stage` 为 `dev`，返回含 `target`、`cwd`、`command` 和 `args` 的构建路由。它沿用上面的原生路径、临时输出和 `collectArtifacts` 契约。Harness 在 `build --local <能力 ID>` 预览及应用时读取成员已启用的能力。

初始化等 Hook 可通过 `skillResource(id, path)` 从同一计划取得前置能力的文件 URL。`omitFromDownstream` 可标记创建专用资源，组装下游工程层时跳过，用 `downstreamSkill` 指定终端项目的本地入口。

适配器可以在 `check` 返回 `workspace`，提供 `technologies` 和 `development`。开发入口声明 `id`、相对子项目根的 `cwd`、可执行文件名 `command` 和参数数组 `args`。Harness 的 Workspace 启动器使用这些入口。已登记的 NSH、Rust Server、React Web 和 Plasmo 适配器也可从其生成的开发脚本解析入口。

打包数据放在 Skill 的 `references/`，与打包指南一起安装到下游。Harness 校验 `schemaVersion: 1`、`title`、`targetPrompt`、`targets` 和 `confirmations`。每个目标提供唯一的 `value`、`label`、`workflow` 和 `guidance`。可交付制品的目标使用 `workflow: "ship"`。表单也可显示 `workflow: "project"` 的项目验收项，例如 NSH 的 TUI 交互验证。可用目标的 `requires` 声明计划中必须启用的能力，Harness 用于打包表单筛选和构建验证。`hooks.ship` 的模块可选导出 `packageTargets({ root })`，只读项目配置并返回该项目已启用的目标值数组，供受管项目的打包表单筛选。执行者按 `confirmations` 核对项目配置。创建和发布请求采用各自 Harness 表单给出的字段。

开发联调可用 `--packs-dir` 指向（`packs sync` 除外，它只从远端同步）包含 `bifang-skills-for-<id>` 检出的共同父目录。能力包自行维护实现和验证资料。`validate` 检查登记、入口和依赖顺序，并扫描 Harness 和已加载能力包的源码、模板与文档：发现任何辅助脚本或项目 `.cargo/config(.toml)` 私自修改 Rust 构建目录（`CARGO_TARGET_DIR`、`CARGO_BUILD_TARGET_DIR`、`CARGO_BUILD_BUILD_DIR`、`--target-dir`、`build.target-dir`、`build.build-dir`）时直接阻断并报错；发现 Python 脚本、依赖清单或常见调用时，命令会在标准错误输出列出文件位置，并建议清理闲置脚本及依赖，或将仍在使用的辅助脚本迁移到 Node.js 标准库（Python 警告不影响校验结果和退出码，标准输出仍可作 JSON 解析）。

`map --packs-dir ..` 展示可加载的本地能力。已撤下的能力包即使仍有同级检出或旧缓存也不会加载。发布 Markdown 地图时用 `--published` 只收录内置包和已登记的能力包。`validate --check-map` 按发布版比对 `CAPABILITIES.md`，并核对离线检索词已登记齐全，仍检查未登记的本地包。登记有变化时生成地图后复核。

```sh
node scripts/harness.mjs map --packs-dir .. --published --format markdown > CAPABILITIES.md
node scripts/harness.mjs validate --packs-dir .. --check-map
BIFANG_TEST_PACKS_DIR=.. node --test test/*.test.mjs
```

涉及工作区生成的测试使用本机 Cargo 和 rustfmt。

### NSH 从零验证

维护上游 Harness、NSH 和 Rust 源码时，正常提交即可。Agent 在改码前通过 Harness 的 `branch sync` 同步源码，成功后自动安装或更新本机 Git `pre-commit`。源码校验 `validate --packs-dir .. --check-map` 也会补装。新克隆的仓库在首次完成上述任一步骤后生效。只处理与登记的 origin 匹配的源码仓，下游项目和能力包缓存沿用各自的检查。

- **触发范围**包括 NSH 能力、模板和测试，Harness 的项目创建、知识检索与加载、依赖和运行入口，Rust 共用 Core、Cargo 与依赖检查，以及修改 NSH 说明的文档。无关提交直接跳过。
- **仅检索和加载**适用于纯 NSH 文档、Skill 的 `SKILL.md` 和参考说明、`references/task-guides.json` 知识索引。能力清单 `pack.json` 和目录 `scripts/catalog.json` 只有标题、摘要、关键词等说明字段改变时也走此流程。检查会在专用目录安装或更新 Skill 层，验证冷启动检索、按需同步、按锁定版本恢复和各角色加载。无需 NSH CLI、Cargo 或 Rust 编译器。
- **按影响范围检查**时，三个暂存区的改动合并去重。参考文档按引用它的用例选择检索词和角色，同一次加载命中的其他 Skill 一起核对。知识索引同时检查修改前后的触发词，保留组合查询和可能误命中的负例。比如只改 OTA 密钥指南时，检查应用更新与 OTA 的检索结果，并核对开发、测试和运维角色加载的相关指南。
- **复用源码和能力包**时，检查在 Harness 的 `.git/bifang-nsh-check/knowledge-cache/` 中保留各仓库最近使用的快照。提交前后核对来源、分支版本和暂存区，复用前核对缓存内容。修改已有文档时，本地能力包可直接写入已读取的暂存内容，重新核对文件与 Git 对象是否一致。文件缺失或核对失败时按锁定版本重新检出该包。验证期间发现内容变化会拦截提交。已同步目录、按需目录和项目锁定版本使用不同的清单，共用核实过的文件。冷启动检索仍使用空目录，项目日常使用的能力包缓存保持独立。
- **准备本地缓存**时，钩子首次安装会在 macOS 和 Linux 上预备 Harness 和本机已确认的配套能力包。只使用已登记仓库的 Git 对象，不执行项目脚本。提交时按实际暂存区重建变化的部分。固定分支的版本、仓库配置和清单摘要一致时复用文件清单。配置包含外部引用、分支引用已打包或版本变化时由 Git 重新解析。
- **批量验证**时，Git 按仓库批量读取改动前后的文件。钩子在同一 Node 进程中并行核对能力包的文件清单、内容和执行权限。Windows 保留 Git 检出和索引核验。每个缓存和角色独立解析适用范围，复用核实过的清单、索引和正文，逐项检索并核对加载结果。检查结束后再次核对能力包和受管层。工作线程失败、报告缺失或文件变化都会拦截提交。
- **回退到完整检索和加载**适用于无法对应到现有用例的文档、文件增删或改名、范围不明的混合说明改动。仍无需构建项目。已选用例失败会直接阻止提交。
- **全量从零回归**覆盖模板、脚本、依赖、锁文件、表单和执行配置。模板中的 Markdown、混合改动和不能确认只影响说明的变更也走全量。任一仓库暂存了这类变更，本次相关提交就需要全量检查。
- **跨仓修改**先在各仓暂存本次改动，再依次提交。检查按三个仓库的暂存区构造临时 Git 源，使用 Git 实际提供的提交索引。未暂存的修复无法替待提交内容通过检查。其余同目录能力包读取主分支提交，缺少本地源码时读取登记的远端主线。
- **并行执行**时，空模块和共享依赖各自从零建项，使用不同的包名和同一个设备 Cargo 构建目录。每个项目内按顺序执行接入、更新、移除及警告检查。配套测试同时运行。任一任务报错、异常退出或缺少结果都会拦截提交。
- **复用条件**为相同的源码树、配套能力包版本和工具环境。并行提交共享一次检查，后续提交复用最近一次成功结果。全量结果可覆盖同一快照的检索和加载，文档检查只在上次结果覆盖全部待提交差异时复用，包括相同的修改前后版本。验证失败、版本不符或检查期间输入改变会阻止提交。修复后正常提交即可重试。
- **查看结果**时，打开 Harness 源码仓的 `.git/bifang-nsh-check/last.json` 核对源码树。在同目录的 `verification/results.json`、`verification/guides.json` 和 `verification/logs/` 查看最近一次回归的结果、检索与加载记录和原始日志。临时项目会自动清理。

文档检查的 `scope` 为 `affected` 时，可在 `roles` 和 `skills` 查看角色和关联 Skill。回退时 `scope` 为 `all`，`fallback` 指明未能定位影响范围的文件或原因。用 `guides.json` 核对实际检索词和每个角色加载的文件。报告内 `cache.origins` 和 `cache.packs` 的 `reused` 与 `refreshed` 分别列出复用和重建的仓库。若发现能力包在验证中被改动，提交会被拦截。修复后重试可以复用完好的输入，检查结果须重新生成。

**排查 NSH 回归耗时**时，打开上述结果文件。`mode` 为 `knowledge` 表示仅检索和加载，为 `full` 表示全量回归。用 `timingsMs.total` 查看耗时。全量检查另有 `commands[].durationMs` 和原始日志。计时单位为毫秒。空模块、共享依赖和配套测试并行执行，各项耗时会重叠。检索与角色加载使用同一个进程，按缓存目录、锁定版本和所选能力包分别读取。每条查询仍会比较完整同步、按需同步或按项目恢复的结果。

全量回归从空缓存同步能力包并新建项目，覆盖空模块接入、更新、失败回滚、移除、共享依赖清理、官方 CLI 直接接入后的同步、TSX 调用 Rust、原生窗口及离线签名 OTA 试运行与回退。还会核对完整同步、按需同步和按项目恢复时的检索与角色加载结果，执行同一份源码的 Harness、NSH 和 Rust 相关测试。

检查保留 `nsh check -v`、`nsh build -v` 和 `nsh test -v` 的原始诊断，核对工作区与运行器的锁文件和依赖图。出现未选用补丁、意外的未使用依赖警告或 macOS 链接器的 `__eh_frame section too large` 时测试失败。对照用例故意引入一次未使用依赖，确认警告可见后恢复文件。

全量回归需具备当前运行策略指定的 NSH CLI 和桌面组件、Node.js、npm、pnpm、Rust 工具链及设备共享 Cargo 构建目录。首次下载依赖或缺少能力包时需要联网。提交检查复用 `test/nsh-remote.mjs` 的完整流程，推送不会触发云端任务。

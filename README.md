# bifang-harness

毕方 Harness 统一维护项目 SOP、门禁、角色、Git 和共用设计能力。Rust 与 React 的工程标准独立维护，各端能力包通过前置关系使用所需标准，并维护宿主接线、验证和打包。

- [工作入口](AGENTS.md)
- [角色与流程](WORKFLOWS.md)
- [能力地图](CAPABILITIES.md)
- [提取范围与对应关系](MIGRATION.md)

## 工作区能力包

把项目需要的能力包和共用标准放到 Harness 的同级目录，也可用 `--packs-dir` 指定它们的共同父目录。[能力地图](CAPABILITIES.md) 链接各包的 Skill 和打包表单。

| 项目 | 仓库 |
| --- | --- |
| Harness | [bifang-harness](https://github.com/BFTools3666/bifang-harness) |
| Go Server | [bifang-skills-for-go-server](https://github.com/BFTools3666/bifang-skills-for-go-server) |
| NSH | [bifang-skills-for-nsh](https://github.com/BFTools3666/bifang-skills-for-nsh) |
| Plasmo Extension | [bifang-skills-for-plasmo-extension](https://github.com/BFTools3666/bifang-skills-for-plasmo-extension) |
| React Web | [bifang-skills-for-react-web](https://github.com/BFTools3666/bifang-skills-for-react-web) |
| Tauri | [bifang-skills-for-tauri](https://github.com/BFTools3666/bifang-skills-for-tauri) |
| 共用 Rust | [bifang-skills-for-rust](https://github.com/BFTools3666/bifang-skills-for-rust) |
| 共用 React | [bifang-skills-for-react](https://github.com/BFTools3666/bifang-skills-for-react) |

Tauri 需要 Rust 与 React 两个共用包。NSH 的 Cargo 和 Core 使用 Rust 共用包，界面使用 NSH 自有 TSX。React Web 与 Plasmo Extension 需要 React 共用包。选择适配器后，Harness 自动加载所需标准，并在创建或升级时把适用的 Skill 装入下游工程层。

`react-web.http-service` 等已迁出的共享能力可按旧 ID 读取，能力计划与受管层使用对应的 `react.*` ID。`react-web.adapter`、`react-web.list-view`、`react-web.build` 是 Web 专用入口。需要真实 HTTP、会话或事件流时按能力地图选择对应的 `react.*` 能力。

## 角色协作

产品经理提出并澄清需求，设计人员交付可审阅的原型，项目经理把规划、原型和实施材料提交用户确认。确认后由开发人员按各端 Skill 实施，发布阶段由测试人员验收。项目经理根据测试反馈组织修正和复测。用户指定发布与构建时，运维在源码发布后按所选端的表单和指南调用打包，并收集成功生成的制品。分工和交接条件见 [角色与工作流程](WORKFLOWS.md)。

```sh
node scripts/harness.mjs load --role project-manager
node scripts/harness.mjs load --role developer --select react-web.adapter --select go-server.adapter
```

`map` 列出六个角色 ID。`plan --role <ID>` 返回角色入口和本次能力步骤，`load --role <ID>` 还返回 Skill 正文。可沿用项目的 `--selection` 和 `--focus`，从同一次加载取得角色指引和框架资源。

## 内置 Git 与共用 UI

- 含项目适配器的计划自动加载 `git.commits` 和 `git.release`。Harness 用同一套 Git 实现建立本地基线、创建源码发布标签和复核选定远端的引用。
- 共用 UI 包括主题与控件规范、数据网格，以及关于页与赞助页可复用的双语文案和本地品牌素材。适配器按需加载 `ui.foundation` 和 `ui.brand-support`。
- Logo、应用身份及多格式图标统一从 `ui.identity` 进入。项目适配器自动分发该 Skill，服务端也可以按需为调用者生成资源。图形端的资源落点和实际配置由端适配器处理。[Logo 与图标生成](.agents/skills/bifang-ui-identity/SKILL.md)
- React Web 和 Tauri 分别通过 `react-web.list-view` 和 `tauri.list-view` 提供 Mantine 列表实现与验证资料。打包入口由选定的端提供。
- 独立 Rust CLI 和 stdio MCP 的源码归档在 [deferred](deferred/README.md)，目前暂停加载。

## 查看、选择和加载

使用 Node.js 20 或更新版本。在本目录执行。脚本用标准库读取内置能力及同级以 `bifang-skills-for-` 开头的项目目录。`--packs-dir` 可指定其他外部能力包目录，内置能力始终从当前 Harness 读取。

```sh
node scripts/harness.mjs map
node scripts/harness.mjs plan --select react-web.adapter
node scripts/harness.mjs load --select tauri.single-instance --select tauri.deep-link
```

`map` 展示可选项和依赖，`plan` 输出经过检查的步骤与 Skill 路径，`load` 按相同步骤返回选定的 `SKILL.md` 正文。Skill 引用中的相对路径从对应的 Skill 或引用文件所在目录解析。

将选择交给项目时，可先用 `select` 输出 JSON 供审阅。确认后用 `--out` 创建新的项目选择文件，目录需已存在。持续维护由项目审阅并编辑该文件。

```sh
node scripts/harness.mjs select --select nsh.desktop --select nsh.web --out /path/to/project/.harness/capabilities.json
node scripts/harness.mjs plan --selection /path/to/project/.harness/capabilities.json
node scripts/harness.mjs load --selection /path/to/project/.harness/capabilities.json --focus nsh.web
```

`--focus` 从已启用的能力取子集，仍会补齐前置和固定随附。需要显式同选的能力须出现在完整选择中。已有项目的接口、目标和产品设置由原有权威配置决定，选择文件供 Harness 重放已确认的能力 ID。接线、运行和发布由对应流程与 Skill 处理。

## 下游生命周期

| 命令 | 处理结果 |
| --- | --- |
| `create --root <项目根> --request <项目.json> --selection <能力.json>` | 查看身份、接线路由和将保留的 Skill。加 `--apply` 实际创建 |
| `verify --root <项目根>` | 检查受管层和所选适配器。初始化收尾前可加 `--snapshot` 取得源码摘要 |
| `finalize --root <项目根> --evidence <证据.json>` | 复核测试和宿主证据。使用 `--apply <sha256>` 建立唯一 Git 基线 |
| `prune --root <项目根> --selection <能力.json>` | 预览裁剪不适用的受管文件 |
| `upgrade --root <项目根>` | 核对完整受管清单与适配器兼容性。首次接入已有项目加 `--adopt --selection <能力.json>` |
| `release --root <项目根> --request <发布.json>` | 从已提交的发布分支冻结版本、双语更新日志和后续动作，然后创建本地标签 |
| `ship --root <项目根>` | 从已发布的提交预览并执行该次已选打包或推送。打包由运维调用对应端的能力 |

`prune`、`upgrade`、`release` 和 `ship` 默认只预览。`--apply <sha256>` 消费本次预览摘要。`create` 的输入包括 `projectId`、`nameZh`、`nameEn`、`owner`、`targetPlatforms` 及可选的 `adapterOptions`。项目根必须为空或待创建，末段与 ID 一致。能力与模板只在所属包声明。

下游指通过 Harness 创建或接入的实际项目，位置由 `--root` 指定。受管层位于项目的 `.harness/bifang/`，六个角色和本项目适用的能力均可从 `SKILLS.md` 打开。新建项目的 `AGENTS.md` 直接链接受管入口。已有项目通过 `upgrade` 装入角色及工作流程。升级与裁剪会检查整份当前清单。发现用户修改、未知文件或适配器不一致时保留现场，按需审阅。接入已有项目后，可在该项目的 `AGENTS.md` 链接至 `.harness/bifang/SKILLS.md`。

### React Web、Plasmo Extension 与 Go Server

可分别选择 `react-web.adapter`、`plasmo-extension.adapter`、`go-server.adapter`，也可在同一次创建中组合。各自生成独立的 `<projectId>_web`、`<projectId>_extension`、`<projectId>_server` 成员，入口与开发命令在成员 README。前端使用 Node.js 24 或更新版本，各自持有 `package.json` 和锁文件。服务使用 Go 1.26 或更新版本。

```sh
node scripts/harness.mjs plan --select react-web.adapter --select go-server.adapter
node scripts/harness.mjs create --root /path/to/sample_app --request /path/to/sample_app.json \
  --select react-web.adapter --select go-server.adapter --apply
```

请求示例中的项目 ID 与目录名称一致。扩展在 `targetPlatforms` 选择 `extension` 启用双目标，或列出 `chrome-mv3`、`firefox-mv2` 中需要的目标。

```json
{
  "projectId": "sample_app",
  "nameZh": "示例应用",
  "nameEn": "Sample App",
  "owner": "Sample Team",
  "targetPlatforms": ["web", "server"],
  "adapterOptions": {
    "react-web": { "serverMode": "create" },
    "go-server": { "serverDatabase": "sqlite" }
  }
}
```

前端服务模式为 `none`、`existing` 或 `create`。同选 Go Server 时默认接入本项目服务，开发地址为 `http://127.0.0.1:8080`，也可显式覆盖。独立前端默认纯本地。已有服务须填写 `developmentBaseUrl`，正式构建使用 `releaseBaseUrl` 对应的环境配置。更多参数见 [能力地图](CAPABILITIES.md)。

源码发布读取所选适配器的版本。Web 和扩展使用成员 `package.json.version`，Go 使用合并后生产配置的 `app.version`。组合项目的所有版本须一致。交付能力为 `react-web.build`、`plasmo-extension.package` 和 `go-server.package`。

### 验证证据与发布请求

收尾证据 JSON 包含 `sourceSha256` 和 `checks`。每项使用 `capability`、`kind`、`file`（实际日志的绝对路径）、`sha256` 和 `summary`。每个初始化适配器须各有一项 `tests` 与 `native`。测试及运行结果由执行者如实确认。已有有效 Git 身份会复用，缺失时可以按 Git Skill 传入 `--fallback-username`。

发布 JSON 包含 `branch`、`channel`（`release` 或 `beta`）、`version`、`date`、`notes`、`after`。使用实际已提交的版本，日期为 `YYYY-MM-DD`，备注沿用 `featureOptimizations` 和 `bugFixes` 的中英翻译对。`after` 明确选择 `{"action":"none"}`、`{"action":"package","capability":"<ID>","target":"<目标>"}` 或 `{"action":"push","remote":"<已配置远端>"}`。

### 打包指引表单

项目选中适配器时自动带入该端打包 Skill 和表单。源能力地图和下游 `.harness/bifang/SKILLS.md` 都可打开表单。`load` 在对应能力的 `packageForm` 返回目标选项和需核对的项目设置。

```sh
node scripts/harness.mjs load --role operations --selection /path/to/project/.harness/bifang/capabilities.json \
  --focus react-web.build
```

表单标记为 `ship` 的选项目标可填入发布请求的 `after.target`，打包能力 ID 填入 `after.capability`。能力包仍按实际项目和宿主校验适用性。已登记打包动作的 `release --apply` 成功后返回 `nextRole: operations`。运维预览 `ship`，从结果读取打包指南、表单及命令，按摘要应用。成功生成制品后按所选端的指南及项目规则核对并收集。

表单标记为 `project` 的选项由包内指南指定打包入口。获准发布和构建时，先完成源码发布，再对同一版本按该端指南执行。其宿主、签名和验收要求由对应端维护。

## 登记能力包

同级目录为 `bifang-skills-for-<id>`。在包根建立 `pack.json`，包含 `schemaVersion: 1`、`id`、`title` 和 `capabilities` 数组。已发布的包可用 `repository.url`、`repository.branch` 指定 GitHub 仓库及默认分支，供源能力地图生成链接。每项能力声明 `id`（`<id>.<能力名>`）、`title`、`phase` 和包内 `.agents/skills/.../SKILL.md` 的 `skill` 路径。

| 字段 | 解析行为 |
| --- | --- |
| `phase` | 按 `prepare`、`implement`、`verify`、`deliver` 安排交接 |
| `requires` | 自动加载的前置能力，排在本能力之前 |
| `includes` | 自动加载的固定随附能力，顺序由阶段和前置关系决定 |
| `requiresSelection` | 需要显式选择的前置能力，排在本能力之前 |
| `conflicts` | 组合在同一次计划中会被拒绝的能力 ID。目标包已安装时校验其 ID |

适配器可声明 `projectEntry: true` 和 `hooks.initialize`、`hooks.check`。版本来源通过 `hooks.version`。各端适配器通过 `includes` 带入交付能力，交付能力登记 `hooks.ship` 和相对其 Skill 的 `packageForm` 路径。Hook 路径由能力包维护，可用 `omitFromDownstream` 裁掉一次性资源，用 `downstreamSkill` 指定终端项目的本地入口。

表单放在打包 Skill 的 `references/`，与打包指南一起安装到下游。JSON 包含 `schemaVersion: 1`、`title`、`targetPrompt`、`targets` 和 `confirmations`。每个目标提供唯一的 `value`、`label`、`workflow`（`ship` 或 `project`）和 `guidance`。表单的 `confirmations` 供执行者填写或核对项目设置，发布请求仍使用原有字段。

能力包自行维护实现和验证资料。`validate` 检查登记、入口和依赖顺序。登记有变化时生成地图后复核。

```sh
node scripts/harness.mjs map --format markdown > CAPABILITIES.md
node scripts/harness.mjs validate --check-map
node --test test/harness.test.mjs
node --test test/lifecycle.test.mjs test/nsh-adapter.test.mjs
```

涉及工作区生成的测试使用本机 Cargo 和 rustfmt。

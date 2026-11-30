# 角色与工作流程

产品经理 → 设计人员 → 项目经理 → 开发人员 → 测试人员 → 运维人员。

当前 Agent 默认依次承担相应职责，交接时沿用目标项目和已确认的范围、资料及证据。接手进行中的任务时，从最后一个有证据的阶段继续。

Harness 是下游 Monorepo 的主入口。它维护角色、交接、门禁、通用表单、工程记录、Git、Logo 和跨平台设计，通过能力地图把工作分派给独立 Git 仓库中的 Skill。共用问法由 Harness 按成员合成，后端等配置按成员分别确认。各端提供可用能力、平台限制、宿主接线、验证、版本读取及打包入口。Rust 与 React 共用包提供跨宿主实现标准。Harness 源码维护和下游项目按各自入口确定验证范围。 [阶段与门禁](https://github.com/BFTools3666/bifang-harness/blob/main/README.md#阶段与门禁)

| 角色 | 工作 | 交接内容 |
| --- | --- | --- |
| [产品经理](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-role-product-manager/SKILL.md) | 提出、分析并澄清需求。 | 产品规划、范围、优先级和验收标准 |
| [设计人员](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-role-designer/SKILL.md) | 结合当前项目制作可供人审阅的原型，核对适用设计规范。 | 原型、主要流程、关键状态和规范依据 |
| [项目经理](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-role-project-manager/SKILL.md) | 统筹需求、设计、实施和发布准备，把关用户评审并协调返工。 | Plan、适用的接口文档和 ADR、用户确认记录 |
| [开发人员](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-role-developer/SKILL.md) | 按确认的方案调用各端 Skill 完成全栈实现。 | 变更、对应 Skill、开发验证及待验项 |
| [测试人员](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-role-tester/SKILL.md) | 运行单元测试，以及本次发布选定的适用检查。 | 测试报告、证据、缺陷和未覆盖范围 |
| [运维人员](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-role-operations/SKILL.md) | 在用户明确指定发布和构建后，按所选端的表单和指南调用打包，收集成功生成的制品。 | 最终位置、制品清单、完整性和适用验证证据 |

## 表单问询

创建项目、追加子项目、创建空 Workspace、发布和打包时，先复用已确认的输入，按表单顺序和前置条件每轮只问一个尚未回答的适用字段。等待用户有效答复后再进入下一项。当次 E2E 和语义审查各占一项。收齐输入后，将完整请求交给用户核对。 [表单 Skill](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-workflow-forms/SKILL.md)

## 评审与迭代

1. 产品经理交出规划后，设计人员用原型说明实际用法。涉及界面的工作提供可查看或交互的原型。涉及服务或集成的工作可以用流程、调用样例和关键状态供用户审阅。
2. 项目经理汇总规划、原型、业务规则、接口合同、数据结构、兼容要求及适用的迁移方案，用 `workflow.records` 生成带项目范围的 Plan 和 ADR，向用户提交可打开的材料和待定事项。前后端、扩展与服务、原生与前端等独立消费边界按同一接口合同交接。
3. 用户确认当前版本的评审材料后进入编码。项目经理记录确认对应的范围和材料版本，并随 Plan 交给开发。已有的明确确认覆盖同一范围和材料时可直接复用。
4. 在下游 `test` 阶段，项目经理把验收标准、实现和已有证据交给测试。发布时一起交接选定的 E2E 和语义审查。阻断问题由项目经理协调修正和复测。范围内修正沿用确认，需求、原型、接口或关键方案变化时更新受影响材料并重新取得确认。
5. 依据本次已选门禁进入交付。源码发布和构建均获授权时，源码发布成功后交运维调用打包。推送或交付制品前完成对应门禁。

## 项目创建

1. 用户说「创建项目」时，从 `form create --workspace-members` 开始，新建一个包含所选成员的 Workspace。用户指定已有下游 Workspace，或继续之前已为同一请求创建 Workspace 的流程时，用 `form add --workspace-members` 并复用已确认的答案。仅在用户明确要求创建空 Workspace 时，用 `form workspace` 和 `create --empty-workspace`。名称尚未确认时问「您要创建的项目名称叫什么？」。保留用户提供的展示名，用户只给中文名时主动译为英文，沿用已提供的英文名。单独确认保存位置。新建 Workspace 选择已有项目之外的最终目录，追加成员选择 Harness 源码工程之外的已有下游 Workspace。路径各级目录均不得含中文。
2. 根据英文名拟定 `snake_case` 项目标识作为成员命名前缀，沿用已有的有效标识。补译缺失的展示名，在最终汇总中核对双语名称及项目标识。确认负责人后，用 `--phase capabilities` 一次展示 Harness 当前可创建的开发能力，说明每项能创建什么，让用户一次选择一项或多项，并复用已有明确选择。用户询问可提供哪些功能时，直接展示这份能力清单。互斥约束按单个成员检查，Tauri 与 NSH 可在同一 Workspace 分别创建。
3. 对所选包和能力分别去重。用 `packs sync` 重复传 `--pack` 同步各包及前置包。将返回的缓存路径传给 `--cache-dir`，按成员用 `load` 读取 Skill。用完整选择及 `--workspace-members` 读取创建表单。展示各端可用的起步能力，收齐适用的平台和适配设置，复用用户主动提供的用途及需求。
4. 用 `--phase logo` 进入 `ui.identity`。以已确认的双语名称、设计规划和用户提供的信息为依据，分别生成三张不同的正方形 PNG，按 `candidate-1` 至 `candidate-3` 的顺序在同一轮展示原图。用户选择一张或要求重新生成。包括 Go 服务在内的实际成员共用本批选中的母版。图像生成能力不可用时，等待恢复后才进入汇总。创建空 Workspace 跳过 Logo 阶段。
5. 用户选定 Logo 后，用 `--phase review` 生成一份创建请求。`adapterPlatforms` 按包 ID 记录各成员的平台，`logoCandidates` 按编号记录三张图片路径，`logoMaster` 记录选中的同一路径。把选择和 Workspace 目录传给 `create --workspace-members` 或 `add --workspace-members` 核对。以「创建项目」为标题向用户展示完整汇总、Workspace 路径和各成员的实际目录。用户确认后，用命令返回的 Workspace 绝对路径作为 `--root`，沿用其余参数并加 `--apply`。
6. 六个角色和适用的 Harness 工程规则随各成员的能力计划安装。新 Workspace 提供统一 Git、开发、调试和测试入口。应用后核对各端的实际入口、选中母版的摘要、根层成员目录和 `workspace.json` 的成员登记。业务核心和业务测试用语言原生库放在根 `framework/`，应用通过依赖声明中的相对路径引用。项目设置、版本和接口以各成员自身配置为准。
7. 在 `dev` 用 `verify` 验证接线，再从 Workspace 根用 `finalize --project <ID>` 提交所选成员的初始化基线。一次登记多个新成员时同批指定尚未提交登记的成员。已有测试和宿主证据可用 `verify --snapshot` 绑定源码后附上。

## 按需安装与工程层升级

下游升级用 `upgrade`，首次接入既有项目用 `upgrade --adopt`。独立项目整体下移成为 Workspace 成员，原路径作为 Workspace 入口。已有成员按原目录升级。项目经理核对扫描证据、迁移路径、Git 状态、能力选择、业务库拆分与文件变更，把 Plan 提交给用户确认。已有项目可先接入工作流和适用的 Skill。追加能力用 `--select` 或 `--selection`，业务库迁移用 `--framework-plan`。收到该版 Plan 的确认后按摘要应用。

开发人员从 `verification` 核对清单、Skill 与打包表单入口、适配器接线和共享库引用。校验失败时 Harness 回退本次目录和文件改动，项目经理按失败项安排修正。产品验证沿用当前阶段。新建项目按项目创建流程评审，Harness 源码维护按本仓入口评审。步骤见 [按需安装与升级](https://github.com/BFTools3666/bifang-harness/blob/main/README.md#按需安装与升级)。

## 日常变更

1. 通过 `scope --root <Workspace> --project <ID>` 确认本轮成员，跨项目变更重复传入 `--project`。按评审与迭代流程准备并确认本轮材料。沿用成员的正常运行入口、约束及现有用户修改。
2. 用 `load --root <Workspace> --project <ID> --role developer` 为所选成员加载已确认的 Skill。需要聚焦时用 `--focus` 取当次入口及其前置。追加能力时走对应成员的 `upgrade`。共享库变更按实际消费方确定项目范围。
3. `dev` 可延后单元测试和宿主验收，交接时写明待验证项。进入 `test` 时用 Harness `test` 对所选成员执行单元测试。需要推送时按 Git 工作流预览并应用。长期决策和已经验证的用户可感知变化按 `workflow.records` 记录。

## 专项验证

从项目事实确定受影响行为和目标环境，依照同一份计划查找专项验证入口。保留测试选择器、结果、运行环境和适用制品身份。分别捕捉启用结果、禁用结果和有风险的失败路径。编译或静态检查的结果按其实际证据报告。

## 交付

从 `form release` 读取 `beta` 或 `release` 的字段，对当次 E2E 和语义审查分别确认，并记录已有证据、原因与风险。用 `form package` 核对适用目标。更新版本及镜像后，用 `version --stage <阶段> --expect <版本>` 复核，从干净的源码分支用 `release` 冻结门禁选择、双语更新日志和后续动作。仅本地发布时，先执行单元测试和已选 E2E，再提交发布元数据和创建标签。

预览并应用 `ship` 时，Harness 复核标签和摘要，运行单元测试。推送动作在已选 E2E 完成后更新显式选定的远端并复读引用。打包动作通过 `nextRole: operations` 交给运维，构建完成后执行已选制品 E2E，再核对和收集。表单指向项目入口时，按该次发布规则完成单元测试，在已发布的源码上调用包内指南，并在交付前完成已选门禁。

## 交接

记录真实项目根、本轮范围、交出和接收的角色、结果及未完成项。随交接提供文档或制品位置、确认记录、现有证据和待验证范围。

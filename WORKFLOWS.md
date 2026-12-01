# 角色与工作流程

产品经理 → 设计人员 → 项目经理 → 开发人员 → 测试人员 → 运维人员。

当前 Agent 默认依次承担相应职责，交接时沿用目标项目和已确认的范围、资料及证据。接手进行中的任务时，从最后一个有证据的阶段继续。

Harness 是下游 Monorepo 的主入口。它维护角色、交接、门禁、通用表单、工程记录、Logo 和跨平台设计，通过能力地图调用独立能力包。共用 Git 包负责仓库操作，共用版本包负责按合并历史计算版本和校验镜像，Harness 编排对应的命令与门禁。通用问法由 Harness 按成员合成，后端等配置按成员分别确认。各端提供可用能力、平台限制、宿主接线、验证、版本读取及原生打包命令。Harness 统一运行构建、收集制品和生成清单。Rust 与 React 共用包提供跨宿主实现标准。Harness 源码维护和下游项目按各自入口确定验证范围。 [阶段与门禁](https://github.com/BFTools3666/bifang-harness/blob/main/README.md#阶段与门禁)

| 角色 | 工作 | 交接内容 |
| --- | --- | --- |
| [产品经理](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-role-product-manager/SKILL.md) | 提出、分析并澄清需求。 | 产品规划、范围、优先级和验收标准 |
| [设计人员](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-role-designer/SKILL.md) | 结合当前项目制作可供人审阅的原型，核对适用设计规范。 | 原型、主要流程、关键状态和规范依据 |
| [项目经理](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-role-project-manager/SKILL.md) | 统筹需求、设计、实施和发布准备，把关用户评审并协调返工。 | Plan、适用的接口文档和 ADR、用户确认记录 |
| [开发人员](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-role-developer/SKILL.md) | 按确认的方案调用各端 Skill 完成下游项目的全栈实现、工作分支推送建 PR，并调用内置发布能力决定提交分支与打 tag。 | 变更、对应 Skill、开发验证、PR/发布标签及待验项 |
| [测试人员](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-role-tester/SKILL.md) | 运行单元测试，以及本次发布选定的适用检查。 | 测试报告、证据、缺陷和未覆盖范围 |
| [运维人员](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-role-operations/SKILL.md) | 在用户明确指定发布和构建后，通过 Harness `build` 构建所选目标，交付已归档制品及清单。 | 最终位置、制品清单、完整性和适用验证证据 |

## 表单问询

创建项目、追加子项目、创建空 Workspace、发布和打包时，先复用已确认的输入，按表单顺序和前置条件每轮只问一个尚未回答的适用字段，收到有效答复后再继续。Workspace 发布或构建时，直接采用用户指定的成员或「全部」。未指定时列出登记成员，供用户一次多选。仅支持单选的界面接受一条包含多个编号、名称或 ID 的回复。E2E 和语义审查合成一个门禁问题，复用当次已回答的部分，一次补齐其余选择并应用于本次所选成员。收齐输入后，将完整请求交给用户核对。 [表单 Skill](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-workflow-forms/SKILL.md)

## 评审与迭代

1. 产品经理交出规划后，设计人员用原型说明实际用法。涉及界面的工作提供可查看或交互的原型。涉及服务或集成的工作可以用流程、调用样例和关键状态供用户审阅。
2. 项目经理汇总规划、原型、业务规则、接口合同、数据结构、兼容要求及适用的迁移方案，用 `workflow.records` 生成带项目范围的 Plan 和 ADR，向用户提交可打开的材料和待定事项。前后端、扩展与服务、原生与前端等独立消费边界按同一接口合同交接。
3. 用户确认当前版本的评审材料后进入编码。项目经理记录确认对应的范围和材料版本，并随 Plan 交给开发。已有的明确确认覆盖同一范围和材料时可直接复用。
4. 在下游 `test` 阶段，项目经理把验收标准、实现和已有证据交给测试。发布时一起交接选定的 E2E 和语义审查。阻断问题由项目经理协调修正和复测。范围内修正沿用确认，需求、原型、接口或关键方案变化时更新受影响材料并重新取得确认。
5. 依据本次已选门禁进入交付。源码发布和构建均获授权时，源码发布成功后交运维通过 Harness 构建并归档。推送或交付制品前完成对应门禁。

## 项目创建

1. 产品经理按 [表单 Skill](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-workflow-forms/SKILL.md) 启动 `form create --workspace-members`（新建 Workspace）或 `form add --workspace-members`（追加已有 Workspace），按单问制先确认展示名（名称尚未确认时问「您要创建的项目名称叫什么？」）、外部不含中文的保存位置、负责人及 `--phase capabilities` 多选开发能力；仅用户明确要求空 Workspace 时走 `form workspace` 与 `create --empty-workspace`（初始化空根 Git 仓库，首个提交在追加成员并 `finalize` 后建立，跳过 Logo）。
2. 对所选能力包去重后执行 `packs sync --pack <包 ID>`（会自动带入内置的 `git`、`version`、`release` 远端包；本地联调可用 `--packs-dir <共同父目录>`）。按成员 `load` Skill 并读取 `--workspace-members --phase details` 补齐各端目标、平台与适配参数。互斥约束按单个成员检查，同一 Workspace 可同时创建 Tauri 和 NSH。服务端地址按 [表单 Skill](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-workflow-forms/SKILL.md) 的 Workspace 共用规则配置。Git、版本管理与发布流程均为默认内置项，初始化表单不再询问。
3. 设计人员通过 `--phase logo` 与 `ui.identity` 同轮展示三张正方形 PNG 候选供用户选定或重做；图像生成不可用或用户未选定时停在 Logo 阶段。
4. 项目经理通过 `--phase review` 生成创建请求，运行 `create --workspace-members` 或 `add --workspace-members` 预览校验（全量适配器在预览期校验选项、URL 与平台），以「创建项目」向用户展示完整汇总、Workspace 路径与各成员实际路径；获用户明确确认后，将返回的绝对路径作为 `--root` 加 `--apply` 执行创建，并核对根层成员目录、入口、Logo 摘要与 `workspace.json` 登记。
5. 开发人员接手已创建的成员（业务核心与业务测试放在根 `framework/`），在 `dev` 阶段用 `verify` 校验接线，再通过 `finalize --root <Workspace> --project <ID>` 提交初始化基线；已有测试或宿主证据可通过 `verify --snapshot` 绑定源码后附上，`dev` 阶段允许延后单测与宿主验收。

## 按需安装与工程层升级

下游升级用 `upgrade`，首次接入既有项目用 `upgrade --adopt`。追加可选能力用 `--select` 或 `--selection`，移除不再需要的可选能力用 `--deselect`（核心适配器及仍被依赖的能力不可移除），业务库迁移用 `--framework-plan`。独立项目整体下移成为 Workspace 成员，原路径作为 Workspace 入口；已有成员按原目录升级。

当用户说「检查更新」时，使用 `self-update`（[自检更新 Skill](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-workflow-self-update/SKILL.md)）统一检查上游 Harness 工程与各 Skills 能力包是否有更新；存在安全可更新项时凭预览摘要加 `--apply <sha256>` 完成快进替换、同步能力包并检查与更新指定现有项目的受管层和 Workspace 运行脚本。

项目经理核对扫描证据、迁移路径、Git 状态、能力增删、业务库拆分与文件变更，把 Markdown/JSON Plan 提交给用户确认，收到确认后按摘要执行 `--apply`。开发人员从 `verification` 核对清单、Skill 与打包表单入口、适配器接线和共享库引用；首次通过 `upgrade --adopt` 接入的成员在核对完成后由开发人员执行 `finalize` 建立或纳入基线。校验失败时 Harness 回退本次目录和文件改动，项目经理按失败项安排修正。步骤见 [按需安装与升级](https://github.com/BFTools3666/bifang-harness/blob/main/README.md#按需安装与升级)。

## 日常变更

1. 项目经理与开发人员通过 `scope --root <Workspace> --project <ID>` 确认本轮成员，跨项目变更重复传入 `--project`，共享库变更按实际消费方确定范围；按评审与迭代流程确认本轮 Plan、原型与接口合同。
2. 开发人员先把请求归为新需求（`feature`）、Bug 修复（`fixed`）或重构（`reconstructor`），用 `branch start` 建分支并拉取远端主分支。仅咨询时直接答复。用 `load --root <Workspace> --project <ID> --role developer [--focus <能力 ID>]` 按需加载已确认的 Skill 完成实施，沿用成员正常运行入口与现有用户修改；需要调整能力时由项目经理走对应成员的 `upgrade`。
3. `dev` 可延后单元测试和宿主验收，交接时写明待验证项。进入 `test` 或下游分支 `push` 前，开发人员须通过 `harness.mjs test` 跑通非空单元测试。下游项目的非空远端禁止直推 `main`/`master`，由 `push` 将当前工作分支推送至远端并自动创建（或更新）描述本次改动内容的 PR。进入正式验收或发布门禁时交由测试人员执行验收并输出报告。长期决策和已验证的用户可感知变化由项目经理按 `workflow.records` 记录。
4. 并行修改同一事项时，各分支分别新增工程记录，在 `refs` 中引用共同依据或要修订的旧记录。PR 描述可链接本次事项的 Plan、适用 ADR、ChangeLog 及验证结果。两项工作涉及同一接口时，评审人同时核对两份记录中的行为约定，必要时验证两项改动组合后的场景。

用户提出清理分支时，开发人员加载 `git.cleanup`，通过 `branch clean` 查看可删除的本地和远端分支及保留原因，按当前预览摘要应用。

## 专项验证

从项目事实确定受影响行为和目标环境，依照同一份计划查找专项验证入口。保留测试选择器、结果、运行环境和适用制品身份。分别捕捉启用结果、禁用结果和有风险的失败路径。编译或静态检查的结果按其实际证据报告。

## 交付

通过 `load --select release.workflow` 进入内置发布与交付 Skill。项目范围、角色及通用阶段门禁由 Harness 提供，**发布流程由开发人员调用**，从已合并的主分支发布到本次选定的渠道并打标签。

1. **开发人员**用 `form release --root <Workspace>` 或 `form package --root <Workspace>` 读取本轮表单，对每个已选成员传入一个 `--project <ID>`。项目经理核对发布范围，将本次共用的门禁选择交给测试人员。测试人员按成员执行单元测试和已选检查，语义审查证据绑定该成员的发布源码提交。开发人员核对各成员的版本和适用打包目标，并为每个成员单独执行后续的 `release` 和对应交付步骤。
2. 开发人员用 `version --next --root <Workspace> --project <ID> --stage <阶段>` 核对上次标签、变更类别和预计版本，并在干净的 `main` 或 `master` 上预览 `release`。核对目标渠道（`test`、`beta` 或 `release`）、标签和 `release.recordsArchive` 的成员归档路径、记录数与摘要。应用后，在同一发布提交中写入项目版本、镜像、归档、双语更新日志和发布上下文，快进本地渠道分支并打标签。当 `after.action === "none"` 时，在打标签前完成单元测试和已选 E2E。
3. 当 `after.action === "package"` 时，`release --apply` 返回 `nextRole: operations` 交接运维人员。运维预览 `build` 后按摘要应用。已有流程的 `ship` 对该打包动作使用相同的预览和摘要。Harness 复核标签与共享库，执行单元测试及原生打包命令，收集本轮制品并在副本上运行已选 E2E。运维按端指南检查交付物，从 `artifacts` 与 `manifest` 取得最终路径和清单。当 `after.action === "push"` 时，由开发人员预览并应用 `ship`，在单元测试和已选 E2E 通过后将目标发布分支与标签推送到远端并复读远端引用（远端只接收本次渠道与标签）。可构建目标仍锁定在旧版 `project` 入口时，在源码发布前按预览及确认流程升级对应成员。NSH TUI 仅提供交互验收。

Monorepo 成员使用集中状态目录时，发布提交记录根目录下的 `.harness/projects/<ID>/release-context.json` 及成员的 `release-notes.json`。复核和恢复发布时使用对应标签中该成员的实际布局。

## 交接

记录真实项目根、本轮范围、交出和接收的角色、结果及未完成项。随交接提供文档或制品位置、确认记录、现有证据和待验证范围。

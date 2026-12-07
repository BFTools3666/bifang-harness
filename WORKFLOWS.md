# 角色与工作流程

产品经理 → 设计人员 → 项目经理 → 开发人员 → 测试人员 → 运维人员。

当前 Agent 默认依次承担相应职责，交接时沿用目标项目和已确认的范围、资料及证据。接手进行中的任务时，从最后一个有证据的阶段继续。

Harness 是下游 Monorepo 的主入口。它维护角色、交接、门禁、通用表单、工程记录、Logo 和跨平台设计，通过能力地图调用独立能力包。共用 Git 包负责仓库操作，共用版本包负责按合并历史计算版本和校验镜像，Harness 编排对应的命令与门禁。通用问法由 Harness 按成员合成，后端等配置按成员分别确认。各端提供可用能力、平台限制、宿主接线、验证、版本读取及原生打包命令。Harness 统一运行构建、收集制品和生成清单。Rust 与 React 共用包提供跨宿主实现标准。Harness 源码维护和下游项目按各自入口确定验证范围。 [阶段与门禁](https://github.com/BFTools3666/bifang-harness/blob/main/README.md#阶段与门禁)

| 角色 | 工作 | 交接内容 |
| --- | --- | --- |
| [产品经理](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-role-product-manager/SKILL.md) | 提出、分析并澄清需求。 | 产品规划、范围、优先级和验收标准 |
| [设计人员](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-role-designer/SKILL.md) | 结合当前项目制作可供人审阅的原型，核对适用设计规范。 | 原型、主要流程、关键状态和规范依据 |
| [项目经理](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-role-project-manager/SKILL.md) | 统筹需求、设计、实施和发布准备，把关用户评审并协调返工。 | Plan、适用的接口文档和 ADR、用户确认记录 |
| [开发人员](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-role-developer/SKILL.md) | 按确认的方案调用各端 Skill 完成下游实现，推送工作分支并创建 PR，发布远端主分支源码。 | 变更、对应 Skill、开发验证、PR 或发布标签及待验项 |
| [测试人员](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-role-tester/SKILL.md) | 运行单元测试，以及本次发布选定的适用检查。 | 测试报告、证据、缺陷和未覆盖范围 |
| [运维人员](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-role-operations/SKILL.md) | 在用户明确要求打包时，从已发布标签或指定 Git 提交构建所选目标，交付制品及清单。 | 最终位置、制品清单、完整性和适用验证证据 |

## 表单问询

创建项目、追加子项目、创建空 Workspace、发布和打包时，先复用已确认的输入，按表单顺序和前置条件每轮只问一个尚未回答的适用字段，收到有效答复后再继续。Workspace 发布或构建时，直接采用用户指定的成员或「全部」。未指定时列出登记成员，供用户一次多选。仅支持单选的界面接受一条包含多个编号、名称或 ID 的回复。发布时把 E2E 和语义审查合成一个门禁问题，复用当次已回答的部分，一次补齐其余选择并应用于本次所选成员。按对应表单要求核对请求。用户已经明确要求发布且本次输入齐全时，核对预览后直接执行。 [表单 Skill](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-workflow-forms/SKILL.md)

Workspace 构建先用 `form package` 确定范围，用户已指定本地提交时带上 `--commit <SHA> --stage release`。范围待定时只问无默认项的成员多选题，等答复后按选定顺序逐成员读取表单。若当前成员有多个适用的打包目标，只展示该成员的 `targets` 多选项，等答复后进入下一成员。唯一适用目标直接采用，缺少适用目标时报告对应成员及阻塞原因。只复用用户已明确关联到该成员的目标选择，用户选择「全部」时覆盖所有登记成员。

## 评审与迭代

1. 产品经理交出规划后，设计人员用原型说明实际用法。涉及界面的工作提供可查看或交互的原型。涉及服务或集成的工作可以用流程、调用样例和关键状态供用户审阅。
2. 项目经理汇总规划、原型、业务规则、接口合同、数据结构、兼容要求及适用的迁移方案，用 `workflow.records` 生成带项目范围的 Plan 和 ADR，向用户提交可打开的材料和待定事项。前后端、扩展与服务、原生与前端等独立消费边界按同一接口合同交接。
3. 用户确认当前版本的评审材料后进入编码。项目经理记录确认对应的范围和材料版本，并随 Plan 交给开发。已有的明确确认覆盖同一范围和材料时可直接复用。
4. 在下游 `test` 阶段，项目经理把验收标准、实现和已有证据交给测试。发布时一起交接选定的 E2E 和语义审查。阻断问题由项目经理协调修正和复测。发布过程中需要修改源码时，按交付流程提交修复 PR。范围内修正沿用确认，需求、原型、接口或关键方案变化时更新受影响材料并重新取得确认。
5. 依据本次已选门禁进入交付。用户明确要求打包时，交运维通过 Harness 从已发布标签或指定 Git 提交构建并归档。推送或交付制品前完成对应门禁。

### 按业务加载知识

项目经理、开发人员和测试人员先从用户需求、项目现状和已确认的 Plan 提炼本轮的业务动作、部署形态、数据和依赖。对 Rust Server 成员，将本轮确定涉及的业务写成简短描述，随 `load --root <Workspace> --project <ID> --task <业务描述>` 读取对应参考。独立项目直接指定项目根。范围变化时重新加载。描述采用业务本身的用词，省略已排除的选型和尚未采用的设想。

Agent 逐项将本轮业务事实与返回的 `taskGuides` 对照，结合项目现有代码判断适用规则。未覆盖的事实可改用明确的业务描述重新检索，或从成员适配器的场景表直接读取相近主题。知识读取由 Agent 完成，用户就业务、接口和配置决策提供输入。需要新增部署依赖、启停运行能力或改变接口合同的事项按现有 Plan 和工程层升级流程处理。

## 项目创建

1. 产品经理按 [表单 Skill](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-workflow-forms/SKILL.md) 启动 `form create --workspace-members`（新建 Workspace）或 `form add --workspace-members`（追加已有 Workspace），按单问制先确认展示名（名称尚未确认时问「您要创建的项目名称叫什么？」）、外部不含中文的保存位置、负责人及 `--phase capabilities` 多选开发能力；仅用户明确要求空 Workspace 时走 `form workspace` 与 `create --empty-workspace`（初始化空根 Git 仓库，首个提交在追加成员并 `finalize` 后建立，跳过 Logo）。
2. 对所选能力包去重后执行 `packs sync --pack <包 ID>`（会自动带入内置的 `git`、`version`、`release` 远端包；本地联调可用 `--packs-dir <共同父目录>`）。按成员 `load` Skill 并读取 `--workspace-members --phase details` 补齐各端目标、平台与适配参数。互斥约束按单个成员检查，同一 Workspace 可同时创建 Tauri 和 NSH。服务端地址按 [表单 Skill](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-workflow-forms/SKILL.md) 的 Workspace 共用规则配置。Git、版本管理与发布流程均为默认内置项，初始化表单不再询问。
3. 设计人员通过 `--phase logo` 与 `ui.identity` 同轮展示三张正方形 PNG 候选供用户选定或重做；图像生成不可用或用户未选定时停在 Logo 阶段。
4. 项目经理通过 `--phase review` 生成创建请求，运行 `create --workspace-members` 或 `add --workspace-members` 预览校验（全量适配器在预览期校验选项、URL 与平台），以「创建项目」向用户展示完整汇总、Workspace 路径与各成员实际路径；获用户明确确认后，将返回的绝对路径作为 `--root` 加 `--apply` 执行创建，并核对根层成员目录、入口、Logo 摘要与 `workspace.json` 登记。
5. 开发人员接手已创建的成员（业务核心与业务测试放在根 `framework/`），在 `dev` 阶段用 `verify` 校验接线，再通过 `finalize --root <Workspace> --project <ID>` 提交初始化基线；已有测试或宿主证据可通过 `verify --snapshot` 绑定源码后附上，`dev` 阶段允许延后单测与宿主验收。

下游 `AGENTS.md` 只在 Workspace 根生成。各成员遵循根文件的共用规则，从其受管层加载适用的能力 Skill。项目特有的规则在根文件中按适用路径维护。

## 按需安装与工程层升级

下游升级用 `upgrade`，首次接入既有项目用 `upgrade --adopt`。追加可选能力用 `--select` 或 `--selection`，移除不再需要的可选能力用 `--deselect`（核心适配器及仍被依赖的能力不可移除），业务库迁移用 `--framework-plan`。独立项目整体下移成为 Workspace 成员，原路径作为 Workspace 入口；已有成员按原目录升级。

接入、升级和自更新时，Plan 一并列出所选成员的 Agent 规则迁移。保留根文件已有内容，按适用路径合入成员规则。相同内容合写并保留全部适用路径，规则内的相对路径仍按原目录理解。根规则写入并核对后，清理成员中已迁移的文件及其大小写变体。失败时随升级回退。

当用户说「更新Harness」（兼容「更新 Harness」「检查更新」）时，使用 `self-update`（[更新 Harness Skill](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-workflow-self-update/SKILL.md)）检查上游 Harness 工程版本与各 Skills 能力包；存在安全可更新项时凭预览摘要加 `--apply <sha256>` 完成快进替换、将全部 Skills 同步至与上游一致并更新指定现有项目的受管层和 Workspace 运行脚本。随后依据更新后的 Skills 与门禁检查项目结构、各类脚本合规性（清理/转换不合规脚本、消除私自修改 Rust 构建目录的脚本或配置）以及文件位置与引用关系；全部整改并通过校验后，由新版升级 Skill 运行 `self-update --recheck` 完成二次复检，方算升级完成。

项目经理核对扫描证据、迁移路径、Git 状态、能力增删、业务库拆分与文件变更，把 Markdown/JSON Plan 提交给用户确认，收到确认后按摘要执行 `--apply`。开发人员从 `verification` 核对清单、Skill 与打包表单入口、适配器接线和共享库引用；首次通过 `upgrade --adopt` 接入的成员在核对完成后由开发人员执行 `finalize` 建立或纳入基线。校验失败时 Harness 回退本次目录和文件改动，项目经理按失败项安排修正。步骤见 [按需安装与升级](https://github.com/BFTools3666/bifang-harness/blob/main/README.md#按需安装与升级)。

## 日常变更

1. 项目经理与开发人员通过 `scope --root <Workspace> --project <ID>` 确认本轮成员，跨项目变更重复传入 `--project`，共享库变更按实际消费方确定范围；按评审与迭代流程确认本轮 Plan、原型与接口合同。
2. 开发人员先把请求归为新需求（`feature`）、Bug 修复（`fixed`）或重构（`reconstructor`），用 `branch start` 创建所需的工作分支。每轮改动源码前，通过 `branch sync --root <Workspace 或项目根>` 获取最新远端 `main` 或 `master` 并合入当前分支。接续已有分支时也要重新执行，Monorepo 中多个成员共享一次同步，分仓 Workspace 按成员分别同步。若远端不可达、非空远端缺少主线、工作区有改动且需要合并，或合并失败，先处理并复检。无远端或远端已确认为空时，仅可继续首次初始化。仅咨询时直接答复。门禁通过后用 `load --root <Workspace> --project <ID> --role developer [--focus <能力 ID>]` 按需加载已确认的 Skill 完成实施，沿用成员正常运行入口与现有用户修改。需要调整能力时由项目经理走对应成员的 `upgrade`。
3. `dev` 可延后单元测试和宿主验收，交接时写明待验证项。用户说「提交」时，开发人员只提交本轮变更，已有本轮提交则直接沿用，再执行 `push`。通过单元测试后推送工作分支，创建或更新面向远端主分支的 PR，并交付提交 SHA 和 PR 链接。明确要求「仅本地提交」时，交付本地提交后结束。下游非空远端的 `main` 与 `master` 通过 PR 合入代码。正式验收及发布门禁由测试人员执行并输出报告。长期决策和已验证的用户可感知变化由项目经理按 `workflow.records` 记录。
4. 并行修改同一事项时，各分支分别新增工程记录，在 `refs` 中引用共同依据或要修订的旧记录。PR 描述可链接本次事项的 Plan、适用 ADR、ChangeLog 及验证结果。两项工作涉及同一接口时，评审人同时核对两份记录中的行为约定，必要时验证两项改动组合后的场景。

用户提出清理分支时，开发人员加载 `git.cleanup`，通过 `branch clean` 查看可删除的本地和远端分支及保留原因，按当前预览摘要应用。

## 专项验证

从项目事实确定受影响行为和目标环境，依照同一份计划查找专项验证入口。保留测试选择器、结果、运行环境和适用制品身份。分别捕捉启用结果、禁用结果和有风险的失败路径。编译或静态检查的结果按其实际证据报告。

## 数据库迁移

1. **核对工程规则。** 从目标成员和 Workspace 的现行规则、迁移或部署流程、脚本配置及本次授权确定适用条件。逐项核对备份、数据库方言、版本兼容性、环境隔离和生产执行授权。把条件告知用户时，凡称为强制门禁，均附具体文件、行号和条款内容。助手选择的工具、安装方式、执行地点和候选环境标为可替换方案。项目明确要求精确版本或限制执行地点时，引用对应条款并按其核验。
2. **先查已有验证资源。** 在本次授权范围内，优先核查现有云端隔离副本、测试库、可恢复备份和远程执行环境，核对资源是否可用并获准用于本次迁移。若要求先核对备份，在实际演练前完成核对，核对期间仍可盘点候选环境。按实际待发布的 SQL（含迁移工具生成的 SQL）、目标库版本和配置，判断候选环境的方言、隔离和版本是否满足要求。关注本次 SQL 用到的语法、扩展或会影响结果的版本差异。有精确版本要求时比对实际数据库版本。执行地点按规则和可用资源确定，符合要求的远程副本可用于演练。
3. **记录证据。** 按同一待执行迁移记录以下两项状态及可复核证据。备份已核对时继续推进尚待验证的演练。
   - **备份证据**包括与生产目标匹配的实例标识、备份对应的时间点和可恢复性证据，例如已核实的恢复记录或服务方提供的可恢复状态。
   - **演练证据**包括隔离环境的实例、方言、实际版本和兼容性依据，实际执行的待发布迁移标识及结果，迁移后的结构或数据断言，以及适用时的历史迁移记录。恢复备份形成隔离副本后，实际运行待发布的迁移并记录演练结果。
4. **复核后按授权执行。** 使用 `node scripts/harness.mjs migration check --root <包含规则文件的仓库根> --request <证据 JSON 文件>` 复核规则出处和证据状态。该命令只检查提交的记录。生产变更按项目既有入口，在适用门禁满足且本次授权覆盖目标实例和迁移时执行。源码发布和打包各自沿用其授权。 [检查请求格式](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-workflow-stages/references/database-migration-check.md)
5. **处理不可用的路径。** 某条路径不可用时，继续检查授权范围内的替代资源，可以先尝试另一台符合要求的远程副本或从已确认可恢复的备份准备隔离环境。可用副本有与本次 SQL 相关的版本差异时，记录具体语句或特性、生产与候选版本和兼容性缺口。所有授权路径仍无法满足适用门禁时，报告缺失证据、对应条款和继续所需的最小条件，按门禁暂停生产执行。

## 交付

开发人员通过 `load --select release.workflow` 加载发布 Skill。Harness 提供项目范围、角色及通用阶段门禁。

1. 用 `form release --root <Workspace>` 读取源码发布表单，对每个已选成员传入一个 `--project <ID>`。项目经理核对发布范围，将本次共用的门禁选择交给测试人员。测试人员按成员执行单元测试和已选源码检查，语义审查证据绑定实际被审查的提交。
2. 逐个预览成员的 `release`，核对最新远端 `main` 或 `master` 的提交、目标渠道（`test`、`beta` 或 `release`）和标签。使用摘要执行发布。检查通过后将同一源码提交同步到本地和远端的目标渠道及标签，复核引用后交付发布结果。
3. 发布检查发现必须修改源码时，从最新远端主分支分出 `fixed`。改动源码前在该分支用 `branch sync` 同步本次发布所选的主线，修复、复测并提交后直接用 `push` 推送和创建 PR。将 PR 链接及复测结果交给用户，本次发布结束。用户合并 PR 后重新运行发布流程，重新拉取和检查最新远端主分支。
4. 仅在用户明确要求打包时，运维按表单顺序确认成员和各自的目标。标签打包按每个选定目标分别用 `build` 预览并凭摘要执行。用户选定本地提交时，用 `--commit <SHA> --stage release` 为本批绑定同一源码和阶段。批量请求按每个成员、能力与目标的组合填写一项。Harness 复核源码及共享库，运行单元测试和原生打包，收集本轮制品并在副本上运行能力验收和已选制品 E2E。运维按端指南验收，从 `artifacts` 和 `manifest` 取得最终路径及清单。

## 交接

记录真实项目根、本轮范围、交出和接收的角色、结果及未完成项。随交接提供文档或制品位置、确认记录、现有证据和待验证范围。

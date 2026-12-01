---
name: bifang-workflow-forms
description: 读取毕方 Harness 的创建、发布或打包表单，复用已确认值，每轮只询问一个适用字段，收齐后核对并执行对应流程。
---

# Harness 表单

`form` 返回供 Agent 和集成读取的完整 JSON 定义。`interaction.mode` 为 `one-question-per-turn`，适用于 `workspace`、`add`、`create`、`release` 和 `package`。

1. 先复用用户已明确提供的答案和项目配置中已确定的事实。按表单顺序及前置条件找出下一项，略过不适用的字段。每轮只问一个字段，仅呈现该字段的适用选项。使用问询工具时，一次调用只提交一个问题。
2. 等用户回答并记录有效值，再按最新答案和项目状态判断下一项。回答有歧义时，继续澄清当前字段。默认值可以作为建议，用户未回复或选项仅被预选时继续等待明确答复。
3. 一个多选字段可在同一轮呈现该字段的选项，用户可一次选择多项。工具仅支持单选时，在对话中列出当前可选项，接受编号或名称的组合。字段包含空选项默认值时，说明空选项会生成什么。
4. 收齐本轮适用输入后，汇总当前请求，请用户核对，再按对应生命周期应用。

## 创建表单

1. 用户说「创建项目」时用 `form create --workspace-members`，新建一个包含所选成员的 Workspace。用户指定已有下游 Workspace，或继续之前已为同一请求创建 Workspace 的流程时，用 `form add --workspace-members`，沿用已确认的名称、位置和其他信息。各创建阶段沿用 `--workspace-members`。仅在用户明确要求创建空 Workspace 时，用 `form workspace` 和 `create --empty-workspace`。名称尚未确认时，先问「您要创建的项目名称叫什么？」。保留用户提供的展示名，沿用已有英文名，只有中文名时由助手译成英文。
2. 下一项单独确认用户提供的保存位置。根据英文名建议小写连字符的 Workspace 目录名，并拟定衍生各成员 ID 的 `snake_case` 基础标识。沿用用户已提供的有效标识。新 Workspace 的最终目录须位于已有项目之外。若用户只提供上级目录，把建议的目录名接在其下，用 `--root` 传完整路径。追加子项目填写 Harness 源码工程之外的已有下游 Workspace。路径的各级目录均不得含中文。若用户提供的目录含中文，请其另选保存位置。创建项目在位置确认后继续按 `--phase base` 询问尚未确认的负责人，补译缺失的展示名，在最终汇总中核对双语名和基础标识。空 Workspace 在 `--request` JSON 中用 `name` 保存展示名、用 `nameEn` 保存英文名，以「创建空 Workspace」为标题向用户核对两个名称和实际路径。
3. 身份、位置和负责人确认后，读取 `--phase capabilities`。用同一个问题展示当前所有可创建的开发能力及每项能创建什么，让用户选择一项或多项。工具仅支持单选时，在对话中列出全部选项，接受编号或名称的组合，例如「1、3、5」。用户询问能提供哪些功能时，按该表单直接展示能力清单。复用用户已经明确选择的能力。各选项的 `value` 即适配器能力 ID，直接作为 `--select` 传入。每项对应一个独立的 Workspace 成员，互斥约束在同步能力包后按成员检查。Tauri 和 NSH 可在同一 Workspace 分别创建。
4. 合并各选项的 `pack` 和 `selection`，分别去重。按表单返回的来源说明运行 `packs sync`，对每个能力包传一个 `--pack <包 ID>`（内置的 `git`、`version`、`release` 远端包会自动同步，初始化表单不再询问），后续调用使用返回的 `cache` 路径作为 `--cache-dir`（本地联调时可传 `--packs-dir <共同父目录>`）。对每项能力传一个 `--select <能力 ID>`。先分别用 `load` 读取每个成员所需的 Skill，再用完整选择及 `--workspace-members --phase details` 读取所有选中适配器的 `forms`。展示实际可选的起步能力，收集适用的平台和适配参数。项目用途和需求只复用用户主动提供的内容。选了 NSH 时，根据适配器表单确认至少一个目标。把已选的 NSH 目标和其他能力型选项加入 `--select`，加载所选 Skill 后用更新的选择读取详情。React Web 直接展示表单提供的空白页面和可选能力。

   Harness 将共用的后端来源、API 地址、主色和桌面侧栏问题合成到适用成员的表单。每次问询明确当前成员，答案写入 `adapterOptions[包 ID]`。`when.capabilities` 满足数组中**任一**已选能力即适用；`when.answers` 及单个 `requiredWhen` 对象内多个键须**同时**满足，每个键的值数组内任一匹配即可；多个 `requiredWhen` 对象之间满足**任一**即必填。`base` 阶段标有 `derived: true` 的 `projectId` 与 `nameEn` 由助手自动推导，无需单独提问。Tauri 与 NSH 需要品牌资料时默认直接使用内置毕方预设（`"bifang"`），不单独询问；仅在用户主动提供含 `brand-support-profile.json` 的本地已确认目录时覆盖 `brandSupportRoot`。同一 Workspace 的服务端地址（无论 `dev`、`test`、`beta`、`release`）在 NSH、Tauri、Web、Extension 等各端之间只需配置一次：接入本次或当前 Workspace 已有的后端成员时，开发地址默认直接使用已有配置或 `http://127.0.0.1:8080`，无需询问；接入已有后端且 Workspace 尚未配置该阶段地址时仅询问一次 `devBaseUrl`，同批其他端与后续新增端默认直接沿用已配置的地址，不再重复询问，除非用户明确要求更换。尚未配置的 `test`、`beta`、`release` 阶段地址延迟到后续发布时统一配置一次，创建时不询问。各端提供的 `notes` 用来说明限制和后续接入。

   同一 Workspace 中已登记的后端成员（例如 Go 服务）可在 `form add --workspace-members --root <Workspace> --phase details` 直接识别并作为同 Workspace 后端复用，同时自动带出该 Workspace 已配置的 `dev`/`test`/`beta`/`release` 服务地址（`workspaceBackend`）。若用户随后决定同批新建 Go 服务，补上 `--select go-server.adapter` 并沿用已经确认的答案。使用远端缓存时，重新运行 `packs sync`，传入原有的全部 `--pack` 并加上 `--pack go-server`，改用新返回的 `cache` 路径。
5. 详细表单给出 `requirePlatformsFor` 时，为其中每个已选目标填写至少一个适用平台。仅有一个适用平台时直接填入。Tauri 与 NSH 的品牌资料默认直接使用内置毕方预设，不单独询问。收齐后用 `--phase logo` 和 `load --select ui.identity` 进入 Logo 阶段。按已确认的双语项目身份和设计规划，结合用户主动提供的用途、需求和品牌视觉偏好，用图像生成能力分别生成三张正方形 PNG 候选。把图片保存在目标目录之外，在同一轮按原编号展示三张完整预览，请用户选一张或重新生成。单个 Go 服务也经过这一阶段。同批成员共用选中的母版。图像生成不可用时，说明阻塞并等待。
6. 收到用户的 Logo 选择后，沿用同一能力选择和缓存路径读取 `--phase review`，汇总双语名称、身份、框架、平台、能力、适配设置、Logo 及用户已主动提供的用途或需求。按 `request.fields` 在 Workspace 目标目录之外写入一份供 `--request` 使用的创建 JSON。`projectId` 填基础标识。所选适配器由 `--select` 决定，请求中不再重复填写；用 `adapterPlatforms` 以各所选适配器的包 ID 为键填写对应的平台数组。按包 ID 把适配参数写入 `adapterOptions`。能力选择通过 `--select` 或 `--selection` 传入。`purpose` 和 `requirements` 均可省略，省略用途时 Harness 以各端所选开发能力名称登记。用 `logoCandidates` 按 `candidate-1`、`candidate-2`、`candidate-3` 记录三张图片的路径，把选中的同一路径填入 `logoMaster`。Workspace 目录通过 `--root` 传入。
7. 运行 `create --workspace-members` 或 `add --workspace-members` 核对请求，以「创建项目」为标题向用户展示完整汇总、Workspace 路径和各成员的实际路径。用户确认后，把命令返回的 Workspace 绝对路径用作 `--root`，沿用其余参数并加 `--apply`。执行后核对根层成员目录、各端实际入口及 `workspace.json` 的登记，并在 `dev` 阶段交由开发人员执行 `verify` 与 `finalize` 建立初始化基线。

## 发布与打包表单

- 从 `release.workflow` 读取发布专用流程。在 Workspace 根运行 `form release --root <Workspace>` 或 `form package --root <Workspace>`。用户已指定成员时，每个成员传一个 `--project <ID>`。明确指定「全部」时采用全部登记成员。范围未指定时，展示表单列出的已有成员，等用户一次多选。仅支持单选的界面在对话中接受一条包含多个编号、名称或 ID 的回复。按所选范围重新读取表单。
- 发布时，把 E2E 和语义审查合成一个问题，请用户一次选定启用的检查（也可明确均跳过）。本次已回答其中一项时，只询问剩余选择。将两个独立的启用值分别写入每个所选成员的发布请求，本轮后续打包沿用这次回答。每个成员按 `workflow.stages` 执行已选检查，语义审查证据绑定该成员的发布源码提交。
- 独立项目用 `form release --root <项目根>` 读取发布字段和后续动作。发布请求中的来源填实际检出的 `main` 或 `master`，目标分支随选定的 `test`、`beta` 或 `release` 渠道确定。每个项目用 `version --next --root <项目根> --stage <阶段>` 读取预计版本，发布请求可省略 `version`，并按所选动作收集对应字段。若表单返回 `workspaceBackend` 且目标阶段服务地址已在当前 Workspace 配置，直接沿用该地址不再重复询问；首次配置或用户要求更换时，用 `backend --root <Workspace> --stage <阶段> --url <地址> --apply` 一次同步到 Workspace 及所有已接入后端的端。
- 用 `form package --root <项目根>` 读取共用确认项和所选端提供的目标及核对项。复用已确认的阶段、版本、成员、目标以及 `workspaceBackend` 中已配置的阶段服务地址。确定目标后，用共用项核对宿主、适用架构、输出位置和交付用途，再按该端检查实际格式、签名、配置与制品。独立打包时，若所选入口涉及 E2E 或语义审查，将适用且尚未确认的开关合成一个问题，本批成员沿用同一组答案。每个所选成员分别把适用的 `ship` 目标写入发布请求。源码发布后，使用 Harness `build` 预览并按摘要执行构建和收集，从 `artifacts` 和 `manifest` 读取最终交付位置。
- 需要当前工作树的开发制品时，从打包表单的 `localBuilds` 选择已启用的能力，通过 `build --local <能力 ID>` 预览并按摘要应用。
- 需要发布制品，但表单为空（`forms: []`）或缺少适用的 `ship` 目标时，报告对应成员及缺少的目标。若旧版能力仍将可构建目标标为 `project`，用 `upgrade` 预览成员升级，经用户确认后应用并重读表单。NSH 的 `tui` 供终端交互验证，目前没有通用制品。

Harness 维护问询顺序、共用字段和请求结构。各端声明适用约束、配置、原生构建命令及制品识别规则。Harness 统一执行构建和归档。 [生命周期入口](https://github.com/BFTools3666/bifang-harness/blob/main/README.md#下游生命周期)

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
3. 身份、位置和负责人确认后，读取 `--phase capabilities`。用同一个问题展示当前所有可创建的开发能力及每项能创建什么，让用户选择一项或多项。工具仅支持单选时，在对话中列出全部选项，接受编号或名称的组合，例如「1、3、5」。用户询问能提供哪些功能时，按该表单直接展示能力清单。复用用户已经明确选择的能力。用各选项的 `value` 记录选择，用 `framework` 记录适配器 ID。各框架对应一个独立的 Workspace 成员，互斥约束按成员检查。Tauri 和 NSH 可在同一 Workspace 分别创建。
4. 合并各选项的 `pack` 和 `selection`，分别去重。运行 `packs sync`，对每个能力包传一个 `--pack <包 ID>`。后续调用使用返回的 `cache` 路径作为 `--cache-dir`，对每项能力传一个 `--select <能力 ID>`。先分别用 `load` 读取每个成员所需的 Skill，再用完整选择及 `--workspace-members --phase details` 读取所有选中适配器的 `forms`。展示实际可选的起步能力，收集适用的平台和适配参数。项目用途和需求只复用用户主动提供的内容。选了 NSH 时，根据适配器表单确认至少一个目标。把已选的 NSH 目标和其他能力型选项加入 `--select`，加载所选 Skill 后用更新的选择读取详情。React Web 直接展示表单提供的空白页面和可选能力。

   Harness 将共用的后端来源、API 地址、主色和桌面侧栏问题合成到适用成员的表单。每次问询明确当前成员，答案写入 `adapterOptions[包 ID]`。`when.capabilities` 满足数组中**任一**已选能力即适用；`when.answers` 及单个 `requiredWhen` 对象内多个键须**同时**满足，每个键的值数组内任一匹配即可；多个 `requiredWhen` 对象之间满足**任一**即必填。`base` 阶段标有 `derived: true` 的 `projectId` 与 `nameEn` 由助手自动推导，无需单独提问。Tauri 与 NSH 需要品牌资料时默认直接使用内置毕方预设（`"bifang"`），不单独询问；仅在用户主动提供含 `brand-support-profile.json` 的本地已确认目录时覆盖 `brandSupportRoot`。客户端接入本次创建的 Go 后端时，开发 API 地址直接使用 `http://127.0.0.1:8080`，无需询问；仅接入已有后端时询问 `devBaseUrl`。`test`、`beta`、`release` 阶段地址延迟到后续发布时补全，创建时不询问。各端提供的 `notes` 用来说明限制和后续接入。

   已登记的后端按已有后端接入。若用户随后决定同批新建 Go 服务，重新运行 `packs sync`，传入原有的全部 `--pack` 并加上 `--pack go-server`。改用新返回的 `cache` 路径，补上 `--select go-server.adapter`，沿用已经确认的答案。
5. 详细表单给出 `requirePlatformsFor` 时，为其中每个已选目标填写至少一个适用平台。仅有一个适用平台时直接填入。Tauri 与 NSH 的品牌资料默认直接使用内置毕方预设，不单独询问。收齐后用 `--phase logo` 和 `load --select ui.identity` 进入 Logo 阶段。按已确认的双语项目身份和设计规划，结合用户主动提供的用途、需求和品牌视觉偏好，用图像生成能力分别生成三张正方形 PNG 候选。把图片保存在目标目录之外，在同一轮按原编号展示三张完整预览，请用户选一张或重新生成。单个 Go 服务也经过这一阶段。同批成员共用选中的母版。图像生成不可用时，说明阻塞并等待。
6. 收到用户的 Logo 选择后，沿用同一能力选择和缓存路径读取 `--phase review`，汇总双语名称、身份、框架、平台、能力、适配设置、Logo 及用户已主动提供的用途或需求。按 `request.fields` 在 Workspace 目标目录之外写入一份供 `--request` 使用的创建 JSON。`projectId` 填基础标识。用 `frameworks` 记录所选项目适配器 ID，用 `adapterPlatforms` 以各所选适配器的包 ID 为键填写对应的平台数组。按包 ID 把适配参数写入 `adapterOptions`。能力选择通过 `--select` 或 `--selection` 传入。`purpose` 和 `requirements` 均可省略，省略用途时 Harness 以各端所选开发能力名称登记。用 `logoCandidates` 按 `candidate-1`、`candidate-2`、`candidate-3` 记录三张图片的路径，把选中的同一路径填入 `logoMaster`。Workspace 目录通过 `--root` 传入。
7. 运行 `create --workspace-members` 或 `add --workspace-members` 核对请求，以「创建项目」为标题向用户展示完整汇总、Workspace 路径和各成员的实际路径。用户确认后，把命令返回的 Workspace 绝对路径用作 `--root`，沿用其余参数并加 `--apply`。执行后核对根层成员目录、各端实际入口及 `workspace.json` 的登记，并在 `dev` 阶段交由开发人员执行 `verify` 与 `finalize` 建立初始化基线。

## 发布与打包表单

- 已有项目用 `form release --root <项目根>` 读取发布字段与适用的后续动作。当次 E2E 与语义审查各为一项，分别询问缺失的选择并记录答案。选择语义审查时按 `workflow.stages` 绑定证据。用 `version --root <项目根> --stage <阶段>` 核对版本，并按所选动作收集对应字段。
- 用 `form package --root <项目根>` 读取共用确认项和所选端提供的目标及核对项。复用已确认的阶段、版本、成员及目标。确定目标后，用共用项核对宿主、适用架构、输出位置和交付用途，再按该端检查实际格式、签名、配置与制品。`ship` 目标可用于发布请求，`project` 目标按包内项目入口交付。

Harness 维护问询顺序、共用字段和请求结构。各端声明适用约束与端侧选项，负责实际生成、配置、验证和打包。 [生命周期入口](https://github.com/BFTools3666/bifang-harness/blob/main/README.md#下游生命周期)

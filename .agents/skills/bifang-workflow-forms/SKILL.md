---
name: bifang-workflow-forms
description: 读取毕方 Harness 的创建、发布或打包表单，复用已确认值，每轮只询问一个适用字段，收齐后用对应预览复核。
---

# Harness 表单

`form` 返回供 Agent 和集成读取的完整 JSON 定义。`interaction.mode` 为 `one-question-per-turn`，适用于 `workspace`、`add`、`create`、`release` 和 `package`。

1. 先复用用户已明确提供的答案和项目配置中已确定的事实。按表单顺序及前置条件找出下一项，略过不适用的字段。每轮只问一个字段，仅呈现该字段的适用选项。使用问询工具时，一次调用只提交一个问题。
2. 等用户回答并记录有效值，再按最新答案和项目状态判断下一项。回答有歧义时，继续澄清当前字段。默认值可以作为建议，用户未回复或选项仅被预选时继续等待明确答复。
3. 一个多选字段可在同一轮呈现该字段的选项，用户可一次选择多项。工具仅支持单选时，创建能力字段用下方的清单问法。其他多选字段可逐轮询问各选项是否选用，再核对所选集合。
4. 收齐本轮适用输入后，汇总当前请求和对应预览，请用户核对，再按对应生命周期应用。

## 创建表单

1. 新建空 Workspace 用 `form workspace`，创建独立项目用 `form create`，追加子项目用 `form add`。名称尚未确认时，先问「您要创建的项目名称叫什么？」。保留用户提供的展示名，沿用已有英文名，只有中文名时由助手译成英文。
2. 下一项单独确认用户提供的保存位置。空 Workspace 根据英文名建议小写、以连字符分隔的目录名，例如「毕方测试项目」可用 `bifang-test-project`。独立项目和子项目根据英文名拟定 `snake_case` 项目标识，沿用用户已提供的有效标识。新建 Workspace 或独立项目填写已有项目之外的最终目录。若用户只提供上级目录，把建议的英文目录名接在其下，用 `--root` 传完整路径供预览确认。追加子项目填写 Harness 源码工程之外的已有下游 Workspace。路径的各级目录均不得含中文。若用户提供的目录含中文，请其另选保存位置。空 Workspace 在 `--request` JSON 中用 `name` 保存展示名、用 `nameEn` 保存英文名，预览时展示两个名称和实际路径。独立项目和子项目继续用默认阶段 `--phase base` 确认负责人，补译缺失的展示名，在最终汇总中核对双语名和项目标识。
3. 身份、位置和负责人确认后，读取 `--phase capabilities`。用同一个问题展示当前所有可创建的开发能力及每项能创建什么，让用户选择一项或多项。工具仅支持单选时，在对话中列出全部选项，接受编号或名称的组合，例如「1、3、5」。用户询问能提供哪些功能时，按该表单直接展示能力清单。复用用户已经明确选择的能力。用各选项的 `value` 记录选择，用 `framework` 记录适配器 ID，按 `conflicts` 核对组合。Tauri 和 NSH 在同一项目中互斥。两者都需要时，可以分别创建同一 Workspace 的两个成员。
4. 合并各选项的 `pack` 和 `selection`，分别去重。运行 `packs sync`，对每个能力包传一个 `--pack <包 ID>`。后续调用使用返回的 `cache` 路径作为 `--cache-dir`，对每项能力传一个 `--select <能力 ID>`。先用 `load` 读取 Skill，再用 `--phase details` 读取所有选中适配器的 `forms`。按该阶段的字段逐项补齐成员用途、需求与验收条件以及各端适用的平台、能力和适配参数。复用已有答案，需求与验收条件可跳过。选了 NSH 时，根据适配器表单确认至少一个 NSH 目标，复用已经选定的目标。把目标的 `nsh.desktop`、`nsh.mobile`、`nsh.web` 或 `nsh.tui` 加入能力选择，再用更新后的选择读取详情。React Web 或 Plasmo 若与后端同时创建，继续确认各自的服务接线方式。若稍后才确认同次新建后端，重新运行 `packs sync`，传入原有的全部 `--pack` 并加上 `--pack go-server`。改用新返回的 `cache` 路径，补上 `--select go-server.adapter`，沿用已经确认的答案。
5. 详细表单给出 `requirePlatformsFor` 时，为其中每个已选目标确认至少一个适用平台。按 `brandSupportRoot` 的必答标记取得品牌资料。收齐后沿用能力选择和缓存路径读取 `--phase logo`，用 `load --select ui.identity` 读取 Logo Skill，创建 Logo 或沿用已确认的母版。需要为桌面应用挑选时，按该 Skill 展示候选。将确认的 PNG 母版保存到项目目标目录之外。
6. 沿用同一能力选择和缓存路径读取 `--phase review`，汇总双语名称、身份、用途、需求、框架、平台、能力、适配设置和 Logo。按 `request.fields` 在项目目标目录之外写入一份供 `--request` 使用的创建 JSON。用 `frameworks` 记录所选项目适配器 ID，用 `targetPlatforms` 合并各适配器适用的已选平台并去重，按包 ID 把适配参数写入 `adapterOptions`。能力选择通过 `--select` 或 `--selection` 传入，需求问题写入 `requirements`，确认后的母版路径写入 `logoMaster`，保存目录通过 `--root` 传入。旧单框架请求可继续使用 `framework`。
7. 运行 `create` 或 `add` 预览并向用户展示完整汇总和实际创建目录。用户确认后，取 `create` 预览的 `root` 或 `add` 预览的 `workspace` 绝对路径作为 `--root`，沿用其余参数并加 `--apply`。追加成员的最终目录是所选 Workspace 下的 `<projectId>`。

## 发布与打包表单

- 已有项目用 `form release --root <项目根>` 读取发布字段与适用的后续动作。当次 E2E 与语义审查各为一项，分别询问缺失的选择并记录答案。选择语义审查时按 `workflow.stages` 绑定证据。用 `version --root <项目根> --stage <阶段>` 核对版本，并按所选动作收集对应字段。
- 用 `form package --root <项目根>` 读取所选端提供的目标及核对项。提供项目目标识别的能力包会筛选出项目已启用的目标。`ship` 目标可用于发布请求，`project` 目标按包内项目入口交付。确定目标后再核对构建宿主是否适用。

Harness 维护表单的收集次序、通用字段和请求结构，各框架提供并核对自己的具体选项。 [生命周期入口](https://github.com/BFTools3666/bifang-harness/blob/main/README.md#下游生命周期)

---
name: bifang-workflow-forms
description: 读取毕方 Harness 的创建、发布或打包表单，复用已确认值，每轮只询问一个适用字段，收齐后用对应预览复核。
---

# Harness 表单

`form` 返回供 Agent 和集成读取的完整 JSON 定义。`interaction.mode` 为 `one-question-per-turn`，适用于 `workspace`、`add`、`create`、`release` 和 `package`。

1. 先复用用户已明确提供的答案和项目配置中已确定的事实。按表单顺序及前置条件找出下一项，略过不适用的字段。每轮只问一个字段，仅呈现该字段的适用选项。使用问询工具时，一次调用只提交一个问题。
2. 等用户回答并记录有效值，再按最新答案和项目状态判断下一项。回答有歧义时，继续澄清当前字段。默认值可以作为建议，用户未回复或选项仅被预选时继续等待明确答复。
3. 一个多选字段可在同一轮呈现该字段的选项，用户可一次选择多项。工具仅支持单选时，逐轮询问各选项是否选用，再核对所选集合。
4. 收齐本轮适用输入后，汇总当前请求和对应预览，请用户核对，再按对应生命周期应用。

- 新建 Workspace、创建独立项目、追加子项目分别用 `form workspace`、`form create`、`form add`。名称尚未确认时，先问「您要创建的项目名称叫什么？」。保留用户提供的展示名，沿用已有英文名，只有中文名时由助手译成英文。按英文名为 Workspace 建议小写、以连字符分隔的目录名，例如 `bifang-test-project`。独立项目和子项目根据英文名拟定 `snake_case` 项目标识，沿用用户已提供的有效标识，在最终汇总中核对双语名称和项目标识。下一项单独确认用户提供的保存位置。目录为必答项，无默认值，可复用用户已明确提供的路径。新建 Workspace 或独立项目填写已有项目之外的最终目录。若用户只提供上级目录，把建议的英文目录名接在该目录下。追加子项目填写 Harness 源码工程之外的已有下游 Workspace 目录。路径各级目录均不得含中文。用户提供的目录含中文时，请其另选位置。
- 创建表单的 `root` 通过 `cliOption` 指定 `--root`，只作为命令行参数传入。新建 Workspace 时，在 `--request` JSON 中用 `name` 保存展示名、用 `nameEn` 保存英文名。收齐信息后先运行 `create` 或 `add` 预览，展示名称和实际创建目录。用户确认后，取 `create` 预览的 `root` 或 `add` 预览的 `workspace` 绝对路径作为 `--root`，沿用其余参数并加 `--apply`。追加成员时，预览中的最终目录为所选 Workspace 下的 `<projectId>`。
- 选定项目框架后用 `form create --select <能力 ID>` 或 `form add --select <能力 ID>` 读取它提供的 `forms`，按已有答案和条件收集目标平台、能力、适配参数及需求问题。能力选择写入 `--select` 或 `--selection`，框架参数写入 `adapterOptions`，需求问题写入 `requirements`。已确认的 Logo 和品牌资料从通用字段进入。
- 已有项目用 `form release --root <项目根>` 读取发布字段与适用的后续动作。当次 E2E 与语义审查各为一项，分别询问缺失的选择并记录答案。选择语义审查时按 `workflow.stages` 绑定证据。用 `version --root <项目根> --stage <阶段>` 核对版本，并按所选动作收集对应字段。
- 用 `form package --root <项目根>` 读取所选端提供的目标及核对项。`ship` 目标可用于发布请求，`project` 目标按包内项目入口交付。适配器结合项目已启用目标和实际宿主验证适用性。

Harness 维护表单的收集次序、通用字段和请求结构，各框架提供并核对自己的具体选项。 [生命周期入口](https://github.com/BFTools3666/bifang-harness/blob/main/README.md#下游生命周期)

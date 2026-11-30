---
name: bifang-workflow-forms
description: 读取毕方 Harness 的创建、发布或打包表单，复用已确认值，按固定字段顺序收集适用输入并用对应预览复核。
---

# Harness 表单

- 新建 Workspace 用 `form workspace` 取得名称字段。追加成员时用 `form add` 读取身份、用途、需求、资料和框架选择。选定框架后用 `form add --select <能力 ID>` 读取它提供的 `forms`，按已有答案和条件收集目标平台、能力、适配参数及需求问题。能力选择写入 `--select` 或 `--selection`，框架参数写入 `adapterOptions`，需求问题写入 `requirements`。已确认的 Logo 和品牌资料从通用字段进入。
- 已有项目用 `form release --root <项目根>` 读取发布字段与适用的后续动作。分别记录当次 E2E 与语义审查选择，复用本次已确认的答案。选择语义审查时按 `workflow.stages` 绑定证据。用 `version --root <项目根> --stage <阶段>` 核对版本，并按所选动作收集对应字段。
- 用 `form package --root <项目根>` 读取所选端提供的目标及核对项。`ship` 目标可用于发布请求，`project` 目标按包内项目入口交付。适配器结合项目已启用目标和实际宿主验证适用性。

提交给用户核对当前请求和本次预览，按对应生命周期应用。Harness 维护表单的收集次序、通用字段和请求结构，各框架提供并核对自己的具体选项。CLI 和聊天可呈现同一份字段与选项。 [生命周期入口](https://github.com/BFTools3666/bifang-harness/blob/main/README.md#下游生命周期)

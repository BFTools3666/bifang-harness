---
name: bifang-workflow-records
description: 在毕方 Workspace 中为指定子项目生成实施 Plan、ADR 和 ChangeLog，记录评审材料、工程决策及用户可见变更。
---

# Workspace 工程记录

从 Workspace 的 `workspace.json` 确认本次涉及的所有项目 ID。项目经理依据需求、原型和接口合同准备 Plan。已有评审确认时记录确认版本、范围和出处。形成有长期影响的决策时记录 ADR。验收发现实际用户可见变化时，补充 ChangeLog，写明变化的场景和适用项目。

从 Harness 检出目录运行主入口预览记录，复用相同请求加 `--apply` 创建文件。多项目变更重复传入 `--project`。记录 ID 在该类目录中唯一。内容变更时审阅现有的 Markdown 并按当前事项更新。相同请求重试会保留已有文件。

```sh
node scripts/harness.mjs record plan --root <Workspace> --project <项目ID> --request <JSON>
```

请求共用字段为 `schemaVersion: 1`、`id`（小写字母、数字和短线）、`title`（单行标题）和 `date`（`YYYY-MM-DD`）。按记录类型增加字段。

| 类型 | Workspace 路径 | 字段 |
| --- | --- | --- |
| `plan` | `docs/work_plan/<id>.md` | `goal` 是目标，`steps` 和 `verification` 是非空文字列表，`review` 可记录已取得的确认 |
| `adr` | `docs/adr/<id>.md` | `context`、`decision` 和 `consequences` 是必填文字，`alternatives` 可列出评估过的方案 |
| `changelog` | `docs/changelog/<id>.md` | `changes` 是非空文字列表，`verification` 可列出实际验证证据 |

由实际评审、决策和验收触发对应记录。产品发版时从已核对的用户可见变化编写双语发布条目，继续通过 `release` 维护各项目用于交付的 `release-notes.json`。

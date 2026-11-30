---
name: bifang-workflow-records
description: 在毕方 Workspace 中为指定子项目生成实施 Plan、ADR 和 ChangeLog，记录评审材料、工程决策及用户可见变更。
---

# Workspace 工程记录

从 Workspace 的 `workspace.json` 确认本次涉及的所有项目 ID。项目经理依据需求、原型和接口合同准备 Plan。已有评审确认时记录确认版本、范围和出处。形成有长期影响的决策时记录 ADR。验收发现实际用户可见变化时，补充 ChangeLog，写明变化的场景和适用项目。

从 Harness 检出目录运行主入口预览记录，复用相同请求和预览返回的 `timestamp`（通过请求字段或 `--timestamp`）加 `--apply` 创建文件；若未指定 `timestamp`，脚本会自动附加当前本地时间的 14 位 `YYYYMMDDHHmmss` 后缀，便于按时间获取最新文档并区分不同版本。多项目变更重复传入 `--project`。同一时间戳的文件已存在且内容不同时拒绝覆盖；原地修订现有文档时请审阅并直接更新对应 Markdown，需留存新版本时使用新的时间戳生成新文件。相同内容重试会保留最新匹配的已有文件。

```sh
node scripts/harness.mjs record plan --root <Workspace> --project <项目ID> --request <JSON> [--timestamp <YYYYMMDDHHmmss>]
```

请求共用字段为 `schemaVersion: 1`、`id`（小写字母、数字和短线）、`title`（单行标题）、`date`（`YYYY-MM-DD`）及可选的 `timestamp`（14 位 `YYYYMMDDHHmmss`，省略时自动生成当前本地时间；若 `id` 末尾已带有效 `-YYYYMMDDHHmmss` 则直接复用不重复追加）。按记录类型增加字段。

| 类型 | Workspace 路径 | 字段 |
| --- | --- | --- |
| `plan` | `docs/work_plan/<id>-<YYYYMMDDHHmmss>.md` | `goal` 是目标，`steps` 和 `verification` 是非空文字列表，`review` 可记录已取得的确认 |
| `adr` | `docs/adr/<id>-<YYYYMMDDHHmmss>.md` | `context`、`decision` 和 `consequences` 是必填文字，`alternatives` 可列出评估过的方案 |
| `changelog` | `docs/changelog/<id>-<YYYYMMDDHHmmss>.md` | `changes` 是非空文字列表，`verification` 可列出实际验证证据 |

由实际评审、决策和验收触发对应记录。产品发版时从已核对的用户可见变化编写双语发布条目，继续通过 `release` 维护各项目用于交付的 `release-notes.json`。

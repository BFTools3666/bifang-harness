---
name: bifang-workflow-records
description: 在毕方 Workspace 中为指定子项目生成实施 Plan、ADR 和 ChangeLog，记录评审材料、工程决策及用户可见变更。
---

# Workspace 工程记录

从 Workspace 的 `workspace.json` 确认本次涉及的所有项目 ID。项目经理依据需求、原型和接口合同准备 Plan。已有评审确认时记录确认版本、范围和出处。形成有长期影响的决策时记录 ADR。验收发现实际用户可见变化时，补充 ChangeLog，写明变化的场景和适用项目。

从 Harness 检出目录预览记录。多成员变更为每个受影响成员传入一个 `--project`。确认后复用相同请求及预览返回的 `timestamp`（请求字段或 `--timestamp`），加 `--apply` 创建文件。

```sh
node scripts/harness.mjs record plan --root <Workspace> --project <项目ID> --request <JSON> [--timestamp <YYYYMMDDHHmmss>]
```

每个独立需求或 Bug 使用稳定的事项 `id`，例如 `feat-218-export` 或 `fix-231-filter-reset`。同一事项的计划、决策和变更条目沿用该 ID。单成员记录写入该类型下的成员 ID 目录，多成员记录写入同类型的 `_shared/`，正文列出涉及的成员。旧记录保留原路径，可继续引用。

| 类型 | Workspace 目录 | 字段 |
| --- | --- | --- |
| `plan` | `docs/work_plan/<成员ID或_shared>/` | `goal` 是目标，`steps` 和 `verification` 是非空文字列表，`review` 可记录已取得的确认 |
| `adr` | `docs/adr/<成员ID或_shared>/` | `context`、`decision` 和 `consequences` 是必填文字，`alternatives` 可列出评估过的方案 |
| `changelog` | `docs/changelog/<成员ID或_shared>/` | `changes` 是非空文字列表，`verification` 可列出实际验证证据 |

请求的共用字段为 `schemaVersion: 1`、`id`（小写字母、数字和短线）、`title`（单行标题）和 `date`（`YYYY-MM-DD`）。另可提供以下字段。

- `author` 可填写贡献者的姓名或团队账号，如 `张三`。它随记录保存，交接后仍可沿用原有记录链接。
- `refs` 是已有工程记录相对于 Workspace 根的路径数组。修订已确认的 Plan、补充 ADR 或汇总并行意见时，另建记录，在 `refs` 中填写所依据或取代的记录路径，并在正文中解释变化。
- `timestamp` 使用本地时间的 14 位 `YYYYMMDDHHmmss`。可复用 `id` 末尾已有的有效时间戳。省略时由 Harness 确定时间。

新文件名为 `<事项ID>-<正文SHA256前16位>-<YYYYMMDDHHmmss>.md`。同一事项、同一秒生成的不同正文会写入不同文件，相同内容重试可复用已有记录。两个分支都要补充同一份已确认 ADR 时，各自在自己的分支新增记录，用 `refs` 指向同一份原文。合并评审时，PR 可链接本次新增记录和验证证据。涉及相互排斥的方案时，由评审人核对两份意见，将最终决定另写一条 ADR 并关联两份意见。

发布前将本次事项的记录随代码合入主分支。每次发布都在成员的 `docs/releases/` 生成一份截至源码提交的完整工程记录归档。归档包含本成员的记录、项目范围列有本成员的共享及旧版记录，并随发布提交打标签。即使暂无记录，预览和归档也会显示零条。可通过发布上下文 `recordsArchive` 核对路径、条数和 SHA-256。

Monorepo 从成员发布的源码提交读取记录。旧式 Workspace 中的成员若有独立 Git 仓库，可把成员专用记录提交在成员仓库内。存放在 Workspace 根的相关记录须提交到根仓库，归档同时记下两个仓库各自的提交。旧平铺和共享记录依靠正文中的“项目范围”识别适用成员。

由实际评审、决策和验收触发对应记录。产品发版时从已核对的用户可见变化编写双语发布条目，继续通过 `release` 维护各项目用于交付的 `release-notes.json`。

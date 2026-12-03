# 数据库迁移证据检查

从 Harness 检出目录运行，把 `--root` 指向包含规则文件的仓库根。Monorepo 先确认成员，再用根级和成员规则文件相对于 Git 根的路径。

```sh
node scripts/harness.mjs migration check --root <规则所在仓库根> --request <证据JSON文件>
```

请求记录以下内容。

| 字段 | 内容 |
| --- | --- |
| `target` | `instance`、`dialect`、实际 `version` 和待执行的 `migration`。实例标识须能唯一识别具体数据库。用发布提交及迁移标识或迁移摘要绑定待执行内容。适用历史迁移记录时填写 `historyRequired: true`。 |
| `rules` | 写入已核实且适用于本次生产迁移的条款。出处用 `{file, line, text}`，其中 `file` 是仓库内相对路径，`line` 从 1 起，`text` 为该行完整原文。可用 `backup`、`rehearsal`、`dialect`、`isolation`、`authorization` 记录各自条款。同一条款可覆盖多个条件。 |
| `rules.version` | 有版本条款时填写 `{mode, source}`。条款明确要求与目标库版本一致时用 `exact`，条款要求按 SQL 核对兼容性时用 `compatible`。 |
| `rules.location` | 条款明确限定执行地点时填写 `{value, source}`，`value` 对应 `local` 或 `remote`。助手选定的演练地点写在候选项，作为可替换方案。 |
| `backup` | `{instance, pointInTime, recoverability}`。填写与生产目标匹配的实例、带时区的 ISO 8601 时间点，以及已核实的可恢复性证据引用。按引用的项目条款核对备份时效和恢复要求。 |
| `authorization` | `{instance, migration, reference}`。填写覆盖指定实例和迁移的有效生产执行授权及其出处。 |
| `candidates` | 按已知资源的核查顺序记录候选项。每项填写 `id`、`location`（`local` 或 `remote`）、`authorized`、`available`。后两项为布尔值。可用且获准使用的数据库副本还填写 `instance`、`dialect`、实际 `version` 和隔离证据 `isolation`。 |
| `candidates[].compatibility` | 版本不同时，记录 `{status, detail, migration, targetVersion, environmentVersion}`。用 `compatible`、`incompatible` 或 `unknown` 表示判断。`detail` 写明影响本次执行的实际 SQL、语法、扩展或配置及证据。已发现相关的兼容性问题时，即使版本相同也要记录。 |
| `candidates[].rehearsal` | 演练完成后填写 `{migration, reference, assertions, history?}`。`reference` 指向本次运行结果，`assertions` 列出通过的结构或数据断言，`history` 记录适用的历史迁移核对结果。 |
| `inventoryComplete` | 已查完授权范围内的候选和替代路径才填写 `true`。已核实的备份可用于准备实际隔离副本，准备好后再登记该副本。 |

`target` 和 `rules` 必填。尚缺的证据字段可省略。复用演练记录时，候选项的实例、方言和版本填写实际演练所用环境。检查器核对条款能否在当前文件中找到、记录中的实例和迁移是否匹配，以及已填证据的状态。实际条款的适用性、SQL 行为、备份时效和证据真实性由操作者按项目规则核验。只有已核实的条款和证据可以用于生产决策。

- `backup` 和 `rehearsal` 分别报告。已有完成演练且合格的候选时复用该证据。否则选择首个合格候选继续演练，状态为 `pending`。盘点未完成也会保留 `pending`；已查完且无合格候选时才报告 `blocked`。候选的 `issues` 包含不符合条件的原因或尚缺的演练证据。
- `production.status` 表示依据当前请求核对出的状态。若为 `hold`，按 `blocking` 的出处与补齐条件回报，再核查仍可使用的替代路径。命令成功退出表示检查报告已生成，调用方应读取 `production.status`。项目的部署或迁移入口负责实际生产执行。

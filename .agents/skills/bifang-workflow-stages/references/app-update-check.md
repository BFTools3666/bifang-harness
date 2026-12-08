# 应用更新证据检查

适用规则及阶段见 [应用更新与整包升级](https://github.com/BFTools3666/bifang-harness/blob/main/WORKFLOWS.md#应用更新与整包升级)。用对应宿主、更新服务及管理端 Skill 运行本轮入口，填写实测证据后执行：

```sh
node scripts/harness.mjs app-update check --root <规则所在仓库根> --request <证据JSON文件路径>
```

请求字段如下：

| 字段 | 内容 |
| --- | --- |
| `target` | `project`、`environment`、`channel`、`release`（版本或发布标识）、`distribution`（分发范围）和可用时的 `artifactSha256`（64 位小写十六进制）。`publish` 必须填摘要，多个制品逐个制品各提交一次请求。 |
| `operation` | 本次请求所处阶段：`review` 复核、`rehearsal` 演练阶段、`publish` 复核正式发布前的条件和授权。它与 `checks[].kind` 的 `isolated-rehearsal`（单项证据类型）是两回事。 |
| `checks[]` | 每项提供唯一 `id`、适用阶段 `phase`（自由文字，建议用 `plan`、`build`、`deploy`、`acceptance`、`publish`）、结果类型 `kind`、`status` 和 `summary`。每项强制条件带 `requirement`，填写项目内规则的 `file`（相对仓库根）、`line` 和单行原文 `text`。 |
| `publicationAuthorization` | 仅 `publish` 需要，其他操作可省略。授权记录的 `project`、`environment`、`channel`、`release`、`distribution`、`artifactSha256` 须与 `target` 逐字段完全相同，再加证据编号 `reference`。任一字段不同都按缺少授权处理。 |

`kind` 可用 `report`（报告）、`command`（命令）、`health`（健康检查）、`automated-test`（自动化测试）、`isolated-rehearsal`（隔离演练）、`service-delivery`（服务端下发）、`client-staging`（客户端暂存）或 `device-activation`（设备激活）。同一制品的各类证据分别填写。用证据编号指向实际环境、时间、运行结果、制品摘要及适用的公开指纹。

本地存储的首次上传证据包含目录原始状态、实际请求和最终文件。 [上传文件的存储目录](https://github.com/BFTools3666/bifang-harness/blob/main/WORKFLOWS.md#上传文件的存储目录)

- `passed` 和 `failed` 均附证据编号 `reference`。
- `failed` 和 `pending` 填写继续所需的最小条件 `minimum`。
- 无适用条件时用 `not-applicable` 并说明范围。已获授权跳过时用 `authorized-skip` 并填写 `skipAuthorization`。检查会保留规则列明的强制条件。

命令返回 `gate`、授权状态和证据明细。退出码表示证据记录能否读入和复核，`gate.scope: "submitted-checks"` 表示检查的范围是提交的条件和授权。执行角色逐项对照 SOP 和本次项目规则补齐适用证据，再用项目的真实入口验证制品和执行发布。将安装包签名、公证、回执及 OTA 信任分别填写，缺少可选签名或回执时附实测处理结果。

**签名默认不是门禁。** 安装包未签名、未公证或缺构建回执时，照常上传、发布和下载，在 `checks` 中如实记录签名状态（例如 `kind: "command"`、`status: "not-applicable"`，并在 `summary` 写明“未签名”）。只有项目规则或分发平台（应用商店、企业策略、Tauri Updater 的 `.sig`、NSH OTA 包签名等）确实要求签名时，才给该项加 `requirement`，此时签名未通过会阻断。没有 `requirement` 的检查项无论状态如何都不阻断。

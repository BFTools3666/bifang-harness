# bifang-harness

从这里进入项目创建、变更、验证、交付或交接。先确定目标项目和已确认的结果，再从 [角色与工作流程](https://github.com/BFTools3666/bifang-harness/blob/main/WORKFLOWS.md) 进入当前阶段。

1. 从下游 Monorepo 的 `workspace.json` 找成员，用 `scope --root <Workspace> --project <ID>` 确认本轮一个或多个目标，再读取各成员的入口、状态和权威配置。已有明确选择时直接复用。
2. 首次使用外部能力先运行 `node scripts/harness.mjs packs sync`。从 [能力地图](https://github.com/BFTools3666/bifang-harness/blob/main/CAPABILITIES.md) 或 `discover --query <检索词>` 找到适用能力。用 `plan` 核对选择和前置关系，用 `load --role <ID>` 读取角色与能力 Skill。已有受管项目可通过 `--root <项目根>` 加载项目锁定的版本。
3. 新建 Workspace、独立项目或子项目时，先确认项目名称。保留中文展示名，主动补译缺失的英文名并据此拟定目录名。由用户明确提供 Harness 源码目录之外的保存位置，路径各级目录均不得含中文。追加子项目时，由用户指定已有下游 Workspace。预览实际创建路径，经用户确认后使用预览返回的绝对路径执行。选定框架后读取对应表单并装入 Skill。为既有下游增加功能或接入既有项目时，沿用对应项目根，扫描目标并提交 Plan 供用户确认。验证、源码发布和交付按所选成员执行。 [Workspace 创建与追加](https://github.com/BFTools3666/bifang-harness/blob/main/README.md#workspace-创建与追加) · [按需安装与升级](https://github.com/BFTools3666/bifang-harness/blob/main/README.md#按需安装与升级) · [生命周期入口](https://github.com/BFTools3666/bifang-harness/blob/main/README.md#下游生命周期)
4. Harness 统一维护角色协作、Git、Logo 和工程记录。使用 `record` 为所选成员建立 Plan、ADR 和 ChangeLog。交付时报告结果、实际证据及仍未验证的范围。

维护本 Harness 源码时，以能力地图校验和直接受影响的测试为主。Workspace 中的下游项目按 [阶段与门禁](https://github.com/BFTools3666/bifang-harness/blob/main/README.md#阶段与门禁) 执行 `dev`、`test`、`beta` 和 `release`。推送或交付前补齐该次要求的检查。

默认由当前 Agent 按流程切换角色并交接。项目经理取得用户对本次评审材料的确认后进入编码。用户明确指定发布和构建时，运维在源码发布后调用所选端的打包能力，构建成功后收集制品。工作树、外部服务与发布动作依据本次用户授权和目标项目规则。

命令和能力包格式见 [README](https://github.com/BFTools3666/bifang-harness/blob/main/README.md)。

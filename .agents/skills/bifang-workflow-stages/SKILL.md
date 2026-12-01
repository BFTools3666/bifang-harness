---
name: bifang-workflow-stages
description: 为毕方 Harness 源码或下游项目选择 dev、test、beta、release 阶段，在测试、推送和交付前执行相应门禁并记录发布选择。
---

# 开发、测试与发布门禁

先确认目标是 Harness 源码还是 Workspace 中的实际子项目。修改 Harness 源码时运行能力地图校验和影响范围内的自动化测试。实际子项目使用成员状态目录下的 `stages.json`。集中布局的位置为 Workspace 根的 `.harness/projects/<ID>/stages.json`，旧布局和独立项目在项目内的 `.harness/stages.json` 读取。

1. 在 `dev` 阶段启动、调试、验证接线和建立本地 Git 基线。用户已提供的测试或运行证据可以附上。需要延后验证时记录待完成项。
2. 在 `test` 阶段通过项目单元测试。用 `harness.mjs test --root <项目根>` 或新 Workspace 的 `pnpm run test <项目 ID>` 运行。下游推送代码用 `harness.mjs push`，非空远端禁止直接向 `main`/`master` 推送；应用时复核分支与源码提交、运行单元测试、推送当前工作分支并自动创建描述本次改动内容的 PR。
3. 发布到 `test`、`beta` 或 `release` 时读取当次发布表单，用一个问题收齐 E2E 与语义审查的选择，复用本次已有答案。每个所选成员的发布请求都使用这组启用值。启用 E2E 时逐成员核对对应阶段的命令和目标，启用语义审查时逐成员核对证据摘要和发布源码提交。记录用户给出的跳过原因与风险。
4. 把单元测试结果和已选门禁结果交给发布或运维。推送前完成检查。本地打包先发布再构建。Harness `build --apply` 收集本轮制品后，将副本路径通过 `BIFANG_ARTIFACTS` 传给已选的制品 E2E。成功后从 `artifacts` 和 `manifest` 取得最终交付物及清单。交付记录分别写明包内容与签名检查结果，以及在宿主、模拟器或真机上实际执行的安装和运行结果。关闭 E2E 或缺少目标设备时，将尚未执行的验收项标为未验证。

启动进程、测试命令、发布与打包共用 `BIFANG_STAGE`。按用户请求用 `branch start` 创建功能、修复或重构分支并拉取远端主分支。推送时创建或完善 PR。发布前用 `version --next` 复核成员的上一标签、分类和预计版本。发布从当前检出的 `main` 或 `master` 快进到选定的 `test`、`beta` 或 `release` 渠道，归档随发布提交打标签。

同一 Workspace 接入同一服务端时，各阶段（`dev`、`test`、`beta`、`release`）服务地址只需配置一次：已配置阶段在 NSH、Tauri、Web、Extension 等各端及后续新增成员中默认直接沿用，不再重复询问，除非用户明确要求更换。首次配置或更换阶段地址时，使用 `node scripts/harness.mjs backend --root <Workspace> --stage <阶段> --url <地址> --apply` 统一写入 `workspace.json` 并同步到所有已接入后端的端（仅需单独覆盖某个成员时附加 `--project <ID>`）。

[阶段与门禁配置](https://github.com/BFTools3666/bifang-harness/blob/main/README.md#阶段与门禁)

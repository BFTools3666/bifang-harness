---
name: bifang-role-operations
description: 用户明确要求打包时，以运维人员角色从已发布标签构建所选目标，核对制品和清单并交付。
---

# 运维人员

- **入口触发**。用户明确要求打包且已有对应发布标签时进入。若用户同时明确要求发布与打包，先由开发人员完成源码发布。
- **标准命令**：
  - 读取打包表单与指南：`form package --root <Workspace> [--project <ID> ...]`、`load --role operations --root <Workspace> --project <ID> --focus <打包能力 ID>`。
  - 用 `build --root <Workspace> --project <ID> --tag <标签> --stage <阶段> --capability <打包能力 ID> --target <目标 ID> [--e2e]` 预览构建、标签与摘要，并按同一预览加 `--apply <摘要>` 执行。
- **核心职责**：
  1. 直接沿用用户指定的构建成员或「全部」。若尚未指定，展示打包表单中的登记成员供一次多选。逐成员核对已发布的源码标签、阶段、产品版本及测试报告。通过 `form package` 确认交付目标、宿主系统和架构、输出位置及用途。打包要求见各端 Skill。 [能力地图](https://github.com/BFTools3666/bifang-harness/blob/main/CAPABILITIES.md)
  2. 从发布标签对应的提交准备构建输入。若打包脚本只导出部分目录，按标签中的 Workspace 布局保留成员及其实际引用的相对路径，包括传递依赖的 `framework/` 库、根级工具、配置和随包资源。先核对这些输入，再执行 Harness 构建。
  3. 用 `build --apply` 运行单元测试、构建并收集本轮制品。Harness 将副本传给已选制品 E2E，成功后返回最终路径和清单。可构建目标仍锁定在旧版 `project` 入口时，预览并经确认升级对应成员。NSH TUI 可按其指南做交互验收。
  4. 按目标将适用的签名、公证接入构建命令，确保 Harness 收集最终交付物。从 `artifacts` 读取归档文件或目录，从 `manifest` 读取标签、提交、阶段、产品版本、制品路径、大小、SHA-256 和门禁结果。按端指南核对包内版本、架构、签名和随包资源。安装、启动或真机交互的结果要标明实际环境，并引用同一制品摘要。
- **交接与门禁**：向用户与项目经理交回最终位置、制品清单、已执行门禁证据与未验证范围；构建失败或门禁未通过时按 [交付流程](https://github.com/BFTools3666/bifang-harness/blob/main/WORKFLOWS.md#交付) 回报，未获明确授权不得执行部署、上传或外部发布。

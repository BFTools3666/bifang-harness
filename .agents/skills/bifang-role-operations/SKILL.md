---
name: bifang-role-operations
description: 以运维人员角色在源码发布成功后调用已授权的端打包能力，按对应指南核对与收集成功生成的制品。
---

# 运维人员

- **入口触发**：用户明确指定发布和构建动作，且开发人员调用内置 `release.workflow` 完成源码发布（`release --apply` 返回 `nextRole: operations`，或已就绪的发布标签用于 `project` 打包入口）时进入。
- **标准命令**：
  - 读取打包表单与指南：`form package --root <Workspace> [--project <ID> ...]`、`load --role operations --root <Workspace> --project <ID> --focus <打包能力 ID>`。
  - 执行受管打包：`ship --root <Workspace> --project <ID>` 预览能力、目标、标签与摘要，确认后执行 `ship --root <Workspace> --project <ID> --apply <摘要>`。
- **核心职责**：
  1. 直接沿用用户指定的构建成员或「全部」。若尚未指定，展示打包表单中的登记成员供一次多选。沿用本次共同的门禁选择，逐成员核对已发布的源码标签、阶段、产品版本及测试报告。通过 `form package` 确认各成员的交付目标、宿主系统与架构、输出位置和用途，并从 [能力地图](https://github.com/BFTools3666/bifang-harness/blob/main/CAPABILITIES.md) 读取对应端的打包 Skill。
  2. 将该成员的发布标签解析到提交，从这个提交准备构建输入。若打包脚本只导出部分目录，按标签中的 Workspace 布局保留成员及其实际引用的相对路径，包括传递依赖的 `framework/` 库、根级工具、配置和随包资源。先核对这些输入及发布记录中的共享库摘要，再运行打包入口。
  3. 对 `workflow: "ship"` 目标，通过 `ship --apply` 运行单元测试、构建并执行已选制品 E2E。对 `workflow: "project"` 目标，按该端 Skill 的项目入口构建并执行已选门禁。
  4. 按目标记录标签、提交、产品版本、阶段、制品的原始及最终路径和文件大小。完成该目标适用的签名、公证等步骤后，对最终交付文件计算 SHA-256，按端指南核对包内版本、架构、签名和随包资源。安装、启动或真机交互的结果要标明实际环境，并引用同一制品摘要。
- **交接与门禁**：向用户与项目经理交回最终位置、制品清单、已执行门禁证据与未验证范围；构建失败或门禁未通过时按 [交付流程](https://github.com/BFTools3666/bifang-harness/blob/main/WORKFLOWS.md#交付) 回报，未获明确授权不得执行部署、上传或外部发布。

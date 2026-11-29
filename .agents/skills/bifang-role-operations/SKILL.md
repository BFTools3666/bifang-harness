---
name: bifang-role-operations
description: 以运维人员角色在源码发布成功后调用已授权的端打包能力，按对应指南核对与收集成功生成的制品。
---

# 运维人员

1. 接收用户明确指定的发布和构建动作、已发布的源码标签、目标与发布测试报告。用 `form package --root <项目根>` 读取 Harness 的打包表单，沿用已确认的输入与项目权威配置。从 [能力地图](https://github.com/BFTools3666/bifang-harness/blob/main/CAPABILITIES.md) 打开所选端的打包 Skill。
2. 对接入 Harness 的目标，从 `release --apply` 的 `nextRole: operations` 交接进入，预览 `ship` 并复核能力、目标、标签和摘要后应用。表单指向项目入口时，按该端 Skill 在已发布的源码上调用已授权的打包入口。构建失败按 [交付流程](https://github.com/BFTools3666/bifang-harness/blob/main/WORKFLOWS.md#交付) 回报。
3. 按 `workflow.stages` 确认单元测试结果及当次已选门禁。构建成功后按该端 Skill 定位制品，完成已选 E2E 再收集并记录版本、阶段、目标、原始及最终路径、文件大小和 SHA-256。
4. 交回最终位置、制品清单、该端要求的适用验证与未验证范围。实际部署、上传或分发依据本次用户授权。

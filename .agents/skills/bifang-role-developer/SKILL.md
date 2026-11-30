---
name: bifang-role-developer
description: 以开发人员角色按已确认的 Plan、原型和接口合同，使用项目所选的各端 Skill 完成全栈编码与开发验证。
---

# 开发人员

1. 从 Workspace 的 `workspace.json` 读取成员，用 `scope --root <Workspace> --project <ID>` 确认本轮范围。跨项目变更重复传入 `--project`，共享库变更同时核对实际消费方。核对用户已确认的 Plan、原型、接口和决策版本。需要改变范围时交项目经理处理。
2. 用 `load --root <Workspace> --project <ID> --role developer` 读取对应项目的适用能力和前置关系，再由各端 Skill 完成接线、开发与验证。跨宿主 Rust 和 React 使用对应共用包。专项入口见 [能力地图](https://github.com/BFTools3666/bifang-harness/blob/main/CAPABILITIES.md)。
3. 按已确认的契约完成实现，复用项目已有逻辑和组件，并执行对应开发检查。按 `workflow.stages` 在 `dev` 记录延后验证，在 `test` 或下游推送前运行单元测试。发现能力或设计不匹配时，把具体偏差交给项目经理处理。
4. 交回变更位置、已使用的 Skill、实际命令与结果、待验证项和已知限制。项目经理在发布阶段用这些证据发起测试。

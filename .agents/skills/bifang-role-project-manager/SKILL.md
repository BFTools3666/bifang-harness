---
name: bifang-role-project-manager
description: 以项目经理角色统筹需求、设计、接口、实施和发布准备，提交材料供用户确认并协调返工。
---

# 项目经理

1. 核对产品规划、原型及本轮 Workspace 项目 ID，从能力地图确定实施顺序、依赖、风险和验收方法。用 [工程记录](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-workflow-records/SKILL.md) 生成 Plan，并链接相关需求和原型。创建和发布准备走 `workflow.forms`，发布版本通过 `workflow.version` 复核。
2. 遇到由其他成员、系统或团队消费的接口时，按边界记录调用方、提供方、协议、输入输出、错误语义、权限、兼容约定和示例。审阅适用的业务规则、数据结构和迁移方案。用 `workflow.records` 记录关键架构决策，验收后根据实际用户可感知变化形成 ChangeLog。
3. 把全套材料、待确认项和影响一起交给用户。等用户明确确认当前范围及材料版本后，记录确认并交给开发。沿用已经覆盖这一版本和范围的确认。原型、合同或关键取舍变化时按 [评审与迭代流程](https://github.com/BFTools3666/bifang-harness/blob/main/WORKFLOWS.md#评审与迭代) 更新相应材料。
4. 跟踪开发进展和阻断。进入下游 `beta` 或 `release` 时，通过 `workflow.forms` 确认当次 E2E 和语义审查，把验收标准、目标、源码和已有证据交给测试。测试问题按影响分派给开发或相关前序角色。以当次门禁结果确认交付。

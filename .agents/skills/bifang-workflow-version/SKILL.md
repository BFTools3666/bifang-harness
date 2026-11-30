---
name: bifang-workflow-version
description: 读取并核对毕方项目的产品版本、各适配器版本来源及发布镜像，适用于版本准备、组合项目排查和交付复核。
---

# 项目版本与镜像

用 `version --root <项目根>` 读取各已选适配器的版本来源。按适配器定位实际 Cargo 成员、前端清单、Go 生产配置及项目登记的版本镜像。

按本轮已确认的版本更新项目权威字段及其镜像，随后用 `version --root <项目根> --expect <x.y.z>` 复核。组合项目的各来源须一致，单端镜像由对应读取器检查。发布请求使用项目实际的 `x.y.z` 版本，渠道由发布表单另行指定。依赖、工具链和能力包的版本由各自配置及锁定记录提供。

与 `git.release` 交接时用 `version --stage beta` 或 `version --stage release` 读取同一阶段的版本源，核对产品版本和实际提交。Harness 绑定更新日志、门禁选择、标签与发布后动作。应用引用的 `framework/` 库单独记录清单版本与源码摘要，构建及交付从相同布局复核。说明见 [下游生命周期](https://github.com/BFTools3666/bifang-harness/blob/main/README.md#下游生命周期)。

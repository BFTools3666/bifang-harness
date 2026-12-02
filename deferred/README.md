# 暂停加载的适配器

[Rust CLI](bifang-skills-for-cli/README.md) 和 [stdio MCP](bifang-skills-for-mcp/README.md) 的归档能力包（含清单、说明及已暂停的 Skill 源码）保存在这里，不参与当前能力地图与项目计划加载。当前能力目录按 [能力目录配置](../scripts/catalog.json) 的 `disabledPacks` 排除 `cli`、`mcp` 以及已迁入 `ui.foundation` 与各端 `list-view` 的历史 `mantine` 包。

恢复加载时，由各自的包提供 Rust 工作区和 Cargo 依赖准入，并更新归档清单里的前置能力。

---
name: bifang-ui-brand-support
description: 定义关于页与赞助页共用的品牌资料格式，提供可替换的双语文案、离线媒体及默认资料。
---

# 品牌与本地支持资产

[品牌资料根](https://github.com/BFTools3666/bifang-harness/tree/main/.agents/skills/bifang-ui-brand-support/assets/brand-support) 是一份按下表组织的资料。页面代码只读取这些字段，品牌名称、联系方式、价格和声明都由资料决定。

| 文件 | 内容 |
| --- | --- |
| `brand-support-profile.json` | 联系方式、赞助档位、币种、价格、收款图及各项文案的键 |
| `i18n/zh-CN.json`、`i18n/en-US.json` | 两种语言的文案。免责声明从 `about.disclaimer_1` 起连续编号，条数不限 |
| `media-manifest.json`、`media/sponsor/` | 离线媒体及其尺寸、摘要和用途 |

省略 `brandSupportRoot` 时使用内置的毕方资料，创建与接入时无需询问来源。用户主动提供自有资料时，将 `brandSupportRoot` 指向同一格式的目录，无需修改页面代码。

宿主实现由所选适配器接线。启用关于页后验证身份、版本和离线更新日志。选择赞助页后再放入对应媒体、无障碍标签和两种文案，确认引用与清单一致。联系入口或出站行为按该项目的单独选择处理。

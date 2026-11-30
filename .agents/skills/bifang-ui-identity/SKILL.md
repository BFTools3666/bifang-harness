---
name: bifang-ui-identity
description: 为项目或下游调用者准备应用身份、Logo 母版及 PNG、ICO、ICNS 图标资源。用于初始 Logo、已批准的品牌变更或向调用者交付图标资源。
---

# 应用身份与 Logo

确认产品展示名、语言、包标识、预期接收方与资源用途。已有获准使用的 Logo 时沿用原图。需要创作 Logo 时使用可用的图像生成能力，桌面初始化需要选图时提供三种不同的正方形 PNG 候选。生成前按请求顺序绑定 `candidate-1`、`candidate-2`、`candidate-3`，按原顺序展示原图。选定后才处理所选素材，保留用户原始上传。若调整改变可见构图或颜色，预览调整后的母版供用户确认。

## 从已选母版生成

使用 [generate-icons.mjs](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-ui-identity/scripts/generate-icons.mjs)。传入已确认的正方形 8 位 RGB/RGBA 非交错 PNG，建议边长为 1024 像素。输出目录使用当前任务的新路径。

```sh
node <本-Skill-目录>/scripts/generate-icons.mjs --source <已选母版.png> --out <新目录>
```

输出包含原始字节的 `logo-master.png`、512px `logo.png`、64px `favicon.png`、1024px `icon.png`、32px `32x32.png` 及封装 256px 图标的 `icon.ico` 和 `icon.icns`。脚本返回母版及各文件的 SHA-256。

创建成员时，把已确认的母版填写到 `add` 请求顶层 `logoMaster`。Harness 留存母版和摘要，按能力计划把图标交给各端。各端 Skill 负责落点、配置引用和平台显示验证。服务端项目可用同一入口为调用方准备资源。记录选中素材及来源、展示名、包标识、权威版本和实际资源路径。中性脚手架默认图标供工程验证使用，正式产品身份以本次已确认的素材为准。

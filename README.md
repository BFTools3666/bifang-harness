# bifang-harness

开发团队可以用毕方 Harness 命令行或 Agent 创建多端 Workspace、接入已有项目、执行验证并生成交付制品。

## 快速开始

先查找创建 React Web 应用所需的能力。准备 Git 和 Node.js（24.22.3 或更新的 24.x，或者 26.0.0 及以上）。在 macOS、Linux 的终端或 Windows PowerShell 中，从准备存放源码的目录执行。

```sh
git clone https://github.com/BFTools3666/bifang-harness.git
cd bifang-harness
node scripts/harness.mjs discover --query "React Web" --pack react-web
```

看到 `matches` 中的 `react-web.adapter` 即找到对应能力。首次使用时，结果还会给出 `syncCommand`，用它从 GitHub 获取该能力包。能力查询无需登录或预先同步能力包。本例已在 macOS（Node.js 26）和 Linux（Node.js 24）验证。 [查看如何同步和加载能力](GUIDE.md#查看选择和加载)

## 选用入口

| 入口 | 什么时候用 | 从哪里开始 |
| --- | --- | --- |
| 命令行 | 自己查找能力、预览项目操作或执行已确认的操作 | 在检出的 Harness 目录运行上面的命令 |
| Agent 协作 | 需要助手收集选型、组织评审、验证或交付 | 让 Agent 读取仓库中的 [AGENTS.md](AGENTS.md)，然后告诉它本轮要完成的事 |

Agent 使用同一个 Harness 命令行和 Workspace 成员清单。涉及推送或发布时，向目标仓库管理员申请相应权限。

## 常用操作

- <a name="workspace-创建与追加"></a>**创建项目。** 对 Agent 说「创建项目」，或运行 `node scripts/harness.mjs form create --workspace-members` 读取创建表单。确认选型、Logo 和预览路径后创建。成功后在目标目录的 `workspace.json` 核对成员登记。 [按表单创建或追加成员](GUIDE.md#workspace-创建与追加)
- <a name="按需安装与升级"></a>**预览接入已有 React Web 项目。** 执行快速开始返回的 `syncCommand`。用同步返回的 `cache` 和实际项目根目录运行 `upgrade --adopt`，查看识别到的技术栈与拟变更文件。 [查看预览命令和应用步骤](GUIDE.md#按需安装与升级)

## 工程与设计专项

[本次更新](CHANGELOG.md)补充 T01 至 T06 工程指南、D01 至 D06 设计标准及对应 QA 用例，保留现有能力选择。详见[工作流程与决策记录](WORKFLOWS.md#工程与设计专项)。

```sh
node scripts/harness.mjs load --select react-web.adapter --role designer --task "小字看不清，窗口缩小后按钮被挤掉" --packs-dir ..
node scripts/harness.mjs load --select nsh.desktop --role tester --task "切换页面后旧数据又回来了，异步验收" --packs-dir ..
```

以上示例使用同级源码包。已有项目用 `--root <Workspace> --project <ID>` 替代示例选择。已登记框架补丁的项目按[补丁协议](.agents/skills/bifang-workflow-stages/references/framework-patches.md)执行 `patch check`，分别保留试应用、构建回执和运行结果。

## 指南与参考

- [有哪些端和能力，分别由哪个包提供？](CAPABILITIES.md)
- [哪个角色负责评审、实现、验收或交付？](WORKFLOWS.md)
- [测试人员怎样加载 QA、运行测试和复核证据？](GUIDE.md#测试人员与-qa)
- <a name="下游生命周期"></a>[已接入的项目怎样运行、测试和发布？](GUIDE.md#下游生命周期)
- <a name="阶段与门禁"></a>[不同发布阶段要通过哪些检查？](GUIDE.md#阶段与门禁)
- <a name="构建产物的位置"></a>[怎样打包，去哪里找制品和清单？](GUIDE.md#打包指引表单) · [查找构建产物](GUIDE.md#构建产物的位置)
- <a name="检查与更新-skill"></a>[能力包缺失或版本过旧时怎样同步或升级？](GUIDE.md#检查与更新-skill)
- [怎样修改 Harness 源码、验证改动和提交 PR？](AGENTS.md#源码仓库的-git-工作方式) · [能力放在哪个仓库，跨仓怎样协作？](GUIDE.md#能力归属与跨仓协作) · [登记能力包与验证契约](GUIDE.md#登记能力包)

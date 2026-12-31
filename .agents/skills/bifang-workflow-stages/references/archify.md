# 用 Archify 绘制和核对架构图

先写出读者要回答的问题。例如“谁确认写入成功，拒绝后会不会继续落盘”。从[应用分层与共享边界](application-boundaries.md)取职责划分，在图中标清调用方向、判断条件和结果。设计方案标为示意，描述现有实现时逐条查证。

| 读者关心什么 | 图型 |
| --- | --- |
| 入口、服务、存储和权限边界 | `architecture` |
| 操作步骤、审批和失败分支 | `workflow` |
| 请求、返回和异步回调的先后顺序 | `sequence` |
| 数据来源、转换和去向 | `dataflow` |
| 状态迁移、重试和终止条件 | `lifecycle` |
| 表间关系、类型依赖、目录层次 | 分别用 `erd`、`class`、`tree` |
| 事件日期、一次请求内的耗时重叠 | 分别用 `timeline`、`waterfall` |

## 核对安装和用法

Harness 分发这篇指南。出图时从当前 Agent 的 `archify/SKILL.md` 定位安装目录，把其绝对路径赋给下例的 `ARCHIFY_DIR`。`archify-review` 供维护者评审 Archify 自身的议题、代码和 PR。使用 Node.js 18 或更高版本，CLI 从当前工作目录解析输入输出。

```sh
cli="$ARCHIFY_DIR/bin/archify.mjs"
node -p 'require(process.argv[1]).version' "$ARCHIFY_DIR/skill-release.json"
node "$cli" doctor
node "$cli" guide --draft architecture
```

用 `guide --draft <图型> --json` 取该版本的完整字段、示例和约束。新架构图在原生 JSON 中设 `layout.mode` 为 `grid`，每个组件用不同的整数 `row` 和 `col`。新流程图用 v2，每个节点写 `lane` 和 `col`（0 至 5），省略 `layout`。

## 按证据选择入口

**已有 Git 仓库**。在仓库根运行，按实际问题替换示例。用 `--scope` 限定目录，或用 `--entry` 指定入口。只引用固定提交中的内容，另列尚未提交的设计变更。

```sh
node "$cli" draft architecture --repo-root . --brief "谁校验写入权限，拒绝后会不会继续落盘？"
```

读输出中的 `EVIDENCE.md`，沿入口检查授权、写入和返回。证据不足时用 `draft --session <会话文件> --expand <路径:起始行-结束行>` 补读。保留最新会话，按安装目录中的 `references/repository-authoring.md` 编写 `patch.json`。架构图中每个组件用 `sources` 标出处，每条连接用 `citations` 指向实际调用或判断，例如 `["E2:31-34"]`。用 `coverage` 逐项对应问题与图中 ID，记录遗漏及待确认项。会话和源码摘录留在本机。

```sh
node "$cli" build --session "$SESSION" --patch patch.json
```

`SESSION` 取最后一次取证输出的会话文件路径。`build` 会生成候选、HTML 和检查记录。核对 `repositoryReferences` 与 `briefCoverage`，再用测试或运行记录验证实际行为。源码位置校验无法证明某条分支运行过。

**设计示意或已有候选**。下面用随包示例在新目录复现一次完整交付。自写候选时保持 `meta.output` 和目标文件名一致，`meta.quality_profile` 与 `--quality` 一致。

```sh
(
  out=".archify/architecture-example-$(date +%Y%m%d-%H%M%S)"
  mkdir -p .archify && mkdir "$out" && cd "$out" || exit 1
  cp "$ARCHIFY_DIR/examples/web-app-grid.architecture.json" candidate.json || exit 1
  node "$cli" finalize architecture candidate.json web-app-grid.html --quality showcase --json
)
```

原生候选引用仓库时加 `--repo-root <源码根>`。收到冻结候选时，先从原件计算或核对 SHA-256，传入 `--candidate-sha256 <摘要>`。失败时保留原件和诊断，获准修改后在副本上修复。

## 核对交付和编辑结果

1. 进程成功退出后，确认原生图回执中的 `validate`、`deliver`、`check`、`browser-check` 均为 `pass`。失败时查看 `evidence.summaryReceipt`，按失败的检查修正候选。每版保留匹配的 HTML 和回执。`--out-dir` 只移动检查证据，保留旧图时还要换 HTML 输出路径。
2. 打开独立 HTML，点击节点查看说明、上下游和已提供的源码引用。沿成功与拒绝路径分别读一次，在实际展示尺寸检查文字、箭头和遮挡。自动浏览器检查和人工看图分别记录。
3. 按 `Shift+E` 进入编辑，双击标签修改文字，选择“保存”写出 HTML。浏览器支持文件选择器时可另存，否则会下载副本。“完成”只保留当前页面的修改。重开保存的文件核对结果。需要长期复现的修改应同步回候选或补丁并重新生成，旧回执不能证明编辑后的文件通过检查。

升级时从[官方稳定发布](https://github.com/tt-a1i/archify/releases/latest)核对版本与 `archify.zip` 的 SHA-256。保留原安装直到新包通过检查，连同 Skill、参考资料、示例、模式定义和许可证一起更换，复核实际入口与安装锁。本文依据 [v3.5.0](https://github.com/tt-a1i/archify/releases/tag/v3.5.0)。

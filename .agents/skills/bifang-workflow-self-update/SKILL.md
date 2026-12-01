---
name: bifang-workflow-self-update
description: 当用户说「检查更新」时执行 Harness 自检：检查上游 Harness 工程与各 Skills 能力包是否有更新，有更新时安全替换并检查和更新现有项目受管层与 Workspace 运行脚本。
---

# Harness 与 Skills 自检更新

当用户说「检查更新」（或要求检查上游 Harness 工程、Skills 能力包及现有项目是否需要更新）时，按本流程执行自检与同步更新。

## 1. 确定检查范围与能力包模式

- **远端缓存模式（默认）**：直接运行 `self-update`，比对本地 `bifang-harness` 与上游 `harnessRepository`，并比对远端能力包缓存（`~/.cache/bifang-harness/packs` 或 `--cache-dir`）与 `catalog.json` 登记的上游 Skills 分支。
- **本地能力包源码模式**：若本机在 `bifang-harness` 的共同父目录下维护了同级 `bifang-skills-for-*` 仓库并需要一并替换，传入 `--packs-dir ..`。
- **现有项目范围**：
  - 若当前上下文已有目标下游 Workspace 或独立项目，附带 `--root <Workspace或项目根>`（可重复传入多个 `--root`；针对单个 Workspace 只检查部分成员时附带 `--project <ID>`，省略 `--project` 默认检查该 Workspace 下全部已登记成员及根运行脚本）。
  - 若当前上下文尚无目标项目，先完成上游 Harness 与 Skills 的自检与替换，并在结果中询问用户是否需要指定现有 Workspace/项目路径继续检查与更新。

## 2. 执行只读自检预览

```sh
node scripts/harness.mjs self-update [--packs-dir .. | --cache-dir <缓存目录>] [--root <Workspace或项目根> ...] [--project <ID> ...] [--format markdown]
```

默认输出 JSON（含 `sha256` 检查摘要），加 `--format markdown` 输出可读报告。此步骤纯只读，不修改任何仓库、缓存或项目文件。

核对返回结果：
- `harness`：上游 `bifang-harness` 状态（`current`、`update-available`、`ahead`、`dirty`、`branch-mismatch`、`unreachable`、`non-git`）。
- `packs`：各上游 Skills 能力包状态（`current`、`update-available`、`missing`、`ahead`、`dirty`、`branch-mismatch`、`unreachable`）。
- `targets`：各现有 Workspace 与成员的检查结果（`current`、`update-available`、`pending-recheck`、`unmanaged`、`layer-modified`、`needs-review`、`error`）以及 Workspace 运行脚本差异（`.harness/run-workspace.mjs` 等）。
- `hasUpdates` 与 `blockers`：是否需要替换/更新，以及是否存在阻断替换的问题。

## 3. 处理检查结论与执行替换更新

1. **已是最新（`hasUpdates === false` 且无 `blockers`）**：直接向用户报告当前 Harness、Skills 及所检查项目均已是最新（附提交 SHA / 清单摘要），无需替换。
2. **存在阻塞项（`blockers` 非空）**：
   - 如本地仓库存在未提交改动（`dirty`）、位于非登记分支（`branch-mismatch`）、与上游分叉或远端不可达（`unreachable`），**禁止强行覆盖或重置**；如实报告阻塞原因并等待用户处理后重试。
3. **存在安全可更新项**：
   - 使用上一步预览返回的精确摘要执行替换与项目更新：
     ```sh
     node scripts/harness.mjs self-update [--packs-dir .. | --cache-dir <缓存目录>] [--root <Workspace或项目根> ...] [--project <ID> ...] --apply <预览 sha256>
     ```
   - Harness 内部按顺序执行：
     1. 若上游 Harness 有更新，使用 `git fetch` + `git merge --ff-only` 安全快进替换本地 `bifang-harness`，并自动拉起**新版本 Harness 子进程**加载更新后的脚本与 `catalog.json`。
     2. 原子同步远端能力包缓存（校验目录与依赖图后激活），或在 `--packs-dir` 模式下快进更新/补齐同级 Skills 仓库并运行全量目录校验。
     3. 使用更新后的 Harness 与 Skills 逐个检查现有项目：对存在受管层、能力包版本或 Workspace 运行脚本差异的成员执行原子 `upgrade`（失败自动回退），并对每个受管成员执行 `verify` 复核。
     4. 对尚未接入受管层（`unmanaged`）、本地改动了受管层（`layer-modified`）或需人工评审（`needs-review`）的成员保留原状并如实报告，不覆盖用户修改。

## 4. 汇报结果

向用户汇报：
- Harness 替换前后的提交 SHA（或已是最新）。
- 更新的 Skills 能力包清单及提交变更。
- 每个现有项目/Workspace 成员的检查与更新结果（更新前后的 `inventory.json` 摘要、受管文件变化、Workspace 运行脚本变化及 `verify` 校验结果），以及需要用户手动处理的项（如 `unmanaged` 可运行 `upgrade --adopt`）。

详见 [检查更新与自检](https://github.com/BFTools3666/bifang-harness/blob/main/README.md#检查与更新-skill)。

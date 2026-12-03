---
name: bifang-workflow-self-update
description: 当用户说「更新Harness」（兼容「更新 Harness」「检查更新」）时执行 Harness 工程与全部 Skills 升级：核对上游版本并安全同步，随后按最新 Skills 与门禁检查当前项目结构、脚本合规性与文件引用关系，清理/转换不合规脚本并重构文件与引用，全部通过后由新版升级 Skill 执行二次复检方算升级完成。
---

# 更新 Harness 与全量合规复检

当用户说「更新Harness」（或「更新 Harness」「检查更新」，以及要求检查上游 Harness 工程版本、更新全部 Skills 并校验当前项目）时，按本流程执行完整升级与二次复检闭环。

## 1. 确定升级范围与能力包模式

- **远端缓存模式（默认）**：直接运行 `self-update`，比对本地 `bifang-harness` 与上游 `harnessRepository`，并比对远端能力包缓存（`~/.cache/bifang-harness/packs` 或 `--cache-dir`）与 `catalog.json` 登记的上游 Skills 分支。
- **本地能力包源码模式**：若本机在 `bifang-harness` 的共同父目录下维护了同级 `bifang-skills-for-*` 仓库并需要一并同步升级，传入 `--packs-dir ..`。
- **现有项目范围**：
  - 若当前上下文已有目标下游 Workspace 或独立项目，附带 `--root <Workspace或项目根>`（可重复传入多个 `--root`；针对单个 Workspace 只检查部分成员时附带 `--project <ID>`，省略 `--project` 默认覆盖该 Workspace 下全部已登记成员及根运行脚本）。
  - 若当前上下文尚无目标项目，先完成上游 Harness 与全部 Skills 的核对、替换与目录校验，再询问用户是否指定现有 Workspace/项目路径继续合规检查与重构。

## 2. 执行只读版本检查与合规预览

```sh
node scripts/harness.mjs self-update [--packs-dir .. | --cache-dir <缓存目录>] [--root <Workspace或项目根> ...] [--project <ID> ...] [--format markdown]
```

默认输出 JSON（含 `sha256` 预览摘要），加 `--format markdown` 输出可读报告。此步骤纯只读，不修改任何仓库、缓存或项目文件。

核对返回结果：
- `harness`：上游 `bifang-harness` 版本状态（`current`、`update-available`、`ahead`、`dirty`、`branch-mismatch`、`unreachable`、`non-git`）。
- `packs`：各上游 Skills 能力包版本状态（`current`、`update-available`、`missing`、`ahead`、`dirty`、`branch-mismatch`、`unreachable`）。
- `targets`：各现有 Workspace 与成员的升级差异（`current`、`update-available`、`pending-recheck`、`unmanaged`、`layer-modified`、`needs-review`、`error`）、Workspace 运行脚本差异（`.harness/run-workspace.mjs` 等）以及 `compliance` 预检结果（项目结构、脚本合规性、私自修改 Rust 构建目录、失效引用）。
- `hasUpdates`、`compliancePassed` 与 `blockers`：是否存在上游更新、合规整改项或阻断项。

## 3. 更新 Harness 与全部 Skills 至与上游一致

1. **存在阻塞项（`blockers` 非空）**：
   - 若本地 Harness 或能力包仓库存在未提交改动（`dirty`）、位于非登记分支（`branch-mismatch`）、与上游分叉或远端不可达（`unreachable`），**禁止强行覆盖或重置**；如实报告阻塞原因并等待用户处理后重试。
2. **存在上游更新或项目受管层/脚本更新**：
   - 使用上一步预览返回的精确摘要执行升级：
     ```sh
     node scripts/harness.mjs self-update [--packs-dir .. | --cache-dir <缓存目录>] [--root <Workspace或项目根> ...] [--project <ID> ...] --apply <预览 sha256>
     ```
   - Harness 内部按顺序执行：
     1. 若上游 Harness 有新版本，使用 `git fetch` + `git merge --ff-only` 安全快进替换本地 `bifang-harness`，并解析所有路径参数后自动拉起**新版本 Harness 子进程**加载更新后的脚本与 `catalog.json`。
     2. 将所有涉及的 Skills 能力包同步至与上游一致（远端缓存原子校验激活，或 `--packs-dir` 模式下快进更新/补齐全部同级 Skills 仓库并执行全量目录校验与 Rust 构建目录禁令扫描）。
     3. 使用更新后的 Harness 与最新 Skills 逐个更新现有项目。受管层、能力包版本、Workspace 运行脚本或 Agent 规则有差异时，执行可回退的 `upgrade` 与 `verify`。
     4. 对所有目标项目运行基于最新 Skills 与门禁的全量合规检查（`compliance`），并由新版 Harness 触发自动二次复检（`recheck`）。
     5. 对尚未接入受管层（`unmanaged`）、本地改动了受管层（`layer-modified`）或需人工评审（`needs-review`）的成员保留原状并如实报告，不覆盖用户修改。

## 4. 依据最新 Skills 与门禁完成项目合规整改

**只有在所有 Skills 已更新至与上游一致，且以下全部检查项均完成整改并通过校验后，才算升级完成。**

逐项核对 `compliance` 与更新后的 Skills 规则：

1. **项目结构合规性**：
   - 核对 Workspace 根 `workspace.json`、成员目录、集中状态目录（`.harness/projects/<ID>`）是否一致，清理迁入集中状态后残留的旧成员 `.harness/` 目录或重复配置。
   - 核对所选成员的 Agent 规则已归入 Workspace 根 `AGENTS.md`。规则迁移保留现有根内容，并记录原文件位置与适用路径。应用时先保存并核对根文件，再清理已迁移的成员文件及其大小写变体。依赖、构建产物、缓存和嵌套独立 Git 仓库不在迁移范围内。
   - 核对根 `.gitattributes` 换行保护、根 `.gitignore`（`/target/`、`/Cargo.lock`）、统一根 `Cargo.toml` 工作区（如适用）以及 `framework/` 共享业务库相对路径约束。
2. **各类脚本合规性**：
   - **清理/转换不合规脚本**：扫描出的闲置 Python 脚本、依赖清单（`requirements*.txt`、`pyproject.toml` 等）或调用应予清理；仍在使用的辅助脚本必须转换为 Node.js 标准库实现（`.mjs`），并同步更新调用入口与文档。
   - **禁止私自修改 Rust 构建目录**：清除任何辅助脚本、`package.json` 脚本、CI/构建文件或项目 `.cargo/config(.toml)` 中私自设置 `CARGO_TARGET_DIR`、`CARGO_BUILD_TARGET_DIR`、`CARGO_BUILD_BUILD_DIR`、`--target-dir`、`build.target-dir`、`build.build-dir` 的代码或配置，确保所有 Rust 构建严格读取宿主全局配置并按脚本指定位置执行。
3. **重构文件位置与引用关系**：
   - 将偏离最新 Skills 规范的文件、旧路径运行时脚本（如旧 `.agents/skills/.../scripts/` 引用）重构至规范位置。
   - 同步更新 `package.json`、`workspace.json`、`stages.json`、Cargo/前端依赖清单、测试与文档中的全部路径引用，消除所有断链（`brokenReferences`）。
4. **运行项目校验与受影响测试**：
   - 对每个受影响成员运行 `node scripts/harness.mjs verify --root <Workspace> --project <ID>` 及直接受影响的单元测试（含 Rust/前端/Go 测试），确认重构后行为无回归。

## 5. 由新版升级 Skill 执行二次复检（升级完成门禁）

所有升级与合规整改完成后，**必须**读取升级后的最新版 `bifang-workflow-self-update` Skill，并在全新进程中运行二次复检命令：

```sh
node scripts/harness.mjs self-update --recheck [--packs-dir .. | --cache-dir <缓存目录>] [--root <Workspace或项目根> ...] [--project <ID> ...] [--format markdown]
```

二次复检逐项核验：
- 新版 `workflow.self-update` Skill 摘要（`skill.sha256`）与新版 Harness 引擎生效。
- 上游 Harness 与全部 Skills 能力包均与上游一致（无待更新、无缺失、无阻塞）。
- 所有目标 Workspace 运行脚本、受管层与 `verify` 校验全部为 `current` 且通过。
- 全量合规检查 `compliance.passed === true`（零结构问题、零不合规脚本、零私自修改 Rust 构建目录、零失效引用）。
- 返回 `passed === true` 且 `upgradeComplete === true`（退出码为 `0`）。

**若二次复检任一项未通过（退出码非 `0` 或 `upgradeComplete !== true`），严禁宣称升级完成**；必须继续按报告修复剩余项，直至重新执行 `--recheck` 全部通过。

## 6. 汇报结果

升级与二次复检全部通过后，向用户汇报：
- Harness 升级前后的提交 SHA（或已是最新）。
- 全部 Skills 能力包同步前后的提交清单。
- 清理/转换的不合规脚本清单、消除的 Rust 构建目录覆盖项、重构的文件位置与引用关系及项目测试/校验结果。
- 新版升级 Skill 执行二次复检（`self-update --recheck`）的完整结论与 `skill.sha256`。

详见 [检查与更新 Skill](https://github.com/BFTools3666/bifang-harness/blob/main/README.md#检查与更新-skill)。

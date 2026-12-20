# 更新记录

## 2026-12-20

- Harness、NSH 和 Rust Skills 同时推送时，同一份远端源码快照只在一台 macOS 运行器执行全量回归。其余仓库登记后释放 Linux 运行器，由短时任务核对报告并将结果写回推送提交的 `NSH / verified snapshot` 状态。空白 CI 运行器降低普通依赖的开发构建优化级别以缩短冷编译时间，同时检查 macOS 链接器的 `__eh_frame` 超限警告。

- [NSH 从零验证](GUIDE.md#nsh-从零验证) 已接入 Harness、NSH 与 Rust Skills 的 GitHub Actions。相关改动推送到 `main` 后自动核对提交，检查官方 CLI、空模块生命周期、远端 Skills、依赖图、原生窗口及离线 OTA，并保留诊断日志。

- NSH 新项目与 NSHM 自动登记的官方依赖统一使用 crates.io 精确版本，保留 CLI 修订号校验，避免官方 CLI 为未参与当前构建的包生成补丁。用 `NSH CLI 补丁包未选用` 检索诊断步骤。

- 新建本地 Rust NSHM 时仅依赖 `nsh-core`。工作区成员和 Rust 直接依赖分开登记，避免空模块触发未使用依赖警告。项目 Core 可用 `--dependency` 接入，应用 Rust 代码直接引用模块时可用 `--host-dependency`。
- 本地 Rust NSHM 的 `nsh:update` 和 `nsh:remove` 会同步 Cargo 工作区。移除模块保留源码，自动登记的依赖在工作区最后一个使用者退出后清理。
- 支持用中英文连写和并列主题检索同包能力。加载 NSH 指南时，独立的“升级”会带出应用更新和验收要求，“NSH 升级”指向框架指南。
- 受管 NSH 项目可用 `npm run nsh:add -- --path ext/<模块名> --init` 创建并接入 Rust NSHM。现有模块省略 `--init`。直接用官方 CLI 接入后，`nsh:check` 会补齐工作区登记。自定义包可带 `nsh-` 前缀，官方包仍须通过版本与来源校验。
- 新建 NSH 应用时，用 `load --task "TSX NSHM"` 查看状态归属、原生模块接入、请求与订阅的开发标准。指南随 NSH 适配器安装。
- 启用[应用更新](WORKFLOWS.md#应用更新与整包升级)时，从首发整包确定可用的交付方式。客户端、服务端、管理端与测试人员按相同目标核对普通升级、强更、OTA 和撤回。

## 2026-12-17

- 用 `load --task` 描述症状，按[工程与设计专项](WORKFLOWS.md#工程与设计专项)读取技术、界面及验收指南。聚焦加载时，同包无关能力的参考不再混入结果。普通加载仍支持选读可选能力的知识。
- 测试人员可在 QA Skill 目录用 `node scripts/qa.mjs cases --topic T01 --topic D06` 选取候选用例。新增均匀底色与多层叠色的对比度复核，缺失状态和复杂背景需补充证据。
- 对已登记的第三方框架补丁，用 [patch check](.agents/skills/bifang-workflow-stages/references/framework-patches.md) 检查来源、目标、依赖顺序和摘要。NSH 支持隔离试应用和构建回执。打包能力不支持补丁协议、回执缺失或不匹配时，Harness 会停止归档。
- 门户设计与验收指南随站点初始化同步。创建临时档案时解析系统临时目录的真实路径，兼容 macOS 的目录别名。
- 初始化选项和默认依赖保持不变。按原升级流程预览受管层变化，已锁定成员沿用各自来源。

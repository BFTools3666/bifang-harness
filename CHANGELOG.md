# 更新记录

## 2026-12-22

- `load --summary` 只列出各 Skill 与任务指南的用途和文件路径。
- 发布请求不再接受旧的 `after` 字段，远端用 `remote` 指定。Rust Server 创建请求中，gRPC 与消息队列需设置 `serverAdvanced: true`，`serverProtocols` 只接受表单列出的推送方式。
- 能力包缓存缺失的报错会提示 `--cache-dir` 应传的路径，GUIDE 补充 Rust 提交钩子的查看方式。
- Rust 结构检查和下游 Rust 规则迁入 Rust 能力包，CLI 与 MCP 共用领域库指南迁入 CLI 能力包，NSH 空模块用例和检索对照迁入 NSH 能力包，Rust Server 创建说明迁入其能力包。各仓库的职责和交付顺序见[能力归属与跨仓协作](GUIDE.md#能力归属与跨仓协作)。更新 Harness 后运行 `packs sync` 取得配套版本。
- 能力包可用 `references/agent-rules.json` 登记写入下游 `AGENTS.md` 的规则。

- [提交与合并 PR](GUIDE.md#下游生命周期) 不经过 GitHub Actions 或其他 CI/CD。`push` 在本机完成检查后直接合并，新建项目的 Agent 规则同步写明这一约定。

## 2026-12-21

- [NSH 文档提交](GUIDE.md#nsh-从零验证)在首次安装钩子时准备本地快照，减少重复启动 Git 和读取清单、索引与正文。提交前后并行核对能力包内容和执行权限。

- [NSH 文档提交](GUIDE.md#nsh-从零验证)批量读取 Git 文件，在同一 Node 进程中按角色和缓存复用检索索引。完整回退仍逐项验证，能力包和受管层在检查前后都要通过校验。

- [NSH 文档提交](GUIDE.md#nsh-从零验证)复用未变化的源码快照和能力包，按锁定版本修复损坏的缓存。全量回归继续使用独立空缓存。

- [NSH 文档提交](GUIDE.md#nsh-从零验证)只核对受影响的检索词、角色和关联 Skill。无法判断范围时自动执行完整检索和加载。

- [NSH 提交前检查](GUIDE.md#nsh-从零验证)对纯文档、知识索引和 Skill 说明仅验证检索与加载。三个仓库中任何一个暂存了模板、脚本或依赖变更，都会保留全量从零回归和警告检查。

- NSH 提交前检查并行验证两个新项目和配套测试，批量执行检索与角色加载。可通过 `NSH 回归耗时` 找到分项计时和日志位置。

- [NSH 从零验证](GUIDE.md#nsh-从零验证)随源码提交自动在本机执行。Harness、NSH 和 Rust 源码仓按暂存区内容共享通过记录，跳过无关提交。
- 移除三个源码仓库的推送回归和定时核对。

## 2026-12-20

- 新增 [NSH 从零验证](GUIDE.md#nsh-从零验证)，覆盖官方 CLI、空模块生命周期、远端 Skills、依赖图、原生窗口和离线 OTA，并保留诊断日志。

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

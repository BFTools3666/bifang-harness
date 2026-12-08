# Rust Server 首批业务场景知识与规则 Plan

2026-12-07 · 已确认并实施

首批规则已接入 Rust Server 的 [业务场景与验收](https://github.com/BFTools3666/bifang-skills-for-rust-server/blob/main/.agents/skills/rust-server-adapter/references/business-scenarios.md)。Harness 已验证业务词检索、Skill 加载、新建成员安装和既有成员升级。

## 目标与范围

在 `bifang-skills-for-rust-server` 把后端实验提炼成业务设计、实现和评审可用的规则。按提交结果未知、数据写错、权限越界、发布中断和异步漏处理等后果排序。每个场景说明何时适用、业务必须作出的决定、实现边界和验收证据。

本次以 Rust Server 能力包为目标，按通用 Rust HTTP 服务设计。项目负责人在下游 Plan 中根据实际业务标注适用场景。首批建议两项服务基线、四项按业务触发的规则，另列后续专题。能力包进入实施时沿用已有运行默认项、创建表单、依赖和门禁。

盘点基线为 Rust Server 能力包 `18c1e39` 和 Harness `a726007`，素材来自 78 个后端实验主题及独立 JWT 项目，提炼后的规则和示例全部收录在能力包内。已有能力覆盖 Axum/Tokio、Scalar/OpenAPI、GraphQL、WebSocket/SSE、中间件、持久化、缓存、消息队列、日志和业务验收；本轮补充这些能力在真实业务失败时的处理约定。 [Rust Server 能力清单](https://github.com/BFTools3666/bifang-skills-for-rust-server/blob/main/README.md) · [Harness 能力地图](../../../CAPABILITIES.md#rust-server)

## P0 服务基线

### 1. 接口契约与客户端兼容

- **适用场景**　Web、客户端或外部系统调用的 API，尤其是已有消费者的接口升级。
- **写入规则**　为实际路由记录调用者、权限、请求响应、稳定错误码和可重试语义。REST 变更同步 OpenAPI 与 Scalar，涉及 GraphQL 时同步实际 SDL。兼容性以在用客户端为准，新增字段也要考虑严格解析。破坏性变更明确并行版本或迁移窗口、调用方切换和旧接口退役条件。
- **验收**　实际启动服务，核对路由、文档和错误契约。用代表性旧消费者或固定契约验证旧请求及关键响应仍可解析。变更发生在跨端链路时，同时验证实际前端适配层。
- **归属与依据**　扩充 `rust-server.adapter` 的 `references/http-protocols.md`，由 `rust-server.test` 引用验收入口。 [HTTP 协议与兼容](https://github.com/BFTools3666/bifang-skills-for-rust-server/blob/main/.agents/skills/rust-server-adapter/references/http-protocols.md)

### 2. 请求预算、资源上限与上线恢复

- **适用场景**　有外部依赖、慢查询或高成本请求时检查超时和资源预算。在滚动发布、长连接或后台任务参与时检查就绪和停机。
- **写入规则**　配置端到端时间预算，并向应用可控的下游传递剩余预算。明确并发、排队和等待上限，区分调用方限额与服务容量耗尽。自动重试交给单一责任层，只对可安全重放的瞬时故障启用，设置次数及总预算，使用退避和抖动。外部写超时进入查状态或业务恢复流程。请求日志可关联且排除凭证，指标按路由或依赖等有限维度聚合。部署对接时分离存活与就绪，摘除流量后有界排空在途请求、流和 worker。
- **验收**　用可控慢依赖和满队列验证实际耗时、下游调用次数及响应合同。有进程编排时，验证关键依赖故障时就绪与存活的区别，并用实际退出信号核对最长排空时间和资源清理。核对日志能关联故障且无凭证。
- **归属与依据**　`rust-server.http-middleware` 管请求治理，`rust-server.logging` 管日志与诊断证据，`rust-server.adapter` 的运行指南管探针和停机，`rust-server.test` 汇总验收入口。实验中的本地 sleep 只能证明本地等待结束。 [请求预算与重试](https://github.com/BFTools3666/bifang-skills-for-rust-server/blob/main/.agents/skills/rust-server-http-middleware/references/request-resilience.md) · [健康探针与有界停机](https://github.com/BFTools3666/bifang-skills-for-rust-server/blob/main/.agents/skills/rust-server-adapter/references/service-lifecycle.md) · [服务可观测性](https://github.com/BFTools3666/bifang-skills-for-rust-server/blob/main/.agents/skills/rust-server-logging/references/service-observability.md)

## P1 按业务触发

### 3. 重复提交、并发写入与外部副作用

- **适用场景**　创建订单、库存扣减、审批流转、按唯一键创建资源，以及提交后客户端断线的写操作。
- **写入规则**　从数据库唯一约束、条件更新或事务锁中选用能保护业务不变量的最小机制。需要跨请求重放时，约定幂等键的调用方、租户和操作作用域、请求指纹、结果保留期，以及在途、同键不同参数和未知结果的响应。关键业务结果与幂等事实的提交边界须可恢复。保持数据库事务短，外部副作用另行定义去重、结果查询、对账或补偿。
- **验收**　同键并发和服务重启后重放仅产生一次业务结果。同键不同参数触发约定冲突。并发写入仍满足库存、唯一性或状态机约束。补测写入中断、响应丢失、跨租户隔离与事务回滚。
- **归属与依据**　`rust-server.persistence` 管存储一致性。HTTP 中间件与客户端恢复文档引用其合同中的外部接口部分。内存支付实验用于说明现象，其幂等记录缺少持久化、指纹、保留期和处理中恢复。 [业务写入与幂等恢复](https://github.com/BFTools3666/bifang-skills-for-rust-server/blob/main/.agents/skills/rust-server-persistence/references/write-consistency.md)

### 4. 账号会话、资源授权与撤销

- **适用场景**　有登录、角色、团队、租户或私有资源。自建账号才进一步设计密码、会话续期和撤销。
- **写入规则**　服务端从可信身份解析权限范围，并在实际资源读取和写入处校验租户、归属和操作权限。定义会话失效、登出、权限变更后的行为。自建账号使用已审查的密码哈希与会话实现，先选择会话模型再约定续期、并发刷新、撤销期限和凭证保留。已有身份提供方沿用现有会话合同。使用浏览器 Cookie 时单独核对 CSRF 与 Origin 策略。邮箱验证码沿用已有专项规则。
- **验收**　覆盖未登录、资源不归属、跨租户、权限撤销后的读写失败及合法访问。自建会话按所承诺的有效期测试过期、登出、并发刷新与跨实例或重启后的撤销行为。
- **归属与依据**　在 `rust-server.http-middleware` 下增加身份与授权参考，由适配器链接，并引向现有邮箱验证和 React 会话合同。JWT 实验的撤销记录在重启后丢失，且刷新与登出交错时存在未撤销的边界。 · [React 身份合同](https://github.com/BFTools3666/bifang-skills-for-react/blob/main/.agents/skills/web-implement-auth-session/references/identity.md) [身份认证、会话与资源授权](https://github.com/BFTools3666/bifang-skills-for-rust-server/blob/main/.agents/skills/rust-server-http-middleware/references/authentication-and-authorization.md)

### 5. 可变列表与有历史数据的迁移

- **适用场景**　订单、审计、消息等连续翻页的列表或导出，以及已上线数据库的结构和数据变更。
- **写入规则**　列表明确排序、过滤、大小限制及是否需要同一数据快照。已有页码接口沿用已发布合同。连续浏览的大列表在新建或确认变更游标合同时，采用可稳定比较的复合排序和唯一的末级排序键，按实际过滤与排序核对索引。迁移按所用数据库和部署方式评估锁等待、新旧版本共存、可恢复回填及收尾。需要多版本共存时采用扩展、回填、切换、清理的顺序。备份证据、隔离演练与生产执行使用 Harness 现有流程。
- **验收**　按业务可见性承诺测试翻页间插入和删除、相同排序值、越界筛选及中断后续跑。迁移使用代表性历史数据和目标方言，核对迁移后业务断言、旧版本兼容期及回退或恢复。
- **归属与依据**　`rust-server.persistence` 增加查询与迁移参考，并链接 Harness 数据库迁移章节。实验的 PostgreSQL 索引和锁配置仅用于解释对应方言。 · [Harness 数据库迁移流程](../../../WORKFLOWS.md#数据库迁移) [可变列表与在线迁移](https://github.com/BFTools3666/bifang-skills-for-rust-server/blob/main/.agents/skills/rust-server-persistence/references/query-and-migration.md)

### 6. 后台任务、可靠投递与失败重放

- **适用场景**　订单提交后要发通知或同步外部系统，或批量导入导出需要跨进程重启继续处理。
- **写入规则**　先定义业务任务 ID、可见状态和完成条件。业务写入与必达事件绑定时，在同一数据库事务记录业务状态和 Outbox。投递器重启后继续处理，发布结果未知时复用消息 ID。消费者在业务提交后确认，按稳定标识去重。设置失败分类、重试上限、死信告警和受控重放。消息积压按数量、最旧任务年龄和失败结果观测。
- **验收**　用实际选定的存储与隔离 Broker 测试提交后投递暂停、发布后标记前中断、消费提交后确认前重启。恢复后业务副作用只发生一次。失败任务隔离后可以按原标识重放。纯数据库任务按其实际执行路径验证。
- **归属与依据**　`rust-server.message-queue` 增加 Outbox 与重放指南，引用 `rust-server.persistence` 的事务原则。实验中 Redis 投递和标记之间存在重复窗口，多投递器认领和进程监管需要另行实现。 [后台任务与可靠投递](https://github.com/BFTools3666/bifang-skills-for-rust-server/blob/main/.agents/skills/rust-server-message-queue/references/reliable-delivery.md)

## 后续专题及启动条件

| 专题 | 何时启动 |
| --- | --- |
| 缓存击穿、回源合并和多级一致性 | 已启用缓存且遇到热点、有明确陈旧窗口或回源容量要求。 |
| 实时推送的慢客户端隔离、重连与持久重放 | 业务承诺通知不丢、离线追赶或大规模推送。首批沿用已有 WebSocket/SSE 快照、重放和缓冲规则。 |
| 大文件直传、断点续传、流式导出 | 文件大小、带宽或执行时间超出已有传输与任务能力。 |
| 金额精度、时区、软删除与历史快照 | 业务合同明确货币精度、本地账期、恢复需求或历史成交口径时纳入领域规则。 |
| 定时调度、OAuth/OIDC、熔断降级、灰度发布与微服务补偿 | 已有明确的调度、身份平台、故障隔离、部署或跨服务一致性需求。 |

## 实施顺序与归属

1. 评审首批适用范围。进入实施后先同步实际改动仓库的远端主线，并核对能力包、Harness 与下游资料入口。优先更改 Rust Server 现有 Skill。业务不变量由下游领域层所有，数据库迁移授权由 Harness 流程所有。
2. 先落地接口契约和服务可靠性基线，再写四组业务参考。各 Skill 正文只放触发条件、必须满足的规则和验收入口。案例、备选方案和演练步骤归相应 `references/`。提炼案例的业务前提及失败复现，实施文档注明内存、假依赖和真实依赖边界。
3. 在适配器的源码入口和 `references/downstream.md` 增加场景导航，更新既有 `pack.json` 检索词。只有空缓存也要命中新增主题时才改 Harness 的 `scripts/catalog.json` 摘要和检索词。若登记项对生成地图有影响，由 Harness 重新生成地图。首批以可发现、能加载、下游可离线阅读的资料交付。

## 实施验收

1. **知识覆盖**　六组场景均有适用条件、规则、生效边界和正反验收。按影响选取四类最小证据，覆盖结果未知后重放、并发修改、权限隔离、异步恢复。超时和滚动发布规则另用受控失败与真实退出信号核对。
2. **Harness 接线**　用 `discover --packs-dir .. --pack rust-server --query <业务词>` 分别查询客户端兼容、上游超时、幂等性、权限撤销、在线迁移和事务发件箱，命中对应能力。用 `load --packs-dir .. --select <能力 ID>` 读取规则入口。生成一个隔离的 Rust Server Workspace 检查受管 `SKILLS.md` 的本地链接，既有受管层的接线受影响时多走一次升级预览及应用验证。
3. **工程门禁**　从 Harness 执行 `node scripts/harness.mjs validate --packs-dir .. --check-map` 及直接关联的搜索、加载和工作区测试。若实施修改 Rust 模板或新增可运行夹具，按包规则执行受影响的 Cargo 格式、Clippy 和测试，使用设备共享构建目录。行为证据注明是真实进程及依赖、测试夹具还是能力包内的示例。

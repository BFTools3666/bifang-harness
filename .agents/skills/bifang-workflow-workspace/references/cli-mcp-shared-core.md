# CLI 与 MCP 共用领域库

在 Workspace 根创建 CLI 与 MCP 两个成员后，先确定哪些用例属于同一个产品。例如 CLI 的 `note read` 和 MCP 的 `read_note` 可以同时调用 `notes_domain::read_note`。

1. 在根 `framework/notes_domain/` 实现请求、返回值、权限校验和可判断的领域错误。给用例写成功、不存在和权限不足的测试。保留中性项目原有状态命令，直到产品定义批准并接好实际用例。
2. 在 Workspace 根 `Cargo.toml` 的 `members` 登记 `framework/notes_domain`，并在 `[workspace.dependencies]` 添加 `notes_domain = { path = "framework/notes_domain" }`。两个成员的 Core 门面清单使用 `notes_domain.workspace = true`，门面转发同一批类型和函数。保持两端各自的公开二进制名和版本来源。
3. CLI 负责参数、JSON 信封、诊断标准流和退出码。MCP 负责工具 schema、结构化结果以及协议层与工具层错误的区别。领域库统一业务错误含义，例如 `NoteNotFound`。两端各自验证映射，文件和权限判断由同一用例执行。
4. 检查两个成员的 `stages.json` 均运行各自的进程测试和 `cargo test --manifest-path ../framework/notes_domain/Cargo.toml`。整理默认中性库时，先核对两端对旧库的引用，再删除已无消费者的旧库和 Cargo 登记。用 `test --root <Workspace> --project <成员ID>` 分别验证两条路径。

可从 CLI 与 MCP 能力包的产品示例开始。归档验收分别配置同一个只读用例的 CLI 参数和 MCP 工具调用。

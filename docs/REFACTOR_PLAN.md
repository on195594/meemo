# Meemo 重构方案：后端一次性切换 TypeScript，保留 Vue 3 与 MongoDB

**状态：TypeScript 切换设计与验收记录。** 行为基线 `2c5610b`。本方案定义任务、依赖与验收；[AGENTS.md](../AGENTS.md) 定义长任务执行和恢复规则。本文不是开工或上线指令，不替代[当前架构](ARCHITECTURE.md)或[生产操作手册](BACKUP_RESTORE.md)。

## 1. 决策与范围

**一次性重构，不做渐进迁移。** 在隔离分支原位替换后端源码、测试和 Node 脚本，同时完成业务解耦、调用方迁移及构建链更新。主线只接收一个完整、已验证、可整体回退的提交。不建立平行源码树，不保留旧入口、转发模块、双加载器或切换开关。旧实现只在 Git 基线中查阅。

**一次性指交付边界，不是从零重写。** 复用已验证的算法、依赖和行为测试；允许在分支内多次检查、修正和记录进度，但不存在需要单独发布或保持可运行的过渡版本。

- **保留现有技术栈。** Node.js、Express、Vue 3、Vue Router、MongoDB 官方驱动、文件系统附件和模块化单体。业务决策使用纯 TypeScript，Vue 只负责视图与交互；继续使用 MongoDB 的单文档原子更新、索引、会话和授权存储。
- **保留持久化和外部契约。** 沿用现有集合、ObjectId 及对外 24 位十六进制 ID、版本条件写入、搜索与分页、会话和 MCP 授权。保持 REST、MCP、公开分享、RSS、离线隔离和编辑冲突行为。
- **不做存储迁移。** 不建第二套后端，不引入通用数据库适配层、双写、历史回填或旧格式兼容层。无需清库或重新注册。测试使用合成数据和独立临时资源，不读写生产库，不重建共享服务。

## 2. 规则归属与数据流

### TypeScript 与 Vue 的边界

- **`shared/`：两端已在使用且语义相同的规则。** 从颜色键和标签词法开始。共享模块可互相导入，但不依赖第三方运行时包、Node 专用模块、DOM 或 I/O。共用 DTO 仅含公开传输字段，不共享数据库行、凭证、UI 展示或权限判断。只有一个调用方的逻辑留在所属模块。
- **`src/`：服务端规则与 I/O。** 全部后端源码和测试使用严格 TS。沿用 Express、Zod 和现有 MCP SDK 做边界校验；TS 类型不代替运行时校验。Markdown 上下文扫描归后端，浏览器继续用 markdown-it 和 DOMPurify 渲染、消毒。
- **`web/src/domain/`：仅前端使用的纯决策。** 用普通数据实现更新构造、字段合并；不导入 Vue、路由、HTTP 客户端或浏览器存储。`api/` 管传输，`composables/` 管响应式状态、请求顺序、生命周期与副作用，`.vue` 管展示和交互。
- **复用优先。** 路由、响应式更新、组件销毁和焦点约束继续交给 Vue Router、Vue 和 focus-trap。不重写 DOM 渲染器、事件总线、校验器或状态库；语言转换不改变无关业务行为，不拆空模块或引入整套 ORM、DI、构建框架。

### 笔记链路

```text
REST 全量 PUT ─┐
               ├─ 明确允许的变更 → 笔记写入逻辑 → 原子写入 → 按入口返回结果
MCP 局部更新 ──┘                       │
                               正文 + 最终附件 → 标签、外链
导入（校验、文件暂存、批量提交）───────────┘ 复用内容派生，不逐条调用 HTTP

REST / MCP / 公开列表 → 确定可见范围 + 解析词项 → MongoDB 过滤、排序与分页
```

| 规则 | 唯一归属 | 不应再出现的做法 |
|---|---|---|
| 颜色键、标签词法 | `shared/note-colors.ts`、`shared/tags.ts` | 手写多份枚举、类型联合或标签字符集 |
| Markdown 上下文、正文派生 | `src/note-content.ts` | 在每个写入口决定附件是否参与解析 |
| 当前用户的笔记变更与字段构造 | `src/services/thing-service.ts` | REST、MCP 分别拼数据库参数 |
| 助手可改字段、私有笔记限制、操作记录 | `src/services/mcp-note-service.ts` | 将工具输入直接展开到数据库更新 |
| 搜索词、短语、标签和模式 | `src/services/search-service.ts` | 在路由或界面生成数据库语法 |
| 所有者限定、版本条件、持久化及索引 | `src/database/` | 路由和服务直接操作集合、构造驱动查询或推断索引策略 |
| 路由筛选、列表请求与写后同步 | 路由是筛选事实来源；`web/src/composables/useNotes.ts` 管列表 | 用列表当前值替代编辑开始时的基线 |
| 提交内容、冲突合并、编辑草稿 | `web/src/domain/noteMutation.ts` 构造请求与合并；编辑器负责基线、草稿、重试 | 置顶时重写正文，多个组件各自重建 PUT |

不按文件行数拆分。保持一个应用装配入口；只为隔离 I/O、收拢规则或支持真实复用而提取模块。

## 3. 一次性交付范围

### 后端与工具链

- **全量转换。** `app.js` → `app.ts`；`src/` 下全部源码、测试和辅助文件、`scripts/build-frontend.js` 与 `scripts/gc-attachments.js` 一并改为 TS。保留浏览器直接加载的 `web/public/sw.js` 和 Shell 运维脚本；它们不是第二套后端。生成物不入库。
- **一个运行路径。** 根包显式声明 ESM，使用 Node 24 原生类型擦除，统一以 `node app.ts` 启动。相对导入写实际扩展名，类型用 `import type`。替换 CommonJS 启动判断和目录定位，验证导入模块不会启动服务或执行 GC。核实本机、CI 和 Alpine 镜像支持所用 Node API；不为旧运行时留后备入口。
- **类型检查覆盖整个范围。** 根包声明 TypeScript 和所需类型依赖；根 `tsconfig.json` 使用 `strict`、`noEmit`、`NodeNext`、`allowImportingTsExtensions` 和 `erasableSyntaxOnly`，覆盖入口、服务、共享模块、测试和 Node 脚本。启用 `verbatimModuleSyntax: true`，让类型检查拒绝将纯类型作为值导入，避免 Node 启动时找不到导出。CI 执行 `npm run typecheck`，不靠 `allowJs`、排除测试、批量 `any` 或关闭检查来达标。
- **共享源码直接消费。** `web/tsconfig.json` 保持 `noEmit`，开启 `allowImportingTsExtensions`，让 `vue-tsc` 接受共享模块间的 `.ts` 导入。沿用 Vite 和现有两套类型检查，不另建共享包或禁止模块互引。验证开发服务器能读取 `shared/`，不放开整个文件系统。Docker 的 `web-builder` 和最终镜像各自按相同相对布局复制 `shared/`；运行镜像保留根 `package.json`，不依赖开发工具。
- **入口一起更新。** 同步根包脚本、锁文件、`runTests` 的 Mocha 匹配与定向命令、`localdevelopment`、`start.sh`、CI、GC 调用与文档。排除本地检查点和生成物。

### 必须同时满足的行为

下表沿用编号和**重构前**路径，方便查找调用链。各行是同一版本的验收项，不是独立提交或交付阶段。

| 任务与入口 | 改动 | 完成标准 |
|---|---|---|
| A1 测试隔离：`runTests`、`src/test/helpers.js` | 默认使用一次性容器。测试入口统一生成本次专用库名，按驱动解析的实际库名核对；外部测试连接也只能使用明确指定的可丢弃测试库。直接运行套件未获测试目标时拒绝清理，不回退到应用配置。纯搜索、内容测试移出 MongoDB 钩子，`npm run test:unit` 复用 Mocha。 | 主机名或参数带 `test` 但库名不合规时，在任何清理前拒绝；无 Docker、无数据库连接时纯测试通过。 |
| T1 共享颜色契约：`src/note-colors.js`、`web/src/api/types.ts`、`web/src/constants/noteColors.ts` | `shared/note-colors.ts` 定义 `NOTE_COLORS` 常量并用 `as const` 推导 `NoteColor`。`src/http/` 用 `z.enum(NOTE_COLORS)` 校验 REST 和 MCP 输入；前端只维护显示名与样式，后端保留错误码和缺省策略。 | 12 色顺序、缺省值和非法值行为不变；REST、MCP、导入与颜色选择器消费同一组键。无手写重复联合类型，干净安装、开发、测试、生产镜像均能加载。 |
| A2 内容派生：`thing-service.js`、`mcp-note-service.js`、`import-export-service.js` | 从 `src/tags.js` 和 `web/src/utils/markdown.ts` 提取共享标签词法，搜索和高亮仅复用相同语义。抽出纯扫描、派生与富文本渲染，复用现有上下文扫描器。输入为 `{content, attachments}`，附件必须显式传入。MCP 创建显式传空附件；更新使用原附件，正文未变时复用已存标签和链接类型，保持不渲染。 | 附件 `plan#123.txt`，正文 `see [plan#123.txt] #real`，REST、MCP 更新及导入均只得到 `real`；移除附件但保留正文后重算。代码块、链接、WikiLink 和重复标签不回退。 |
| A3 写入契约：`src/http/routes/things.js`、两个笔记服务、`src/database/things.js` | 把 13 个位置参数改为 `put(ownerId, id, change)`。REST 解析全量替换，MCP 先按白名单合并局部变更，再共用字段构造。只写显式允许的字段，不增加 REST 写前读取。 | 同版本竞争仅一次成功；未授权、已删除或版本错误不修改任何派生数据。助手不可修改公开或共享笔记，保留单级撤销记录和所有者接管语义。 |
| A4 前端变更：`useNotes.ts`、`NoteDetailModal.vue` | 抽出纯 TS `noteMutation.ts`，用 `UpdateThingRequest` 约束更新、撤销及三方合并，直接用 Vitest 的 Node 环境测试，不挂载组件。区分“未编辑正文”与“正文为空”；只在校验时判断空白，不把 `trim()` 后的旧正文写回。比较基线时保留有意义的缩进。 | 对 `"    #work\n"` 置顶、改色、归档或撤销后正文逐字不变，标签仍为空。并发修改不同字段可合并；同字段冲突或助手抢先写入时保留草稿。 |
| A5 应用隔离：`app.js`、`src/lifecycle.js`、`src/http/app.js`、`src/http/session.js` | 启动入口按实例把 `db` 绑定到现有数据访问函数（如 `createRepos(db)`），索引初始化也走该实例。服务只接收用到的依赖，不套逐层工厂或全局容器。移除 `config.db`，将附件引用查询收回 `database/things.ts`。 | 用同一客户端的不同库、不同临时附件根目录验证 A、B 互不影响，覆盖第 4 节的会话、关闭与 GC 行为。 |
| A6 搜索边界：`search-service.js`、`src/http/routes/public.js`、`src/database/things.js` | 复用分词，传普通词项、模式和明确的列表范围。数据库层一次构造原生过滤条件，生成 `$text` 时同时决定得分投影和排序，列表与 MCP 摘要共用。删除 `queryHasText`、`queryHasDeleted`，不引入 AST、查询编译器或可独立漂移的标志集。 | 私有、公开、MCP 各自保留范围；纯标签即使请求全文模式也不取 `textScore`。断言结果和顺序，不锁死 MongoDB 查询对象。 |

### 分支内验证顺序

1. 记录基线提交和套件清单。先验证 A1 的拒绝路径，再在一次性环境复现 A2、A4、A5 的反例。用 T1 的真实颜色模块先跑通 Node、单个 Mocha TS 用例、`vue-tsc` 和 Vite，尽早发现加载问题。
2. 区分语言转换和行为改动的本地检查点，方便定位回归；不向主线提前提交 A1 或 A4。前端先收拢请求构造和合并，只有多处仍维护同一保存状态时才提取 `useNoteEditor`。
3. **ESM 测试按实例替换依赖。** `import-hardening-test.js`、`attachment-gc-test.js`、`mcp-test.js` 目前会改写模块方法。迁移时不要给只读的 ESM 命名空间赋值；优先用真实临时资源触发失败，必要时给当前实例传入替代的写入、文件操作或用户查询函数。保留批量插入中途失败后的回滚、GC 扫描失败不删文件、认证中断释放并发名额的断言，不引入全局 Mock 层。

## 4. MongoDB 回归重点

下列基线 Mocha 套件随源码转为 `.ts`，在一次性 MongoDB 上验证实际行为。纯规则测试不启动数据库；存储行为不靠模拟驱动或第二种数据库证明。

| 变更 | 需要证明的行为 | 优先复用的测试（`src/test/`） |
|---|---|---|
| A2、A3 内容与写入 | `things` 单文档同时保存正文、附件、标签和外链；以所有者、删除状态和版本为原子写入条件。两个同版本请求只成功一次。标签用量按出现次数聚合，保留重复、归档和回收站语义。 | `things-test.js`、`thing-revision-test.js`、`mcp-test.js`、`export-roundtrip-test.js` |
| A5 实例隔离 | 为 `connect-mongo` 显式传 `{ client, dbName: db.databaseName }`。A 的会话不能登录 B；探活、索引、笔记、GC、MCP 授权只访问所属实例的库和目录。保留滚动续期、授权码一次消费、撤销和过期拒绝，不依赖 TTL 清理时间。 | `runtime-lifecycle-test.js`、`auth-test.js`、`attachment-gc-test.js`、`mcp-test.js` |
| A6 搜索与分页 | 中文子串与多词 AND、英文词干与普通词 OR、短语、混合标签。区分纯标点（忽略）与 `#-foo`（不得退化为无过滤）。置顶优先，有全文条件时再按得分降序，最后按修改时间和 ID 降序；验证跨置顶游标、全文偏移与用户隔离。 | `search-text-index-test.js`、`things-test.js`、`mcp-test.js` |

**连接由创建者关闭。** `connect-mongo` 的 `store.close()` 会关闭底层客户端。借用连接池的会话存储不单独关池；启动失败和正常停机都只释放本实例拥有的资源。验证关闭 A 后 B 仍能读取会话和笔记，外部客户端仍可用；自建连接只关闭一次。沿用现有索引和部署方式。

## 5. 整体验收与交付

在与合入内容一致的干净检出中，从锁文件安装两端依赖，按 [AGENTS.md](../AGENTS.md) 完成以下验收。任一必需检查未通过，保留分支和检查点，不向主线提交部分实现。

1. 检查旧入口、源码副本、导入路径和启动命令均已清理；同步 README、贡献指南、架构、Agent 规则及命令示例。确认生产、开发和测试都加载同一份 TS 实现。
2. 运行纯测试、两端类型检查、前后端全套测试和前端构建。对照基线核对 Mocha 实际发现的套件，防止改扩展名后漏跑或零测试通过。验证定向执行、应用启动与关闭、附件 GC 隔离 dry-run。
3. 完成隔离 Compose 验证。确认最终镜像加载共享 TS，走通注册、登录、附件、笔记、分享与导入导出。验收通过后一次合入，不自动部署。需撤回时整体 revert 该代码提交，不重置数据库。回退也会撤掉 A1 与 A4；旧版本只用临时容器测试，恢复编辑前复核正文保护。

交付时按第 3、4 节对照基线，列出已验证提交、本地与 CI 结果、失败或未执行的检查及恢复步骤；沿用 [AGENTS.md](../AGENTS.md) 的单一检查点。

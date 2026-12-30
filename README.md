# 纸间 · 小说创作工作台

包含公开书城和独立管理端的小说创作平台。可生成和编辑小说概要、故事资料、章节大纲与正文，支持章节事实记忆、选段修订、版本恢复和流式草稿预览，适配桌面与手机。

## 使用

新建作品后先写概要和核心冲突，再在“作品设定”的故事资料中用 `# 故事主线`、`# 人物` 等标签整理设定，也可以插入默认模板。生成大纲、追加或插入章节、逐章写正文时，AI 会参考这些设定。生成结果在预览中确认后才写入；可停止流式输出，已收到的文字会保留为近期草稿。选中正文片段可扩写、重写、缩写或润色。替换全书大纲、采用 AI 修订等操作会建立可恢复的快照。作品和章节均为软删除，恢复入口暂未提供。

首页 `/` 为公开书城，只显示明确发布且有可读章节的小说。右上角“管理”进入 `/manage`，输入独立管理口令后创作、配置模型和发布；口令用 HttpOnly、Secure、SameSite Cookie 保持 7 天。管理者跨浏览器共用 D1 中的作品，读者无需登录。管理口令和会话签名密钥必须分别由服务端 Secret 提供。

迁移 `0009_shared_workspace.sql` 将原浏览器工作区中的作品归入共享区，保留章节、正文、版本、AI 草稿和软删除状态。已打开的其他页面刷新后即可看到最新作品；当前不提供多人实时协同编辑。新页面按正文与章纲版本保存，遇到另一页面的较新修改会停止写入并提示合并，避免直接覆盖。

### 长篇创作与一致性

作品设定内统一管理全书大纲、创作风格和自由故事资料。「设定集、逐章记忆与影响追踪」支持将资料整理为人物、世界规则、时间线和伏笔候选；作者确认后才成为正式设定。同名状态变化可以合并到已有条目，别名歧义不会直接匹配，揭露边界跟随绑定的章节。

老作品可以选择章序范围，从已有正文批量提取独立摘要、事实记忆和带原文证据的设定候选。任务逐章调用当前模型，进度保存于 D1，支持暂停、重试和续跑；关闭弹窗后不再继续处理下一章，当前请求会完成或超时。任务锁有效期为 3 分钟，刷新后如另一会话尚在运行，需要等其结束或锁到期再继续。正文版本未变且已有记忆的章节会跳过。

正文草稿生成后自动进行采用前一致性检查，核对相关设定、时间与信息边界、前情及相邻章纲。报告引用须能对应草稿与参考原文，作者可忽略、有意保留或让 AI 修正。停止生成的残稿可手动检查。检查不能保证发现全部问题；草稿或依据变化后标为过期。也可在批量入口逐章扫描已写正文，近期结果在「影响与引用记录」查看。

正文采用后自动更新该章摘要与事实，关键状态、时间线和伏笔变化以候选形式等待确认。手动修改正文使旧记忆过期，生成时不再引用旧记忆。每次生成保存实际提示词、引用 ID 与版本、模型和预算排除记录；设定、摘要和相关章节顺序变化会标记引用章节待复核，不自动改写正文。

模型设置可填写实际上下文容量。默认按 24000 tokens 保守规划，预留 6000 输出与 2048 余量，并按字符估算输入；硬性规则和强制补选不能被静默裁掉。普通前情优先减少较远章节，必要内容仍放不下时拒绝生成并提示缩小范围或调整容量。不会自动探测服务商容量，也不是精确 tokenizer。

新增迁移 `0010`、`0011`、`0012` 建立设定版本、逐章记忆、引用快照、检查报告、批量任务及章节揭露锚点，保留已有作品和正文。AI 预览支持手动修改、新旧对比及保存草稿；作品可按书名搜索、按自定义标签筛选。自动检查、记忆整理及批量任务都会消耗当前模型调用次数，沿用默认模型每日全站 30 次的上限。

“大纲”和“正文”均可连续浏览：上下滚动自动预加载相邻内容，点击章节目录可直接跳转，目录高亮随阅读位置更新。大纲每批最多 20 章、正文每批 3 章；预加载仅获取已保存内容，不调用 AI。阅读位置按作品和模式保存在当前浏览器，刷新或从单章编辑返回时恢复。

点击“编辑本章”进入单章编辑，选段扩写、重写等操作在编辑器中使用；保存后点击“连续浏览”返回。AI 面板显示明确的目标章节，生成与草稿待采用期间滚动不会更换目标。首次打开先读取轻量目录，正文按需加载；完整导出与 AI 前文读取不受当前已浏览章节范围限制。

默认 DeepSeek 密钥只在服务端使用。默认模型每日限全站 30 次，所有管理会话共用此额度；自定义模型的密钥只在页面内存中使用，刷新后需重新填写。非密钥的模型地址、名称、温度、阅读位置和未创建作品的临时输入保存在当前浏览器本地。

### 公开阅读与发布

- 首页支持书名 / 作者搜索、公开标签和连载状态筛选，每页 12 本，按最近发布更新排序。
- `/novels/[id]` 展示公开简介、作者、封面和已发布目录；支持开始、继续和最新章节阅读。
- `/novels/[id]/chapters/[chapterId]` 提供字号、行距、纸色 / 明亮 / 夜间、目录、前后章和下一章预加载。阅读位置仅保存在当前浏览器，小说数据仍在数据库。预加载命中后先校验在线发布版本，下架章节不会从旧缓存展示。
- 在“作品设定 → 小说发布”填写独立公开信息，可让 AI 起草简介，采用后仍须发布。该 AI 操作只参考书名、风格和前三章章纲；作者应检查剧透内容。
- 封面接受 JPEG、PNG、WebP，浏览器裁剪成 3:4、压缩至约 128 KB 后存入 D1，不需要配置 R2。留空使用文字封面。
- 勾选本次章节，每批最多 50 章；保存公开信息草稿不会上架，必须先预览，再“确认发布”。公开书籍与正文保存独立快照，管理端后续改稿不会立即公开。只更新公开信息时可以不选章；首次发布必须有非空正文。
- 默认保留已有公开目录的相对顺序，新增章节按创作位置插入；显式勾选同步顺序后才重排公开目录。预览会展示完整目录、章节变化和正文节选；预览依据变化则拒绝发布，需重新预览。
- 可单章取消发布或整书下架，再次选章发布即可上架；删除作品 / 章节会同步下架，数据与发布历史保留。替换创作大纲不改动独立的公开快照。
- `0013` 新增公开信息、书籍快照、章节快照、发布事件和管理尝试记录；不会自动发布任何已有作品。发布历史保留正文变更快照，当前页面仅展示记录，尚无一键回滚入口。

### 管理口令

管理端必须配置独立的服务端 Secret：`ADMIN_PASSWORD`（至少 12 字符，建议随机长口令）和 `SESSION_SIGNING_KEY`（至少 32 字节、随机且与口令不同）。缺少任一配置、过短或复用密钥时，管理端拒绝登录和访问私有接口，公开书城仍可阅读。

**升级前**先确认实际 Worker / D1 绑定及可用恢复点，设置两项新的 Worker Secret，再通过独立测试实例验证。改密同时轮换签名密钥可撤销所有旧会话；本次签名协议升级也使旧会话失效。不要把 Secret 写入源码、README、构建产物或 CI 日志。退出管理会清除当前浏览器会话，登录仍按 IP 每 10 分钟限制 8 次尝试。

## 开发

`npm run db:generate` 生成 D1 迁移；`npx tsc --noEmit` 与 `npm run build` 验证代码。数据库结构见 `db/schema.ts`，迁移按 `drizzle/` 中的编号顺序执行。Sites 发布时会应用待执行的迁移。

`pnpm run test:reader` 使用本地内存 SQLite 和模拟 Workers 环境测试目录、分批读取、管理鉴权、发布隔离、搜索、下架、作品归属校验、迁移保留、软删除、完整遍历与 AI 前文上下文，不访问生产数据库或调用真实模型。GitHub 流水线在发布前执行这些检查。

## 部署方式

项目使用 Vinext、React、Cloudflare Workers 和 D1。前端页面、服务端 API 与流式模型请求由同一个 Worker 提供，作品数据保存在 D1；当前不需要 R2。

| 方式 | 说明 |
| --- | --- |
| Sites 托管 | 保留现有 Sites 发布流程，由平台管理部署、D1 绑定与迁移。 |
| 独立 Cloudflare 部署 | 使用自己的 Cloudflare 账号、Worker、D1 和密钥，不依赖 Sites 发布服务。下文提供配置步骤。 |
| 本地运行 | 使用 Wrangler/Miniflare 的本地 Workers 环境和本地 D1，不是公网生产部署。 |
| 普通 VPS / Docker / Node | 当前不能直接运行生产服务；需先改造 Workers/D1 专用接口与数据库层。 |

不要只把 `dist/client` 上传成静态网站：`/api/workspace` 和 `/api/generate` 是必需的服务端接口。本项目的独立部署目标是 **Cloudflare Workers**，不是纯静态 Pages。

## 独立部署到 Cloudflare Workers

仓库已提供独立配置 `wrangler.cloudflare.jsonc` 与 GitHub Actions 流水线 `.github/workflows/cloudflare.yml`。独立构建使用 `cloudflare` 模式；普通 `build` 保留 Sites 配置，两者分别管理数据库与站点。以下步骤基于仓库锁定的依赖版本，不要用最新版框架初始化工具覆盖项目。

### 1. 准备环境与数据库

需要 Node.js 22.13 或以上版本、仓库声明的 pnpm 版本，以及可创建 Workers 和 D1 的 Cloudflare 账号。

```bash
git clone https://github.com/ora-ora/novel-writing-studio.git
cd novel-writing-studio
corepack enable
pnpm install --frozen-lockfile
pnpm exec wrangler login
pnpm exec wrangler d1 create novel_studio_db
```

保存创建结果中的 `database_id`，下一步填入配置。D1 数据库 ID 和 Cloudflare API Token 不是同一个东西；不要把 API Token 或模型密钥写入配置文件。

### 2. 检查独立部署配置

当前 `wrangler.cloudflare.jsonc` 已配置 Worker `novel-studio`、数据库 `novel_studio_db`，数据库 ID 为 `2b4baeb5-c2e4-480c-aa74-2a72d5302576`。使用当前账号部署无需重复创建数据库；部署到其他账号时，必须先创建自己的数据库并替换 ID。

```jsonc
{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "novel-studio",
  "main": "vinext/server/fetch-handler",
  "compatibility_date": "2026-05-15",
  "compatibility_flags": ["nodejs_compat"],
  "workers_dev": true,
  "d1_databases": [
    {
      "binding": "DB",
      "database_name": "novel_studio_db",
      "database_id": "替换为真实的数据库UUID",
      "migrations_dir": "drizzle"
    }
  ]
}
```

`vite.config.ts` 已按构建模式选择配置：`build:cloudflare` / `dev:cloudflare` 使用独立 Wrangler 配置；默认模式仍使用 Sites 绑定。无需删除 Sites 插件或修改默认配置。

数据库绑定名称必须为 `DB`，因为服务端代码读取 `env.DB`。不要使用原配置中的全零占位数据库 ID，也不要手动编辑 `dist/server/wrangler.json`；它是构建产物，会被重新生成。独立部署不使用 `.openai/hosting.json` 中的 Sites 项目 ID，也不需要修改原站的 ID。

### 3. 初始化远程数据库

确认配置指向刚创建的、空的 D1 数据库后执行：

```bash
pnpm exec wrangler d1 migrations list DB --remote --config wrangler.cloudflare.jsonc
pnpm run db:migrate:cloudflare
```

必须执行 `drizzle/` 中的全部未应用迁移，不能只运行第一份建表 SQL。后续发布也需要检查并应用新增迁移。现有迁移含旧版共享数据清理操作；如果目标库已有数据，先备份和检查 SQL，不要把这套初始化命令用于未确认的现有数据库。

### 4. 构建、部署与模型密钥

```bash
pnpm exec tsc --noEmit
pnpm run build:cloudflare
pnpm run deploy:cloudflare
```

部署使用构建后生成的 Worker 配置，而不是直接上传源码入口。成功后 Wrangler 会输出实际访问地址，例如 `https://novel-studio.<你的子域>.workers.dev`。

如果需要默认 DeepSeek 模型，部署后执行以下命令，并在交互提示中输入新密钥：

```bash
pnpm exec wrangler secret put DEEPSEEK_API_KEY --name novel-studio --config wrangler.cloudflare.jsonc
```

也可在 Cloudflare 控制台的对应 Worker → Settings → Variables and Secrets 中添加同名 Secret。密钥不要提交到 Git、写入 README、放入前端环境变量或直接带在命令参数中。当前默认模型名称与调用规则见 `app/api/generate/route.ts`；更换默认模型需同步修改前端和服务端默认值。

不配置 `DEEPSEEK_API_KEY` 时，用户仍可在页面“模型配置”中填写自己的兼容接口、模型名和密钥。默认密钥的全站每日限制由服务端代码控制，不是 Cloudflare 的计费配额。

### 5. 验收与后续更新

- 打开部署地址检查公开书城；进入 `/manage` 输入已配置的管理口令，再创建测试作品、添加章节并刷新验证保存。
- 在作品设定中保存公开简介，选章预览并确认发布；以未登录窗口验证阅读、目录和下架。
- 配置模型并测试连接，少量生成内容检查流式输出、停止和采用草稿。
- 用手机检查作品选择、章节目录、作品设定和 AI 助手。
- 需要自定义域名时，在对应 Worker 的 Domains 或 Settings → Domains & Routes 中配置；绑定同一 Worker 的域名可以访问同一批共享作品。

后续更新先拉取代码、安装锁定依赖、检查迁移，再重新构建部署。`dist/` 不提交到 Git；不要直接修改构建产物。CI 发布凭据和应用运行时的 `DEEPSEEK_API_KEY` 分开管理。

### GitHub Actions 自动更新

在 GitHub 仓库的 Settings → Secrets and variables → Actions 添加以下 repository secrets：

| 名称 | 值 |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | 限定目标账号的 Workers 部署 Token，执行迁移还需 D1 编辑权限。 |
| `CLOUDFLARE_ACCOUNT_ID` | 目标 Cloudflare 账号 ID。 |
| `DEEPSEEK_API_KEY`（可选） | 默认 DeepSeek 模型密钥；生产部署后通过标准输入同步为 Worker Secret，不写入代码、构建文件或日志。 |

进入 Actions → Cloudflare CI/CD 可以查看日志或点击 Run workflow 手动发布。PR 和推送到 `main` 只做类型检查、离线回归、独立构建与部署目标校验；只有手动运行 `main` 时，在检查成功后执行 D1 迁移与 Worker 部署。运行前必须确认管理 Secret 已配置、目标正确、恢复点可用。只有 Markdown 文档变化不会自动触发；文档更新需要发布时可手动运行。部署并发串行执行，不会中途取消正在执行的迁移。首次运行若提示 GitHub Actions 被禁用，先在仓库中启用 Actions。

部署成功的实际地址在 `Deploy Worker` 步骤日志中。`Sync DeepSeek API key` 步骤会在生产部署后同步 GitHub repository secret `DEEPSEEK_API_KEY`；PR 不读取此密钥。GitHub 未设置或留空时跳过同步，保留 Cloudflare 已有密钥；需要删除已有密钥时请在 Cloudflare 中显式删除。同步失败会使流水线失败，但此前的代码发布可能已完成。更新 GitHub Secret 不会自动触发流水线，请在 Actions 中手动 Run workflow（选择 `main`）或等待下一次代码发布。若同时在 Cloudflare 手动管理同名密钥，下次同步会以 GitHub 中的值覆盖。

也可以不在 GitHub 配置模型密钥，只在对应 Worker 的 Secrets 配置一次，后续普通代码发布会保留。首次发布未配置默认模型密钥时，可先测试创建作品和自定义模型。

## 本地独立运行与其他服务器

检查 `wrangler.cloudflare.jsonc` 后，可使用本地 D1 开发：

```bash
pnpm exec wrangler d1 migrations apply DB --local --config wrangler.cloudflare.jsonc
pnpm run dev:cloudflare
```

本地默认入口为 `http://localhost:5173`，以终端实际输出为准。本地 D1 与远程 D1 互相独立，使用 `--local` 不会初始化线上数据库。生产环境使用 Worker 提供或自定义域名配置的 HTTPS 地址。

本地开发在已忽略的 `.env.local` 中设置 `ADMIN_PASSWORD` 和独立的 `SESSION_SIGNING_KEY`。需要默认模型时，在仓库根目录已被忽略的 `.env.local` 中填写 `DEEPSEEK_API_KEY`。重启开发服务后进入 `/manage`；也可在管理页面填写自定义模型。不要提交本地密钥文件。

`pnpm run start` 当前启动的是本地 Wrangler 预览，不是通用的 Node.js 生产服务器。当前代码直接导入 `cloudflare:workers` 并使用 D1 API，因此不能原样通过 `next start`、PM2、Nginx 静态托管或通用 Node Docker 镜像部署。若要完全脱离 Cloudflare，需要另外实现 Node 服务端适配、SQLite/PostgreSQL 数据访问层、迁移与 HTTPS/流式代理配置；本仓库暂未提供这条部署路径。

## 数据与部署注意事项

- 独立部署默认使用新数据库；Sites 站点中的作品、密钥和配置不会自动迁移。
- 当前没有完整的跨实例数据库导入入口。Markdown 导出用于内容备份，不等同于可直接恢复全部版本与草稿的数据库备份。
- 创作作品不按浏览器隔离；输入管理口令的会话共用连接同一 D1 的作品。读者只能访问发布快照，不同 D1 数据库之间相互独立。
- 读者无需登录，AI 调用与编辑 API 必须经过管理口令验证。默认模型仍有全站调用上限。
- 不要把公开流量/模型费用限制当作数据备份；生产数据应另行制定 D1 备份与恢复方案。

官方参考：[Cloudflare Vite 配置](https://developers.cloudflare.com/workers/vite-plugin/reference/programmatic-configuration/)、[D1 迁移](https://developers.cloudflare.com/d1/reference/migrations/)、[Wrangler D1 命令](https://developers.cloudflare.com/workers/wrangler/commands/d1/)、[Workers Secrets](https://developers.cloudflare.com/workers/configuration/secrets/)。

### P0 优化分支升级说明（迁移 0014–0016）
- 0014 只增列和新表，不重建 projects 表。作品设定/章节目录使用独立正整数版本号；旧客户端需要刷新后才能修改。
- 新快照以轻量清单保存项目和每个条目，正文按章的正文/章纲版本去重写入，恢复时保留章节 ID、推进版本计数并恢复结构化正式设定和有效记忆。旧 JSON 快照仍可打开和恢复；旧格式没有结构化设定历史，不会假称恢复该部分。
- 0015 增加草稿采用记录。新草稿使用唯一采用编号及确切基线，同一事务内保存原版本、正文及引用关联；重复提交不重复改稿。旧格式草稿仍可阅读、复制、手工合并，但不能无基线覆盖新内容。
- 0016 将发布事件的新旧正文按章和前后版本分开保存，原历史事件保留。公开阅读仍来自独立发布快照。
- 生产部署为手动触发；升级前分别核实目标和数据库恢复点、配置两个独立管理 Secret（见上文），使用隔离 D1 验证。所有迁移须先在本地或预发布数据库应用、跑回归测试，再进行生产部署。

### P1 生成任务、断点恢复与长篇记忆（迁移 0017–0019）

- 创作助手的 **AI 任务中心** 显示当前作品最近的实际模型调用、默认模型当日剩余额度与重置时间，供应商返回 token 用量时显示真实值。任务数据不保存自定义 Key 或原始模型地址。
- 每个任务使用唯一编号；重复发送成功任务会返回原结果，不再次请求模型或扣默认额度。模型输出先在 D1 按小段 checkpoint，再交付 SSE；中断/失败/取消仍可查看已保存内容。恢复正文可在来源和章节/目录版本一致时重新采用或由作者明确发起一次续写。旧稿不会自动覆盖新版本。完整的章纲 JSON 才可采用；无完整结构的草稿可复制。
- 关闭网页并不保证云端模型会无限继续。现有 Worker 请求超时 110 秒，有效任务租约到期后显示中断，作者可恢复、重试或停止。断点续写是一次新的模型调用，可能有重复或衔接问题，须经作者审核。自定义 Key 仍只在当前页面使用；后台持续执行业务尚未启用，不能将它当作无人值守自动写作。
- 上下文按近章、相关人物/正式设定及独立章记忆分层召回，避免每次传输全书前情；将作者规划与已发生事实分开，人物状态和伏笔阶段可绑定稳定章节 ID 的生效/截止时段，候选记录有可核对原文引用和 UTF-16 范围。未到生效章的状态不作为当前章事实。移动/删除锚点时重新核查；硬性设定的失效锚点必须修复。
- 新引用记录同时维护轻量倒排索引。旧记录可在长篇设定面板分批索引，也会随新请求小批量整理，不调用模型；未建立索引的记录仍按原逻辑精确检查。扫描旧章节时仅在正文 hash 和引用依据均未过期的情况下跳过。
- 0017–0019 仅增表、增列和索引，保留旧作品/历史。真实生产升级先做独立数据库恢复点与预发布验证，不自动部署。

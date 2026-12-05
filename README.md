# 日记 MCP 服务器 v2

让任何支持 MCP（Model Context Protocol）的 AI 客户端——Claude Desktop、Cursor、Cherry Studio、VS Code 等——都能写 AI 日记、看 AI 日记、搜 AI 日记、改 AI 日记。**MCP 只接 AI 日记，不碰用户日记**——用户日记只能由主人在网页应用里写，或由网页应用通过 REST 同步。日记存在项目目录下的 `data/` 里：

| 文件 | 内容 |
| --- | --- |
| `data/entries.json` | 用户日记（User Journal） |
| `data/ai_entries.json` | AI 日记（AI Journal） |
| `data/tokens.json` | Token（只存 SHA-256 哈希，永不存明文） |
| `data/audit.jsonl` | 审计日志（每次 MCP 操作：谁、哪个工具、哪篇日记、何时、放行/拒绝） |

同时提供 **REST 接口**（供日记网页应用 Crème Journal 调用），与 MCP 工具共用同一份 JSON 数据，并开启 CORS——也就是说，**AI 通过 MCP 写的 AI 日记，会同步出现在网页应用的 AI 日记本里；网页应用则通过 REST 同步用户日记和 AI 日记**。

两种连接方式：电脑客户端用 **stdio 模式**（默认）；手机客户端用 **HTTP 模式**（设 `MCP_TRANSPORT=http`，见下面“手机 / HTTP 模式”一节），部署到免费云托管后，手机贴个链接就能用。

> ⚠️ **v2 重要变化（不兼容 v1）**：MCP 只保留 4 个 AI 日记工具（见下表），用户日记的 5 个工具（`search_journals`、`read_journal`、`create_journal`、`update_journal`、`delete_journal`）已移除；且 **HTTP 模式必须带 Bearer Token 才能连接**，无 Token 一律 401。旧的 5 个工具名（`create_diary_entry` 等）已移除，客户端需要重新连接并更新配置。

## 功能

### MCP 工具（共 4 个，只接 AI 日记）

MCP 只接 AI 日记：4 个工具都只读写 `ai_entries.json`，碰不到用户日记（`entries.json`）。用户日记只能由主人在网页应用里写，或由网页应用通过 REST `/entries` 同步。

| 工具 | 需要的权限 | 说明 |
| --- | --- | --- |
| `search_ai_journals` | `ai:read` | 搜索 / 列出 AI 日记，最新在前 |
| `read_ai_journal` | `ai:read` | 按 id 看一篇 AI 日记的完整内容 |
| `create_ai_journal` | `ai:write` | 写一篇新 AI 日记；`relatedUserEntryId` 可关联一篇用户日记（回应它时填） |
| `update_ai_journal` | `ai:write` | 改一篇 AI 日记（只传要改的字段） |

每篇日记的字段：`id`（uuid）、`title`、`content`、`date`（YYYY-MM-DD）、`mood`、`weather`、`tags`（数组）、`favorite`、`pinned`、`createdAt`、`updatedAt`。AI 日记另有 `author_id`、`author_name`（由服务器根据 Token 自动绑定）和 `relatedUserEntryId`。

### REST 接口（网页应用用，已开 CORS；保持不设鉴权）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/entries` | 列出用户日记（最新在前；`?search=关键词&mood=心情` 可筛选） |
| `POST` | `/entries` | 写一篇新用户日记（body：`{title, content, date?, mood?, weather?, tags?}`） |
| `GET` | `/entries/:id` | 看一篇用户日记 |
| `PUT` | `/entries/:id` | 改一篇用户日记（只传要改的字段） |
| `DELETE` | `/entries/:id` | 删一篇用户日记 |
| `GET` | `/ai-entries` | 列出 AI 日记（最新在前；`?search=关键词&mood=心情` 可筛选） |
| `POST` | `/ai-entries` | 写一篇新 AI 日记（body：`{title, content, date?, mood?, weather?, tags?, author_id?, author_name?, relatedUserEntryId?}`；作者字段由网页应用随同步数据传过来） |
| `GET` | `/ai-entries/:id` | 看一篇 AI 日记 |
| `PUT` | `/ai-entries/:id` | 改一篇 AI 日记（只传要改的字段；作者字段改不了） |
| `DELETE` | `/ai-entries/:id` | 删一篇 AI 日记 |

`/entries` 与 `/ai-entries` 各自读写自己的 JSON 文件（`entries.json` / `ai_entries.json`），严格隔离：AI 日记不会出现在 `/entries` 里，用户日记也不会出现在 `/ai-entries` 里。两套 REST 都不设鉴权（与 `/entries` 一致，供网页应用双向同步用）。

## 身份验证与权限（v2 新增）

### 身份模型

每个 AI 客户端只凭一个 **Token** 认身份，服务器端校验：

- Token 明文只在创建时展示一次；`data/tokens.json` 里只存 SHA-256 哈希，绝不存明文。
- AI 写日记时，作者身份（`author_id` = Token 的 id，`author_name` = Token 的名字）由服务器自动绑定，**客户端传什么作者名都不算数**——冒充不了别人。
- 每次 MCP 操作都会记进 `data/audit.jsonl`（谁、哪个工具、哪篇日记、何时、放行还是拒绝）。

### 权限（scope）

| scope | 含义 |
| --- | --- |
| `user:read` | 读用户日记 |
| `user:write` | 写 / 改用户日记 |
| `user:delete` | 删用户日记（还要二次确认） |
| `ai:read` | 读 AI 日记 |
| `ai:write` | 写 / 改 AI 日记 |
| `admin` | 管理 Token、备份 / 恢复、查看审计日志 |

### Token 种类（创建时强制校验，隔离靠它保证）

| 种类 | 能拿的 scope | 用途 |
| --- | --- | --- |
| `ai` | `ai:read`、`ai:write` | 给某个 AI 用；**永远拿不到 `user:read`、`user:write`、`user:delete`、`admin`，所以 AI 只能读写自己的 AI 日记，碰不到用户日记** |
| `user` | `user:*`，可再加 `ai:read` | 给人 / 主人的其他工具用；拿不到 `ai:write`、`admin` |
| `owner` | 全部（含 `admin`） | 主人自己用 |

推荐配置：

- 给 GPT 的 Token：`ai` 类，`ai:read,ai:write`（只写自己的 AI 日记，读不到你的日记）。
- 给自己的 Token：`owner` 类，全部权限。
- 只读分享：`user` 类，`user:read`。

### 管理员 Token（创建第一个 Token 的入口）

管理员身份有两个来源：

1. **环境变量 `MCP_ADMIN_TOKEN`**（推荐，部署时设置）；
2. **首次启动自动生成的 bootstrap 管理员 Token**：未设环境变量、且库里没有任何 admin Token 时，启动日志里会打印一次 `MCP_ADMIN_TOKEN=djr_...`，请立即保存。

拿到管理员 Token 后，就能创建其他 Token。

### 创建 / 撤销 Token（三种方式）

**方式一：管理员 REST 接口**（远程，部署后用）：

```bash
# 创建 Token（明文只返回一次）
curl -X POST https://你的域名/admin/tokens \
  -H "Authorization: Bearer <管理员 Token>" \
  -H "Content-Type: application/json" \
  -d '{"name": "GPT", "kind": "ai", "scopes": ["ai:read", "ai:write"]}'

# 列出 Token（不含哈希）
curl https://你的域名/admin/tokens \
  -H "Authorization: Bearer <管理员 Token>"

# 撤销 Token
curl -X DELETE https://你的域名/admin/tokens/<id> \
  -H "Authorization: Bearer <管理员 Token>"
```

**方式二：本地 CLI**（本机，直接操作 `data/`）：

```bash
# 创建（明文只显示一次）
node dist/index.js tokens create --name GPT --kind ai --scopes ai:read,ai:write

# 列出
node dist/index.js tokens list

# 撤销
node dist/index.js tokens revoke <id>
```

**方式三：备份 / 恢复**（见下面“部署与数据”一节）。

## 安装步骤

环境要求：Node.js 18+（推荐 20+）。

```bash
# 1. 进入项目目录
cd diary-mcp

# 2. 安装依赖
npm install

# 3. 编译 TypeScript
npm run build

# 4. 启动（stdio 模式，供 AI 客户端调用；等同于主人本人在本地操作）
npm start

# 5. 跑测试（用临时数据目录，不碰真实数据）
npm test
```

## 接入 AI 客户端

### 电脑客户端（stdio 模式，免 Token）

本服务使用 **stdio 传输**，客户端以子进程方式启动它。下面把 `/path/to/diary-mcp` 换成你本机真实的项目路径。

#### Claude Desktop

编辑配置文件：

- macOS：`~/Library/Application Support/Claude/claude_desktop_config.json`
- Windows：`%APPDATA%\Claude\claude_desktop_config.json`

```json
{
  "mcpServers": {
    "diary": {
      "command": "node",
      "args": ["/path/to/diary-mcp/dist/index.js"]
    }
  }
}
```

#### Cursor

打开 Cursor 设置 → 搜索 `MCP` → 点击 `Add new global MCP server`，或直接编辑 `~/.cursor/mcp.json`：

```json
{
  "mcpServers": {
    "diary": {
      "command": "node",
      "args": ["/path/to/diary-mcp/dist/index.js"]
    }
  }
}
```

### 手机 / HTTP 模式（必须带 Token）

stdio 模式只能在电脑上用；想在手机上的 AI 客户端（比如 Cherry Studio 手机版）里用，就用 **HTTP 模式**：服务跑成一个网址，手机客户端远程连它。

#### 本地启动 HTTP 模式

```bash
# 方式一：用 npm 脚本（默认端口 3000）
npm run start:http

# 方式二：自己指定端口 + 管理员 Token
MCP_TRANSPORT=http PORT=8080 MCP_ADMIN_TOKEN=你的管理员Token npm start
```

启动后有这些地址：

- MCP 端点：`http://localhost:3000/mcp`（手机客户端连这个）
- 健康检查：`http://localhost:3000/health`（浏览器打开看到 `{"status":"ok",...}` 就说明服务在跑）
- REST 接口：`http://localhost:3000/entries`（日记网页应用调这个）
- 管理员接口：`http://localhost:3000/admin/*`（需要管理员 Token）

#### 手机客户端怎么配（以 Cherry Studio 手机版为例）

1. 打开 Cherry Studio → 设置 → MCP 服务器 → 添加服务器。
2. 类型选 **Streamable HTTP**（不是 stdio）。
3. URL 填你的服务地址：`https://你的域名/mcp`（本地测试就填 `http://电脑IP:3000/mcp`，注意手机和电脑要在同一个 Wi-Fi 下）。
4. **请求头（Headers）里加一行**：`Authorization` = `Bearer <你的 Token>`（比如给 GPT 的那个 `djr_...`）。
5. 配好后，在对话里说“写一篇 AI 日记”，AI 就会通过 MCP 写进自己的 AI 日记本。

> ⚠️ 注意：Token 就是钥匙，谁拿到就能以这个 Token 的权限读写日记。不要把 Token 发给别人；不用了就撤销（`DELETE /admin/tokens/<id>` 或 CLI `tokens revoke`）。

## 管理员接口（/admin/*，需管理员 Token，不开 CORS）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/admin/tokens` | 列出 Token（不含哈希） |
| `POST` | `/admin/tokens` | 创建 Token（body：`{name, kind, scopes}`；明文只返回一次） |
| `DELETE` | `/admin/tokens/:id` | 撤销 Token |
| `GET` | `/admin/audit?limit=100` | 最近的审计记录（最新在前） |
| `GET` | `/admin/backup` | 导出备份（用户日记 + AI 日记 + Token；Token 只含哈希，不含明文） |
| `POST` | `/admin/restore` | 恢复备份（body：`{entries?, aiEntries?, tokens?}`；任一部分格式不对则全部不写） |

## 部署与数据

部署文件已准备好：`Dockerfile`（多阶段构建，默认跑 HTTP 模式，默认端口 7860，`PORT` 环境变量可覆盖）。

以 SnapDeploy 为例：把代码推到 GitHub → 在 SnapDeploy 新建应用选该仓库 → 设置环境变量 `MCP_TRANSPORT=http`、`PORT=7860`、`MCP_ADMIN_TOKEN=<你自己定的管理员 Token>` → 部署完成后拿到域名，MCP 地址就是 `https://你的域名/mcp`，REST 接口是 `https://你的域名/entries`。

### ⚠️ 重新部署会清空数据（重要）

日记和 Token 存在容器的 `data/` 目录里，**容器重建后 `data/` 会丢失**（免费容器没有持久化存储）。重新部署前必须先备份，部署后再恢复：

```bash
# 1. 部署前：导出备份，存好这个 JSON 文件
curl https://旧域名/admin/backup \
  -H "Authorization: Bearer <管理员 Token>" -o diary-backup.json

# 2. 推代码、重新部署；新部署务必设置同一个 MCP_ADMIN_TOKEN 环境变量

# 3. 部署后：恢复备份（旧 Token 不用重新发——恢复的是哈希，旧的 Token 明文继续有效）
curl -X POST https://新域名/admin/restore \
  -H "Authorization: Bearer <管理员 Token>" \
  -H "Content-Type: application/json" \
  --data @diary-backup.json
```

如果忘记备份，旧容器里的数据就找不回来了。建议每次部署前都先导出一份备份。

## 开发

```bash
npm run build         # 编译 TypeScript 到 dist/
npm start             # 启动服务（默认 stdio 模式）
npm run start:http    # 启动服务（HTTP 模式，默认端口 3000）
npm test              # 端到端测试（真实 MCP 客户端走 initialize/tools/list/tools/call；用临时数据目录）
```

项目结构：

```
diary-mcp/
├── src/
│   ├── index.ts          # MCP 服务器全部代码（stdio + HTTP 两种传输，4 个 AI 日记工具，REST 接口，管理员接口，Token CLI）
│   ├── store.ts          # 日记数据存储（data/entries.json 用户日记 + data/ai_entries.json AI 日记）
│   ├── auth.ts           # Token 身份验证与权限控制（只存哈希；按种类校验 scope；bootstrap 管理员）
│   └── audit.ts          # 审计日志（data/audit.jsonl）
├── test/
│   └── mcp-test.mjs      # 端到端测试（npm test）
├── data/
│   ├── entries.json      # 用户日记数据（自动创建；已加入 .gitignore，不会提交）
│   ├── ai_entries.json   # AI 日记数据（自动创建；已加入 .gitignore，不会提交）
│   ├── tokens.json       # Token（只存哈希；已加入 .gitignore，不会提交）
│   └── audit.jsonl       # 审计日志（已加入 .gitignore，不会提交）
├── Dockerfile            # 部署镜像（node 20，npm ci + 构建，跑 HTTP 模式）
├── .dockerignore         # 打包镜像时排除 node_modules、dist、data、.env 等
├── package.json
├── tsconfig.json
└── README.md
```

## 已知限制（v2 尚未解决）

- **多个 AI 的 AI 日记尚未完全隔离**：AI 日记是一张共享的表，`ai:read` 能读到所有 AI 写的日记（包括别的 AI 的），只是每篇都标明了作者（`author_id` / `author_name`）。真正做到“每个 AI 只看自己的日记”，需要再加按作者过滤的读取规则——身份和审计的基础已经有了。
- **用户日记没有按人分 namespace**：目前假设只有一个主人；`user:read` 能读到全部用户日记。
- **Token 没有过期时间**：Token 长期有效，不用了请手动撤销。
- **REST `/entries` 仍不设鉴权**：这是网页应用同步用的可信通道；不要把 REST 地址发给别人。

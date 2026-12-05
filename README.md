# 日记 MCP 服务器

让任何支持 MCP（Model Context Protocol）的 AI 客户端——Claude Desktop、Cursor、Cherry Studio、VS Code 等——都能写日记、看日记、搜日记、改日记、删日记。日记存在项目目录下的 `data/entries.json`。

同时提供 **REST 接口**（供日记网页应用 Crème Journal 调用），与 MCP 工具共用同一份 JSON 数据，并开启 CORS——也就是说，**AI 通过 MCP 写的日记，会立刻出现在网页日记里；网页上写的日记，AI 通过 MCP 也能读到**。

两种连接方式：电脑客户端用 **stdio 模式**（默认）；手机客户端用 **HTTP 模式**（设 `MCP_TRANSPORT=http`，见下面“手机 / HTTP 模式”一节），部署到免费云托管后，手机贴个链接就能用。

## 功能

### MCP 工具

| 工具 | 说明 |
| --- | --- |
| `create_diary_entry` | 写一篇新日记（标题、正文；日期默认今天；可填心情、天气、标签） |
| `list_diary_entries` | 列出日记，最新在前；可按关键词搜标题 / 正文 / 标签，按心情筛选 |
| `get_diary_entry` | 按 id 看一篇日记的完整内容 |
| `update_diary_entry` | 改一篇日记（只传要改的字段；还能收藏 / 置顶） |
| `delete_diary_entry` | 按 id 删一篇日记（删除后无法恢复） |

### REST 接口（网页应用用，已开 CORS）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/entries` | 列出日记（最新在前；`?search=关键词&mood=心情` 可筛选） |
| `POST` | `/entries` | 写一篇新日记（body：`{title, content, date?, mood?, weather?, tags?}`） |
| `GET` | `/entries/:id` | 看一篇日记 |
| `PUT` | `/entries/:id` | 改一篇日记（只传要改的字段） |
| `DELETE` | `/entries/:id` | 删一篇日记 |

每篇日记的字段：`id`（uuid）、`title`、`content`、`date`（YYYY-MM-DD）、`mood`、`weather`、`tags`（数组）、`favorite`、`pinned`、`createdAt`、`updatedAt`。

## 安装步骤

环境要求：Node.js 18+（推荐 20+）。

```bash
# 1. 进入项目目录
cd diary-mcp

# 2. 安装依赖
npm install

# 3. 编译 TypeScript
npm run build

# 4. 启动（stdio 模式，供 AI 客户端调用）
npm start
```

## 接入 AI 客户端

本服务使用 **stdio 传输**，客户端以子进程方式启动它。下面把 `/path/to/diary-mcp` 换成你本机真实的项目路径。

### Claude Desktop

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

### Cursor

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

### 其他 MCP 客户端（Cherry Studio / VS Code 等）

通用配置都是一样的两要素：

- `command`：`node`
- `args`：`["/path/to/diary-mcp/dist/index.js"]`

配好后重启客户端，就可以在对话里直接说“帮我写一篇今天的日记”“把我上周写的日记都找出来”，AI 会自己调工具。

## 手机 / HTTP 模式

stdio 模式只能在电脑上用；想在手机上的 AI 客户端（比如 Cherry Studio 手机版）里用，就用 **HTTP 模式**：服务跑成一个网址，手机客户端远程连它。

### 本地启动 HTTP 模式

```bash
# 方式一：用 npm 脚本（默认端口 3000）
npm run start:http

# 方式二：自己指定端口
MCP_TRANSPORT=http PORT=8080 npm start
```

启动后有这些地址：

- MCP 端点：`http://localhost:3000/mcp`（手机客户端连这个）
- 健康检查：`http://localhost:3000/health`（浏览器打开看到 `{"status":"ok",...}` 就说明服务在跑）
- REST 接口：`http://localhost:3000/entries`（日记网页应用调这个）

### 手机客户端怎么配（以 Cherry Studio 手机版为例）

1. 打开 Cherry Studio → 设置 → MCP 服务器 → 添加服务器。
2. 类型选 **Streamable HTTP**（不是 stdio）。
3. URL 填你的服务地址：`https://你的域名/mcp`（本地测试就填 `http://电脑IP:3000/mcp`，注意手机和电脑要在同一个 Wi-Fi 下）。
4. 配好后，在对话里说“写一篇日记”或“读一下我今天的日记”，AI 就会通过 MCP 操作你的日记。

> ⚠️ 注意：部署到云上后，任何人拿到你的链接都能读写这份日记。不要把链接发给别人；如果日记内容比较私密，建议只在自己用的时候开启服务，或在前面加一层访问控制。

## 部署

部署文件已准备好：`Dockerfile`（多阶段构建，默认跑 HTTP 模式，默认端口 7860，`PORT` 环境变量可覆盖）。

以 Cloady 为例：把代码推到 GitHub → 在 Cloady 新建应用选该仓库 → 构建命令默认即可 → 设置环境变量 `MCP_TRANSPORT=http`、`PORT=7860` → 部署完成后拿到域名，MCP 地址就是 `https://你的域名/mcp`，REST 接口是 `https://你的域名/entries`。

注意：日记数据存在服务器的 `data/entries.json` 里（`data` 目录已加入 `.dockerignore`，不会随镜像打包；容器重启后数据是否保留，取决于部署平台的持久化设置）。

## 开发

```bash
npm run build         # 编译 TypeScript 到 dist/
npm start             # 启动服务（默认 stdio 模式）
npm run start:http    # 启动服务（HTTP 模式，默认端口 3000）
```

项目结构：

```
diary-mcp/
├── src/
│   ├── index.ts          # MCP 服务器全部代码（stdio + HTTP 两种传输，5 个工具，REST 接口）
│   └── store.ts          # 日记数据存储（data/entries.json 的读写）
├── data/
│   └── entries.json      # 日记数据（自动创建；已加入 .gitignore，不会提交）
├── Dockerfile            # 部署镜像（node 20，npm ci + 构建，跑 HTTP 模式）
├── .dockerignore         # 打包镜像时排除 node_modules、dist、data、.env 等
├── package.json
├── tsconfig.json
└── README.md
```

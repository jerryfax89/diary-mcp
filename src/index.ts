#!/usr/bin/env node
/**
 * 日记 MCP 服务器
 *
 * 两种传输模式（默认 stdio）：
 * - stdio：任何支持 MCP 的 AI 客户端（Claude Desktop / Cursor / Cherry Studio 等）
 *   通过 stdio 启动本服务即可调用日记工具：写日记、看日记、搜日记、改日记、删日记。
 * - http：设置环境变量 MCP_TRANSPORT=http 后启动为 HTTP 服务（Streamable HTTP，
 *   挂在 /mcp），供手机上的 AI 客户端（Cherry Studio 手机版等）远程连接。
 *   另有 GET /health 健康检查接口。
 *
 * 另外提供 REST 接口（供日记网页应用 Crème Journal 调用），与 MCP 工具共用
 * 同一份 JSON 数据（data/entries.json），并开启 CORS（Access-Control-Allow-Origin: *）：
 * - GET    /entries            列出日记（最新在前；?search=关键词&mood=心情 可筛选）
 * - POST   /entries            写一篇新日记
 * - GET    /entries/:id        看一篇日记
 * - PUT    /entries/:id        改一篇日记
 * - DELETE /entries/:id        删一篇日记
 *
 * 数据存在项目目录下的 data/entries.json（不存在时自动创建）；部署到云上后，
 * 日记内容保存在服务器的 data/ 目录里。
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import http from 'node:http'
import { z } from 'zod'
import {
  createEntry,
  deleteEntry,
  getEntry,
  listEntries,
  todayDate,
  updateEntry,
} from './store.js'

// ---------------------------------------------------------------------------
// MCP 服务器
// ---------------------------------------------------------------------------
// 工具注册抽成工厂函数：stdio 模式用一个实例；HTTP 模式每次请求新建一个实例
//（无状态模式，不做会话管理），多个手机客户端可以同时连接。
function createMcpServer(): McpServer {
  const server = new McpServer({
    name: 'diary',
    version: '1.0.0',
  })

  server.tool(
    'create_diary_entry',
    '写一篇新日记。date 不传时默认今天。mood 是心情（如：开心、平静、难过、生气、兴奋、累），weather 是天气，tags 是标签列表。',
    {
      title: z.string().describe('日记标题'),
      content: z.string().describe('日记正文'),
      date: z
        .string()
        .optional()
        .describe('日期，格式 YYYY-MM-DD；不传时默认今天'),
      mood: z.string().optional().describe('心情，如：开心、平静、难过、生气、兴奋、累'),
      weather: z.string().optional().describe('天气，如：晴、多云、雨、雪'),
      tags: z.array(z.string()).optional().describe('标签列表，如 ["旅行", "美食"]'),
    },
    async ({ title, content, date, mood, weather, tags }) => {
      const entry = createEntry({ title, content, date, mood, weather, tags })
      return { content: [{ type: 'text', text: JSON.stringify(entry, null, 2) }] }
    },
  )

  server.tool(
    'list_diary_entries',
    '列出日记，最新在前。可用 search 按关键词搜标题 / 正文 / 标签，用 mood 按心情筛选。',
    {
      search: z.string().optional().describe('搜索关键词，匹配标题、正文和标签'),
      mood: z.string().optional().describe('按心情筛选，如：开心'),
      limit: z.number().optional().default(50).describe('返回条数，默认 50'),
    },
    async ({ search, mood, limit }) => {
      const entries = listEntries({ search, mood }).slice(0, limit)
      return { content: [{ type: 'text', text: JSON.stringify(entries, null, 2) }] }
    },
  )

  server.tool(
    'get_diary_entry',
    '按 id 看一篇日记的完整内容。',
    {
      id: z.string().describe('日记 id'),
    },
    async ({ id }) => {
      const entry = getEntry(id)
      if (!entry) {
        return { content: [{ type: 'text', text: `找不到 id 为 ${id} 的日记。` }] }
      }
      return { content: [{ type: 'text', text: JSON.stringify(entry, null, 2) }] }
    },
  )

  server.tool(
    'update_diary_entry',
    '改一篇日记：只传要改的字段，没传的字段保持原样。favorite / pinned 用来收藏 / 置顶。',
    {
      id: z.string().describe('日记 id'),
      title: z.string().optional().describe('新的标题'),
      content: z.string().optional().describe('新的正文'),
      date: z.string().optional().describe('新的日期，格式 YYYY-MM-DD'),
      mood: z.string().optional().describe('新的心情'),
      weather: z.string().optional().describe('新的天气'),
      tags: z.array(z.string()).optional().describe('新的标签列表'),
      favorite: z.boolean().optional().describe('是否收藏'),
      pinned: z.boolean().optional().describe('是否置顶'),
    },
    async ({ id, title, content, date, mood, weather, tags, favorite, pinned }) => {
      const updated = updateEntry(id, {
        title,
        content,
        date,
        mood,
        weather,
        tags,
        favorite,
        pinned,
      })
      if (!updated) {
        return { content: [{ type: 'text', text: `找不到 id 为 ${id} 的日记。` }] }
      }
      return { content: [{ type: 'text', text: JSON.stringify(updated, null, 2) }] }
    },
  )

  server.tool(
    'delete_diary_entry',
    '按 id 删一篇日记。删除后无法恢复。',
    {
      id: z.string().describe('日记 id'),
    },
    async ({ id }) => {
      const ok = deleteEntry(id)
      return {
        content: [
          {
            type: 'text',
            text: ok ? `已删除 id 为 ${id} 的日记。` : `找不到 id 为 ${id} 的日记。`,
          },
        ],
      }
    },
  )

  return server
}

// ---------------------------------------------------------------------------
// 启动
// ---------------------------------------------------------------------------
// 传输模式：默认 stdio（供电脑客户端子进程调用；日志只写 stderr，stdout 留给 MCP）；
// MCP_TRANSPORT=http 时启动为 HTTP 服务（Streamable HTTP，挂在 /mcp）。
async function main() {
  if (process.env.MCP_TRANSPORT === 'http') {
    await startHttpServer()
    return
  }
  const server = createMcpServer()
  const transport = new StdioServerTransport()
  await server.connect(transport)
  console.error(
    `[diary-mcp] 已启动（stdio）。日记存在 data/entries.json；今天是 ${todayDate()}。`,
  )
}

/** 读取并解析 JSON 请求体；解析失败时返回 null。 */
async function readJsonBody(req: http.IncomingMessage): Promise<unknown | null> {
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  const raw = Buffer.concat(chunks).toString('utf-8').trim()
  if (!raw) return null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

/** 给响应加上 CORS 头（供日记网页应用从浏览器跨域调用 REST 接口）。 */
function setCors(res: http.ServerResponse): void {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
}

function sendJson(res: http.ServerResponse, status: number, obj: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(obj))
}

/** REST 接口：/entries 增删改查，与 MCP 工具共用同一份 JSON 数据。 */
async function handleRest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
): Promise<boolean> {
  const parts = url.pathname.split('/').filter(Boolean)
  if (parts[0] !== 'entries') return false
  setCors(res)

  // 浏览器跨域预检请求
  if (req.method === 'OPTIONS') {
    res.writeHead(204)
    res.end()
    return true
  }

  const id = parts[1]

  // GET /entries：列出日记（最新在前），支持 ?search= &mood=
  if (req.method === 'GET' && parts.length === 1) {
    const entries = listEntries({
      search: url.searchParams.get('search') ?? undefined,
      mood: url.searchParams.get('mood') ?? undefined,
    })
    sendJson(res, 200, entries)
    return true
  }

  // POST /entries：写一篇新日记
  if (req.method === 'POST' && parts.length === 1) {
    const body = (await readJsonBody(req)) as Record<string, unknown> | null
    if (
      !body ||
      typeof body.title !== 'string' ||
      typeof body.content !== 'string'
    ) {
      sendJson(res, 400, { error: 'title 和 content 都是必填的字符串' })
      return true
    }
    const entry = createEntry({
      title: body.title,
      content: body.content,
      date: typeof body.date === 'string' ? body.date : undefined,
      mood: typeof body.mood === 'string' ? body.mood : undefined,
      weather: typeof body.weather === 'string' ? body.weather : undefined,
      tags: Array.isArray(body.tags) ? (body.tags as string[]) : undefined,
    })
    sendJson(res, 201, entry)
    return true
  }

  // 下面是 /entries/:id 的操作
  if (parts.length === 2 && id) {
    if (req.method === 'GET') {
      const entry = getEntry(id)
      if (!entry) {
        sendJson(res, 404, { error: 'entry_not_found' })
        return true
      }
      sendJson(res, 200, entry)
      return true
    }

    if (req.method === 'PUT') {
      const body = (await readJsonBody(req)) as Record<string, unknown> | null
      if (!body || typeof body !== 'object') {
        sendJson(res, 400, { error: 'invalid_json_body' })
        return true
      }
      const updated = updateEntry(id, {
        title: typeof body.title === 'string' ? body.title : undefined,
        content: typeof body.content === 'string' ? body.content : undefined,
        date: typeof body.date === 'string' ? body.date : undefined,
        mood: typeof body.mood === 'string' ? body.mood : undefined,
        weather: typeof body.weather === 'string' ? body.weather : undefined,
        tags: Array.isArray(body.tags) ? (body.tags as string[]) : undefined,
        favorite: typeof body.favorite === 'boolean' ? body.favorite : undefined,
        pinned: typeof body.pinned === 'boolean' ? body.pinned : undefined,
      })
      if (!updated) {
        sendJson(res, 404, { error: 'entry_not_found' })
        return true
      }
      sendJson(res, 200, updated)
      return true
    }

    if (req.method === 'DELETE') {
      const ok = deleteEntry(id)
      if (!ok) {
        sendJson(res, 404, { error: 'entry_not_found' })
        return true
      }
      sendJson(res, 200, { deleted: true, id })
      return true
    }
  }

  return false
}

/** HTTP 模式：Node 内置 http 服务，无状态 Streamable HTTP，端口取 PORT（默认 3000）。 */
async function startHttpServer(): Promise<void> {
  const port = Number(process.env.PORT ?? 3000) || 3000
  const httpServer = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`)

      // 根路径：云平台的健康检查会请求 /，返回 200
      if (req.method === 'GET' && url.pathname === '/') {
        setCors(res)
        sendJson(res, 200, {
          status: 'ok',
          server: 'diary',
          mcp: '/mcp',
          health: '/health',
          rest: '/entries',
        })
        return
      }

      // 健康检查
      if (req.method === 'GET' && url.pathname === '/health') {
        setCors(res)
        sendJson(res, 200, { status: 'ok', server: 'diary', transport: 'http' })
        return
      }

      // REST 接口（日记网页应用用）
      if (await handleRest(req, res, url)) return

      // MCP 端点（只接受 POST）
      if (req.method === 'POST' && url.pathname === '/mcp') {
        const body = await readJsonBody(req)
        if (body === null) {
          sendJson(res, 400, { error: 'invalid_json_body' })
          return
        }
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined, // 无状态模式，不做会话管理
        })
        const server = createMcpServer()
        res.on('close', () => {
          void transport.close()
        })
        await server.connect(transport)
        await transport.handleRequest(req, res, body)
        return
      }

      sendJson(res, 404, { error: 'not_found' })
    } catch (err) {
      console.error('[diary-mcp] HTTP 请求处理失败：', err)
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'internal_error' })
      }
    }
  })

  await new Promise<void>((resolve) => {
    httpServer.listen(port, () => resolve())
  })
  console.error(
    `[diary-mcp] HTTP 模式已启动：http://localhost:${port}/mcp（健康检查：/health；REST：/entries）。日记存在 data/entries.json。`,
  )
}

main().catch((err) => {
  console.error('[diary-mcp] 启动失败：', err)
  process.exit(1)
})

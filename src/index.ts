#!/usr/bin/env node
/**
 * 日记 MCP 服务器 v2
 *
 * 官方 MCP SDK + Streamable HTTP（/mcp），Token 身份验证 + 权限控制。
 *
 * 两种传输模式（默认 stdio）：
 * - stdio：电脑客户端（Claude Desktop / Cursor / Cherry Studio 等）以子进程启动，
 *   等同于主人本人在本地操作，拥有全部权限。
 * - http：设置 MCP_TRANSPORT=http 后启动为 HTTP 服务（Streamable HTTP，挂在 /mcp），
 *   远程客户端必须带 Bearer Token 才能连接；另有 GET /health 健康检查。
 *
 * 数据：同一份数据库、两张表，都在 data/ 目录——
 * - data/entries.json    用户日记（User Journal）
 * - data/ai_entries.json AI 日记（AI Journal）
 * 另有 data/tokens.json（只存 Token 的 SHA-256 哈希，永不存明文）和
 * data/audit.jsonl（每次 MCP 操作的审计日志）。
 *
 * MCP 工具（共 4 个，只接 AI 日记，全部要 Token + 对应 scope）：
 * AI 日记：search_ai_journals / read_ai_journal / create_ai_journal / update_ai_journal
 * MCP 不再提供用户日记的工具——用户日记只能由主人自己在网页应用里写，
 * 或由网页应用通过 REST /entries 同步；MCP 客户端碰不到用户日记。
 * AI 写日记时，作者身份（author_id / author_name）由服务器根据 Token 自动绑定，
 * 客户端传什么作者名都不算；用户日记与 AI 日记严格隔离。
 *
 * REST 接口（供日记网页应用 Crème Journal 调用，与 MCP 共用同一份数据，
 * 已开 CORS；为保证网页应用的双向同步不受影响，REST 保持不设鉴权）：
 * - GET    /entries            列出用户日记（最新在前；?search=关键词&mood=心情）
 * - POST   /entries            写一篇新用户日记
 * - GET    /entries/:id        看一篇用户日记
 * - PUT    /entries/:id        改一篇用户日记
 * - DELETE /entries/:id        删一篇用户日记
 * - GET    /ai-entries         列出 AI 日记（最新在前；?search=关键词&mood=心情）
 * - POST   /ai-entries         写一篇新 AI 日记（作者字段随应用同步数据传过来）
 * - GET    /ai-entries/:id     看一篇 AI 日记
 * - PUT    /ai-entries/:id     改一篇 AI 日记
 * - DELETE /ai-entries/:id     删一篇 AI 日记
 * /entries 与 /ai-entries 各自读写自己的 JSON 文件，严格隔离。
 *
 * 管理员接口（/admin/*，必须带管理员 Token，不开 CORS）：
 * - GET    /admin/tokens       列出 Token（不含哈希）
 * - POST   /admin/tokens       创建 Token（body：{name, kind, scopes}，明文只返回一次）
 * - DELETE /admin/tokens/:id   撤销 Token
 * - GET    /admin/audit        最近的审计记录（?limit=，默认 100）
 * - GET    /admin/backup       导出备份（日记 + AI 日记 + Token 哈希，不含明文）
 * - POST   /admin/restore      恢复备份（body：{entries?, aiEntries?, tokens?}）
 *
 * 管理员身份来源：环境变量 MCP_ADMIN_TOKEN；未设置且库里没有任何 admin Token 时，
 * 首次启动自动生成一个 bootstrap 管理员 Token，明文只打印到启动日志一次。
 *
 * 本地 Token 管理（CLI，不用部署也能用）：
 * - node dist/index.js tokens create --name GPT --kind ai --scopes ai:read,ai:write
 * - node dist/index.js tokens list
 * - node dist/index.js tokens revoke <id>
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import http from 'node:http'
import { z } from 'zod'
import { logAudit, readAudit } from './audit.js'
import {
  createToken,
  ensureBootstrapAdmin,
  listTokens,
  listTokensFull,
  localOwnerContext,
  replaceTokens,
  revokeToken,
  verifyToken,
  type AuthContext,
  type Scope,
  type TokenKind,
} from './auth.js'
import {
  createAiEntry,
  createEntry,
  deleteAiEntry,
  deleteEntry,
  getAiEntry,
  getEntry,
  listAiEntries,
  listEntries,
  loadAiEntries,
  loadEntries,
  replaceAiEntries,
  replaceEntries,
  todayDate,
  updateAiEntry,
  updateEntry,
} from './store.js'

const SERVER_VERSION = '2.0.0'

type TextResult = {
  content: { type: 'text'; text: string }[]
  isError?: boolean
}

function textResult(text: string, isError = false): TextResult {
  return { content: [{ type: 'text', text }], isError: isError || undefined }
}

function jsonResult(value: unknown): TextResult {
  return textResult(JSON.stringify(value, null, 2))
}

// ---------------------------------------------------------------------------
// MCP 服务器
// ---------------------------------------------------------------------------
/** 权限检查：缺权限时记一条拒绝审计并返回 isError；有权限返回 null。 */
function requireScope(
  auth: AuthContext,
  tool: string,
  scope: Scope,
  entryId?: string | null,
): TextResult | null {
  if (auth.has(scope)) return null
  logAudit({
    channel: 'mcp',
    tokenId: auth.tokenId,
    tokenName: auth.tokenName,
    tool,
    entryId: entryId ?? null,
    allowed: false,
    detail: `缺少权限 ${scope}`,
  })
  return textResult(
    `无权限：此 Token 没有 ${scope} 权限，无法调用 ${tool}。请让主人给你一个带 ${scope} 权限的 Token。`,
    true,
  )
}

/** 放行审计。 */
function auditOk(
  auth: AuthContext,
  tool: string,
  entryId: string | null,
  detail = '',
): void {
  logAudit({
    channel: 'mcp',
    tokenId: auth.tokenId,
    tokenName: auth.tokenName,
    tool,
    entryId,
    allowed: true,
    detail,
  })
}

const searchShape = {
  search: z.string().optional().describe('搜索关键词，匹配标题、正文和标签'),
  mood: z.string().optional().describe('按心情筛选，如：开心'),
  limit: z.number().optional().default(50).describe('返回条数，默认 50'),
}

const createShape = {
  title: z.string().describe('日记标题'),
  content: z.string().describe('日记正文'),
  date: z
    .string()
    .optional()
    .describe('日期，格式 YYYY-MM-DD；不传时默认今天'),
  mood: z.string().optional().describe('心情，如：开心、平静、难过、生气、兴奋、累'),
  weather: z.string().optional().describe('天气，如：晴、多云、雨、雪'),
  tags: z.array(z.string()).optional().describe('标签列表，如 ["旅行", "美食"]'),
}

const updateShape = {
  id: z.string().describe('日记 id'),
  title: z.string().optional().describe('新的标题'),
  content: z.string().optional().describe('新的正文'),
  date: z.string().optional().describe('新的日期，格式 YYYY-MM-DD'),
  mood: z.string().optional().describe('新的心情'),
  weather: z.string().optional().describe('新的天气'),
  tags: z.array(z.string()).optional().describe('新的标签列表'),
  favorite: z.boolean().optional().describe('是否收藏'),
  pinned: z.boolean().optional().describe('是否置顶'),
}

// 工具注册抽成工厂函数：stdio 模式用一个实例；HTTP 模式每次请求新建一个实例
//（无状态模式，不做会话管理），多个手机客户端可以同时连接。
// auth 是本次连接的身份上下文（stdio 为本地主人；HTTP 为 Bearer Token 校验结果）。
function createMcpServer(auth: AuthContext): McpServer {
  const server = new McpServer({
    name: 'diary',
    version: SERVER_VERSION,
  })

  // ---- AI 日记 ----
  server.tool(
    'search_ai_journals',
    '搜索 / 列出 AI 日记，最新在前。需要 ai:read 权限。AI 日记与用户日记严格隔离，这里只会返回 AI 写的日记。',
    searchShape,
    async ({ search, mood, limit }) => {
      const denied = requireScope(auth, 'search_ai_journals', 'ai:read')
      if (denied) return denied
      const entries = listAiEntries({ search, mood }).slice(0, limit)
      auditOk(auth, 'search_ai_journals', null, `返回 ${entries.length} 篇`)
      return jsonResult(entries)
    },
  )

  server.tool(
    'read_ai_journal',
    '按 id 看一篇 AI 日记的完整内容。需要 ai:read 权限。',
    { id: z.string().describe('AI 日记 id') },
    async ({ id }) => {
      const denied = requireScope(auth, 'read_ai_journal', 'ai:read', id)
      if (denied) return denied
      const entry = getAiEntry(id)
      auditOk(auth, 'read_ai_journal', id, entry ? '已读' : '不存在')
      if (!entry) return textResult(`找不到 id 为 ${id} 的 AI 日记。`)
      return jsonResult(entry)
    },
  )

  server.tool(
    'create_ai_journal',
    '写一篇新 AI 日记。作者身份由服务器根据你的 Token 自动绑定（author_id / author_name），你传的作者名不算数。需要 ai:write 权限。',
    {
      ...createShape,
      relatedUserEntryId: z
        .string()
        .optional()
        .describe('关联的用户日记 id（回应某篇用户日记时填；不存在的 id 会报错）'),
    },
    async ({ title, content, date, mood, weather, tags, relatedUserEntryId }) => {
      const denied = requireScope(auth, 'create_ai_journal', 'ai:write')
      if (denied) return denied
      if (relatedUserEntryId && !getEntry(relatedUserEntryId)) {
        auditOk(auth, 'create_ai_journal', null, '关联的用户日记不存在')
        return textResult(
          `关联失败：找不到 id 为 ${relatedUserEntryId} 的用户日记。`,
          true,
        )
      }
      // 作者身份只从 Token 取，绝不信任客户端传入的值
      const entry = createAiEntry({
        title,
        content,
        date,
        mood,
        weather,
        tags,
        author_id: auth.tokenId,
        author_name: auth.tokenName,
        relatedUserEntryId,
      })
      auditOk(
        auth,
        'create_ai_journal',
        entry.id,
        `作者：${entry.author_name}；标题：${entry.title}`,
      )
      return jsonResult(entry)
    },
  )

  server.tool(
    'update_ai_journal',
    '改一篇 AI 日记：只传要改的字段。作者身份不可改。需要 ai:write 权限。',
    updateShape,
    async ({ id, title, content, date, mood, weather, tags, favorite, pinned }) => {
      const denied = requireScope(auth, 'update_ai_journal', 'ai:write', id)
      if (denied) return denied
      const updated = updateAiEntry(id, {
        title,
        content,
        date,
        mood,
        weather,
        tags,
        favorite,
        pinned,
      })
      auditOk(auth, 'update_ai_journal', id, updated ? '已改' : '不存在')
      if (!updated) return textResult(`找不到 id 为 ${id} 的 AI 日记。`)
      return jsonResult(updated)
    },
  )

  return server
}

// ---------------------------------------------------------------------------
// Token 管理 CLI：node dist/index.js tokens <create|list|revoke> ...
// ---------------------------------------------------------------------------
function flagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag)
  return idx === -1 ? undefined : args[idx + 1]
}

function runTokenCli(args: string[]): number {
  const cmd = args[0]
  try {
    if (cmd === 'create') {
      const name = flagValue(args, '--name')
      const kind = (flagValue(args, '--kind') ?? 'ai') as TokenKind
      const scopesRaw = flagValue(args, '--scopes') ?? ''
      const scopes = scopesRaw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean) as Scope[]
      if (!name) {
        console.error('用法：tokens create --name <名字> --kind <ai|user|owner> --scopes <逗号分隔>')
        return 2
      }
      const { record, secret } = createToken({ name, kind, scopes })
      console.log('Token 已创建，明文只显示这一次，请立即保存好：')
      console.log(secret)
      console.log(JSON.stringify({ ...record, tokenHash: undefined }, null, 2))
      return 0
    }
    if (cmd === 'list') {
      console.log(JSON.stringify(listTokens(), null, 2))
      return 0
    }
    if (cmd === 'revoke') {
      const id = args[1]
      if (!id) {
        console.error('用法：tokens revoke <id>')
        return 2
      }
      const rec = revokeToken(id)
      if (!rec) {
        console.error(`找不到 id 为 ${id} 的 Token（或已被撤销）。`)
        return 1
      }
      console.log(`已撤销 Token：${rec.name}（${rec.prefix}…）`)
      return 0
    }
    console.error(
      '用法：\n' +
        '  node dist/index.js tokens create --name <名字> --kind <ai|user|owner> --scopes <逗号分隔>\n' +
        '  node dist/index.js tokens list\n' +
        '  node dist/index.js tokens revoke <id>',
    )
    return 2
  } catch (err) {
    console.error(`失败：${err instanceof Error ? err.message : err}`)
    return 1
  }
}

// ---------------------------------------------------------------------------
// 启动
// ---------------------------------------------------------------------------
async function main() {
  const args = process.argv.slice(2)
  if (args[0] === 'tokens') {
    process.exitCode = runTokenCli(args.slice(1))
    return
  }

  // 确保有一个管理员身份可用（未设环境变量时自动生成 bootstrap Token，只显示一次）
  const bootstrap = ensureBootstrapAdmin()
  if (bootstrap) {
    console.error('[diary-mcp] 首次启动：已自动生成管理员 Token（只显示这一次，请立即保存）：')
    console.error(`[diary-mcp] MCP_ADMIN_TOKEN=${bootstrap}`)
    console.error('[diary-mcp] 也可以把它设为环境变量 MCP_ADMIN_TOKEN 后重启服务。')
  }

  if (process.env.MCP_TRANSPORT === 'http') {
    await startHttpServer()
    return
  }
  const server = createMcpServer(localOwnerContext())
  const transport = new StdioServerTransport()
  await server.connect(transport)
  console.error(
    `[diary-mcp] 已启动（stdio）。日记存在 data/entries.json，AI 日记存在 data/ai_entries.json；今天是 ${todayDate()}。`,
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

/** 从 Authorization 头取 Bearer Token。 */
function bearerToken(req: http.IncomingMessage): string | null {
  const h = req.headers.authorization
  if (!h) return null
  const m = /^Bearer\s+(.+)$/i.exec(h)
  return m ? m[1].trim() : null
}

/** 校验管理员身份；失败时返回 null（调用方直接回 401）。 */
function requireAdmin(req: http.IncomingMessage): AuthContext | null {
  const auth = verifyToken(bearerToken(req) ?? '')
  return auth && auth.isAdmin ? auth : null
}

/** REST 接口：/entries 与 /ai-entries 增删改查，与 MCP 工具共用同一份 JSON 数据。 */
async function handleRest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
): Promise<boolean> {
  const parts = url.pathname.split('/').filter(Boolean)
  if (parts[0] === 'entries') return handleCollectionRest(req, res, url, parts, 'user')
  if (parts[0] === 'ai-entries') return handleCollectionRest(req, res, url, parts, 'ai')
  return false
}

type RestCollection = 'user' | 'ai'

/**
 * 一个集合的 REST 增删改查（/entries 与 /ai-entries 共用同一套逻辑，
 * 各自读写自己的 JSON 文件，互不干扰）：
 * - GET    /<coll>        列出（最新在前；?search=关键词&mood=心情）
 * - POST   /<coll>        写一篇新的
 * - GET    /<coll>/:id    看一篇
 * - PUT    /<coll>/:id    改一篇
 * - DELETE /<coll>/:id    删一篇
 * 不设鉴权（与 /entries 一致，供日记网页应用的双向同步用）。
 * 注意：AI 日记的作者字段（author_id / author_name / relatedUserEntryId）
 * 只在 REST 同步通道里由网页应用随正文一起传过来——REST 是受信任的
 * 应用同步通道；MCP 工具那边作者身份仍由服务器根据 Token 绑定，
 * 客户端传什么作者名都不算。
 */
async function handleCollectionRest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  parts: string[],
  kind: RestCollection,
): Promise<boolean> {
  const store =
    kind === 'user'
      ? {
          list: listEntries,
          get: getEntry,
          create: createEntry,
          update: updateEntry,
          del: deleteEntry,
        }
      : {
          list: listAiEntries,
          get: getAiEntry,
          create: createAiEntry,
          update: updateAiEntry,
          del: deleteAiEntry,
        }
  setCors(res)

  // 浏览器跨域预检请求
  if (req.method === 'OPTIONS') {
    res.writeHead(204)
    res.end()
    return true
  }

  const id = parts[1]

  // GET /<coll>：列出（最新在前），支持 ?search= &mood=
  if (req.method === 'GET' && parts.length === 1) {
    const entries = store.list({
      search: url.searchParams.get('search') ?? undefined,
      mood: url.searchParams.get('mood') ?? undefined,
    })
    sendJson(res, 200, entries)
    return true
  }

  // POST /<coll>：写一篇新的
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
    const entry = store.create({
      title: body.title,
      content: body.content,
      date: typeof body.date === 'string' ? body.date : undefined,
      mood: typeof body.mood === 'string' ? body.mood : undefined,
      weather: typeof body.weather === 'string' ? body.weather : undefined,
      tags: Array.isArray(body.tags) ? (body.tags as string[]) : undefined,
      // 只有 AI 日记有作者字段：REST 同步通道随应用的记录一起传过来
      ...(kind === 'ai'
        ? {
            author_id: typeof body.author_id === 'string' ? body.author_id : undefined,
            author_name:
              typeof body.author_name === 'string' ? body.author_name : undefined,
            relatedUserEntryId:
              typeof body.relatedUserEntryId === 'string'
                ? body.relatedUserEntryId
                : undefined,
          }
        : {}),
    })
    sendJson(res, 201, entry)
    return true
  }

  // 下面是 /<coll>/:id 的操作
  if (parts.length === 2 && id) {
    if (req.method === 'GET') {
      const entry = store.get(id)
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
      const updated = store.update(id, {
        title: typeof body.title === 'string' ? body.title : undefined,
        content: typeof body.content === 'string' ? body.content : undefined,
        date: typeof body.date === 'string' ? body.date : undefined,
        mood: typeof body.mood === 'string' ? body.mood : undefined,
        weather: typeof body.weather === 'string' ? body.weather : undefined,
        tags: Array.isArray(body.tags) ? (body.tags as string[]) : undefined,
        favorite: typeof body.favorite === 'boolean' ? body.favorite : undefined,
        pinned: typeof body.pinned === 'boolean' ? body.pinned : undefined,
        ...(kind === 'ai'
          ? {
              relatedUserEntryId:
                typeof body.relatedUserEntryId === 'string'
                  ? body.relatedUserEntryId
                  : undefined,
            }
          : {}),
      })
      if (!updated) {
        sendJson(res, 404, { error: 'entry_not_found' })
        return true
      }
      sendJson(res, 200, updated)
      return true
    }

    if (req.method === 'DELETE') {
      const ok = store.del(id)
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

/** 管理员接口：/admin/*（必须带管理员 Token；不开 CORS）。 */
async function handleAdmin(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
): Promise<boolean> {
  const parts = url.pathname.split('/').filter(Boolean)
  if (parts[0] !== 'admin') return false

  const admin = requireAdmin(req)
  if (!admin) {
    sendJson(res, 401, {
      error: 'unauthorized',
      message: '需要管理员 Token（Authorization: Bearer <MCP_ADMIN_TOKEN 或 admin 权限 Token>）。',
    })
    return true
  }

  const auditAdmin = (tool: string, allowed: boolean, detail = '') => {
    logAudit({
      channel: 'admin',
      tokenId: admin.tokenId,
      tokenName: admin.tokenName,
      tool,
      entryId: null,
      allowed,
      detail,
    })
  }

  // GET /admin/tokens：列出 Token（不含哈希）
  if (req.method === 'GET' && parts.length === 2 && parts[1] === 'tokens') {
    auditAdmin('admin.list_tokens', true)
    sendJson(res, 200, listTokens())
    return true
  }

  // POST /admin/tokens：创建 Token（明文只返回一次）
  if (req.method === 'POST' && parts.length === 2 && parts[1] === 'tokens') {
    const body = (await readJsonBody(req)) as Record<string, unknown> | null
    try {
      if (!body || typeof body.name !== 'string') {
        throw new Error('body 需要 {name, kind, scopes}')
      }
      const kind = (body.kind as TokenKind) ?? 'ai'
      const scopes = (Array.isArray(body.scopes) ? body.scopes : []) as Scope[]
      const { record, secret } = createToken({ name: body.name, kind, scopes })
      auditAdmin('admin.create_token', true, `新建 ${kind} Token：${record.name}`)
      sendJson(res, 201, { token: secret, ...record })
      return true
    } catch (err) {
      auditAdmin('admin.create_token', false, err instanceof Error ? err.message : '')
      sendJson(res, 400, {
        error: 'invalid_token',
        message: err instanceof Error ? err.message : '创建 Token 失败',
      })
      return true
    }
  }

  // DELETE /admin/tokens/:id：撤销 Token
  if (req.method === 'DELETE' && parts.length === 3 && parts[1] === 'tokens') {
    const rec = revokeToken(parts[2])
    if (!rec) {
      auditAdmin('admin.revoke_token', false, `找不到 ${parts[2]}`)
      sendJson(res, 404, { error: 'token_not_found' })
      return true
    }
    auditAdmin('admin.revoke_token', true, `撤销 ${rec.name}`)
    sendJson(res, 200, { revoked: true, id: rec.id, name: rec.name })
    return true
  }

  // GET /admin/audit：最近的审计记录
  if (req.method === 'GET' && parts.length === 2 && parts[1] === 'audit') {
    const limit = Math.min(
      Math.max(Number(url.searchParams.get('limit') ?? 100) || 100, 1),
      500,
    )
    auditAdmin('admin.read_audit', true)
    sendJson(res, 200, readAudit(limit))
    return true
  }

  // GET /admin/backup：导出备份（Token 只含哈希，不含明文）
  if (req.method === 'GET' && parts.length === 2 && parts[1] === 'backup') {
    auditAdmin('admin.backup', true)
    sendJson(res, 200, {
      version: 1,
      exportedAt: new Date().toISOString(),
      entries: loadEntries(),
      aiEntries: loadAiEntries(),
      tokens: listTokensFull(),
    })
    return true
  }

  // POST /admin/restore：恢复备份（整体替换；任一部分校验失败则全部不写）
  if (req.method === 'POST' && parts.length === 2 && parts[1] === 'restore') {
    const body = (await readJsonBody(req)) as Record<string, unknown> | null
    if (!body || typeof body !== 'object') {
      auditAdmin('admin.restore', false, 'body 不是 JSON 对象')
      sendJson(res, 400, { error: 'invalid_json_body' })
      return true
    }
    const results: Record<string, number> = {}
    if ('entries' in body) {
      const r = replaceEntries(body.entries)
      if (!r.ok) {
        auditAdmin('admin.restore', false, 'entries 格式无效')
        sendJson(res, 400, { error: 'invalid_entries' })
        return true
      }
      results.entries = r.count
    }
    if ('aiEntries' in body) {
      const r = replaceAiEntries(body.aiEntries)
      if (!r.ok) {
        auditAdmin('admin.restore', false, 'aiEntries 格式无效')
        sendJson(res, 400, { error: 'invalid_ai_entries' })
        return true
      }
      results.aiEntries = r.count
    }
    if ('tokens' in body) {
      const r = replaceTokens(body.tokens)
      if (!r.ok) {
        auditAdmin('admin.restore', false, 'tokens 格式无效')
        sendJson(res, 400, { error: 'invalid_tokens' })
        return true
      }
      results.tokens = r.count
    }
    auditAdmin('admin.restore', true, JSON.stringify(results))
    sendJson(res, 200, { restored: true, ...results })
    return true
  }

  return false
}

/** HTTP 模式：Node 内置 http 服务，无状态 Streamable HTTP，端口取 PORT（默认 3000）。 */
async function startHttpServer(): Promise<void> {
  const port = Number(process.env.PORT ?? 3000) || 3000
  const httpServer = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`)

      // 根路径：云平台的健康检查会请求 /，返回 200（公开）
      if (req.method === 'GET' && url.pathname === '/') {
        setCors(res)
        sendJson(res, 200, {
          status: 'ok',
          server: 'diary',
          version: SERVER_VERSION,
          mcp: '/mcp',
          health: '/health',
          rest: '/entries',
          rest_ai: '/ai-entries',
        })
        return
      }

      // 健康检查（公开）
      if (req.method === 'GET' && url.pathname === '/health') {
        setCors(res)
        sendJson(res, 200, { status: 'ok', server: 'diary', transport: 'http' })
        return
      }

      // REST 接口（日记网页应用用；保持不设鉴权）
      if (await handleRest(req, res, url)) return

      // 管理员接口（需要管理员 Token）
      if (await handleAdmin(req, res, url)) return

      // MCP 端点（只接受 POST；必须带有效的 Bearer Token）
      if (req.method === 'POST' && url.pathname === '/mcp') {
        const auth = verifyToken(bearerToken(req) ?? '')
        if (!auth) {
          sendJson(res, 401, {
            error: 'unauthorized',
            message:
              '需要有效的 Bearer Token：请在客户端的请求头里加 Authorization: Bearer <你的 Token>。',
          })
          return
        }
        const body = await readJsonBody(req)
        if (body === null) {
          sendJson(res, 400, { error: 'invalid_json_body' })
          return
        }
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined, // 无状态模式，不做会话管理
        })
        const server = createMcpServer(auth)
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
    `[diary-mcp] HTTP 模式已启动：http://localhost:${port}/mcp（健康检查：/health；REST：/entries、/ai-entries）。日记存在 data/entries.json，AI 日记存在 data/ai_entries.json。`,
  )
}

main().catch((err) => {
  console.error('[diary-mcp] 启动失败：', err)
  process.exit(1)
})

/**
 * Token 身份验证与权限控制。
 *
 * 身份模型（多 AI 社会的基础）：
 * - 每个 AI 客户端只凭一个 Token 认身份，服务器端校验，绝不信任客户端自报的名字。
 * - Token 明文只在创建时展示一次；data/tokens.json 里只存 SHA-256 哈希，绝不存明文。
 * - Token 的 id 就是 AI 写日记时的 author_id，Token 的名字就是 author_name。
 *
 * 权限（scope）：
 * - user:read / user:write / user:delete：用户日记的读 / 写改 / 删除
 * - ai:read / ai:write：AI 日记的读 / 写改
 * - admin：管理 Token、备份 / 恢复、查看审计日志
 *
 * Token 种类决定能拿哪些 scope（创建时强制校验）：
 * - ai：只能拿 ai:read、ai:write；永远拿不到 user:read、user:write、
 *   user:delete、admin——AI 只能读写自己的 AI 日记，碰不到用户日记。
 * - user：拿 user:*，可再加 ai:read（读 AI 日记）；拿不到 ai:write、admin。
 * - owner：全部 scope（含 admin），主人自己用。
 *
 * 管理员 Token 有两个来源：
 * 1. 环境变量 MCP_ADMIN_TOKEN（部署时设置，拥有全部权限）；
 * 2. 首次启动时自动生成的 bootstrap 管理员 Token（仅当未设环境变量、且库里
 *    还没有任何 admin Token 时生成一次，明文只打印到启动日志里一次）。
 */
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DATA_DIR } from './store.js'

export type Scope =
  | 'user:read'
  | 'user:write'
  | 'user:delete'
  | 'ai:read'
  | 'ai:write'
  | 'admin'

export const ALL_SCOPES: Scope[] = [
  'user:read',
  'user:write',
  'user:delete',
  'ai:read',
  'ai:write',
  'admin',
]

export type TokenKind = 'owner' | 'user' | 'ai'

export interface TokenRecord {
  /** Token 的唯一 id；同时也是用它写 AI 日记时的 author_id */
  id: string
  /** Token 的名字；同时也是用它写 AI 日记时的 author_name */
  name: string
  kind: TokenKind
  scopes: Scope[]
  /** SHA-256 哈希（hex），明文永不落盘 */
  tokenHash: string
  /** 明文前 12 个字符，仅用于辨认是哪个 Token（如 djr_9f2c1a…） */
  prefix: string
  createdAt: string
  lastUsedAt: string | null
  revokedAt: string | null
}

/** 对外展示的 Token 信息（不含哈希）。 */
export type TokenPublic = Omit<TokenRecord, 'tokenHash'>

const TOKENS_FILE = path.join(DATA_DIR, 'tokens.json')

function hashSecret(secret: string): string {
  return createHash('sha256').update(secret, 'utf-8').digest('hex')
}

/** 定长比较，避免时序攻击。 */
function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'utf-8')
  const bb = Buffer.from(b, 'utf-8')
  if (ba.length !== bb.length) return false
  return timingSafeEqual(ba, bb)
}

function loadTokens(): TokenRecord[] {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true })
    if (!fs.existsSync(TOKENS_FILE)) return []
    const parsed = JSON.parse(fs.readFileSync(TOKENS_FILE, 'utf-8'))
    return Array.isArray(parsed) ? (parsed as TokenRecord[]) : []
  } catch {
    return []
  }
}

function saveTokens(tokens: TokenRecord[]): void {
  fs.mkdirSync(DATA_DIR, { recursive: true })
  fs.writeFileSync(TOKENS_FILE, JSON.stringify(tokens, null, 2), 'utf-8')
}

export function toPublic(rec: TokenRecord): TokenPublic {
  const { tokenHash: _hash, ...pub } = rec
  return pub
}

const VALID_SCOPES = new Set<string>(ALL_SCOPES)

function validateKindScopes(kind: TokenKind, scopes: Scope[]): void {
  if (scopes.length === 0) throw new Error('至少要给一个 scope')
  for (const s of scopes) {
    if (!VALID_SCOPES.has(s)) throw new Error(`未知的 scope：${s}`)
  }
  const has = (s: Scope) => scopes.includes(s)
  if (kind === 'ai') {
    if (has('user:read') || has('user:write') || has('user:delete') || has('admin')) {
      throw new Error('AI 类 Token 不能拥有 user:read、user:write、user:delete 或 admin 权限')
    }
    if (!has('ai:read') && !has('ai:write')) {
      throw new Error('AI 类 Token 至少要有一个 ai:read 或 ai:write 权限')
    }
  } else if (kind === 'user') {
    if (has('ai:write') || has('admin')) {
      throw new Error('user 类 Token 不能拥有 ai:write 或 admin 权限')
    }
    if (!has('user:read') && !has('user:write') && !has('user:delete')) {
      throw new Error('user 类 Token 至少要有一个 user:* 权限')
    }
  }
  // owner 不限制
}

/**
 * 创建一个 Token。返回记录（不含明文）和只展示一次的明文 secret。
 * 明文只在这里返回一次，调用方展示给主人后就不再可查。
 */
export function createToken(opts: {
  name: string
  kind: TokenKind
  scopes: Scope[]
}): { record: TokenRecord; secret: string } {
  const name = opts.name.trim()
  if (!name) throw new Error('Token 名字不能为空')
  if (!['owner', 'user', 'ai'].includes(opts.kind)) {
    throw new Error(`未知的 Token 种类：${opts.kind}`)
  }
  validateKindScopes(opts.kind, opts.scopes)
  const secret = `djr_${randomBytes(24).toString('hex')}`
  const record: TokenRecord = {
    id: randomUUID(),
    name,
    kind: opts.kind,
    scopes: [...opts.scopes],
    tokenHash: hashSecret(secret),
    prefix: secret.slice(0, 12),
    createdAt: new Date().toISOString(),
    lastUsedAt: null,
    revokedAt: null,
  }
  const tokens = loadTokens()
  tokens.push(record)
  saveTokens(tokens)
  return { record, secret }
}

export function revokeToken(id: string): TokenRecord | null {
  const tokens = loadTokens()
  const rec = tokens.find((t) => t.id === id)
  if (!rec || rec.revokedAt) return null
  rec.revokedAt = new Date().toISOString()
  saveTokens(tokens)
  return rec
}

export function listTokens(): TokenPublic[] {
  return loadTokens().map(toPublic)
}

/** 完整 Token 记录（含哈希），仅用于管理员备份；绝不经普通接口外泄。 */
export function listTokensFull(): TokenRecord[] {
  return loadTokens()
}

export function getToken(id: string): TokenPublic | null {
  const rec = loadTokens().find((t) => t.id === id)
  return rec ? toPublic(rec) : null
}

// ---------------------------------------------------------------------------
// 校验与身份上下文
// ---------------------------------------------------------------------------
export interface AuthContext {
  /** Token id（环境管理员为 env-admin；stdio 本地为 stdio-owner） */
  tokenId: string
  /** Token 名字；AI 写日记时即为 author_name */
  tokenName: string
  kind: TokenKind
  scopes: Set<Scope>
  isAdmin: boolean
  has(scope: Scope): boolean
}

function makeContext(
  tokenId: string,
  tokenName: string,
  kind: TokenKind,
  scopes: Scope[],
): AuthContext {
  const set = new Set(scopes)
  return {
    tokenId,
    tokenName,
    kind,
    scopes: set,
    isAdmin: set.has('admin'),
    has: (s: Scope) => set.has(s),
  }
}

/** stdio 本地模式：客户端在主人自己的电脑上以子进程启动，等同于主人本人。 */
export function localOwnerContext(): AuthContext {
  return makeContext('stdio-owner', 'owner', 'owner', ALL_SCOPES)
}

/**
 * 校验一个 Bearer Token，返回身份上下文；无效返回 null。
 * 先比环境变量 MCP_ADMIN_TOKEN，再比库里存的 Token（只比哈希）。
 */
export function verifyToken(secret: string): AuthContext | null {
  if (!secret) return null
  const envAdmin = process.env.MCP_ADMIN_TOKEN
  if (envAdmin && safeEqual(hashSecret(secret), hashSecret(envAdmin))) {
    return makeContext('env-admin', 'admin (env)', 'owner', ALL_SCOPES)
  }
  const hash = hashSecret(secret)
  const tokens = loadTokens()
  const rec = tokens.find((t) => !t.revokedAt && safeEqual(t.tokenHash, hash))
  if (!rec) return null
  // 更新最后使用时间（节流：60 秒内只写一次，避免每次请求都写文件）
  const now = Date.now()
  const last = rec.lastUsedAt ? Date.parse(rec.lastUsedAt) : 0
  if (now - last > 60_000) {
    rec.lastUsedAt = new Date(now).toISOString()
    saveTokens(tokens)
  }
  return makeContext(rec.id, rec.name, rec.kind, rec.scopes)
}

/** 是否存在可用的管理员身份（环境变量或库里的 admin Token）。 */
export function hasAdminIdentity(): boolean {
  if (process.env.MCP_ADMIN_TOKEN) return true
  return loadTokens().some((t) => !t.revokedAt && t.scopes.includes('admin'))
}

/**
 * 启动时确保有一个管理员身份可用：
 * 未设 MCP_ADMIN_TOKEN 且库里没有任何 admin Token 时，自动生成一个
 * bootstrap 管理员 Token，返回只展示一次的明文；否则返回 null。
 */
export function ensureBootstrapAdmin(): string | null {
  if (hasAdminIdentity()) return null
  const { secret } = createToken({
    name: 'bootstrap-admin',
    kind: 'owner',
    scopes: ALL_SCOPES,
  })
  return secret
}

// ---------------------------------------------------------------------------
// 整表替换（仅管理员备份 / 恢复用）
// ---------------------------------------------------------------------------
function isValidToken(t: unknown): t is TokenRecord {
  if (!t || typeof t !== 'object') return false
  const o = t as Record<string, unknown>
  return (
    typeof o.id === 'string' &&
    typeof o.name === 'string' &&
    ['owner', 'user', 'ai'].includes(o.kind as string) &&
    Array.isArray(o.scopes) &&
    (o.scopes as unknown[]).every((s) => VALID_SCOPES.has(s as string)) &&
    typeof o.tokenHash === 'string' &&
    typeof o.prefix === 'string'
  )
}

export function replaceTokens(tokens: unknown): { ok: boolean; count: number } {
  if (!Array.isArray(tokens) || !tokens.every(isValidToken)) {
    return { ok: false, count: 0 }
  }
  saveTokens(tokens)
  return { ok: true, count: tokens.length }
}

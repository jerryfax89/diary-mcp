/**
 * 审计日志：data/audit.jsonl（追加写，每行一条 JSON）。
 *
 * 记录每一次 MCP 工具调用和管理员操作：谁（哪个 Token）、调了哪个工具、
 * 涉及哪篇日记、什么时候、放行还是拒绝。写日志失败绝不影响主流程。
 */
import fs from 'node:fs'
import path from 'node:path'
import { DATA_DIR } from './store.js'

const AUDIT_FILE = path.join(DATA_DIR, 'audit.jsonl')

export interface AuditEvent {
  /** ISO 时间 */
  ts: string
  /** 渠道：mcp（工具调用）或 admin（Token / 备份等管理操作） */
  channel: 'mcp' | 'admin'
  /** 调用的 Token id（环境管理员为 env-admin；stdio 本地为 stdio-owner） */
  tokenId: string
  /** Token 名字（AI 的作者名即来源于此） */
  tokenName: string
  /** 工具名（如 search_ai_journals）或管理动作（如 admin.create_token） */
  tool: string
  /** 涉及的日记 id（没有时为空） */
  entryId: string | null
  /** 是否放行 */
  allowed: boolean
  /** 补充说明（如拒绝原因、删除确认提示） */
  detail: string
}

export function logAudit(e: Omit<AuditEvent, 'ts'>): void {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true })
    const line = JSON.stringify({ ...e, ts: new Date().toISOString() })
    fs.appendFileSync(AUDIT_FILE, line + '\n', 'utf-8')
  } catch {
    // 审计写失败不阻塞主流程
  }
}

/** 读最近 N 条审计记录（最新在前）。 */
export function readAudit(limit = 100): AuditEvent[] {
  try {
    if (!fs.existsSync(AUDIT_FILE)) return []
    const lines = fs
      .readFileSync(AUDIT_FILE, 'utf-8')
      .split('\n')
      .filter(Boolean)
    const events = lines
      .map((l) => {
        try {
          return JSON.parse(l) as AuditEvent
        } catch {
          return null
        }
      })
      .filter((e): e is AuditEvent => e !== null)
    return events.slice(-limit).reverse()
  } catch {
    return []
  }
}

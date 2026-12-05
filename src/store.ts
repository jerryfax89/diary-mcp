/**
 * 日记数据存储：项目目录下的 data/ 目录（JSON 文件），同一份数据库、两张表：
 * - data/entries.json    用户日记（User Journal）
 * - data/ai_entries.json AI 日记（AI Journal）
 * MCP 工具和 REST 接口共用这一份数据。数据目录不存在时自动创建。
 * 可用环境变量 DIARY_DATA_DIR 覆盖数据目录位置。
 *
 * 注意：两个集合严格隔离——用户日记的操作函数只读写 entries.json，
 * AI 日记的操作函数只读写 ai_entries.json，互不干扰。
 */
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export interface DiaryEntry {
  id: string
  title: string
  content: string
  /** 日期，YYYY-MM-DD */
  date: string
  mood: string
  weather: string
  tags: string[]
  favorite: boolean
  pinned: boolean
  createdAt: string
  updatedAt: string
  /** AI 日记才有：写下这篇的 AI 身份，由服务器根据 Token 在写入时绑定，客户端传什么都不算 */
  author_id?: string
  /** AI 日记才有：作者名字（Token 的名字），同样由服务器绑定 */
  author_name?: string
  /** AI 日记才有：关联的用户日记 id（AI 回应某篇用户日记时填） */
  relatedUserEntryId?: string
}

export const DATA_DIR =
  process.env.DIARY_DATA_DIR ??
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'data')
const USER_FILE = path.join(DATA_DIR, 'entries.json')
const AI_FILE = path.join(DATA_DIR, 'ai_entries.json')

function ensureDataFile(file: string): void {
  fs.mkdirSync(DATA_DIR, { recursive: true })
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, '[]', 'utf-8')
  }
}

function loadCollection(file: string): DiaryEntry[] {
  ensureDataFile(file)
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'))
    return Array.isArray(parsed) ? (parsed as DiaryEntry[]) : []
  } catch {
    return []
  }
}

function saveCollection(file: string, entries: DiaryEntry[]): void {
  ensureDataFile(file)
  fs.writeFileSync(file, JSON.stringify(entries, null, 2), 'utf-8')
}

/** 今天的日期，YYYY-MM-DD（本地时间）。 */
export function todayDate(): string {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export interface CreateEntryInput {
  title: string
  content: string
  date?: string
  mood?: string
  weather?: string
  tags?: string[]
  /** 仅服务器内部使用：由 Token 解析出的作者身份，绝不接受客户端传入 */
  author_id?: string
  author_name?: string
  relatedUserEntryId?: string
}

function createIn(file: string, input: CreateEntryInput): DiaryEntry {
  const now = new Date().toISOString()
  const entry: DiaryEntry = {
    id: randomUUID(),
    title: input.title,
    content: input.content,
    date: input.date ?? todayDate(),
    mood: input.mood ?? '',
    weather: input.weather ?? '',
    tags: input.tags ?? [],
    favorite: false,
    pinned: false,
    createdAt: now,
    updatedAt: now,
  }
  if (input.author_id !== undefined) entry.author_id = input.author_id
  if (input.author_name !== undefined) entry.author_name = input.author_name
  if (input.relatedUserEntryId !== undefined) {
    entry.relatedUserEntryId = input.relatedUserEntryId
  }
  const entries = loadCollection(file)
  entries.push(entry)
  saveCollection(file, entries)
  return entry
}

/** 最新在前：先按 date 倒序，再按 createdAt 倒序。 */
export function sortNewestFirst(entries: DiaryEntry[]): DiaryEntry[] {
  return [...entries].sort((a, b) => {
    if (a.date !== b.date) return b.date.localeCompare(a.date)
    return b.createdAt.localeCompare(a.createdAt)
  })
}

function listIn(
  file: string,
  opts: { search?: string; mood?: string } = {},
): DiaryEntry[] {
  let entries = loadCollection(file)
  if (opts.mood) {
    entries = entries.filter((e) => e.mood === opts.mood)
  }
  if (opts.search) {
    const q = opts.search.toLowerCase()
    entries = entries.filter(
      (e) =>
        e.title.toLowerCase().includes(q) ||
        e.content.toLowerCase().includes(q) ||
        e.tags.some((t) => t.toLowerCase().includes(q)),
    )
  }
  return sortNewestFirst(entries)
}

function getIn(file: string, id: string): DiaryEntry | null {
  return loadCollection(file).find((e) => e.id === id) ?? null
}

export interface UpdateEntryInput {
  title?: string
  content?: string
  date?: string
  mood?: string
  weather?: string
  tags?: string[]
  favorite?: boolean
  pinned?: boolean
  /** 写入时不接受客户端传入的作者字段；作者身份只在创建时由服务器绑定，更新时不可改 */
  author_id?: never
  author_name?: never
  relatedUserEntryId?: string
}

function updateIn(file: string, id: string, patch: UpdateEntryInput): DiaryEntry | null {
  const entries = loadCollection(file)
  const idx = entries.findIndex((e) => e.id === id)
  if (idx === -1) return null
  // 只应用传了值的字段（undefined 的字段不覆盖原值）
  const clean: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(patch)) {
    if (v !== undefined) clean[k] = v
  }
  const updated: DiaryEntry = {
    ...entries[idx],
    ...clean,
    id: entries[idx].id,
    createdAt: entries[idx].createdAt,
    updatedAt: new Date().toISOString(),
  }
  entries[idx] = updated
  saveCollection(file, entries)
  return updated
}

function deleteIn(file: string, id: string): boolean {
  const entries = loadCollection(file)
  const filtered = entries.filter((e) => e.id !== id)
  if (filtered.length === entries.length) return false
  saveCollection(file, filtered)
  return true
}

// ---------------------------------------------------------------------------
// 用户日记（User Journal）：data/entries.json
// ---------------------------------------------------------------------------
export function loadEntries(): DiaryEntry[] {
  return loadCollection(USER_FILE)
}

export function createEntry(input: CreateEntryInput): DiaryEntry {
  return createIn(USER_FILE, input)
}

export function listEntries(opts: { search?: string; mood?: string } = {}): DiaryEntry[] {
  return listIn(USER_FILE, opts)
}

export function getEntry(id: string): DiaryEntry | null {
  return getIn(USER_FILE, id)
}

export function updateEntry(id: string, patch: UpdateEntryInput): DiaryEntry | null {
  return updateIn(USER_FILE, id, patch)
}

export function deleteEntry(id: string): boolean {
  return deleteIn(USER_FILE, id)
}

// ---------------------------------------------------------------------------
// AI 日记（AI Journal）：data/ai_entries.json
// ---------------------------------------------------------------------------
export function loadAiEntries(): DiaryEntry[] {
  return loadCollection(AI_FILE)
}

export function createAiEntry(input: CreateEntryInput): DiaryEntry {
  return createIn(AI_FILE, input)
}

export function listAiEntries(
  opts: { search?: string; mood?: string } = {},
): DiaryEntry[] {
  return listIn(AI_FILE, opts)
}

export function getAiEntry(id: string): DiaryEntry | null {
  return getIn(AI_FILE, id)
}

export function updateAiEntry(id: string, patch: UpdateEntryInput): DiaryEntry | null {
  return updateIn(AI_FILE, id, patch)
}

export function deleteAiEntry(id: string): boolean {
  return deleteIn(AI_FILE, id)
}

// ---------------------------------------------------------------------------
// 整表替换（仅管理员备份 / 恢复用；恢复时先校验外形再整体写入）
// ---------------------------------------------------------------------------
function isValidEntry(e: unknown): e is DiaryEntry {
  if (!e || typeof e !== 'object') return false
  const o = e as Record<string, unknown>
  return (
    typeof o.id === 'string' &&
    typeof o.title === 'string' &&
    typeof o.content === 'string' &&
    typeof o.date === 'string' &&
    Array.isArray(o.tags)
  )
}

export function replaceEntries(entries: unknown): { ok: boolean; count: number } {
  if (!Array.isArray(entries) || !entries.every(isValidEntry)) {
    return { ok: false, count: 0 }
  }
  saveCollection(USER_FILE, entries)
  return { ok: true, count: entries.length }
}

export function replaceAiEntries(entries: unknown): { ok: boolean; count: number } {
  if (!Array.isArray(entries) || !entries.every(isValidEntry)) {
    return { ok: false, count: 0 }
  }
  saveCollection(AI_FILE, entries)
  return { ok: true, count: entries.length }
}

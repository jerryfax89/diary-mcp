/**
 * 日记数据存储：项目目录下的 data/entries.json（JSON 文件）。
 * MCP 工具和 REST 接口共用这一份数据。数据目录不存在时自动创建。
 * 可用环境变量 DIARY_DATA_DIR 覆盖数据目录位置。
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
}

const DATA_DIR =
  process.env.DIARY_DATA_DIR ??
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'data')
const DATA_FILE = path.join(DATA_DIR, 'entries.json')

function ensureDataFile(): void {
  fs.mkdirSync(DATA_DIR, { recursive: true })
  if (!fs.existsSync(DATA_FILE)) {
    fs.writeFileSync(DATA_FILE, '[]', 'utf-8')
  }
}

export function loadEntries(): DiaryEntry[] {
  ensureDataFile()
  try {
    const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf-8'))
    return Array.isArray(parsed) ? (parsed as DiaryEntry[]) : []
  } catch {
    return []
  }
}

function saveEntries(entries: DiaryEntry[]): void {
  ensureDataFile()
  fs.writeFileSync(DATA_FILE, JSON.stringify(entries, null, 2), 'utf-8')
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
}

export function createEntry(input: CreateEntryInput): DiaryEntry {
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
  const entries = loadEntries()
  entries.push(entry)
  saveEntries(entries)
  return entry
}

/** 最新在前：先按 date 倒序，再按 createdAt 倒序。 */
export function sortNewestFirst(entries: DiaryEntry[]): DiaryEntry[] {
  return [...entries].sort((a, b) => {
    if (a.date !== b.date) return b.date.localeCompare(a.date)
    return b.createdAt.localeCompare(a.createdAt)
  })
}

export function listEntries(opts: { search?: string; mood?: string } = {}): DiaryEntry[] {
  let entries = loadEntries()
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

export function getEntry(id: string): DiaryEntry | null {
  return loadEntries().find((e) => e.id === id) ?? null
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
}

export function updateEntry(id: string, patch: UpdateEntryInput): DiaryEntry | null {
  const entries = loadEntries()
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
  saveEntries(entries)
  return updated
}

export function deleteEntry(id: string): boolean {
  const entries = loadEntries()
  const filtered = entries.filter((e) => e.id !== id)
  if (filtered.length === entries.length) return false
  saveEntries(filtered)
  return true
}

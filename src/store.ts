/**
 * 工单池的存储层：一张 backlog 表，CREATE TABLE IF NOT EXISTS，迁移靠 PRAGMA 自检。
 * 对外只暴露 BacklogStore，工具层和测试都走这里，别自己拼 SQL。
 */
import { randomBytes } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { TicketCheckResult } from './tickets'

/** 状态只有这四档，写错直接报错，不悄悄落库。 */
export const BACKLOG_STATUSES = ['待办', '调研中', '已定方案', '已完成'] as const
export type BacklogStatus = (typeof BACKLOG_STATUSES)[number]

/** 票号形状：t- + 8 位小写字母数字 + - + 4 位小写字母数字。 */
export const TICKET_ID_RE = /^t-[a-z0-9]{8}-[a-z0-9]{4}$/

/** 一次 upsert 最多接受多少张票；按入参数组算，合并后的总数不截断。 */
export const MAX_TICKETS_PER_CALL = 20

/** schema 版本：记在 PRAGMA user_version 里，改表结构就 +1。 */
export const SCHEMA_VERSION = 1

export interface BacklogItem {
  id: string
  title: string
  status: string
  note: string
  /** 关联票号，保持追加顺序、已去重。 */
  ticketIds: string[]
  createdAt: string
  updatedAt: string
}

export interface UpsertInput {
  id?: string
  title: string
  status: string
  note?: string
  /** 追加合并的票号；字符串或数组，不传则保留原值。 */
  tickets?: string | string[]
}

export interface UpsertResult {
  id: string
  action: 'created' | 'updated'
  /** 这次调用结束后的完整票号列表。 */
  ticketIds: string[]
  /** 票台不可用时的降级标记；正常校验通过就不出现这个键。 */
  ticketCheck?: 'unavailable'
}

/** 外部注入的票号校验；不传就是「不校验」（脚本/测试的老用法）。 */
export interface BacklogStoreOptions {
  checkTickets?(ids: string[]): TicketCheckResult
}

const SCHEMA = `CREATE TABLE IF NOT EXISTS backlog (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  ticket_ids TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`

interface Row {
  id: string
  title: string
  status: string
  note: string
  ticket_ids: string
  created_at: string
  updated_at: string
}

export function assertStatus(status: string): asserts status is BacklogStatus {
  if (!(BACKLOG_STATUSES as readonly string[]).includes(status)) {
    throw new Error(`状态不合法：${status}。只允许 ${BACKLOG_STATUSES.join(' / ')}`)
  }
}

/** bl-<base36 时间戳>-<4 位随机 hex>，同一毫秒撞了也不会重。 */
export function newId(now: number = Date.now()): string {
  return `bl-${now.toString(36)}-${randomBytes(2).toString('hex')}`
}

/**
 * 入参归一：字符串当单张票，数组照单收；trim 后逐个校验形状，非法当场报错
 * （带上原值），批内重复只留第一次，超过 20 个报错。
 */
export function normalizeTickets(input: string | readonly string[]): string[] {
  const raw: readonly string[] = typeof input === 'string' ? [input] : input
  if (raw.length > MAX_TICKETS_PER_CALL) {
    throw new Error(`tickets 一次最多 ${MAX_TICKETS_PER_CALL} 个，这次给了 ${raw.length} 个`)
  }
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') {
      throw new Error(`票号不合法：${JSON.stringify(item)}（应为 t-xxxxxxxx-xxxx）`)
    }
    const id = item.trim()
    if (!TICKET_ID_RE.test(id)) {
      throw new Error(`票号不合法：${JSON.stringify(item)}（应为 t-xxxxxxxx-xxxx）`)
    }
    if (!out.includes(id)) out.push(id)
  }
  return out
}

/** 库里存的 JSON 数组；坏数据按空数组读，不让一行脏数据炸掉整张列表。 */
function parseTicketIds(raw: string | null | undefined): string[] {
  if (raw === null || raw === undefined || raw === '') return []
  try {
    const value: unknown = JSON.parse(raw)
    if (!Array.isArray(value)) return []
    return value.filter((item): item is string => typeof item === 'string')
  } catch {
    return []
  }
}

/** 追加合并：已有顺序原样保留，新票号按传入顺序补到后面并去重。 */
export function mergeTickets(existing: readonly string[], incoming: readonly string[]): string[] {
  const out = [...existing]
  for (const id of incoming) if (!out.includes(id)) out.push(id)
  return out
}

function toItem(row: Row): BacklogItem {
  return {
    id: row.id,
    title: row.title,
    status: row.status,
    note: row.note,
    ticketIds: parseTicketIds(row.ticket_ids),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

/**
 * 幂等迁移：新库建表时已带 ticket_ids；旧库按 PRAGMA table_info 判断缺列才
 * ALTER TABLE ADD COLUMN，旧行读出来是 DEFAULT '[]'。版本号只记 PRAGMA
 * user_version，不再散装判断。
 */
function migrate(db: DatabaseSync): void {
  db.exec(SCHEMA)
  const columns = db.prepare('PRAGMA table_info(backlog)').all() as Array<{ name?: string }>
  if (!columns.some((column) => column.name === 'ticket_ids')) {
    db.exec("ALTER TABLE backlog ADD COLUMN ticket_ids TEXT NOT NULL DEFAULT '[]'")
  }
  const row = db.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined
  if (Number(row?.user_version ?? 0) < SCHEMA_VERSION) {
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
  }
}

export class BacklogStore {
  readonly db: DatabaseSync
  private readonly options: BacklogStoreOptions

  constructor(dbPath: string, options: BacklogStoreOptions = {}) {
    mkdirSync(dirname(dbPath), { recursive: true })
    this.db = new DatabaseSync(dbPath)
    this.options = options
    migrate(this.db)
  }

  /**
   * 无 id 新建，有 id 修改；给了 id 但库里没有就报错，不偷偷当新建。
   * 票号先校验再落库：票台查不到就整次抛错，库不动。
   */
  upsert(input: UpsertInput): UpsertResult {
    assertStatus(input.status)
    const incoming = input.tickets === undefined ? undefined : normalizeTickets(input.tickets)
    const now = new Date().toISOString()
    const note = input.note ?? ''

    if (input.id === undefined) {
      const id = newId()
      const ticketIds = incoming ?? []
      const check = this.verifyTickets(ticketIds)
      this.db
        .prepare(
          'INSERT INTO backlog (id, title, status, note, ticket_ids, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
        .run(id, input.title, input.status, note, JSON.stringify(ticketIds), now, now)
      return check === 'unavailable'
        ? { id, action: 'created', ticketIds, ticketCheck: 'unavailable' }
        : { id, action: 'created', ticketIds }
    }

    const existing = this.find(input.id)
    if (!existing) {
      throw new Error(`工单 ${input.id} 不存在；新建请不传 id`)
    }
    const current = parseTicketIds(existing.ticket_ids)
    const ticketIds = incoming === undefined ? current : mergeTickets(current, incoming)
    // 只查新增的那些：已经在工单里的旧票不再打票台，票被清掉也不该卡住工单。
    const added = ticketIds.filter((ticketId) => !current.includes(ticketId))
    const check = this.verifyTickets(added)
    this.db
      .prepare('UPDATE backlog SET title = ?, status = ?, note = ?, ticket_ids = ?, updated_at = ? WHERE id = ?')
      .run(input.title, input.status, input.note ?? existing.note, JSON.stringify(ticketIds), now, input.id)
    return check === 'unavailable'
      ? { id: input.id, action: 'updated', ticketIds, ticketCheck: 'unavailable' }
      : { id: input.id, action: 'updated', ticketIds }
  }

  /**
   * 查票台；没注入校验器、没有新增票号都算通过。
   * 校验器抛错（服务坏在半路）当不可用，不拦写入。
   */
  private verifyTickets(ids: readonly string[]): 'ok' | 'unavailable' {
    if (ids.length === 0 || this.options.checkTickets === undefined) return 'ok'
    let result: TicketCheckResult
    try {
      result = this.options.checkTickets([...ids])
    } catch {
      return 'unavailable'
    }
    const missing = result.missing ?? []
    if (result.status === 'missing' && missing.length > 0) {
      throw new Error(`票台查不到这些票号：${missing.join(', ')}`)
    }
    return result.status === 'unavailable' ? 'unavailable' : 'ok'
  }

  /** 命中返回 true，不存在返回 false（不报错）。 */
  delete(id: string): boolean {
    const result = this.db.prepare('DELETE FROM backlog WHERE id = ?').run(id)
    return Number(result.changes) > 0
  }

  /** created_at 升序；同时间按 id 兜底，输出稳定。 */
  list(status?: string): BacklogItem[] {
    const rows = status === undefined
      ? this.db.prepare('SELECT * FROM backlog ORDER BY created_at ASC, id ASC').all()
      : this.listByStatus(status)
    return (rows as unknown as Row[]).map(toItem)
  }

  private listByStatus(status: string): unknown[] {
    assertStatus(status)
    return this.db
      .prepare('SELECT * FROM backlog WHERE status = ? ORDER BY created_at ASC, id ASC')
      .all(status)
  }

  private find(id: string): Row | undefined {
    return this.db.prepare('SELECT * FROM backlog WHERE id = ?').get(id) as Row | undefined
  }

  close(): void {
    this.db.close()
  }
}

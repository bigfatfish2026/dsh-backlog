/**
 * 一次性迁移：把 ~/fatfish/BACKLOG.md 里原有的三条待办写进工单池。
 * 按标题去重，重复跑不会插第二遍。created_at 用 2026-11-16（原文「加入」日期）。
 *
 * 用法：node scripts/import-legacy.mjs [dbPath]
 */
import { homedir } from 'node:os'
import { join } from 'node:path'
import { BacklogStore, newId } from '../lib/store.js'

const dbPath = process.argv[2] ?? join(homedir(), '.dsh', 'backlog', 'backlog.db')
const createdAt = '2026-11-16T00:00:00.000Z'

const legacy = [
  {
    title: 'dispatcher 的小鱼需要单独设置提示词',
    status: '待办',
    note: '现在所有子会话共用一套，派活时没法按角色收窄范围。',
  },
  {
    title: '同一个仓库拆给两条小鱼时怎么省时间和 token',
    status: '待办',
    note: '调研：怎么省时间和 token。同一个仓库的活拆给两条小鱼时，可能各自把同一批代码读一遍，工作不连贯、文件读两次。要出方案，比如共享读取结果、任务书里带代码摘要、按模块而不是按文件切片。',
  },
  {
    title: '试给 dispatcher / memory / ego 三个插件引入 gemini-decision',
    status: '待办',
    note: '先用历史记录跑一遍看效果。',
  },
]

const store = new BacklogStore(dbPath)
try {
  for (const item of legacy) {
    const exists = store.list().some((row) => row.title === item.title)
    if (exists) {
      console.log(`skip（已存在）: ${item.title}`)
      continue
    }
    const id = newId()
    store.db
      .prepare('INSERT INTO backlog (id, title, status, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, item.title, item.status, item.note, createdAt, createdAt)
    console.log(`insert ${id}  ${item.title}`)
  }
  console.log(`\n共 ${store.list().length} 条：`)
  for (const row of store.list()) console.log(JSON.stringify(row))
} finally {
  store.close()
}

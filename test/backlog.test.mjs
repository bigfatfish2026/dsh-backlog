import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, before, describe, it } from 'node:test'
import { BACKLOG_STATUSES, BacklogStore } from '../lib/store.js'
import { TicketVerifier } from '../lib/tickets.js'

let dir
let store

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'dsh-backlog-'))
  store = new BacklogStore(join(dir, 'backlog.db'))
})

after(() => {
  store?.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('backlog upsert', () => {
  it('无 id 新建，id 形如 bl-<base36>-<4位随机>', () => {
    const result = store.upsert({ title: '第一条', status: '待办', note: '说明一' })
    assert.equal(result.action, 'created')
    assert.match(result.id, /^bl-[0-9a-z]+-[0-9a-f]{4}$/)
    const items = store.list()
    assert.equal(items.length, 1)
    assert.equal(items[0].title, '第一条')
    assert.equal(items[0].note, '说明一')
    assert.equal(items[0].status, '待办')
  })

  it('有 id 改，createdAt 不变', () => {
    const created = store.upsert({ title: '第二条', status: '待办' })
    const before = store.list().find((item) => item.id === created.id)
    const updated = store.upsert({ id: created.id, title: '第二条改', status: '调研中', note: '新说明' })
    assert.equal(updated.action, 'updated')
    const after = store.list().find((item) => item.id === created.id)
    assert.equal(after.title, '第二条改')
    assert.equal(after.status, '调研中')
    assert.equal(after.note, '新说明')
    assert.equal(after.createdAt, before.createdAt)
  })

  it('有 id 但库里没有要报错', () => {
    assert.throws(() => store.upsert({ id: 'bl-nope-0000', title: 'x', status: '待办' }), /不存在/)
  })

  it('状态非法要报错，且不落库', () => {
    const count = store.list().length
    assert.throws(() => store.upsert({ title: '非法', status: '进行中' }), /状态不合法/)
    assert.equal(store.list().length, count)
  })

  it('不传 note 保留原说明', () => {
    const created = store.upsert({ title: '留说明', status: '待办', note: '原来的说明' })
    store.upsert({ id: created.id, title: '留说明改', status: '调研中' })
    const after = store.list().find((item) => item.id === created.id)
    assert.equal(after.note, '原来的说明')
  })

  it('新建带两张票，顺序按传入', () => {
    const result = store.upsert({
      title: '带两张票',
      status: '待办',
      tickets: ['t-aaaa1111-bbbb', 't-bbbb2222-cccc'],
    })
    assert.deepEqual(result.ticketIds, ['t-aaaa1111-bbbb', 't-bbbb2222-cccc'])
    const item = store.list().find((row) => row.id === result.id)
    assert.deepEqual(item.ticketIds, ['t-aaaa1111-bbbb', 't-bbbb2222-cccc'])
  })

  it('再 upsert 追加一张：老票在前，新票在后，重复不叠加', () => {
    const created = store.upsert({ title: '追加票', status: '待办', tickets: ['t-aaaa1111-bbbb'] })
    const updated = store.upsert({
      id: created.id,
      title: '追加票',
      status: '待办',
      tickets: ['t-cccc3333-dddd', 't-aaaa1111-bbbb'],
    })
    assert.deepEqual(updated.ticketIds, ['t-aaaa1111-bbbb', 't-cccc3333-dddd'])
    const item = store.list().find((row) => row.id === created.id)
    assert.deepEqual(item.ticketIds, ['t-aaaa1111-bbbb', 't-cccc3333-dddd'])
  })

  it('不传 tickets 完全不动原票号', () => {
    const created = store.upsert({ title: '保留票', status: '待办', tickets: ['t-aaaa1111-bbbb'] })
    store.upsert({ id: created.id, title: '保留票改', status: '调研中' })
    const item = store.list().find((row) => row.id === created.id)
    assert.deepEqual(item.ticketIds, ['t-aaaa1111-bbbb'])
  })

  it('单个字符串归一成数组', () => {
    const created = store.upsert({ title: '单字符串', status: '待办', tickets: ' t-dddd4444-eeee ' })
    assert.deepEqual(created.ticketIds, ['t-dddd4444-eeee'])
  })

  it('非法票号报错，指出哪个值，且库没被改', () => {
    const created = store.upsert({ title: '坏票号', status: '待办', note: '别动' })
    assert.throws(
      () => store.upsert({ id: created.id, title: '坏票号改', status: '待办', note: '改了', tickets: ['t-aaaa1111-bbbb', 'not-a-ticket'] }),
      /not-a-ticket/,
    )
    const item = store.list().find((row) => row.id === created.id)
    assert.equal(item.title, '坏票号')
    assert.equal(item.note, '别动')
    assert.deepEqual(item.ticketIds, [])
  })

  it('一次超过 20 张票要报错', () => {
    const tickets = Array.from({ length: 21 }, (_, i) => {
      const n = i.toString(36)
      return `t-${n.padStart(8, '0')}-bbbb`
    })
    assert.throws(() => store.upsert({ title: '二十一张', status: '待办', tickets }), /最多 20 个/)
  })
})

describe('旧库迁移', () => {
  it('没有 ticket_ids 列的旧库：迁移后能读能写，重复打开幂等', () => {
    const legacyDir = mkdtempSync(join(tmpdir(), 'dsh-backlog-legacy-'))
    const legacyPath = join(legacyDir, 'backlog.db')
    try {
      const raw = new DatabaseSync(legacyPath)
      raw.exec(`CREATE TABLE backlog (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        status TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`)
      raw
        .prepare('INSERT INTO backlog (id, title, status, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run('bl-legacy-aa01', '旧单', '待办', '旧说明', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
      raw.close()

      const migrated = new BacklogStore(legacyPath)
      try {
        const columns = migrated.db.prepare('PRAGMA table_info(backlog)').all().map((column) => column.name)
        assert.ok(columns.includes('ticket_ids'))
        const version = Number(migrated.db.prepare('PRAGMA user_version').get().user_version)
        assert.equal(version, 1)

        const old = migrated.list()[0]
        assert.equal(old.title, '旧单')
        assert.deepEqual(old.ticketIds, [])

        const updated = migrated.upsert({
          id: 'bl-legacy-aa01',
          title: '旧单',
          status: '调研中',
          tickets: ['t-eeee5555-ffff'],
        })
        assert.deepEqual(updated.ticketIds, ['t-eeee5555-ffff'])
        assert.deepEqual(migrated.list()[0].ticketIds, ['t-eeee5555-ffff'])

        // 再开一次不该重复加列、不该动数据
        const again = new BacklogStore(legacyPath)
        try {
          assert.equal(again.list().length, 1)
          assert.deepEqual(again.list()[0].ticketIds, ['t-eeee5555-ffff'])
        } finally {
          again.close()
        }
      } finally {
        migrated.close()
      }
    } finally {
      rmSync(legacyDir, { recursive: true, force: true })
    }
  })
})

describe('票号真伪校验（注入假 dispatcher 服务）', () => {
  const known = 't-aaaa1111-bbbb'
  const unknown = 't-zzzz9999-yyyy'
  let verifyDir
  let verifyStore
  let verifier

  before(() => {
    verifyDir = mkdtempSync(join(tmpdir(), 'dsh-backlog-verify-'))
    verifier = new TicketVerifier()
    verifier.attach({ hasTicket: (id) => id === known })
    verifyStore = new BacklogStore(join(verifyDir, 'backlog.db'), {
      checkTickets: (ids) => verifier.check(ids),
    })
  })

  after(() => {
    verifyStore?.close()
    rmSync(verifyDir, { recursive: true, force: true })
  })

  it('票台有的票能写进去，不出现降级标记', () => {
    const result = verifyStore.upsert({ title: '真票', status: '待办', tickets: [known] })
    assert.deepEqual(result.ticketIds, [known])
    assert.equal(result.ticketCheck, undefined)
  })

  it('票台查不到的票要报错，指出票号，且库没被改', () => {
    const created = verifyStore.upsert({ title: '待校验', status: '待办', note: '原样' })
    assert.throws(
      () => verifyStore.upsert({ id: created.id, title: '改了', status: '调研中', tickets: [known, unknown] }),
      (error) => {
        assert.match(error.message, /票台查不到/)
        assert.match(error.message, new RegExp(unknown))
        assert.equal(error.message.includes(known), false)
        return true
      },
    )
    const item = verifyStore.list().find((row) => row.id === created.id)
    assert.equal(item.title, '待校验')
    assert.equal(item.note, '原样')
    assert.deepEqual(item.ticketIds, [])
  })

  it('已在工单里的老票不再查，票被清掉也不拦', () => {
    const created = verifyStore.upsert({ title: '老票', status: '待办', tickets: [known] })
    // 票台把这票删了：只校验新增，老票不该让工单永远改不动
    verifier.attach({ hasTicket: () => false })
    const updated = verifyStore.upsert({ id: created.id, title: '老票改', status: '调研中' })
    assert.deepEqual(updated.ticketIds, [known])
    verifier.attach({ hasTicket: (id) => id === known })
  })

  it('服务不可用时降级：照常写入并标记 ticketCheck', () => {
    const bareDir = mkdtempSync(join(tmpdir(), 'dsh-backlog-bare-'))
    try {
      const bare = new BacklogStore(join(bareDir, 'backlog.db'), {
        checkTickets: (ids) => new TicketVerifier().check(ids),
      })
      try {
        const result = bare.upsert({ title: '没票台', status: '待办', tickets: [unknown] })
        assert.deepEqual(result.ticketIds, [unknown])
        assert.equal(result.ticketCheck, 'unavailable')
        assert.deepEqual(bare.list()[0].ticketIds, [unknown])
      } finally {
        bare.close()
      }
    } finally {
      rmSync(bareDir, { recursive: true, force: true })
    }
  })

  it('只有 lookupTicket 的服务也能判存在/不存在', () => {
    const lookupVerifier = new TicketVerifier()
    lookupVerifier.attach({ lookupTicket: (id) => (id === known ? { id, status: 'open' } : null) })
    assert.deepEqual(lookupVerifier.check([known]), { status: 'ok' })
    assert.deepEqual(lookupVerifier.check([known, unknown]), { status: 'missing', missing: [unknown] })
    assert.deepEqual(new TicketVerifier().check([known]), { status: 'unavailable' })
  })
})

describe('backlog delete', () => {
  it('命中返回 true 并从池子里消失', () => {
    const created = store.upsert({ title: '要删的', status: '已完成' })
    assert.equal(store.delete(created.id), true)
    assert.equal(store.list().some((item) => item.id === created.id), false)
  })

  it('未命中返回 false，不报错', () => {
    assert.equal(store.delete('bl-nope-0001'), false)
  })
})

describe('backlog list', () => {
  it('按状态过滤', () => {
    store.upsert({ title: '过滤-待办', status: '待办' })
    store.upsert({ title: '过滤-已定方案', status: '已定方案' })
    const todo = store.list('待办')
    assert.ok(todo.length >= 1)
    assert.ok(todo.every((item) => item.status === '待办'))
    assert.ok(store.list('已定方案').some((item) => item.title === '过滤-已定方案'))
  })

  it('按 createdAt 升序', () => {
    const items = store.list()
    for (let i = 1; i < items.length; i += 1) {
      assert.ok(items[i - 1].createdAt <= items[i].createdAt)
    }
  })

  it('四档状态都在常量里', () => {
    assert.deepEqual([...BACKLOG_STATUSES], ['待办', '调研中', '已定方案', '已完成'])
  })
})

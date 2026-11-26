/**
 * dsh-backlog：长期工单池。
 * 三个工具：backlog_upsert / backlog_delete 给 router agent，backlog_list 只读，给 ego 提议器。
 * 存储走 node:sqlite 的 DatabaseSync，一次 apply 打开一个连接，dispose 时关掉。
 * 票号真伪走 dispatcher 插件的 `dispatcher` 服务，服务不在就降级不拦写入。
 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { DEFAULT_DB_PATH } from './config'
import type { Config } from './config'
import { BACKLOG_STATUSES, BacklogStore } from './store'
import type { BacklogItem } from './store'
import { TicketVerifier } from './tickets'

export const name = 'dsh-backlog'
export const inject = ['tools']

export type { Config } from './config'
export { BACKLOG_STATUSES, BacklogStore } from './store'
export { TicketVerifier } from './tickets'

const STATUS_HINT = `只允许 ${BACKLOG_STATUSES.join(' / ')}`

/** 只依赖 tools.register 这一个面，跟 dsh-memory 一样不引 cordis 类型包。 */
interface PluginContext {
  tools: { register(definition: ToolDefinition): () => void }
  /** cordis 的可选注入：服务不在时回调不跑，插件照常加载。 */
  inject?(deps: readonly string[], callback: (scoped: ScopedContext) => void): unknown
}

interface ScopedContext {
  dispatcher?: unknown
  effect?(fn: () => () => void, name?: string): void
}

function itemLine(item: BacklogItem): string {
  return `[${item.status}] ${item.id}  ${item.title}${item.note ? `\n    ${item.note}` : ''}`
}

/** 把 dispatcher 服务挂进校验器；没有 inject 的宿主上就是「永远不可用」。 */
function attachTicketService(ctx: PluginContext, verifier: TicketVerifier): void {
  if (typeof ctx.inject !== 'function') return
  try {
    ctx.inject(['dispatcher'], (scoped) => {
      const detach = verifier.attach(scoped.dispatcher)
      if (typeof scoped.effect === 'function') {
        scoped.effect(() => detach, 'dsh-backlog.ticket-verify')
      }
    })
  } catch {
    // 注入声明失败不能拖垮插件：降级成不校验，工具照常可用。
  }
}

function registerUpsert(ctx: PluginContext, store: BacklogStore): () => void {
  return ctx.tools.register(
    defineTool({
      name: 'backlog_upsert',
      description:
        '设置或修改工单池里的一条待办：不传 id 新建一条，传 id 改已有那条（id 不存在会报错）。title 和 status 都必填，新建和修改已有工单时都要传：改的时候传新 title 就是改名，传原 title 就是保持不动；漏传 title 会被 schema 直接拦成 missing required property "title"，只传 id / status / tickets 改不了。状态只有四档，写错会报错。tickets 是关联票号，追加合并、可以是多张：已有票号保留，新票号按顺序并到后面去重；不传 tickets 就保留原值；note 不传就保留原说明。',
      parameters: {
        id: { type: 'string', description: '已有工单的 id；新建时不要传。' },
        title: {
          type: 'string',
          required: true,
          description: '一句话说清要做什么。新建必填，修改已有工单时也不可省略：传新值即改名，传原值保持不动。',
        },
        status: { type: 'string', required: true, description: `工单状态。${STATUS_HINT}。` },
        note: { type: 'string', description: '补充说明；修改时不传就保留原说明。' },
        tickets: {
          description:
            '关联票号，追加合并、可以是多张（数组或单个字符串）。已有票号保留，新票号按顺序并到后面去重；不传就保留原值。',
          oneOf: [
            { type: 'string', description: '一张票的票号，形如 t-xxxxxxxx-xxxx。' },
            { type: 'array', items: { type: 'string' }, description: '多张票的票号，最多 20 个。' },
          ],
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: { type: 'string', required: true },
            action: { type: 'string', required: true, enum: ['created', 'updated'] },
            ticketIds: { type: 'array', required: true, items: { type: 'string' } },
            ticketCheck: { type: 'string', enum: ['unavailable'] },
          },
        },
        render: (_args, value) => {
          const head = value.action === 'created' ? `已新建 ${value.id}` : `已更新 ${value.id}`
          const tickets = value.ticketIds.length > 0
            ? `票 ${value.ticketIds.length} 张：${value.ticketIds.join(', ')}`
            : '票 0 张'
          const lines = [`${head}（${tickets}）`]
          if (value.ticketCheck === 'unavailable') lines.push('票号未校验：票台不可用')
          return [{ type: 'text', text: lines.join('\n') }]
        },
      },
      async execute(args) {
        return store.upsert(args)
      },
    }),
  )
}

function registerDelete(ctx: PluginContext, store: BacklogStore): () => void {
  return ctx.tools.register(
    defineTool({
      name: 'backlog_delete',
      description: '按 id 删掉工单池里的一条；不存在返回 deleted:false，不报错。',
      parameters: {
        id: { type: 'string', required: true, description: '要删的工单 id。' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            deleted: { type: 'boolean', required: true },
          },
        },
        render: (args, value) => [
          { type: 'text', text: value.deleted ? `已删除 ${args.id}` : `工单 ${args.id} 不存在` },
        ],
      },
      async execute(args) {
        return { deleted: store.delete(args.id) }
      },
    }),
  )
}

function registerList(ctx: PluginContext, store: BacklogStore): () => void {
  return ctx.tools.register(
    defineTool({
      name: 'backlog_list',
      description: '只读查询工单池，可按状态过滤，按创建时间升序返回。',
      parameters: {
        status: { type: 'string', description: `只看这个状态。${STATUS_HINT}。` },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            items: {
              type: 'array',
              required: true,
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  id: { type: 'string', required: true },
                  title: { type: 'string', required: true },
                  status: { type: 'string', required: true },
                  note: { type: 'string', required: true },
                  ticketIds: { type: 'array', required: true, items: { type: 'string' } },
                  createdAt: { type: 'string', required: true },
                  updatedAt: { type: 'string', required: true },
                },
              },
            },
          },
        },
        render: (_args, value) => [
          {
            type: 'text',
            text: value.items.length ? value.items.map(itemLine).join('\n') : '工单池是空的',
          },
        ],
      },
      async execute(args) {
        return { items: store.list(args.status) }
      },
    }),
  )
}

export function apply(ctx: PluginContext, config: Config = {}): () => void {
  const verifier = new TicketVerifier()
  attachTicketService(ctx, verifier)
  const store = new BacklogStore(config.dbPath ?? DEFAULT_DB_PATH, {
    checkTickets: (ids) => verifier.check(ids),
  })
  const disposers = [registerUpsert(ctx, store), registerDelete(ctx, store), registerList(ctx, store)]
  // 热重载：注册返回的 disposer 全串回来，卸载时先摘工具再关库。
  return () => {
    for (const dispose of disposers.splice(0).reverse()) dispose()
    store.close()
  }
}

/**
 * 票号校验：只认 dispatcher 插件暴露的 `dispatcher` cordis 服务，不直读票库。
 *
 * 约定接口（dispatcher 侧实现）：
 * - `hasTicket(id): boolean`
 * - `lookupTicket(id): { id, status, ... } | null`
 *
 * 服务没加载、没提供上面任何一个方法、或者调用抛异常，一律按「票台不可用」
 * 处理：不拦写入，由工具层在返回文本里说一句「票号未校验：票台不可用」。
 */

/** dispatcher 服务返回的单票读数；这里只用得上 id/status，别的字段不管。 */
export interface DispatcherTicketView {
  id: string
  status: string
  [key: string]: unknown
}

/** `dispatcher` 服务要求的最小面；两个方法有一个就够用。 */
export interface DispatcherTicketService {
  hasTicket?(id: string): boolean
  lookupTicket?(id: string): DispatcherTicketView | null
}

/** 一次校验的结果；missing 只在 status === 'missing' 时有值。 */
export interface TicketCheckResult {
  status: 'ok' | 'missing' | 'unavailable'
  missing?: string[]
}

function usable(service: unknown): service is DispatcherTicketService {
  if (service === null || typeof service !== 'object') return false
  const candidate = service as DispatcherTicketService
  return typeof candidate.hasTicket === 'function' || typeof candidate.lookupTicket === 'function'
}

/**
 * 票号校验器。服务句柄由 index.ts 的 `ctx.inject(['dispatcher'], …)` 挂进来，
 * 服务替换/卸载时会话回调负责解绑，不在这里轮询。
 */
export class TicketVerifier {
  private service: DispatcherTicketService | undefined

  /** 挂一个服务句柄，返回解绑函数；重复挂会顶掉旧的。 */
  attach(service: unknown): () => void {
    if (!usable(service)) return () => {}
    this.service = service
    return () => {
      if (this.service === service) this.service = undefined
    }
  }

  /** 票台当前是否可用；测试和诊断用。 */
  get available(): boolean {
    return this.service !== undefined
  }

  /**
   * 逐个查票是否存在于票台。
   * 服务不可用或调用抛错返回 unavailable，绝不把「查不了」当成「不存在」。
   */
  check(ids: readonly string[]): TicketCheckResult {
    const wanted = [...new Set(ids)]
    if (wanted.length === 0) return { status: 'ok' }
    const service = this.service
    if (service === undefined) return { status: 'unavailable' }

    const missing: string[] = []
    try {
      for (const id of wanted) {
        let exists: boolean
        if (typeof service.hasTicket === 'function') {
          exists = service.hasTicket(id) === true
        } else {
          exists = service.lookupTicket?.(id) != null
        }
        if (!exists) missing.push(id)
      }
    } catch {
      return { status: 'unavailable' }
    }
    return missing.length > 0 ? { status: 'missing', missing } : { status: 'ok' }
  }
}

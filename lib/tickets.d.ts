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
interface DispatcherTicketView {
  id: string;
  status: string;
  [key: string]: unknown;
}
/** `dispatcher` 服务要求的最小面；两个方法有一个就够用。 */
interface DispatcherTicketService {
  hasTicket?(id: string): boolean;
  lookupTicket?(id: string): DispatcherTicketView | null;
}
/** 一次校验的结果；missing 只在 status === 'missing' 时有值。 */
interface TicketCheckResult {
  status: 'ok' | 'missing' | 'unavailable';
  missing?: string[];
}
/**
 * 票号校验器。服务句柄由 index.ts 的 `ctx.inject(['dispatcher'], …)` 挂进来，
 * 服务替换/卸载时会话回调负责解绑，不在这里轮询。
 */
declare class TicketVerifier {
  private service;
  /** 挂一个服务句柄，返回解绑函数；重复挂会顶掉旧的。 */
  attach(service: unknown): () => void;
  /** 票台当前是否可用；测试和诊断用。 */
  get available(): boolean;
  /**
   * 逐个查票是否存在于票台。
   * 服务不可用或调用抛错返回 unavailable，绝不把「查不了」当成「不存在」。
   */
  check(ids: readonly string[]): TicketCheckResult;
}
export { DispatcherTicketService, DispatcherTicketView, TicketCheckResult, TicketVerifier };
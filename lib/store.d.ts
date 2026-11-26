import { TicketCheckResult } from "./tickets.js";
import { DatabaseSync } from "node:sqlite";
/** 状态只有这四档，写错直接报错，不悄悄落库。 */
declare const BACKLOG_STATUSES: readonly ["待办", "调研中", "已定方案", "已完成"];
type BacklogStatus = (typeof BACKLOG_STATUSES)[number];
/** 票号形状：t- + 8 位小写字母数字 + - + 4 位小写字母数字。 */
declare const TICKET_ID_RE: RegExp;
/** 一次 upsert 最多接受多少张票；按入参数组算，合并后的总数不截断。 */
declare const MAX_TICKETS_PER_CALL = 20;
/** schema 版本：记在 PRAGMA user_version 里，改表结构就 +1。 */
declare const SCHEMA_VERSION = 1;
interface BacklogItem {
  id: string;
  title: string;
  status: string;
  note: string;
  /** 关联票号，保持追加顺序、已去重。 */
  ticketIds: string[];
  createdAt: string;
  updatedAt: string;
}
interface UpsertInput {
  id?: string;
  title: string;
  status: string;
  note?: string;
  /** 追加合并的票号；字符串或数组，不传则保留原值。 */
  tickets?: string | string[];
}
interface UpsertResult {
  id: string;
  action: 'created' | 'updated';
  /** 这次调用结束后的完整票号列表。 */
  ticketIds: string[];
  /** 票台不可用时的降级标记；正常校验通过就不出现这个键。 */
  ticketCheck?: 'unavailable';
}
/** 外部注入的票号校验；不传就是「不校验」（脚本/测试的老用法）。 */
interface BacklogStoreOptions {
  checkTickets?(ids: string[]): TicketCheckResult;
}
declare function assertStatus(status: string): asserts status is BacklogStatus;
/** bl-<base36 时间戳>-<4 位随机 hex>，同一毫秒撞了也不会重。 */
declare function newId(now?: number): string;
/**
 * 入参归一：字符串当单张票，数组照单收；trim 后逐个校验形状，非法当场报错
 * （带上原值），批内重复只留第一次，超过 20 个报错。
 */
declare function normalizeTickets(input: string | readonly string[]): string[];
/** 追加合并：已有顺序原样保留，新票号按传入顺序补到后面并去重。 */
declare function mergeTickets(existing: readonly string[], incoming: readonly string[]): string[];
declare class BacklogStore {
  readonly db: DatabaseSync;
  private readonly options;
  constructor(dbPath: string, options?: BacklogStoreOptions);
  /**
   * 无 id 新建，有 id 修改；给了 id 但库里没有就报错，不偷偷当新建。
   * 票号先校验再落库：票台查不到就整次抛错，库不动。
   */
  upsert(input: UpsertInput): UpsertResult;
  /**
   * 查票台；没注入校验器、没有新增票号都算通过。
   * 校验器抛错（服务坏在半路）当不可用，不拦写入。
   */
  private verifyTickets;
  /** 命中返回 true，不存在返回 false（不报错）。 */
  delete(id: string): boolean;
  /** created_at 升序；同时间按 id 兜底，输出稳定。 */
  list(status?: string): BacklogItem[];
  private listByStatus;
  private find;
  close(): void;
}
export { BACKLOG_STATUSES, BacklogItem, BacklogStatus, BacklogStore, BacklogStoreOptions, MAX_TICKETS_PER_CALL, SCHEMA_VERSION, TICKET_ID_RE, UpsertInput, UpsertResult, assertStatus, mergeTickets, newId, normalizeTickets };
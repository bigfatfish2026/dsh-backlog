import { Config } from "./config.js";
import { BACKLOG_STATUSES, BacklogStore } from "./store.js";
import { TicketVerifier } from "./tickets.js";
import { ToolDefinition } from "@deepseek-ai/dsh-tools";
declare const name = "dsh-backlog";
declare const inject: string[];
/** 只依赖 tools.register 这一个面，跟 dsh-memory 一样不引 cordis 类型包。 */
interface PluginContext {
  tools: {
    register(definition: ToolDefinition): () => void;
  };
  /** cordis 的可选注入：服务不在时回调不跑，插件照常加载。 */
  inject?(deps: readonly string[], callback: (scoped: ScopedContext) => void): unknown;
}
interface ScopedContext {
  dispatcher?: unknown;
  effect?(fn: () => () => void, name?: string): void;
}
declare function apply(ctx: PluginContext, config?: Config): () => void;
export { BACKLOG_STATUSES, BacklogStore, type Config, TicketVerifier, apply, inject, name };
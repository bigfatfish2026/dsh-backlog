// src/tickets.ts
function usable(service) {
	if (service === null || typeof service !== "object") return false;
	const candidate = service;
	return typeof candidate.hasTicket === "function" || typeof candidate.lookupTicket === "function";
}
/**
* 票号校验器。服务句柄由 index.ts 的 `ctx.inject(['dispatcher'], …)` 挂进来，
* 服务替换/卸载时会话回调负责解绑，不在这里轮询。
*/
var TicketVerifier = class {
	service;
	/** 挂一个服务句柄，返回解绑函数；重复挂会顶掉旧的。 */
	attach(service) {
		if (!usable(service)) return () => {};
		this.service = service;
		return () => {
			if (this.service === service) this.service = void 0;
		};
	}
	/** 票台当前是否可用；测试和诊断用。 */
	get available() {
		return this.service !== void 0;
	}
	/**
	* 逐个查票是否存在于票台。
	* 服务不可用或调用抛错返回 unavailable，绝不把「查不了」当成「不存在」。
	*/
	check(ids) {
		const wanted = [...new Set(ids)];
		if (wanted.length === 0) return { status: "ok" };
		const service = this.service;
		if (service === void 0) return { status: "unavailable" };
		const missing = [];
		try {
			for (const id of wanted) {
				let exists;
				if (typeof service.hasTicket === "function") exists = service.hasTicket(id) === true;
				else exists = service.lookupTicket?.(id) != null;
				if (!exists) missing.push(id);
			}
		} catch {
			return { status: "unavailable" };
		}
		return missing.length > 0 ? {
			status: "missing",
			missing
		} : { status: "ok" };
	}
};
export { TicketVerifier };

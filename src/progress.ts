/** What one agent run is doing, built from its session events, for the live display. Pure. */

export type RunStatus = "pending" | "running" | "done" | "failed" | "aborted";

export type Item = { kind: "tool"; name: string; summary: string } | { kind: "text"; text: string };

export interface Usage {
	turns: number;
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: number;
}

export interface RunView {
	agent: string;
	task: string;
	/** `provider/model` the run actually uses (or will use); the provider is the account. */
	model?: string;
	thinking?: string;
	modelSource?: string;
	/** Pool the account was taken from (with the multi-account package). */
	pool?: string;
	/** Account changes during the run: "anthropic-account-2 → anthropic-account-3 (rate_limit (429))". */
	switches: string[];
	status: RunStatus;
	/** Messages the agent's session already had: > 0 means it continued its earlier work. */
	priorMessages: number;
	items: Item[];
	usage: Usage;
	output?: string;
	error?: string;
	sessionFile?: string;
}

export const emptyUsage = (): Usage => ({ turns: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 });

export function newRun(agent: string, task: string): RunView {
	return { agent, task, status: "pending", priorMessages: 0, items: [], switches: [], usage: emptyUsage() };
}

const short = (text: string, max: number) => {
	const one = text.replace(/\s+/g, " ").trim();
	return one.length <= max ? one : `${one.slice(0, max - 1)}…`;
};

/** One line per tool call, close to how Pi shows its own tools. */
export function summarizeToolCall(name: string, args: unknown): string {
	const a = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
	const str = (key: string) => (typeof a[key] === "string" ? (a[key] as string) : undefined);
	switch (name) {
		case "bash":
		case "powershell":
			return `$ ${short(str("command") ?? "", 100)}`;
		case "read": {
			const path = str("path") ?? str("file_path") ?? "?";
			const offset = typeof a.offset === "number" ? a.offset : undefined;
			const limit = typeof a.limit === "number" ? a.limit : undefined;
			return `read ${path}${offset !== undefined ? `:${offset}${limit !== undefined ? `-${offset + limit - 1}` : ""}` : ""}`;
		}
		case "write":
		case "edit":
			return `${name} ${str("path") ?? str("file_path") ?? "?"}`;
		case "grep":
			return `grep /${short(str("pattern") ?? "", 60)}/${str("path") ? ` in ${str("path")}` : ""}`;
		case "find":
		case "ls":
			return `${name} ${str("pattern") ?? str("path") ?? "."}`;
		default: {
			const json = JSON.stringify(args ?? {});
			return `${name} ${short(json === "{}" ? "" : json, 100)}`.trim();
		}
	}
}

/** Apply one session event to the view. Returns true when something visible changed. */
export function applyEvent(view: RunView, event: { type: string; [key: string]: any }): boolean {
	if (event.type === "tool_execution_start") {
		view.items.push({ kind: "tool", name: String(event.toolName), summary: summarizeToolCall(String(event.toolName), event.args) });
		return true;
	}
	if (event.type === "message_end" && event.message?.role === "assistant") {
		const m = event.message;
		view.usage.turns++;
		view.usage.input += m.usage?.input ?? 0;
		view.usage.output += m.usage?.output ?? 0;
		view.usage.cacheRead += m.usage?.cacheRead ?? 0;
		view.usage.cacheWrite += m.usage?.cacheWrite ?? 0;
		view.usage.cost += m.usage?.cost?.total ?? 0;
		for (const part of Array.isArray(m.content) ? m.content : []) {
			if (part?.type === "text" && typeof part.text === "string" && part.text.trim()) view.items.push({ kind: "text", text: part.text });
		}
		if (m.stopReason === "error" && m.errorMessage) view.error = String(m.errorMessage);
		return true;
	}
	return false;
}

export function formatTokens(n: number): string {
	if (n < 1000) return String(n);
	if (n < 10_000) return `${(n / 1000).toFixed(1)}k`;
	if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
	return `${(n / 1_000_000).toFixed(1)}M`;
}

export function formatUsage(u: Usage): string {
	const parts = [`${u.turns} turn${u.turns === 1 ? "" : "s"}`, `↑${formatTokens(u.input)}`, `↓${formatTokens(u.output)}`];
	if (u.cacheRead) parts.push(`R${formatTokens(u.cacheRead)}`);
	if (u.cost) parts.push(`$${u.cost.toFixed(4)}`);
	return parts.join(" ");
}

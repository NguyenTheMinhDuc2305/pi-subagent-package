import assert from "node:assert/strict";
import { test } from "node:test";
import { copyProviders } from "../src/child.ts";
import { applyEvent, formatUsage, newRun, summarizeToolCall } from "../src/progress.ts";
import { type Paint, renderRuns } from "../src/render.ts";

const plain: Paint = { fg: (_c, t) => t, bold: (t) => t };

test("tool calls are summarized like Pi's own tools", () => {
	assert.equal(summarizeToolCall("bash", { command: "npm   test" }), "$ npm test");
	assert.equal(summarizeToolCall("read", { path: "src/a.ts", offset: 10, limit: 5 }), "read src/a.ts:10-14");
	assert.equal(summarizeToolCall("grep", { pattern: "TODO", path: "src" }), "grep /TODO/ in src");
	assert.equal(summarizeToolCall("codex_web_search", { query: "x" }), 'codex_web_search {"query":"x"}');
});

test("session events build the run: steps, answer text, usage, errors", () => {
	const run = newRun("scout", "find auth");
	assert.equal(applyEvent(run, { type: "tool_execution_start", toolName: "read", args: { path: "a.ts" } }), true);
	applyEvent(run, {
		type: "message_end",
		message: { role: "assistant", content: [{ type: "text", text: "Found it." }], usage: { input: 1200, output: 30, cacheRead: 0, cacheWrite: 0, cost: { total: 0.01 } } },
	});
	assert.equal(applyEvent(run, { type: "message_end", message: { role: "user", content: [] } }), false, "user messages are not steps");
	applyEvent(run, { type: "message_end", message: { role: "assistant", content: [], stopReason: "error", errorMessage: "429 rate limit" } });
	assert.deepEqual(run.items, [
		{ kind: "tool", name: "read", summary: "read a.ts" },
		{ kind: "text", text: "Found it." },
	]);
	assert.equal(run.usage.turns, 2);
	assert.equal(run.error, "429 rate limit");
	assert.equal(formatUsage(run.usage), "2 turns ↑1.2k ↓30 $0.0100");
});

test("the display shows status, model, whether the session continued, and the last steps", () => {
	const run = newRun("researcher", "dig");
	run.status = "running";
	run.model = "anthropic-account-2/claude-opus-4-8";
	run.thinking = "high";
	run.priorMessages = 12;
	for (let i = 1; i <= 8; i++) run.items.push({ kind: "tool", name: "bash", summary: `$ step ${i}` });
	const collapsed = renderRuns([run], false, plain);
	assert.match(collapsed, /^⏳ researcher · anthropic-account-2\/claude-opus-4-8:high · continues \(12 earlier messages\)/);
	assert.match(collapsed, /… 2 earlier steps/);
	assert.ok(!collapsed.includes("$ step 2") && collapsed.includes("$ step 8"));
	assert.match(collapsed, /\(Ctrl\+O to expand\)/);
	const expanded = renderRuns([{ ...run, status: "done", sessionFile: "/s/researcher.jsonl" }], true, plain);
	assert.match(expanded, /^✓ researcher/);
	assert.match(expanded, /task: dig/);
	assert.ok(expanded.includes("$ step 1"));
	assert.match(expanded, /session: \/s\/researcher\.jsonl/);
	const fresh = renderRuns([{ ...newRun("scout", "x"), status: "failed", priorMessages: 0, error: "boom" }], false, plain);
	assert.match(fresh, /^✗ scout · new session[\s\S]*boom/);
});

test("the caller's providers are copied: native providers as such, others by config", () => {
	const calls: string[] = [];
	const runtime = {
		registerNativeProvider: (p: { id: string }) => void calls.push(`native:${p.id}`),
		registerProvider: (id: string) => void calls.push(`config:${id}`),
	};
	const parent = {
		getRegisteredProviderIds: () => ["anthropic-account-2", "anthropic", "anthropic-account-2", "ghost"],
		getRegisteredNativeProvider: (id: string) => (id === "anthropic-account-2" ? { id } : undefined),
		getRegisteredProviderConfig: (id: string) => (id === "anthropic" ? { api: "anthropic-messages" } : undefined),
	};
	assert.deepEqual(copyProviders(runtime as never, parent), ["anthropic-account-2", "anthropic"]);
	assert.deepEqual(calls, ["native:anthropic-account-2", "config:anthropic"]);
});

test("the row shows the pool and every account change of the run", () => {
	const run = { ...newRun("researcher", "dig"), status: "running" as const, model: "anthropic-account-3/claude-opus-4-8", pool: "anthropic" };
	run.switches.push("anthropic-account-2 → anthropic-account-3 (rate_limit (429))");
	const text = renderRuns([run], false, plain);
	assert.match(text, /^⏳ researcher · anthropic-account-3\/claude-opus-4-8 · pool anthropic · new session/);
	assert.match(text, /\n {3}⇄ anthropic-account-2 → anthropic-account-3 \(rate_limit \(429\)\)/);
});

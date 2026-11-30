// End-to-end check: real `pi` with this package AND custom-multi-account-package, fake accounts and a
// fake Anthropic upstream. Touches nothing in your real ~/.pi.
//
//   npm run e2e                       (or: node scripts/e2e.mjs [--keep])
//   MULTI_ACCOUNT_PKG=<path> npm run e2e   (default: the multi-account package in a sibling folder)
//
// Accounts: anthropic = key A, anthropic-account-2 = key B, anthropic-account-3 = key C; together
// they form the pool "anthropic", explicitly ordered B, C, A. Agents keep their last account,
// even when shared with the parent or another agent. Keys in `limited` answer 429.
// The fake upstream tells the parent session (it offers the `subagent` tool) from an agent's session
// (it does not). The parent obeys prompts of the form `CALL:{json}` by calling `subagent` with that
// input; an agent answers with the key it was called with and how many messages it received, which
// shows its account and memory.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// The multi-account package in a sibling folder, whatever the folder is called locally.
const SIBLINGS = ["custom-multi-account-package", "multi-account-package", "custom-multi-agent-package", "multi-agent-package", "pi-multiple-account-package"];
const MULTI = resolve(
	process.env.MULTI_ACCOUNT_PKG ??
		SIBLINGS.map((name) => join(PKG, "..", name)).find((p) => existsSync(join(p, "extensions", "index.ts"))) ??
		join(PKG, "..", SIBLINGS[0]),
);
const KEEP = process.argv.includes("--keep");
const MODEL = "claude-opus-4-8";
const A = "sk-ant-api03-fake-A";
const B = "sk-ant-api03-fake-B";
const C = "sk-ant-api03-fake-C";
const limited = new Set();
let parentAccount = "anthropic";
if (!existsSync(join(MULTI, "extensions", "index.ts"))) {
	console.error(`multi-account package not found (looked for ${SIBLINGS.join(", ")} next to this package; set MULTI_ACCOUNT_PKG)`);
	process.exit(1);
}

// ---- fake Anthropic upstream ------------------------------------------------------------------
const seen = [];
const textOf = (content) => (typeof content === "string" ? content : (content ?? []).map((b) => b.text ?? (typeof b.content === "string" ? b.content : (b.content ?? []).map((c) => c.text ?? "").join(""))).join(" "));
const server = http.createServer((req, res) => {
	let raw = "";
	req.on("data", (c) => (raw += c));
	req.on("end", () => {
		const body = JSON.parse(raw || "{}");
		if (!body.stream && body.tools?.some((t) => String(t.type).startsWith("web_search"))) {
			seen.push({ agent: "search", key: req.headers["x-api-key"], messages: 0 });
			res.writeHead(200, { "content-type": "application/json" });
			return res.end(JSON.stringify({ content: [
				{ type: "server_tool_use", name: "web_search", input: { query: "example" } },
				{ type: "text", text: "Fake search answer", citations: [{ type: "web_search_result_location", url: "https://example.com", title: "Example" }] },
			], usage: { server_tool_use: { web_search_requests: 1 } } }));
		}
		const key = req.headers["x-api-key"] ?? String(req.headers.authorization ?? "").replace(/^Bearer /, "");
		const tools = (body.tools ?? []).map((t) => t.name);
		const system = textOf(body.system);
		const messages = body.messages ?? [];
		const last = messages.at(-1);
		const parent = tools.includes("subagent");
		const agent = parent ? "parent" : system.includes("MARKER-RESEARCHER") ? "researcher" : system.includes("You are a scout") ? "scout" : "other";
		seen.push({ key, agent, messages: messages.length, tools });
		if (limited.has(key)) {
			res.writeHead(429, { "content-type": "application/json", "retry-after": "120" });
			return res.end(JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "rate limit" } }));
		}

		res.writeHead(200, { "content-type": "text/event-stream" });
		const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
		send("message_start", { type: "message_start", message: { id: "m", type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 1 } } });
		const finish = (stop) => {
			send("message_delta", { type: "message_delta", delta: { stop_reason: stop }, usage: { output_tokens: 5 } });
			send("message_stop", { type: "message_stop" });
			res.end();
		};
		const say = (text) => {
			send("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
			send("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } });
			send("content_block_stop", { type: "content_block_stop", index: 0 });
			finish("end_turn");
		};
		if (!parent) {
			const search = /SEARCH:(.+)/.exec(textOf(last?.content))?.[1];
			if (search && tools.includes("anthropic_web_search")) {
				send("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: `toolu_${seen.length}`, name: "anthropic_web_search", input: {} } });
				send("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify({ query: search }) } });
				send("content_block_stop", { type: "content_block_stop", index: 0 });
				return finish("tool_use");
			}
			const toolResult = Array.isArray(last?.content) ? last.content.find((b) => b.type === "tool_result") : undefined;
			if (toolResult) return say(`CHILD SEARCH GOT: ${textOf([toolResult]).replace(/\s+/g, " ")}`);
			return say(`[${agent} by key ${key}; saw ${messages.length} messages]`);
		}
		const toolResult = Array.isArray(last?.content) ? last.content.find((b) => b.type === "tool_result") : undefined;
		if (toolResult) return say(`PARENT GOT: ${textOf([toolResult]).replace(/\s+/g, " ")}`);
		const call = /CALL:(\{.*\})/s.exec(textOf(last?.content))?.[1];
		if (!call) return say("parent: nothing to do");
		send("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: `toolu_${seen.length}`, name: "subagent", input: {} } });
		send("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: call } });
		send("content_block_stop", { type: "content_block_stop", index: 0 });
		finish("tool_use");
	});
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const upstream = `http://127.0.0.1:${server.address().port}`;

// ---- fake Pi config dir -----------------------------------------------------------------------
const dir = mkdtempSync(join(tmpdir(), "pi-subagent-e2e-"));
const project = join(dir, "project");
mkdirSync(project);
mkdirSync(join(dir, "agents"));
writeFileSync(
	join(dir, "auth.json"),
	JSON.stringify({
		anthropic: { type: "api_key", key: A },
		"anthropic-account-2": { type: "api_key", key: B },
		"anthropic-account-3": { type: "api_key", key: C },
	}),
);
writeFileSync(
	join(dir, "models.json"),
	JSON.stringify({ providers: { anthropic: { baseUrl: upstream }, "anthropic-account-2": { baseUrl: upstream }, "anthropic-account-3": { baseUrl: upstream } } }),
);
writeFileSync(
	join(dir, "agents", "researcher.md"),
	"---\nname: researcher\ndescription: Researches a question\n---\nMARKER-RESEARCHER. You research and report.\n",
);

// Explicit priority, not occupancy, determines the first account for a new agent.
writeFileSync(join(dir, "multiple-account.json"), JSON.stringify({
	pools: { anthropic: { default: true, members: [
		{ account: "anthropic-account-2", priority: 1 },
		{ account: "anthropic-account-3", priority: 2 },
		{ account: "anthropic", priority: 3 },
	] } },
}));

// ---- run pi -----------------------------------------------------------------------------------
const quote = (a) => (/[\s"&|<>^{}]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);
function killTree(child) {
	if (process.platform === "win32") spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
	else child.kill("SIGKILL");
}
// A probe extension that runs an agent through the subagents:run channel, as a workflow engine would.
const PROBE = join(dir, "probe.ts");
writeFileSync(
	PROBE,
	`export default function (pi) {
	pi.registerCommand("probe-run", { handler: async (args) => {
		const [agent, ...task] = args.trim().split(/\\s+/);
		const progress = [];
		const result = await new Promise((reply) => pi.events.emit("subagents:run", { agent, task: task.join(" "), onProgress: (v) => progress.push(v.status), reply }));
		console.log("PROBE " + JSON.stringify({ ...result, progressSeen: progress.includes("running") }));
	} });
}
`,
);

function pi(...args) {
	const probe = args[0] === "+probe" ? (args.shift(), ["-e", PROBE]) : [];
	const command = ["pi", "-e", MULTI, "-e", PKG, ...probe, "--no-session", "--model", `${parentAccount}/${MODEL}`, ...args].map(quote).join(" ");
	return new Promise((ok) => {
		// stdin closed: `pi -p` would otherwise wait for piped input.
		const child = spawn(command, { shell: true, cwd: project, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, PI_CODING_AGENT_DIR: dir } });
		let out = "";
		let timedOut = false;
		child.stdout.on("data", (d) => (out += d));
		child.stderr.on("data", (d) => (out += d));
		const timer = setTimeout(() => {
			timedOut = true;
			killTree(child);
		}, 90_000);
		child.on("close", () => {
			clearTimeout(timer);
			ok({ out: out.trim(), timedOut });
		});
	});
}

let failures = 0;
async function scenario(title, args, checks) {
	const before = seen.length;
	const { out, timedOut } = await pi(...args);
	const calls = seen.slice(before);
	console.log(`=== ${title}\n$ pi ${args.map(quote).join(" ")}\n${out.split("\n").map((l) => `  | ${l}`).join("\n")}`);
	console.log(`  upstream: ${calls.map((c) => `${c.agent}@${c.key.slice(-1)}(${c.messages} msg)`).join(", ") || "(no request)"}${timedOut ? "  TIMED OUT" : ""}`);
	if (timedOut) failures++;
	for (const [label, ok] of checks(out, calls)) {
		console.log(`  ${ok ? "PASS" : "FAIL"} ${label}`);
		if (!ok) failures++;
	}
	console.log();
}
const child = (calls, agent) => calls.filter((c) => c.agent === agent);
const delegate = (input) => ["-p", `CALL:${JSON.stringify(input)}`];
const sessionDir = () => {
	const root = join(dir, "subagent-sessions");
	return existsSync(root) ? join(root, readdirSync(root)[0]) : "";
};

try {
	await scenario("1. List agents", ["-p", "/agents"], (out) => [
		["shows the user's researcher", /researcher \(user\)/.test(out)],
		["shows the packaged agents (including browser without a user agents folder entry)", /browser \(package\)/.test(out) && /scout \(package\)/.test(out) && /worker \(package\)/.test(out) && /reviewer \(package\)/.test(out)],
		["default model is the caller's", /model: {3}anthropic\/claude-opus-4-8:medium {2}\(same as your session\)/.test(out)],
		["the model's pool is shown", /pool: {4}anthropic · anthropic-account-2, anthropic-account-3, anthropic \(keeps its last usable account; no load balancing\)/.test(out)],
	]);

	await scenario("2. First call: new session, first account by pool priority", delegate({ agent: "researcher", task: "find X" }), (out, calls) => [
		["agent ran on key B", child(calls, "researcher").map((c) => c.key).join() === B],
		["agent saw only the task (new session)", child(calls, "researcher")[0]?.messages === 1],
		["child receives Anthropic search from the account package, not Codex search", child(calls, "researcher")[0]?.tools.includes("anthropic_web_search") && !child(calls, "researcher")[0]?.tools.includes("codex_web_search")],
		["the parent stayed on key A", child(calls, "parent").every((c) => c.key === A)],
		["the parent received the agent's answer", /PARENT GOT: \[researcher by key sk-ant-api03-fake-B; saw 1 messages\]/.test(out)],
		["the footer names the account and the pool", /\[researcher · anthropic-account-2\/claude-opus-4-8:medium · pool anthropic · new session/.test(out)],
	]);

	await scenario("3. Choosing an account for an agent means its pool", ["-p", "/agent-model researcher anthropic-account-3"], (out, calls) => [
		[
			"saved as the provider's model, not pinned",
			/researcher now uses anthropic\/claude-opus-4-8 · pool anthropic \(anthropic-account-2, anthropic-account-3, anthropic\): keeps its last usable account; no load balancing; this selects the pool, not a fixed anthropic-account-3/.test(out),
		],
		["written to the settings", JSON.parse(readFileSync(join(dir, "subagent-package.json"), "utf8")).models?.researcher === "anthropic/claude-opus-4-8"],
		["no model request", calls.length === 0],
	]);

	await scenario("4. Second call: same session, same account", delegate({ agent: "researcher", task: "now find Y" }), (out, calls) => [
		["agent ran on key B again", child(calls, "researcher").map((c) => c.key).join() === B],
		["agent saw its earlier call (3 messages)", child(calls, "researcher")[0]?.messages === 3],
		["the parent stayed on key A", child(calls, "parent").every((c) => c.key === A)],
		["the answer says the session continued", /continued its session \(2 earlier messages\)/.test(out)],
	]);

	await scenario("5. A model for one call only still follows the pool", delegate({ agent: "researcher", task: "and Z", model: `anthropic-account-3/${MODEL}` }), (out, calls) => [
		["kept its account (key B)", child(calls, "researcher").map((c) => c.key).join() === B],
		["still the same session (5 messages)", child(calls, "researcher")[0]?.messages === 5],
	]);

	await scenario("6. /agents shows the saved choice and the session", ["-p", "/agents"], (out) => [
		["saved model shown", /model: {3}anthropic\/claude-opus-4-8 {2}\(set with \/agent-model\)/.test(out)],
		["session has 6 messages", /session: 6 messages/.test(out)],
	]);

	await scenario("6b. The session file records the account it ran on", ["-p", "/agents"], () => {
		const file = join(sessionDir(), "researcher.jsonl");
		const entries = readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
		const changes = entries.filter((e) => e.type === "model_change").map((e) => e.provider);
		return [["account 2 recorded once", changes.join() === "anthropic-account-2"]];
	});

	await scenario("7. Start the agent over", ["-p", "/agent-reset researcher"], (out) => [
		["archived", /researcher starts fresh on its next call\. Old session: .*archive/.test(out)],
		["archive file exists", existsSync(join(sessionDir(), "archive")) && readdirSync(join(sessionDir(), "archive")).length === 1],
	]);

	await scenario("8. After the reset: new session, still its last account", delegate({ agent: "researcher", task: "start again" }), (out, calls) => [
		["agent ran on key B", child(calls, "researcher").map((c) => c.key).join() === B],
		["new session (1 message)", child(calls, "researcher")[0]?.messages === 1],
	]);

	await scenario(
		"9. Two agents in parallel share the priority account (no load balancing)",
		delegate({ tasks: [{ agent: "researcher", task: "part 1" }, { agent: "scout", task: "part 2" }] }),
		(out, calls) => [
			["researcher on key B, continuing (3 messages)", child(calls, "researcher")[0]?.key === B && child(calls, "researcher")[0]?.messages === 3],
			["scout shares key B with researcher", child(calls, "scout").map((c) => c.key).join() === B],
		["scout's explicit tool allowlist does not gain web search", !child(calls, "scout")[0]?.tools.includes("anthropic_web_search")],
			["the parent stayed on key A", child(calls, "parent").every((c) => c.key === A)],
			["both answers reached the parent", /Parallel: 2\/2 succeeded/.test(out)],
		],
	);

	parentAccount = "anthropic-account-3";
	limited.add(B);
	await scenario("10. B hits 429: the agent moves to C in pool order, even though the parent holds C", delegate({ agent: "researcher", task: "part 2" }), (out, calls) => [
		["tried B, then C", child(calls, "researcher").map((c) => c.key).join() === `${B},${C}`],
		["the answer came from C", /PARENT GOT: \[researcher by key sk-ant-api03-fake-C;/.test(out)],
		["the footer shows the change", /\[researcher · anthropic-account-3\/claude-opus-4-8:medium · pool anthropic · switched anthropic-account-2 → anthropic-account-3 \(rate_limit \(429\)\)/.test(out)],
		["the parent and child share key C", child(calls, "parent").every((c) => c.key === C)],
	]);

	await scenario("11. Next call: account 2 is cooling (shared), the agent stays on account 3", delegate({ agent: "researcher", task: "part 3" }), (out, calls) => [
		["only key C, no new try on B", child(calls, "researcher").map((c) => c.key).join() === C],
	]);
	limited.clear();
	await scenario("11b. B recovers: clear its cooldown", ["-p", "/pool clear"], (out, calls) => [
		["no model request", calls.length === 0],
		["cooldown cleared", !JSON.stringify(JSON.parse(readFileSync(join(dir, "multiple-account-cooldowns.json"), "utf8")).entries).includes("anthropic-account-2")],
	]);
	await scenario("11c. Fresh Pi process: keep C despite recovered B and the parent occupying C", delegate({ agent: "researcher", task: "part 4" }), (out, calls) => [
		["only key C, not recovered higher-priority B or idle A", child(calls, "researcher").map((c) => c.key).join() === C],
		["the parent also uses C", child(calls, "parent").every((c) => c.key === C)],
		["same history after restart", /continued its session/.test(out)],
	]);
	parentAccount = "anthropic";

	await scenario("11d. /pool reset: agents that moved to another account start from the pool's first account again", ["-p", "/pool reset anthropic"], (out, calls) => [
		["B is first again", /pool "anthropic" reset: anthropic-account-2 is used first again/.test(out)],
		["the researcher (on C) is named; the scout (on B already) is not", /back to it on their next run: researcher \(project-[0-9a-f]+\)\n/.test(`${out}\n`)],
		["no model request", calls.length === 0],
	]);
	await scenario("11e. Next call: the researcher is back on B, with the same session", delegate({ agent: "researcher", task: "part 5" }), (out, calls) => [
		["only key B", child(calls, "researcher").map((c) => c.key).join() === B],
		["same history", /continued its session/.test(out)],
		["the footer names account 2", /\[researcher · anthropic-account-2\/claude-opus-4-8/.test(out)],
	]);
	await scenario("11f. And it stays on B afterwards", delegate({ agent: "researcher", task: "part 6" }), (_out, calls) => [
		["only key B", child(calls, "researcher").map((c) => c.key).join() === B],
	]);

	await scenario("12. Back to the default model", ["-p", "/agent-model researcher reset"], (out) => [
		["reset to the caller's model", /researcher is back to anthropic\/claude-opus-4-8:medium \(same as your session\)/.test(out)],
	]);

	await scenario("13. A bad model", ["-p", "/agent-model researcher nobody/none"], (out) => [
		["bad model refused", /unknown model "nobody\/none"/.test(out)],
	]);
	await scenario("14. Unknown agent", delegate({ agent: "ghost", task: "x" }), (out, calls) => [
		["the parent is told which agents exist", /PARENT GOT: Unknown agent: ghost\. Agents: .*researcher/.test(out)],
		["no agent request", calls.every((c) => c.agent === "parent")],
	]);

	const probeResult = (out) => {
		const line = out.split("\n").find((l) => l.startsWith("PROBE "));
		return line ? JSON.parse(line.slice(6)) : {};
	};
	await scenario("15. Another extension runs an agent through subagents:run", ["+probe", "-p", "/probe-run researcher find W"], (out, calls) => {
		const r = probeResult(out);
		return [
			["structured result: done, with the agent's answer", r.status === "done" && /\[researcher by key sk-ant-api03-fake-[ABC]; saw \d+ messages\]/.test(r.output ?? "")],
			["same session as the tool (continued)", r.priorMessages > 0 && /researcher\.jsonl$/.test(r.sessionFile ?? "")],
			["account from the pool reported", r.pool === "anthropic" && /^anthropic(-account-\d)?\/claude-opus-4-8$/.test(r.model ?? "")],
			["progress reported while running", r.progressSeen === true],
			["no parent model request", calls.every((c) => c.agent === "researcher")],
		];
	});
	await scenario("16. subagents:run with an unknown agent fails cleanly", ["+probe", "-p", "/probe-run ghost x"], (out, calls) => [
		["failed with the agent list", probeResult(out).status === "failed" && /unknown agent: ghost\. Agents: .*researcher/.test(probeResult(out).error ?? "")],
		["no model request", calls.length === 0],
	]);

	mkdirSync(join(project, ".pi", "agents"), { recursive: true });
	writeFileSync(join(project, ".pi", "agents", "local.md"), "---\nname: local\ndescription: A project agent\n---\nDo things.\n");
	// .pi/agents alone does not make Pi ask for trust; a prompt does, and pi -p without --approve declines it.
	mkdirSync(join(project, ".pi", "prompts"), { recursive: true });
	writeFileSync(join(project, ".pi", "prompts", "x.md"), "---\ndescription: x\n---\nx\n");
	await scenario("17. Project agents in an untrusted project are reported, not silently ignored", ["-p", "/agents"], (out) => [
		["warning names the folder and /trust", /this project is not trusted, so its 1 agent\(s\) in .*agents are ignored; run \/trust, then \/reload/.test(out)],
		["the agent is not listed", !/local \(project\)/.test(out)],
	]);
	await scenario("18. A child runs its inherited pool-backed search tool, without parent extensions", ["+probe", "-p", "/probe-run researcher SEARCH:example"], (out, calls) => [
		["child tool searched with a key from its pool", calls.some((c) => c.agent === "search" && [A, B, C].includes(c.key))],
		["child received the cited result", /CHILD SEARCH GOT:.*Fake search answer.*example\.com/.test(probeResult(out).output ?? "")],
	]);
} finally {
	server.close();
	if (KEEP) console.log(`Kept: ${dir}`);
	else rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

console.log(failures === 0 ? "All checks passed." : `${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);

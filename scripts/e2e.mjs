// End-to-end check: real `pi` with this package AND pi-multiple-account-package, fake accounts and a
// fake Anthropic upstream. Touches nothing in your real ~/.pi.
//
//   npm run e2e                       (or: node scripts/e2e.mjs [--keep])
//   MULTI_ACCOUNT_PKG=<path> npm run e2e   (default: the multi-account package in a sibling folder)
//
// Accounts: anthropic = key A, anthropic-account-2 = key B. The fake upstream tells the parent
// session (it offers the `subagent` tool) from an agent's session (it does not). The parent obeys
// prompts of the form `CALL:{json}` by calling `subagent` with that input; an agent answers with the
// key it was called with and how many messages it received, which shows its account and memory.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// The multi-account package in a sibling folder, whatever the folder is called locally.
const SIBLINGS = ["custom-multi-agent-package", "multi-agent-package", "pi-multiple-account-package"];
const MULTI = resolve(
	process.env.MULTI_ACCOUNT_PKG ??
		SIBLINGS.map((name) => join(PKG, "..", name)).find((p) => existsSync(join(p, "extensions", "index.ts"))) ??
		join(PKG, "..", SIBLINGS[0]),
);
const KEEP = process.argv.includes("--keep");
const MODEL = "claude-opus-4-8";
const A = "sk-ant-api03-fake-A";
const B = "sk-ant-api03-fake-B";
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
		const key = req.headers["x-api-key"] ?? String(req.headers.authorization ?? "").replace(/^Bearer /, "");
		const tools = (body.tools ?? []).map((t) => t.name);
		const system = textOf(body.system);
		const messages = body.messages ?? [];
		const last = messages.at(-1);
		const parent = tools.includes("subagent");
		const agent = parent ? "parent" : system.includes("MARKER-RESEARCHER") ? "researcher" : system.includes("You are a scout") ? "scout" : "other";
		seen.push({ key, agent, messages: messages.length });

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
		if (!parent) return say(`[${agent} by key ${key}; saw ${messages.length} messages]`);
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
writeFileSync(join(dir, "auth.json"), JSON.stringify({ anthropic: { type: "api_key", key: A }, "anthropic-account-2": { type: "api_key", key: B } }));
writeFileSync(join(dir, "models.json"), JSON.stringify({ providers: { anthropic: { baseUrl: upstream }, "anthropic-account-2": { baseUrl: upstream } } }));
writeFileSync(
	join(dir, "agents", "researcher.md"),
	"---\nname: researcher\ndescription: Researches a question\n---\nMARKER-RESEARCHER. You research and report.\n",
);

// ---- run pi -----------------------------------------------------------------------------------
const quote = (a) => (/[\s"&|<>^{}]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);
function killTree(child) {
	if (process.platform === "win32") spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
	else child.kill("SIGKILL");
}
function pi(...args) {
	const command = ["pi", "-e", MULTI, "-e", PKG, "--no-session", "--model", `anthropic/${MODEL}`, ...args].map(quote).join(" ");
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
		["shows the packaged agents", /scout \(package\)/.test(out) && /worker \(package\)/.test(out) && /reviewer \(package\)/.test(out)],
		["default model is the caller's", /model: {3}anthropic\/claude-opus-4-8:medium {2}\(same as your session\)/.test(out)],
	]);

	await scenario("2. First call: new session, caller's model (account 1)", delegate({ agent: "researcher", task: "find X" }), (out, calls) => [
		["agent ran on key A", child(calls, "researcher").map((c) => c.key).join() === A],
		["agent saw only the task (new session)", child(calls, "researcher")[0]?.messages === 1],
		["the parent received the agent's answer", /PARENT GOT: \[researcher by key sk-ant-api03-fake-A; saw 1 messages\]/.test(out)],
		["the answer says it was a new session", /new session/.test(out)],
	]);

	await scenario("3. Choose account 2 for the agent (account name only)", ["-p", "/agent-model researcher anthropic-account-2"], (out, calls) => [
		["saved with the same model id", /researcher now uses anthropic-account-2\/claude-opus-4-8/.test(out)],
		["no model request", calls.length === 0],
	]);

	await scenario("4. Second call: same session continues, on account 2", delegate({ agent: "researcher", task: "now find Y" }), (out, calls) => [
		["agent ran on key B", child(calls, "researcher").map((c) => c.key).join() === B],
		["agent saw its earlier call (3 messages)", child(calls, "researcher")[0]?.messages === 3],
		["the parent stayed on key A", child(calls, "parent").every((c) => c.key === A)],
		["the answer says the session continued", /continued its session \(2 earlier messages\)/.test(out)],
	]);

	await scenario("5. A model for one call only", delegate({ agent: "researcher", task: "and Z", model: `anthropic/${MODEL}` }), (out, calls) => [
		["this call ran on key A", child(calls, "researcher").map((c) => c.key).join() === A],
		["still the same session (5 messages)", child(calls, "researcher")[0]?.messages === 5],
	]);

	await scenario("6. /agents shows the saved choice and the session", ["-p", "/agents"], (out) => [
		["saved account shown", /model: {3}anthropic-account-2\/claude-opus-4-8 {2}\(set with \/agent-model\)/.test(out)],
		["session has 6 messages", /session: 6 messages/.test(out)],
	]);

	await scenario("6b. The session file records each model change", ["-p", "/agents"], () => {
		const file = join(sessionDir(), "researcher.jsonl");
		const entries = readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
		const changes = entries.filter((e) => e.type === "model_change").map((e) => e.provider);
		return [["anthropic → account 2 → anthropic recorded", changes.join() === "anthropic,anthropic-account-2,anthropic"]];
	});

	await scenario("7. Start the agent over", ["-p", "/agent-reset researcher"], (out) => [
		["archived", /researcher starts fresh on its next call\. Old session: .*archive/.test(out)],
		["archive file exists", existsSync(join(sessionDir(), "archive")) && readdirSync(join(sessionDir(), "archive")).length === 1],
	]);

	await scenario("8. After the reset: new session, saved account kept", delegate({ agent: "researcher", task: "start again" }), (out, calls) => [
		["agent ran on key B", child(calls, "researcher").map((c) => c.key).join() === B],
		["new session (1 message)", child(calls, "researcher")[0]?.messages === 1],
	]);

	await scenario(
		"9. Two agents in parallel, each on its own model",
		delegate({ tasks: [{ agent: "researcher", task: "part 1" }, { agent: "scout", task: "part 2" }] }),
		(out, calls) => [
			["researcher on key B, continuing (3 messages)", child(calls, "researcher")[0]?.key === B && child(calls, "researcher")[0]?.messages === 3],
			["scout on key A (caller's model), new session", child(calls, "scout")[0]?.key === A && child(calls, "scout")[0]?.messages === 1],
			["both answers reached the parent", /Parallel: 2\/2 succeeded/.test(out)],
		],
	);

	await scenario("10. Back to the default model", ["-p", "/agent-model researcher reset"], (out) => [
		["reset to the caller's model", /researcher is back to anthropic\/claude-opus-4-8:medium \(same as your session\)/.test(out)],
	]);

	await scenario("11. Unknown agent and a bad model", ["-p", "/agent-model researcher nobody/none"], (out) => [
		["bad model refused", /unknown model "nobody\/none"/.test(out)],
	]);
	await scenario("12. Unknown agent", delegate({ agent: "ghost", task: "x" }), (out, calls) => [
		["the parent is told which agents exist", /PARENT GOT: Unknown agent: ghost\. Agents: .*researcher/.test(out)],
		["no agent request", calls.every((c) => c.agent === "parent")],
	]);
} finally {
	server.close();
	if (KEEP) console.log(`Kept: ${dir}`);
	else rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

console.log(failures === 0 ? "All checks passed." : `${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);

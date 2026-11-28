// LIVE diagnostic, not part of npm test/e2e. Uses your configured Anthropic credentials/quota.
// This deliberately wires MCP into a standalone SDK session; production runChild does NOT yet.
// Usage: node scripts/check-browsermcp.mjs --model anthropic/<model-id> [--preflight]
import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createAgentSession, createMcpExtension, DefaultResourceLoader,
	getAgentDir, ModelRuntime, SessionManager, SettingsManager,
} from "@earendil-works/pi-coding-agent";

const args = process.argv.slice(2);
const spec = args[args.indexOf("--model") + 1];
if (!args.includes("--model") || !spec?.startsWith("anthropic/")) {
	console.error("Usage: node scripts/check-browsermcp.mjs --model anthropic/<model-id> [--preflight]");
	process.exit(2);
}
const authDir = getAgentDir();
const root = mkdtempSync(join(tmpdir(), "pi-browsermcp-check-"));
const cwd = join(root, "project");
mkdirSync(cwd);
const runtime = await ModelRuntime.create({ authPath: join(authDir, "auth.json"), modelsPath: null, allowModelNetwork: false });
const model = runtime.getModel("anthropic", spec.slice("anthropic/".length));
if (!model || !runtime.hasConfiguredAuth("anthropic")) throw new Error("Model unavailable or Anthropic not logged in. Run /login and choose an available /model first.");
const tool = "mcp__browsermcp__browser";
let calls = 0;
let opened = false;
let snapshotRead = false;
let titleSeen = false;
let closed = false;
const guard = (pi) => {
	pi.on("tool_call", (event) => {
		const command = event.input?.commands;
		const allowed = event.toolName === tool && typeof command === "string" && (
			command === "help" || (!opened && command === "tab new https://example.com") ||
			(opened && (command === "snapshot" || command === "tab close"))
		);
		console.log("CALL", event.toolName, JSON.stringify(event.input));
		if (++calls > 5 || !allowed) return { block: true, reason: "Diagnostic only: help, open ONE NEW example.com tab, snapshot that tab, close that tab. No existing tabs, files, login or other actions. Stop now." };
	});
};
const settings = SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false } });
const loader = new DefaultResourceLoader({
	cwd, agentDir: root, settingsManager: settings,
	noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true,
	extensionFactories: [guard, createMcpExtension({
		startupWaitMs: 60000, logPath: join(root, "mcp.log"),
		// Only this server: never connect arbitrary personal/project MCP servers in a diagnostic.
		loadConfig: () => ({ errors: [], servers: [{
			name: "browsermcp", source: "browsermcp-diagnostic", scope: "extension",
			config: { command: "npx", args: ["-y", "@browsermcp/mcp@2.5.0"], exposure: "direct", timeout: 40 },
		}] }),
	})],
});
await loader.reload();
const { session } = await createAgentSession({
	cwd, agentDir: root, modelRuntime: runtime, model, thinkingLevel: "off",
	settingsManager: settings, resourceLoader: loader,
	sessionManager: SessionManager.create(cwd, join(root, "sessions")),
});
let timedOut = false;
const timer = setTimeout(() => { timedOut = true; void session.abort(); }, 180000);
session.subscribe((event) => {
	if (event.type === "tool_execution_end") {
		const text = event.result?.content?.filter(b => b.type === "text").map(b => b.text).join("\n") ?? "";
		console.log("TOOL_RESULT", text.slice(0, 12000));
		if (event.toolName === tool && !event.isError) {
			if (/✓ tab new https:\/\/example\.com/.test(text)) { opened = true; titleSeen = text.includes("Example Domain"); }
			if (/✓ snapshot/.test(text)) snapshotRead = true;
			if (/✓ tab close/.test(text)) { closed = true; opened = false; }
		}
	}
	if (event.type === "message_end" && event.message?.role === "assistant") {
		console.log("ASSISTANT_END", event.message.stopReason, event.message.errorMessage ?? "");
	}
});
try {
	await session.bindExtensions({ mode: "print" });
	for (let i = 0; i < 120 && !session.getAllTools().some(t => t.name === tool); i++) await new Promise(r => setTimeout(r, 500));
	if (!session.getAllTools().some(t => t.name === tool)) throw new Error("BrowserMCP did not connect within 60 seconds. No Anthropic request sent.");
	session.setActiveToolsByName([tool]);
	console.log("MODEL", spec, "AUTH_KIND", runtime.isUsingOAuth("anthropic") ? "oauth" : "other");
	console.log("ACTIVE_TOOLS", session.getActiveToolNames());
	console.log("DIAGNOSTICS", root);
	if (!args.includes("--preflight")) {
		await session.prompt('Diagnostic only. Use mcp__browsermcp__browser (commands string) to run each separately: "help", "tab new https://example.com", "snapshot", then "tab close" to close ONLY the new tab you opened. Report its title briefly. Never access existing tabs, log in, upload files, click, type, evaluate scripts or change files. If pairing/Allow is required, no browser is connected, or any operation fails/is blocked, STOP and report the error. Do not retry.');
		const last = [...session.messages].reverse().find(m => m.role === "assistant");
		console.log("FINAL", session.getLastAssistantText());
		const ok = !timedOut && last?.stopReason !== "error" && last?.stopReason !== "aborted" && titleSeen && snapshotRead && closed;
		console.log(ok ? "PASS: Anthropic + SDK + real BrowserMCP navigation, snapshot and cleanup." : "INCOMPLETE: see provider/tool errors above; this is not automatically an Anthropic rejection.");
		if (!ok) process.exitCode = 1;
	}
} finally {
	clearTimeout(timer);
	await session.extensionRunner?.emit({ type: "session_shutdown", reason: "exit" });
	session.dispose();
	await runtime.settleCredentialWrites();
	if (opened) console.log("A diagnostic example.com tab may remain open; close it manually.");
}

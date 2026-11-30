/**
 * custom-pi-subagent-package — subagents that remember, on the model (and account) you choose.
 *
 * Tool:     subagent({ agent, task, model?, fresh? })  or  subagent({ tasks: [...] })
 *           Each agent has ONE Pi session per project and continues it on every call.
 * Commands: /agents                                   list agents, their model and session
 *           /agent-model <agent> [model|account|reset] choose an agent's model or account
 *           /agent-reset <agent>                      start the agent's session over
 * Agents:   this package's agents/, ~/.pi/agent/agents/*.md, <project>/.pi/agents/*.md (trusted)
 *
 * Agents run in this Pi process (Pi SDK) with the providers this Pi has registered.
 *
 * With custom-multi-account-package, an agent follows a pool, not an account: its model's pool
 * keeps its previous usable account across runs, even when other sessions share it, and
 * moves it to the next account in pool order when one runs out. Without that package, the model's
 * provider is used as given.
 */
import {
	CONFIG_DIR_NAME,
	DEFAULT_MAX_BYTES,
	DEFAULT_MAX_LINES,
	type ExtensionAPI,
	type ExtensionContext,
	getAgentDir,
	truncateHead,
} from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Type } from "typebox";
import { existsSync } from "node:fs";
import { type AgentDefinition, discoverAgents, loadAgentsFromDir } from "../src/agents.ts";
import { runChild } from "../src/child.ts";
import { chooseModel, expandModelArgument, formatChoice, type ModelChoice, splitThinking } from "../src/models.ts";
import { applyEvent, newRun, type RunView } from "../src/progress.ts";
import { type Paint, renderRuns } from "../src/render.ts";
import { acquireLock, archiveSession, countMessages, sessionPaths } from "../src/sessions.ts";
import { readSettings, writeSettings } from "../src/settings.ts";

type Level = "info" | "warning" | "error";

const PREFIX = "subagents";
const PACKAGE_AGENTS_DIR = fileURLToPath(new URL("../agents/", import.meta.url));
const MAX_TASKS = 8;
const CONCURRENCY = 4;
const PER_TASK_BYTES = 50 * 1024;
/** pi.events channel other extensions use to run an agent (see the handler). */
export const SUBAGENTS_RUN = "subagents:run";

/** pi.events channels of custom-multi-account-package. */
const MULTI = {
	acquire: "multiple-account:acquire",
	release: "multiple-account:release",
	poolOf: "multiple-account:pool-of",
	searchTools: "multiple-account:search-tools",
	switched: "multiple-account:switched",
} as const;

/** What the multi-account package says about a model (and the account it gave a run). */
interface PoolAnswer {
	pooled: boolean;
	family?: string;
	pool?: string;
	/** `family/model` for pool-of; `account/model` for acquire. */
	model?: string;
	accounts?: string[];
	account?: string;
	reason?: string;
	error?: string;
}

interface Details {
	mode: "single" | "parallel";
	runs: RunView[];
	isError: boolean;
}

const RunItem = Type.Object({
	agent: Type.String({ description: "Name of the agent" }),
	task: Type.String({ description: "What the agent should do. It starts from its own earlier work, not from this conversation." }),
	model: Type.Optional(
		Type.String({
			description: "Only for this call: provider/model[:thinking], e.g. anthropic-account-2/claude-opus-4-8:high. Default: the agent's configured model, else yours.",
		}),
	),
	fresh: Type.Optional(Type.Boolean({ description: "Start the agent's session over instead of continuing it" })),
});

const Params = Type.Object({
	agent: Type.Optional(Type.String({ description: "Name of the agent (single task)" })),
	task: Type.Optional(Type.String({ description: "What the agent should do (single task)" })),
	model: Type.Optional(Type.String({ description: "Only for this call: provider/model[:thinking]" })),
	fresh: Type.Optional(Type.Boolean({ description: "Start the agent's session over instead of continuing it" })),
	tasks: Type.Optional(Type.Array(RunItem, { description: `Several agents at once (max ${MAX_TASKS}, ${CONCURRENCY} at a time, one task per agent)` })),
});

async function mapLimited<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
	const out = new Array<R>(items.length);
	let next = 0;
	const worker = async () => {
		while (next < items.length) {
			const i = next++;
			out[i] = await fn(items[i]!, i);
		}
	};
	await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
	return out;
}

function truncate(text: string, maxBytes = DEFAULT_MAX_BYTES): string {
	const result = truncateHead(text, { maxLines: DEFAULT_MAX_LINES, maxBytes });
	return result.truncated ? `${result.content}\n\n[Output truncated; the full answer is in the agent's session.]` : text;
}

export default function subagents(pi: ExtensionAPI) {
	const agentDir = getAgentDir();
	const settingsPath = join(agentDir, "subagent-package.json");
	const userAgentsDir = join(agentDir, "agents");
	/** Last discovered agent names, for completions (which get no context). */
	let knownAgents: string[] = [];
	let knownModels: string[] = [];
	/** The latest session context, for runs requested by other extensions through pi.events. */
	let lastCtx: ExtensionContext | undefined;

	const discover = (ctx: ExtensionContext) => {
		const result = discoverAgents({
			packageDir: PACKAGE_AGENTS_DIR,
			userDir: userAgentsDir,
			projectDir: ctx.isProjectTrusted() ? join(ctx.cwd, CONFIG_DIR_NAME, "agents") : undefined,
		});
		knownAgents = [...result.agents.keys()].sort();
		return result;
	};

	const parentModel = (ctx: ExtensionContext) => (ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined);

	const modelFor = (agent: AgentDefinition, ctx: ExtensionContext, call?: string): ModelChoice =>
		chooseModel({
			call,
			override: readSettings(settingsPath).settings.models[agent.name],
			agentModel: agent.model,
			agentThinking: agent.thinking,
			parentModel: parentModel(ctx),
			parentThinking: ctx.thinkingLevel,
		});

	/**
	 * Ask the multi-account package (synchronously, through pi.events). Undefined when it is not
	 * installed: agents then use their model's provider as given.
	 */
	const askMulti = (channel: string, data: Record<string, unknown>): PoolAnswer | undefined => {
		let answer: PoolAnswer | undefined;
		pi.events.emit(channel, { ...data, reply: (r: PoolAnswer) => (answer ??= r) });
		return answer;
	};
	const poolOf = (ref: string | undefined): PoolAnswer | undefined => (ref?.includes("/") ? askMulti(MULTI.poolOf, { model: ref }) : undefined);

	/** Runs in progress by agent session id, to show account changes the multi-account package reports. */
	const live = new Map<string, { view: RunView; emit: () => void }>();
	/** Stop signals of the runs this extension started (aborted on reload or exit). */
	const running = new Set<AbortController>();
	// Reload or exit: stop our agents. Their sessions keep what they did and continue on the next
	// call; an agent left running would keep its session locked and outlive this extension's `pi`.
	pi.on("session_shutdown", () => {
		for (const stop of running) stop.abort();
	});
	pi.events.on(MULTI.switched, (data) => {
		const d = data as { sessionId?: string; from?: string; to?: string; reason?: string; model?: string };
		const entry = d.sessionId ? live.get(d.sessionId) : undefined;
		if (!entry) return;
		entry.view.switches.push(`${d.from} \u2192 ${d.to} (${d.reason})`);
		if (d.model) entry.view.model = d.model;
		entry.emit();
	});

	const say = (ctx: ExtensionContext, message: string, level: Level = "info") => {
		if (ctx.hasUI) ctx.ui.notify(message, level);
		else (level === "error" ? console.error : console.log)(message);
	};

	const snapshot = (runs: RunView[]): RunView[] => runs.map((r) => ({ ...r, items: [...r.items], switches: [...r.switches], usage: { ...r.usage } }));
	const isFailed = (r: RunView) => r.status === "failed" || r.status === "aborted";

	/**
	 * Run one task in one agent's session: model and account choice, session lock, live view.
	 * Used by the subagent tool and by the subagents:run channel (other extensions).
	 */
	const runAgent = async (
		ctx: ExtensionContext,
		agent: AgentDefinition,
		item: { task: string; model?: string; fresh?: boolean },
		view: RunView,
		emit: () => void,
		signal: AbortSignal | undefined,
	): Promise<void> => {
		const choice = modelFor(agent, ctx, item.model);
		view.modelSource = choice.source;
		const paths = sessionPaths(agentDir, ctx.cwd, agent.name);
		view.sessionFile = paths.file;
		if (!choice.ref) {
			view.status = "failed";
			view.error = "no model: choose one with /model, or for this agent with /agent-model";
			emit();
			return;
		}
		view.model = choice.ref;
		view.thinking = choice.thinking;
		let release: (() => void) | undefined;
		let leased: string | undefined;
		// Our own stop signal: the caller's, plus Pi reloading or closing (see session_shutdown), so a
		// run never outlives the extension that started it.
		const stop = new AbortController();
		const onCallerAbort = () => stop.abort();
		if (signal?.aborted) stop.abort();
		else signal?.addEventListener("abort", onCallerAbort, { once: true });
		running.add(stop);
		/** An account from the model's pool for this run (multi-account package), else the model as given. */
		const pickModel = (sessionId: string): string | undefined => {
			const got = askMulti(MULTI.acquire, { model: choice.ref, sessionId, owner: paths.file, label: `agent ${agent.name}` });
			if (!got?.pooled) return undefined;
			if (got.error) throw new Error(got.error);
			leased = sessionId;
			live.set(sessionId, { view, emit });
			view.pool = got.pool;
			if (got.model) view.model = got.model;
			return got.model;
		};
		try {
			release = acquireLock(paths, agent.name);
			if (item.fresh) archiveSession(paths, agent.name);
			view.status = "running";
			view.priorMessages = countMessages(paths.file);
			emit();
			const result = await runChild({
				cwd: ctx.cwd,
				agentDir,
				agent,
				task: item.task,
				modelRef: choice.ref,
				thinking: choice.thinking,
				sessionFile: paths.file,
				parentProviders: ctx.modelRegistry,
				// The child has no ambient extensions; ask the account package for its pool-backed
				// search definitions. Their account selection and cooldowns remain shared with Pi.
				searchTools: (provider) => {
					let tools: import("@earendil-works/pi-coding-agent").ToolDefinition[] = [];
					pi.events.emit(MULTI.searchTools, { provider, reply: (found: typeof tools) => { tools = found; } });
					return tools;
				},
				projectTrusted: ctx.isProjectTrusted(),
				signal: stop.signal,
				pickModel,
				onStart: (info) => {
					view.model = info.model;
					view.thinking = info.thinking;
					view.priorMessages = info.priorMessages;
					emit();
				},
				onEvent: (event) => {
					if (applyEvent(view, event)) emit();
				},
			});
			view.status = result.status;
			view.output = result.output;
			if (result.error) view.error = result.error;
		} catch (error) {
			view.status = stop.signal.aborted ? "aborted" : "failed";
			view.error = error instanceof Error ? error.message : String(error);
		} finally {
			// The lock first: after a /reload, this extension's `pi` throws ("ctx is stale"), and a lock
			// released after such a call stayed held for good.
			release?.();
			running.delete(stop);
			signal?.removeEventListener("abort", onCallerAbort);
			if (leased) {
				live.delete(leased);
				try {
					pi.events.emit(MULTI.release, { sessionId: leased });
				} catch {
					// stale after a reload: the account package drops leases of ended runs by itself
				}
			}
			try {
				emit();
			} catch {
				// the caller's display is gone (reload)
			}
		}
	};

	// ---- tool -----------------------------------------------------------------------------------

	pi.on("tool_result", (event) => {
		if (event.toolName !== "subagent") return;
		if ((event.details as Details | undefined)?.isError) return { isError: true };
	});

	pi.registerTool({
		name: "subagent",
		label: "Subagent",
		description: [
			"Delegate a task to a named agent that runs in its own Pi session.",
			"Each agent keeps one session per project and continues it on every call, so it remembers its earlier work; fresh: true starts it over.",
			"The agent does not see this conversation: put what it needs in the task.",
			"model (optional, this call only): provider/model[:thinking]. With account pools, the agent keeps its last usable account; failover follows pool order without load balancing.",
			`Several at once: tasks: [{agent, task, model?, fresh?}] (max ${MAX_TASKS}, ${CONCURRENCY} at a time, one task per agent).`,
		].join(" "),
		promptSnippet: "Delegate a task to a named agent that has its own persistent session",
		parameters: Params,

		async execute(_toolCallId, params, signal, onUpdate, ctx) {
			lastCtx = ctx;
			const { agents } = discover(ctx);
			const list = [...agents.values()].map((a) => `${a.name} (${a.description})`).join("; ") || "none";
			const fail = (text: string) => ({
				content: [{ type: "text" as const, text }],
				details: { mode: "single", runs: [], isError: true } as Details,
			});

			const parallel = (params.tasks?.length ?? 0) > 0;
			if (parallel && (params.agent || params.task)) return fail("Give either agent + task, or tasks, not both.");
			const items = parallel
				? params.tasks!
				: params.agent && params.task
					? [{ agent: params.agent, task: params.task, model: params.model, fresh: params.fresh }]
					: [];
			if (items.length === 0) return fail(`Give an agent and a task. Agents: ${list}`);
			if (items.length > MAX_TASKS) return fail(`Too many tasks (${items.length}); the limit is ${MAX_TASKS}.`);
			const unknown = items.filter((i) => !agents.has(i.agent)).map((i) => i.agent);
			if (unknown.length > 0) return fail(`Unknown agent${unknown.length > 1 ? "s" : ""}: ${unknown.join(", ")}. Agents: ${list}`);
			const names = items.map((i) => i.agent);
			const twice = names.filter((n, i) => names.indexOf(n) !== i);
			if (twice.length > 0) return fail(`One task per agent: ${[...new Set(twice)].join(", ")} appears more than once (an agent has one session).`);

			const mode: Details["mode"] = parallel ? "parallel" : "single";
			const runs = items.map((i) => newRun(i.agent, i.task));
			const emit = () =>
				onUpdate?.({
					content: [{ type: "text", text: runs.map((r) => `${r.agent}: ${r.status}`).join(", ") }],
					details: { mode, runs: snapshot(runs), isError: false },
				});

			await mapLimited(items, CONCURRENCY, (item, index) => runAgent(ctx, agents.get(item.agent)!, item, runs[index]!, emit, signal));

			const footer = (r: RunView) =>
				`[${r.agent} · ${r.model ?? "?"}${r.thinking && r.thinking !== "off" ? `:${r.thinking}` : ""}${r.pool ? ` · pool ${r.pool}` : ""}${r.switches.length > 0 ? ` · switched ${r.switches.join(", ")}` : ""} · ${r.priorMessages > 0 ? `continued its session (${r.priorMessages} earlier messages)` : "new session"} · ${r.sessionFile}]`;
			const answer = (r: RunView, maxBytes?: number) =>
				isFailed(r) ? `${r.status}: ${r.error ?? "(no details)"}${r.output ? `\n\nPartial answer:\n${r.output}` : ""}` : truncate(r.output || "(no answer)", maxBytes);
			const text =
				mode === "single"
					? `${answer(runs[0]!)}\n\n${footer(runs[0]!)}`
					: [
							`Parallel: ${runs.filter((r) => !isFailed(r)).length}/${runs.length} succeeded`,
							...runs.map((r) => `### ${r.agent} (${r.status})\n\n${answer(r, PER_TASK_BYTES)}\n\n${footer(r)}`),
						].join("\n\n---\n\n");
			return { content: [{ type: "text", text }], details: { mode, runs: snapshot(runs), isError: runs.some(isFailed) } as Details };
		},

		renderCall(args, theme) {
			const title = theme.fg("toolTitle", theme.bold("subagent "));
			if (args.tasks?.length) {
				const names = args.tasks.map((t: { agent: string }) => t.agent).join(", ");
				return new Text(`${title}${theme.fg("accent", `parallel (${args.tasks.length})`)} ${theme.fg("muted", names)}`, 0, 0);
			}
			const task = typeof args.task === "string" ? args.task.replace(/\s+/g, " ") : "";
			const preview = task.length > 80 ? `${task.slice(0, 79)}…` : task;
			return new Text(`${title}${theme.fg("accent", args.agent ?? "…")}${args.model ? theme.fg("muted", ` · ${args.model}`) : ""}\n  ${theme.fg("dim", preview)}`, 0, 0);
		},

		renderResult(result, { expanded }, theme) {
			const details = result.details as Details | undefined;
			if (!details || details.runs.length === 0) {
				const first = result.content[0];
				return new Text(first?.type === "text" ? first.text : "(no output)", 0, 0);
			}
			const paint: Paint = { fg: (color, text) => theme.fg(color, text), bold: (text) => theme.bold(text) };
			return new Text(renderRuns(details.runs, expanded, paint), 0, 0);
		},
	});

	// The calling model needs to know which agents exist (re-evaluated every turn: files can change).
	pi.on("before_agent_start", (event, ctx) => {
		const { agents } = discover(ctx);
		if (agents.size === 0) return;
		const lines = [...agents.values()].map((a) => `- ${a.name}: ${a.description} (model: ${formatChoice(modelFor(a, ctx))})`);
		event.systemPromptOptions.sections.subagents = [
			"Agents for the subagent tool. Each keeps its own session and remembers its earlier calls; it does not see this conversation.",
			...lines,
		].join("\n");
	});

	pi.on("session_start", (_event, ctx) => {
		lastCtx = ctx;
		const { errors } = discover(ctx);
		knownModels = ctx.modelRegistry.getAvailable().map((m) => `${m.provider}/${m.id}`);
		const settingsError = readSettings(settingsPath).error;
		const problems = [...errors, ...(settingsError ? [settingsError] : [])];
		const projectAgents = join(ctx.cwd, CONFIG_DIR_NAME, "agents");
		if (!ctx.isProjectTrusted() && existsSync(projectAgents)) {
			const count = loadAgentsFromDir(projectAgents, "project").agents.length;
			if (count > 0) problems.push(`this project is not trusted, so its ${count} agent(s) in ${projectAgents} are ignored; run /trust, then /reload`);
		}
		if (problems.length > 0) say(ctx, `${PREFIX}: ${problems.join("; ")}`, "warning");
	});

	// ---- channel for other extensions ---------------------------------------------------------------

	/**
	 * subagents:run — run one agent from another extension (e.g. a workflow engine), with the same
	 * sessions, model/account choice, MCP and lock as the tool:
	 *   pi.events.emit("subagents:run", { agent, task, model?, fresh?, signal?, onProgress?, reply })
	 * `reply` is called once with { status: "done" | "failed" | "aborted", output, error?, agent, model?,
	 * pool?, switches, sessionFile?, priorMessages }. An agent already running elsewhere fails with
	 * its lock error; the caller decides whether to retry.
	 */
	pi.events.on(SUBAGENTS_RUN, async (data) => {
		const req = data as {
			agent?: unknown;
			task?: unknown;
			model?: unknown;
			fresh?: unknown;
			signal?: AbortSignal;
			onProgress?: (view: RunView) => void;
			reply?: (result: unknown) => void;
		};
		if (typeof req?.reply !== "function") return;
		const reply = req.reply;
		const failed = (error: string) => reply({ status: "failed", output: "", error, agent: String(req.agent ?? ""), switches: [], priorMessages: 0 });
		const ctx = lastCtx;
		if (!ctx) return failed("no Pi session is active yet");
		if (typeof req.agent !== "string" || typeof req.task !== "string" || !req.task.trim()) return failed("give an agent and a task");
		const agent = discover(ctx).agents.get(req.agent);
		if (!agent) return failed(`unknown agent: ${req.agent}. Agents: ${knownAgents.join(", ") || "none"}`);
		const view = newRun(agent.name, req.task);
		const emit = () => {
			try {
				req.onProgress?.({ ...view, items: [...view.items], switches: [...view.switches], usage: { ...view.usage } });
			} catch {
				// a broken progress listener must not stop the run
			}
		};
		try {
			await runAgent(
				ctx,
				agent,
				{ task: req.task, model: typeof req.model === "string" ? req.model : undefined, fresh: req.fresh === true },
				view,
				emit,
				req.signal,
			);
		} catch (error) {
			view.status = "failed";
			view.error = error instanceof Error ? error.message : String(error);
		}
		reply({
			status: view.status === "done" ? "done" : view.status === "aborted" ? "aborted" : "failed",
			output: view.output,
			...(view.error ? { error: view.error } : {}),
			agent: agent.name,
			...(view.model ? { model: view.model } : {}),
			...(view.pool ? { pool: view.pool } : {}),
			switches: [...view.switches],
			...(view.sessionFile ? { sessionFile: view.sessionFile } : {}),
			priorMessages: view.priorMessages,
		});
	});

	// ---- commands -------------------------------------------------------------------------------

	const sourceLabel: Record<ModelChoice["source"], string> = {
		call: "this call",
		override: "set with /agent-model",
		agent: "agent file",
		parent: "same as your session",
	};

	pi.registerCommand("agents", {
		description: "List subagents: model (and account), session, where they are defined",
		handler: async (_args, ctx) => {
			const { agents, errors } = discover(ctx);
			if (agents.size === 0) {
				say(ctx, `${PREFIX}: no agents. Add .md files to ${userAgentsDir} or ${join(ctx.cwd, CONFIG_DIR_NAME, "agents")}`, "warning");
				return;
			}
			const lines = ["Subagents (each keeps one session per project and continues it):"];
			for (const a of agents.values()) {
				const choice = modelFor(a, ctx);
				const paths = sessionPaths(agentDir, ctx.cwd, a.name);
				const messages = countMessages(paths.file);
				const pool = poolOf(choice.ref);
				lines.push(
					"",
					`${a.name} (${a.source}) — ${a.description}`,
					`  model:   ${formatChoice(choice)}  (${sourceLabel[choice.source]})`,
					...(pool?.pooled ? [`  pool:    ${pool.pool} · ${pool.accounts?.join(", ") || "no account"} (keeps its last usable account; no load balancing)`] : []),
					`  session: ${messages > 0 ? `${messages} messages` : "not started"} · ${paths.file}`,
				);
			}
			lines.push("", "Change a model: /agent-model <agent> [provider/model[:thinking] | account | reset]", "Start over: /agent-reset <agent>");
			if (errors.length > 0) lines.push("", `Problems: ${errors.join("; ")}`);
			say(ctx, lines.join("\n"));
		},
	});

	pi.registerCommand("agent-model", {
		description: "Choose an agent's model or account: /agent-model <agent> [provider/model[:thinking] | account | reset]",
		getArgumentCompletions: (prefix) => {
			const tokens = prefix.split(/\s+/);
			const typing = tokens.pop() ?? "";
			const done = tokens.filter(Boolean);
			const base = done.length > 0 ? `${done.join(" ")} ` : "";
			let candidates: string[] = [];
			if (done.length === 0) candidates = knownAgents;
			else if (done.length === 1) {
				const providers = [...new Set(knownModels.map((m) => m.split("/")[0]!))];
				candidates = ["reset", ...providers, ...knownModels];
			}
			const items = candidates.filter((c) => c.startsWith(typing)).map((c) => ({ value: base + c, label: c }));
			return items.length > 0 ? items.slice(0, 80) : null;
		},
		handler: async (args, ctx) => {
			knownModels = ctx.modelRegistry.getAvailable().map((m) => `${m.provider}/${m.id}`);
			const [name, value] = args.trim().split(/\s+/).filter(Boolean);
			const { agents } = discover(ctx);
			if (!name) {
				say(ctx, `usage: /agent-model <agent> [provider/model[:thinking] | account | reset]. Agents: ${knownAgents.join(", ") || "none"}`, "warning");
				return;
			}
			const agent = agents.get(name);
			if (!agent) {
				say(ctx, `${PREFIX}: no agent "${name}". Agents: ${knownAgents.join(", ") || "none"}`, "warning");
				return;
			}
			const loaded = readSettings(settingsPath);
			if (loaded.error) {
				say(ctx, `${PREFIX}: fix ${settingsPath} first: ${loaded.error}`, "error");
				return;
			}
			const settings = loaded.settings;
			const current = modelFor(agent, ctx);

			let chosen = value;
			if (!chosen) {
				if (!ctx.hasUI) {
					say(ctx, `${agent.name}: ${formatChoice(current)} (${sourceLabel[current.source]})`);
					return;
				}
				const defaultLabel = "(default: agent file, else your session's model)";
				const pickedModel = await ctx.ui.select(`Model for ${agent.name} (now: ${formatChoice(current)})`, [defaultLabel, ...knownModels]);
				if (!pickedModel) return;
				chosen = pickedModel === defaultLabel ? "reset" : pickedModel;
			}

			if (chosen === "reset" || chosen === "default") {
				delete settings.models[agent.name];
				writeSettings(settingsPath, settings);
				say(ctx, `${PREFIX}: ${agent.name} is back to ${formatChoice(modelFor(agent, ctx))} (${sourceLabel[modelFor(agent, ctx).source]})`);
				return;
			}

			const spec = expandModelArgument(chosen, current.ref, (id) => ctx.modelRegistry.getProvider(id) !== undefined);
			const { ref } = splitThinking(spec);
			const [provider, ...rest] = ref.split("/");
			const modelId = rest.join("/");
			const exists = modelId ? ctx.modelRegistry.find(provider!, modelId) : ctx.modelRegistry.getAll().find((m) => m.id === ref);
			if (!exists) {
				say(ctx, `${PREFIX}: unknown model "${ref}". Use provider/model (Tab completes), an account such as anthropic-account-2, or reset.`, "warning");
				return;
			}
			if (!ctx.modelRegistry.getProviderAuthStatus(exists.provider).configured) {
				say(ctx, `${PREFIX}: ${exists.provider} is not logged in; log in with /login first`, "warning");
				return;
			}
			// With account pools an agent follows the model's pool, not one account: save the provider form.
			const pool = poolOf(`${exists.provider}/${exists.id}`);
			const { thinking } = splitThinking(spec);
			const saved = pool?.pooled && pool.model ? `${pool.model}${thinking ? `:${thinking}` : ""}` : spec;
			settings.models[agent.name] = saved;
			writeSettings(settingsPath, settings);
			const poolNote = pool?.pooled
				? ` · pool ${pool.pool} (${pool.accounts?.join(", ") || "no account"}): keeps its last usable account; no load balancing${saved !== spec ? `; this selects the pool, not a fixed ${exists.provider}` : ""}`
				: "";
			say(ctx, `${PREFIX}: ${agent.name} now uses ${saved}${poolNote}; its session continues on the next call`);
		},
	});

	pi.registerCommand("agent-reset", {
		description: "Start an agent's session over (the old one is archived): /agent-reset <agent>",
		getArgumentCompletions: (prefix) => {
			const items = knownAgents.filter((a) => a.startsWith(prefix.trim())).map((a) => ({ value: a, label: a }));
			return items.length > 0 ? items : null;
		},
		handler: async (args, ctx) => {
			const name = args.trim();
			const { agents } = discover(ctx);
			if (!name || !agents.has(name)) {
				say(ctx, `usage: /agent-reset <agent>. Agents: ${knownAgents.join(", ") || "none"}`, "warning");
				return;
			}
			const paths = sessionPaths(agentDir, ctx.cwd, name);
			if (countMessages(paths.file) === 0) {
				say(ctx, `${PREFIX}: ${name} has no session yet`);
				return;
			}
			if (ctx.hasUI && !(await ctx.ui.confirm(`Start ${name} over?`, `Its session is archived, not deleted:\n${paths.file}`))) return;
			let release: (() => void) | undefined;
			try {
				release = acquireLock(paths, name);
				const archived = archiveSession(paths, name);
				say(ctx, `${PREFIX}: ${name} starts fresh on its next call. Old session: ${archived}`);
			} catch (error) {
				say(ctx, `${PREFIX}: ${error instanceof Error ? error.message : String(error)}`, "error");
			} finally {
				release?.();
			}
		},
	});
}

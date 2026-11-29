/**
 * Run one task in an agent's own Pi session, in this process (Pi SDK).
 *
 * The session is created like a normal Pi session (same settings, logins and session format), with:
 *   - the agent's session file, reopened every time → the agent remembers its earlier work
 *   - the providers the calling Pi registered (e.g. custom-multi-account-package's accounts
 *     `anthropic-account-2`), copied into the child's model runtime, so any account's model works;
 *     their requests still go through that package (its pools switch accounts when one runs out)
 *   - the account for this run, when `pickModel` chooses one from the model's pool
 *   - the chosen model and thinking level, the agent's tool allowlist and its instructions
 *   - no extensions loaded in the child (its providers come from the parent instead)
 */
import type { Model } from "@earendil-works/pi-ai";
import {
	createAgentSession,
	DefaultResourceLoader,
	ModelRuntime,
	resolveCliModel,
	SessionManager,
	SettingsManager,
	type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { AgentDefinition } from "./agents.ts";
import type { ThinkingLevel } from "./models.ts";
import { countMessages } from "./sessions.ts";
import { mcpFactories } from "./mcp.ts";

/** The parts of Pi's model registry (ctx.modelRegistry) used to copy the caller's providers. */
export interface ParentProviders {
	getRegisteredProviderIds(): readonly string[];
	getRegisteredNativeProvider(id: string): unknown;
	getRegisteredProviderConfig(id: string): unknown;
}

export interface ChildRun {
	cwd: string;
	agentDir: string;
	agent: AgentDefinition;
	task: string;
	/** `provider/model` or a bare id. */
	modelRef: string;
	thinking?: ThinkingLevel;
	sessionFile: string;
	parentProviders: ParentProviders;
	/** Pool-backed search tools made available by the parent extension for the resolved provider. */
	searchTools?: (provider: string) => ToolDefinition[];
	projectTrusted?: boolean;
	signal?: AbortSignal;
	/** Every session event, for the live display. */
	onEvent?: (event: { type: string; [key: string]: any }) => void;
	/** Called once the model is resolved, before the first request. */
	onStart?: (info: { model: string; thinking?: string; priorMessages: number }) => void;
	/**
	 * Called with the agent's session id before the model is resolved. Returns the model to use
	 * instead (`account/model`: an account taken for this run), or undefined to keep `modelRef`.
	 * May throw to refuse the run.
	 */
	pickModel?: (sessionId: string) => string | undefined;
}

export interface ChildResult {
	status: "done" | "failed" | "aborted";
	output: string;
	error?: string;
	model: string;
	thinking?: string;
	priorMessages: number;
}

type Runtime = Awaited<ReturnType<typeof ModelRuntime.create>>;

/** Register the caller's extension providers in the child runtime (native first, else config). */
export function copyProviders(runtime: Pick<Runtime, "registerNativeProvider" | "registerProvider">, parent: ParentProviders): string[] {
	const copied: string[] = [];
	for (const id of new Set(parent.getRegisteredProviderIds())) {
		const native = parent.getRegisteredNativeProvider(id);
		const config = native ? undefined : parent.getRegisteredProviderConfig(id);
		if (native) runtime.registerNativeProvider(native as never);
		else if (config) runtime.registerProvider(id, config as never);
		else continue;
		copied.push(id);
	}
	return copied;
}

export async function runChild(run: ChildRun): Promise<ChildResult> {
	const priorMessages = countMessages(run.sessionFile);
	const sessionManager = SessionManager.open(run.sessionFile, undefined, run.cwd);
	const modelRef = run.pickModel?.(sessionManager.getSessionId()) ?? run.modelRef;

	const runtime = await ModelRuntime.create();
	copyProviders(runtime, run.parentProviders);
	await runtime.refresh({ allowNetwork: false });

	const resolved = resolveCliModel({
		cliModel: modelRef,
		...(run.thinking ? { cliThinking: run.thinking } : {}),
		modelRuntime: runtime,
	});
	if (resolved.error || !resolved.model) throw new Error(resolved.error ?? `model "${modelRef}" not found`);
	const model = resolved.model as Model<any>;
	const modelName = `${model.provider}/${model.id}`;
	if (!runtime.getProviderAuthStatus(model.provider).configured) {
		throw new Error(`${model.provider} is not logged in (model ${modelName}); log in with /login or choose another model with /agent-model`);
	}
	const thinking = (run.thinking ?? resolved.thinkingLevel) as ThinkingLevel | undefined;
	// An explicit agent tools: list is an allowlist. Never grant network search behind its back.
	const searchTools = (run.searchTools?.(model.provider) ?? []).filter((tool) =>
		!run.agent.tools || run.agent.tools.includes(tool.name));

	const settingsManager = SettingsManager.create(run.cwd, run.agentDir, { projectTrusted: run.projectTrusted });
	const resourceLoader = new DefaultResourceLoader({
		cwd: run.cwd,
		agentDir: run.agentDir,
		settingsManager,
		noExtensions: true,
		extensionFactories: run.agent.mcp?.length
			? await mcpFactories(run.agent.mcp, run.agentDir, run.cwd, run.projectTrusted === true)
			: [],
		noSkills: true,
		noPromptTemplates: true,
		noThemes: true,
		appendSystemPrompt: run.agent.instructions ? [run.agent.instructions] : [],
	});
	await resourceLoader.reload();

	// Pi records the model of a new session, but not a different model given when an existing one
	// is reopened. Record the change, so the file opened with `pi --session` resumes on this model.
	const lastModel = [...sessionManager.getEntries()].reverse().find((e) => e.type === "model_change") as
		| { provider?: string; modelId?: string }
		| undefined;
	if (lastModel && (lastModel.provider !== model.provider || lastModel.modelId !== model.id)) {
		sessionManager.appendModelChange(model.provider, model.id);
	}
	const { session } = await createAgentSession({
		cwd: run.cwd,
		agentDir: run.agentDir,
		modelRuntime: runtime,
		model,
		...(thinking ? { thinkingLevel: thinking } : {}),
		...(run.agent.tools ? { tools: [...run.agent.tools, ...searchTools.map((tool) => tool.name), ...(run.agent.mcp?.length
			? ["codemode", "tool_search", ...run.agent.mcp.map(name => `mcp__${name.replace(/-/g, "_")}__*`)]
			: [])] } : searchTools.length ? { tools: searchTools.map((tool) => `+${tool.name}`) } : {}),
		customTools: searchTools,
		resourceLoader,
		sessionManager,
		settingsManager,
		sessionStartEvent: { type: "session_start", reason: "startup" },
	});

	const unsubscribe = session.subscribe((event) => run.onEvent?.(event as never));
	const abort = () => void session.abort();
	try {
		await session.bindExtensions({ mode: "print" });
		run.onStart?.({ model: modelName, ...(session.thinkingLevel ? { thinking: session.thinkingLevel } : {}), priorMessages });
		if (run.signal?.aborted) throw new Error("aborted before start");
		run.signal?.addEventListener("abort", abort, { once: true });
		await session.prompt(run.task);

		const last = [...session.messages].reverse().find((m) => m.role === "assistant") as
			| { stopReason?: string; errorMessage?: string }
			| undefined;
		const output = session.getLastAssistantText() ?? "";
		const base = { output, model: modelName, ...(session.thinkingLevel ? { thinking: session.thinkingLevel } : {}), priorMessages };
		if (run.signal?.aborted || last?.stopReason === "aborted") return { ...base, status: "aborted", error: "aborted" };
		if (last?.stopReason === "error") return { ...base, status: "failed", error: last.errorMessage ?? "the model returned an error" };
		return { ...base, status: "done" };
	} finally {
		run.signal?.removeEventListener("abort", abort);
		unsubscribe();
		try {
			await session.extensionRunner?.emit({ type: "session_shutdown", reason: "quit" });
		} finally {
			session.dispose();
		}
	}
}

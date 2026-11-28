/**
 * Agent definitions: markdown files with YAML frontmatter, the body being the agent's instructions.
 *
 *   ---
 *   name: researcher
 *   description: Researches a question and reports with sources
 *   model: anthropic-account-2/claude-opus-4-8     # optional; default: the calling session's model
 *   thinking: high                                 # optional
 *   tools: read, grep, find, ls                    # optional allowlist; default: Pi's default tools
 *   ---
 *   You are a researcher. …
 *
 * Lookup, lowest to highest priority: this package's agents/, ~/.pi/agent/agents/, and the project's
 * .pi/agents/ (only for a trusted project). A later definition with the same name wins.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseFrontmatter } from "@earendil-works/pi-coding-agent";
import { isThinkingLevel, type ThinkingLevel } from "./models.ts";

export type AgentSource = "package" | "user" | "project";

export interface AgentDefinition {
	name: string;
	description: string;
	/** `provider/model[:thinking]`, or a bare model id. */
	model?: string;
	thinking?: ThinkingLevel;
	tools?: string[];
	/** Explicit MCP server allowlist; omitted means no MCP. */
	mcp?: string[];
	/** Appended to Pi's system prompt for this agent. */
	instructions: string;
	source: AgentSource;
	filePath: string;
}

/** Agent names are also file names (its session), so keep them simple. */
export const AGENT_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/i;

type Frontmatter = { name?: unknown; description?: unknown; model?: unknown; thinking?: unknown; tools?: unknown; mcp?: unknown };

/** `tools: read, bash` and `tools: [read, bash]` are both valid YAML; accept either. */
function toolList(value: unknown): string[] | undefined {
	const raw = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [];
	const tools = raw.filter((t): t is string => typeof t === "string").map((t) => t.trim()).filter(Boolean);
	return tools.length > 0 ? tools : undefined;
}

export function parseAgent(content: string, filePath: string, source: AgentSource): AgentDefinition | { error: string } {
	let frontmatter: Frontmatter;
	let body: string;
	try {
		({ frontmatter, body } = parseFrontmatter<Frontmatter>(content.replace(/^\uFEFF/, "")));
	} catch (error) {
		return { error: `${filePath}: invalid frontmatter (${error instanceof Error ? error.message : String(error)})` };
	}
	const { name, description } = frontmatter;
	if (typeof name !== "string" || !AGENT_NAME.test(name)) return { error: `${filePath}: "name" must be letters, digits, - or _` };
	if (typeof description !== "string" || !description.trim()) return { error: `${filePath}: "description" is required` };
	if (frontmatter.model !== undefined && (typeof frontmatter.model !== "string" || !frontmatter.model.trim())) {
		return { error: `${filePath}: "model" must be text like provider/model` };
	}
	if (frontmatter.thinking !== undefined && !isThinkingLevel(frontmatter.thinking)) {
		return { error: `${filePath}: "thinking" must be off, minimal, low, medium, high, xhigh or max` };
	}
	if (frontmatter.mcp !== undefined && (!Array.isArray(frontmatter.mcp) || frontmatter.mcp.some((v) => typeof v !== "string" || !/^[a-zA-Z0-9_-]+$/.test(v)))) {
		return { error: `${filePath}: "mcp" must be an array of server names` };
	}
	return {
		name,
		description: description.trim(),
		...(typeof frontmatter.model === "string" ? { model: frontmatter.model.trim() } : {}),
		...(isThinkingLevel(frontmatter.thinking) ? { thinking: frontmatter.thinking } : {}),
		...(toolList(frontmatter.tools) ? { tools: toolList(frontmatter.tools) } : {}),
		...(Array.isArray(frontmatter.mcp) ? { mcp: [...new Set(frontmatter.mcp as string[])] } : {}),
		instructions: body.trim(),
		source,
		filePath,
	};
}

export function loadAgentsFromDir(dir: string, source: AgentSource): { agents: AgentDefinition[]; errors: string[] } {
	const agents: AgentDefinition[] = [];
	const errors: string[] = [];
	let names: string[];
	try {
		names = readdirSync(dir, { withFileTypes: true })
			.filter((e) => (e.isFile() || e.isSymbolicLink()) && e.name.endsWith(".md"))
			.map((e) => e.name)
			.sort();
	} catch {
		return { agents, errors }; // missing directory: no agents
	}
	for (const name of names) {
		const filePath = join(dir, name);
		let content: string;
		try {
			content = readFileSync(filePath, "utf8");
		} catch (error) {
			errors.push(`${filePath}: ${error instanceof Error ? error.message : String(error)}`);
			continue;
		}
		const parsed = parseAgent(content, filePath, source);
		if ("error" in parsed) errors.push(parsed.error);
		else agents.push(parsed);
	}
	return { agents, errors };
}

export interface AgentDirs {
	packageDir?: string;
	userDir?: string;
	/** Only pass it for a trusted project: project agents are repo-controlled prompts. */
	projectDir?: string;
}

export function discoverAgents(dirs: AgentDirs): { agents: Map<string, AgentDefinition>; errors: string[] } {
	const agents = new Map<string, AgentDefinition>();
	const errors: string[] = [];
	const layers: Array<[string | undefined, AgentSource]> = [
		[dirs.packageDir, "package"],
		[dirs.userDir, "user"],
		[dirs.projectDir, "project"],
	];
	for (const [dir, source] of layers) {
		if (!dir) continue;
		const loaded = loadAgentsFromDir(dir, source);
		errors.push(...loaded.errors);
		for (const agent of loaded.agents) agents.set(agent.name, agent);
	}
	return { agents, errors };
}

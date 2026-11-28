import { createMcpExtension, createCodemodeExtension, createToolSearchExtension } from "@earendil-works/pi-coding-agent";

export function selectServers<T extends { name: string; config: { enabled?: boolean } }>(servers: T[], names: string[]): T[] {
	return names.map(name => {
		const entry = servers.find(s => s.name === name);
		if (!entry) throw new Error(`MCP server "${name}" is not configured in mcp.json`);
		if (entry.config.enabled === false) throw new Error(`MCP server "${name}" is disabled`);
		return entry;
	});
}

export async function mcpFactories(names: string[], agentDir: string, cwd: string, projectTrusted: boolean) {
	// Pi 1.6 does not publicly export its config loader. Resolve relative to its exported entry,
	// so project trust, env expansion, overrides and config validation remain Pi's own logic.
	const moduleUrl = new URL("./extensions/mcp/config.js", import.meta.resolve("@earendil-works/pi-coding-agent"));
	const { loadMcpConfig } = await import(moduleUrl.href);
	const loaded = loadMcpConfig({ agentDir, cwd, projectTrusted });
	if (loaded.errors.length) throw new Error(`Invalid MCP configuration: ${loaded.errors.join("; ")}`);
	const servers = selectServers(loaded.servers, names);
	return [createCodemodeExtension({ mode: "on" }), createToolSearchExtension(), createMcpExtension({
		loadConfig: () => ({ ...loaded, servers }), startupWaitMs: 30000,
	})];
}

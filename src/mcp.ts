import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { createMcpExtension, createCodemodeExtension, createToolSearchExtension } from "@earendil-works/pi-coding-agent";

const PI_PACKAGE = "@earendil-works/pi-coding-agent";

/**
 * URL of Pi's entry module. A git/npm-installed package has no node_modules of its own: Pi's loader
 * aliases static imports, but not import.meta.resolve. Fall back to the running Pi CLI's package.
 */
export function piEntryUrl(resolveEntry: () => string = () => import.meta.resolve(PI_PACKAGE), cliPath = process.argv[1]): string {
	try {
		return resolveEntry();
	} catch {
		// not resolvable from this package; find the running Pi instead
	}
	if (cliPath && existsSync(cliPath)) {
		let dir = dirname(realpathSync(cliPath));
		for (;;) {
			const pkgFile = join(dir, "package.json");
			if (existsSync(pkgFile)) {
				try {
					const pkg = JSON.parse(readFileSync(pkgFile, "utf8"));
					if (pkg.name === PI_PACKAGE) {
						const entry = join(dir, pkg.main ?? "dist/index.js");
						if (existsSync(entry)) return pathToFileURL(entry).href;
					}
				} catch {
					// unreadable package.json: keep walking up
				}
			}
			const parent = dirname(dir);
			if (parent === dir) break;
			dir = parent;
		}
	}
	throw new Error(`Cannot locate ${PI_PACKAGE} to load Pi's MCP config`);
}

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
	const moduleUrl = new URL("./extensions/mcp/config.js", piEntryUrl());
	const { loadMcpConfig } = await import(moduleUrl.href);
	const loaded = loadMcpConfig({ agentDir, cwd, projectTrusted });
	if (loaded.errors.length) throw new Error(`Invalid MCP configuration: ${loaded.errors.join("; ")}`);
	const servers = selectServers(loaded.servers, names);
	return [createCodemodeExtension({ mode: "on" }), createToolSearchExtension(), createMcpExtension({
		loadConfig: () => ({ ...loaded, servers }), startupWaitMs: 30000,
	})];
}

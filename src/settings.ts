/**
 * Saved per-agent model choices, `<Pi config dir>/subagent-package.json`:
 *
 *   { "models": { "researcher": "anthropic-account-2/claude-opus-4-8:high" } }
 *
 * Written by /agent-model. A missing or broken file reads as empty (the error is reported).
 */
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface Settings {
	models: Record<string, string>;
}

export function readSettings(path: string): { settings: Settings; error?: string } {
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return { settings: { models: {} } };
		return { settings: { models: {} }, error: `cannot read ${path}: ${(error as Error).message}` };
	}
	try {
		const raw = JSON.parse(text.replace(/^\uFEFF/, ""));
		const models: Record<string, string> = {};
		if (raw?.models && typeof raw.models === "object" && !Array.isArray(raw.models)) {
			for (const [agent, model] of Object.entries(raw.models)) {
				if (typeof model === "string" && model.trim()) models[agent] = model.trim();
			}
		}
		return { settings: { models } };
	} catch (error) {
		return { settings: { models: {} }, error: `${path} is not valid JSON: ${(error as Error).message}` };
	}
}

/** Replace the whole file at once so a reader never sees it half-written. */
export function writeSettings(path: string, settings: Settings): void {
	mkdirSync(dirname(path), { recursive: true });
	const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
	writeFileSync(tmp, `${JSON.stringify(settings, null, 2)}\n`);
	try {
		renameSync(tmp, path);
	} catch (error) {
		try {
			unlinkSync(tmp);
		} catch {
			// ignore
		}
		throw error;
	}
}

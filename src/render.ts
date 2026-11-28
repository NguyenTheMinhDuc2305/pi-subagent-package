/**
 * Text of the subagent tool row, Claude Code style:
 *
 *   ⏳ researcher · anthropic-account-2/claude-opus-4-8 · pool anthropic · continues (12 earlier messages)
 *      ⇄ anthropic-account-2 → anthropic-account-3 (rate_limit (429))
 *      → $ npm test
 *      → read src/app.ts:1-40
 *      "The failing test comes from …"
 *      3 turns ↑12k ↓1.2k
 *
 * Collapsed shows the last few steps; expanded (Ctrl+O) shows the task, every step and the answer.
 * Pure apart from the colour callbacks.
 */
import { formatUsage, type RunView } from "./progress.ts";

export interface Paint {
	fg(color: "accent" | "muted" | "dim" | "success" | "error" | "warning" | "toolTitle" | "toolOutput", text: string): string;
	bold(text: string): string;
}

export const COLLAPSED_STEPS = 6;

const icon = (run: RunView, p: Paint) => {
	switch (run.status) {
		case "pending":
			return p.fg("muted", "…");
		case "running":
			return p.fg("warning", "⏳");
		case "done":
			return p.fg("success", "✓");
		default:
			return p.fg("error", "✗");
	}
};

const preview = (text: string, lines: number) => text.split("\n").slice(0, lines).join("\n   ");

export function renderRun(run: RunView, expanded: boolean, p: Paint): string {
	const memory = run.status === "pending" ? "" : run.priorMessages > 0 ? ` · continues (${run.priorMessages} earlier messages)` : " · new session";
	const pool = run.pool ? ` · pool ${run.pool}` : "";
	const head = `${icon(run, p)} ${p.fg("accent", p.bold(run.agent))}${run.model ? p.fg("muted", ` · ${run.model}${run.thinking && run.thinking !== "off" ? `:${run.thinking}` : ""}`) : ""}${p.fg("dim", `${pool}${memory}`)}`;
	const lines = [head];
	if (expanded) lines.push(`   ${p.fg("dim", `task: ${run.task}`)}`);
	for (const change of run.switches ?? []) lines.push(`   ${p.fg("warning", `⇄ ${change}`)}`);

	const steps = expanded ? run.items : run.items.slice(-COLLAPSED_STEPS);
	const hidden = run.items.length - steps.length;
	if (hidden > 0) lines.push(`   ${p.fg("muted", `… ${hidden} earlier step${hidden === 1 ? "" : "s"}`)}`);
	for (const item of steps) {
		if (item.kind === "tool") lines.push(`   ${p.fg("muted", "→")} ${p.fg("toolOutput", item.summary)}`);
		else lines.push(`   ${p.fg("toolOutput", preview(item.text, expanded ? 1000 : 2))}`);
	}
	if (run.status === "pending") lines.push(`   ${p.fg("muted", "waiting for a free slot")}`);
	if (run.error && run.status !== "done") lines.push(`   ${p.fg("error", run.error)}`);
	if (run.usage.turns > 0 || run.status !== "pending") {
		const tail = [formatUsage(run.usage), expanded && run.sessionFile ? `session: ${run.sessionFile}` : ""].filter(Boolean).join(" · ");
		lines.push(`   ${p.fg("dim", tail)}`);
	}
	return lines.join("\n");
}

export function renderRuns(runs: readonly RunView[], expanded: boolean, p: Paint): string {
	const body = runs.map((r) => renderRun(r, expanded, p)).join("\n");
	const collapsible = !expanded && runs.some((r) => r.items.length > COLLAPSED_STEPS || r.task.length > 0);
	return collapsible ? `${body}\n${p.fg("muted", "(Ctrl+O to expand)")}` : body;
}

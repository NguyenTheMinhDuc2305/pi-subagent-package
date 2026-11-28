/**
 * Which model (and so which account) an agent runs on. Pure.
 *
 * A model is written `provider/model[:thinking]`. The provider can be an account registered by
 * custom-multi-account-package (`anthropic-account-2/claude-opus-4-8`), so choosing a model for an
 * agent is also choosing its account.
 *
 * Priority, strongest first:
 *   1. call     the `model` given to one subagent call
 *   2. override set with /agent-model (saved, applies to every later call)
 *   3. agent    the agent file's `model:`
 *   4. parent   the calling session's current model and thinking level
 */

export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];
export const isThinkingLevel = (value: unknown): value is ThinkingLevel => THINKING_LEVELS.includes(value as ThinkingLevel);

export type ModelSource = "call" | "override" | "agent" | "parent";

export interface ModelChoice {
	/** `provider/model` or a bare model id; undefined only when nothing is known (no parent model). */
	ref?: string;
	thinking?: ThinkingLevel;
	source: ModelSource;
}

/** `anthropic/claude-opus-4-8:high` → { ref: "anthropic/claude-opus-4-8", thinking: "high" }. */
export function splitThinking(spec: string): { ref: string; thinking?: ThinkingLevel } {
	const text = spec.trim();
	const i = text.lastIndexOf(":");
	if (i > 0) {
		const level = text.slice(i + 1);
		if (isThinkingLevel(level)) return { ref: text.slice(0, i), thinking: level };
	}
	return { ref: text };
}

export interface ChooseModelInput {
	call?: string;
	override?: string;
	agentModel?: string;
	agentThinking?: ThinkingLevel;
	/** `provider/model` of the calling session. */
	parentModel?: string;
	parentThinking?: ThinkingLevel;
}

export function chooseModel(input: ChooseModelInput): ModelChoice {
	const pick = (spec: string, source: ModelSource): ModelChoice => {
		const { ref, thinking } = splitThinking(spec);
		return { ref, source, ...((thinking ?? input.agentThinking) ? { thinking: thinking ?? input.agentThinking } : {}) };
	};
	if (input.call?.trim()) return pick(input.call, "call");
	if (input.override?.trim()) return pick(input.override, "override");
	if (input.agentModel?.trim()) return pick(input.agentModel, "agent");
	// Same model as the caller: also its thinking level, unless the agent file sets one.
	const thinking = input.agentThinking ?? input.parentThinking;
	return { ...(input.parentModel ? { ref: input.parentModel } : {}), ...(thinking ? { thinking } : {}), source: "parent" };
}

/** "anthropic-account-2/claude-opus-4-8:high" for display and for saving. */
export function formatChoice(choice: Pick<ModelChoice, "ref" | "thinking">): string {
	return `${choice.ref ?? "(no model)"}${choice.thinking ? `:${choice.thinking}` : ""}`;
}

/**
 * What `/agent-model <agent> <value>` means. A value without "/" that names a provider switches
 * only the account (provider) and keeps the agent's current model id, like /switch-account:
 * `anthropic-account-2` + current `anthropic/claude-opus-4-8` → `anthropic-account-2/claude-opus-4-8`.
 */
export function expandModelArgument(value: string, current: string | undefined, isProvider: (id: string) => boolean): string {
	const { ref, thinking } = splitThinking(value);
	if (ref.includes("/") || !isProvider(ref) || !current) return value.trim();
	const modelId = splitThinking(current).ref.split("/").slice(1).join("/");
	if (!modelId) return value.trim();
	return `${ref}/${modelId}${thinking ? `:${thinking}` : ""}`;
}

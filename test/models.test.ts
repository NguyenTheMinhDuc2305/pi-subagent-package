import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { chooseModel, expandModelArgument, formatChoice, splitThinking } from "../src/models.ts";
import { readSettings, writeSettings } from "../src/settings.ts";

test("a thinking suffix is split off only when it is a real level", () => {
	assert.deepEqual(splitThinking("anthropic/claude-opus-4-8:high"), { ref: "anthropic/claude-opus-4-8", thinking: "high" });
	assert.deepEqual(splitThinking(" openai-codex/gpt-6-luna "), { ref: "openai-codex/gpt-6-luna" });
	assert.deepEqual(splitThinking("ollama/llama3:8b"), { ref: "ollama/llama3:8b" }, "a model tag is not a thinking level");
});

test("priority: this call, then /agent-model, then the agent file, then the caller's model", () => {
	const base = { parentModel: "anthropic/claude-opus-4-8", parentThinking: "medium" as const };
	assert.deepEqual(chooseModel({ ...base, call: "x/a:low", override: "y/b", agentModel: "z/c" }), { ref: "x/a", thinking: "low", source: "call" });
	assert.deepEqual(chooseModel({ ...base, override: "anthropic-account-2/claude-opus-4-8", agentModel: "z/c" }), {
		ref: "anthropic-account-2/claude-opus-4-8",
		source: "override",
	});
	assert.deepEqual(chooseModel({ ...base, agentModel: "z/c", agentThinking: "high" }), { ref: "z/c", thinking: "high", source: "agent" });
	assert.deepEqual(chooseModel(base), { ref: "anthropic/claude-opus-4-8", thinking: "medium", source: "parent" });
	assert.deepEqual(chooseModel({ ...base, agentThinking: "low" }), { ref: "anthropic/claude-opus-4-8", thinking: "low", source: "parent" });
	assert.deepEqual(chooseModel({}), { source: "parent" }, "no model anywhere");
	assert.equal(formatChoice({ ref: "a/b", thinking: "high" }), "a/b:high");
});

test("an account name alone keeps the agent's model id, like /switch-account", () => {
	const isProvider = (id: string) => ["anthropic", "anthropic-account-2"].includes(id);
	assert.equal(expandModelArgument("anthropic-account-2", "anthropic/claude-opus-4-8", isProvider), "anthropic-account-2/claude-opus-4-8");
	assert.equal(expandModelArgument("anthropic-account-2:high", "anthropic/claude-opus-4-8:low", isProvider), "anthropic-account-2/claude-opus-4-8:high");
	assert.equal(expandModelArgument("openai-codex/gpt-6-luna", "anthropic/x", isProvider), "openai-codex/gpt-6-luna");
	assert.equal(expandModelArgument("claude-opus-4-8", "anthropic/x", isProvider), "claude-opus-4-8", "a bare model id stays as it is");
	assert.equal(expandModelArgument("anthropic-account-2", undefined, isProvider), "anthropic-account-2");
});

test("saved model choices round-trip; a broken file is reported and reads as empty", () => {
	const dir = mkdtempSync(join(tmpdir(), "subagent-settings-"));
	const path = join(dir, "subagent-package.json");
	try {
		assert.deepEqual(readSettings(path), { settings: { models: {} } });
		writeSettings(path, { models: { researcher: "anthropic-account-2/claude-opus-4-8:high" } });
		assert.deepEqual(readSettings(path).settings.models, { researcher: "anthropic-account-2/claude-opus-4-8:high" });
		assert.match(readFileSync(path, "utf8"), /"researcher"/);
		writeFileSync(path, "\uFEFF{ broken");
		const broken = readSettings(path);
		assert.match(broken.error ?? "", /not valid JSON/);
		assert.deepEqual(broken.settings.models, {});
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

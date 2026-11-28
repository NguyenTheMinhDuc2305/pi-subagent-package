import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { discoverAgents, loadAgentsFromDir, parseAgent } from "../src/agents.ts";

const agent = (fields: string, body = "Do things.") => `---\n${fields}\n---\n${body}\n`;

test("an agent file gives name, description, model, thinking, tools and instructions", () => {
	const parsed = parseAgent(
		agent("name: researcher\ndescription: Researches\nmodel: anthropic-account-2/claude-opus-4-8\nthinking: high\ntools: read, grep", "Be thorough."),
		"/x/researcher.md",
		"user",
	);
	assert.ok(!("error" in parsed));
	assert.deepEqual(
		{ ...parsed, filePath: undefined },
		{
			name: "researcher",
			description: "Researches",
			model: "anthropic-account-2/claude-opus-4-8",
			thinking: "high",
			tools: ["read", "grep"],
			instructions: "Be thorough.",
			source: "user",
			filePath: undefined,
		},
	);
	const yamlList = parseAgent(agent("name: a\ndescription: d\ntools: [read, bash]"), "/x/a.md", "user");
	assert.ok(!("error" in yamlList) && yamlList.tools?.join() === "read,bash");
});

test("bad agent files are reported, not loaded", () => {
	const bad = (fields: string) => {
		const r = parseAgent(agent(fields), "/x/bad.md", "user");
		return "error" in r ? r.error : "loaded";
	};
	assert.match(bad("description: d"), /"name"/);
	assert.match(bad("name: has space\ndescription: d"), /"name"/);
	assert.match(bad("name: a"), /"description"/);
	assert.match(bad("name: a\ndescription: d\nthinking: extreme"), /"thinking"/);
});

test("user agents override package agents, project agents override both", () => {
	const root = mkdtempSync(join(tmpdir(), "subagent-agents-"));
	try {
		const dir = (name: string) => {
			const d = join(root, name);
			mkdirSync(d);
			return d;
		};
		const pkg = dir("pkg");
		const user = dir("user");
		const project = dir("project");
		writeFileSync(join(pkg, "scout.md"), agent("name: scout\ndescription: package scout"));
		writeFileSync(join(pkg, "worker.md"), agent("name: worker\ndescription: package worker"));
		writeFileSync(join(user, "scout.md"), agent("name: scout\ndescription: user scout"));
		writeFileSync(join(user, "broken.md"), "no frontmatter");
		writeFileSync(join(project, "worker.md"), agent("name: worker\ndescription: project worker"));
		writeFileSync(join(project, "notes.txt"), "ignored");

		const all = discoverAgents({ packageDir: pkg, userDir: user, projectDir: project });
		assert.equal(all.agents.get("scout")?.description, "user scout");
		assert.equal(all.agents.get("worker")?.description, "project worker");
		assert.equal(all.errors.length, 1, "the broken file is reported");

		const untrusted = discoverAgents({ packageDir: pkg, userDir: user });
		assert.equal(untrusted.agents.get("worker")?.source, "package", "without a trusted project, project agents are not used");
		assert.deepEqual(loadAgentsFromDir(join(root, "missing"), "user"), { agents: [], errors: [] });
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("the shipped agents are valid", () => {
	const dir = fileURLToPath(new URL("../agents/", import.meta.url));
	const { agents, errors } = discoverAgents({ packageDir: dir });
	assert.deepEqual(errors, []);
	assert.deepEqual([...agents.keys()].sort(), ["browser", "reviewer", "scout", "worker"]);
	for (const a of agents.values()) assert.equal(a.model, undefined, `${a.name} follows the caller's model by default`);
	assert.deepEqual(agents.get("browser")?.mcp, ["browsermcp"]);
	assert.deepEqual(agents.get("browser")?.tools, ["read"]);
	assert.equal(agents.get("browser")?.source, "package");
	for (const name of ["scout", "worker", "reviewer"]) assert.equal(agents.get(name)?.mcp, undefined);
});

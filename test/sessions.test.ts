import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { acquireLock, archiveSession, countMessages, projectKey, sessionPaths } from "../src/sessions.ts";

const temp = () => mkdtempSync(join(tmpdir(), "subagent-sessions-"));

test("one session file per agent and project, in the Pi config folder", () => {
	const a = sessionPaths("/cfg", "/work/my project", "researcher");
	const b = sessionPaths("/cfg", "/other/my project", "researcher");
	assert.match(a.file.replace(/\\/g, "/"), /^\/cfg\/subagent-sessions\/my_project-[0-9a-f]{10}\/researcher\.jsonl$/);
	assert.notEqual(a.dir, b.dir, "same folder name, different projects");
	assert.equal(projectKey("/work/my project"), projectKey("/work/my project/"));
});

test("conversation messages are counted; the recorded system prompt and a torn last line are not", () => {
	const dir = temp();
	try {
		const file = join(dir, "a.jsonl");
		assert.equal(countMessages(file), 0);
		const msg = (role: string) => JSON.stringify({ type: "message", message: { role } });
		writeFileSync(file, ['{"type":"session"}', msg("system"), msg("user"), '{"type":"model_change"}', msg("assistant"), msg("toolResult"), '{"type":"mess'].join("\n"));
		assert.equal(countMessages(file), 3);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("reset archives the session instead of deleting it", () => {
	const dir = temp();
	try {
		const paths = sessionPaths(dir, "/p", "scout");
		assert.equal(archiveSession(paths, "scout"), undefined, "nothing to archive yet");
		mkdirSync(paths.dir, { recursive: true });
		writeFileSync(paths.file, '{"type":"message"}\n');
		const archived = archiveSession(paths, "scout", new Date("2030-01-02T03:04:05Z"))!;
		assert.ok(!existsSync(paths.file));
		assert.ok(existsSync(archived));
		assert.deepEqual(readdirSync(paths.archiveDir), ["scout.2030-01-02T03-04-05-000Z.jsonl"]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("one run per agent at a time; a lock left by a dead process is taken over", () => {
	const dir = temp();
	try {
		const paths = sessionPaths(dir, "/p", "worker");
		const release = acquireLock(paths, "worker");
		assert.throws(() => acquireLock(paths, "worker"), /already running/);
		release();
		const again = acquireLock(paths, "worker");
		again();
		writeFileSync(paths.lockFile, JSON.stringify({ pid: 999_999_999 }));
		const takeover = acquireLock(paths, "worker");
		takeover();
		assert.ok(!existsSync(paths.lockFile));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a lock of this process whose run has ended (e.g. not released after /reload) is taken over; a live one is not", () => {
	const dir = temp();
	try {
		const paths = sessionPaths(dir, "/p", "solver");
		const live = acquireLock(paths, "solver");
		assert.throws(() => acquireLock(paths, "solver"), /already running \(process \d+\)/, "a run of this process still holds it");
		live();
		// A run ended without releasing: its file names this process, but no run holds it.
		writeFileSync(paths.lockFile, JSON.stringify({ pid: process.pid, startedAt: "2026-11-30T11:31:38.304Z" }));
		const taken = acquireLock(paths, "solver");
		assert.throws(() => acquireLock(paths, "solver"), /already running/);
		taken();
		assert.ok(!existsSync(paths.lockFile));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

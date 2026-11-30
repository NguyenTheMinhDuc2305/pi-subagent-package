/**
 * Where each agent's session lives, and the lock that keeps two runs out of one session.
 *
 * Every agent has ONE session per project, reused by every call, so the agent remembers what it
 * did before (that is what "resume" means here). The file is an ordinary Pi session:
 *
 *   <Pi config dir>/subagent-sessions/<project>-<hash>/<agent>.jsonl
 *   <Pi config dir>/subagent-sessions/<project>-<hash>/archive/<agent>.<time>.jsonl   (after a reset)
 *
 * Open one yourself with `pi --session <file>`.
 */
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from "node:fs";
import { basename, join, resolve } from "node:path";

export interface SessionPaths {
	dir: string;
	file: string;
	archiveDir: string;
	lockFile: string;
}

/** Stable folder name for a project: readable name plus a hash of its full path. */
export function projectKey(cwd: string): string {
	const full = resolve(cwd);
	const normalized = process.platform === "win32" ? full.toLowerCase() : full;
	const hash = createHash("sha256").update(normalized).digest("hex").slice(0, 10);
	const name = basename(full).replace(/[^\w.-]+/g, "_").slice(0, 40) || "root";
	return `${name}-${hash}`;
}

export function sessionPaths(agentDir: string, cwd: string, agent: string): SessionPaths {
	const dir = join(agentDir, "subagent-sessions", projectKey(cwd));
	return { dir, file: join(dir, `${agent}.jsonl`), archiveDir: join(dir, "archive"), lockFile: join(dir, `${agent}.lock`) };
}

/** Move the agent's session aside so the next call starts fresh. Returns the archived path. */
export function archiveSession(paths: SessionPaths, agent: string, now = new Date()): string | undefined {
	if (!existsSync(paths.file)) return undefined;
	mkdirSync(paths.archiveDir, { recursive: true });
	const target = join(paths.archiveDir, `${agent}.${now.toISOString().replace(/[:.]/g, "-")}.jsonl`);
	renameSync(paths.file, target);
	return target;
}

const CONVERSATION_ROLES = new Set(["user", "assistant", "toolResult"]);

/**
 * Number of conversation messages already in a session file (0 when it does not exist). Pi also
 * records the system prompt as a message entry; it is not part of the conversation.
 */
export function countMessages(file: string): number {
	let text: string;
	try {
		text = readFileSync(file, "utf8");
	} catch {
		return 0;
	}
	let n = 0;
	for (const line of text.split("\n")) {
		if (!line.trim()) continue;
		try {
			const entry = JSON.parse(line);
			if (entry?.type === "message" && CONVERSATION_ROLES.has(entry.message?.role)) n++;
		} catch {
			// a torn last line (crash while writing): ignore it
		}
	}
	return n;
}

/**
 * Lock files held by runs of this process. Kept on globalThis so it is shared by every copy of this
 * module: /reload loads the extension again, and a lock taken before the reload must still count.
 * A lock of this process that is not in the set was left behind by a run that ended without
 * releasing it, and is taken over.
 */
const HELD: Set<string> = ((globalThis as Record<symbol, unknown>)[Symbol.for("pi-subagent-package.heldLocks")] ??= new Set<string>()) as Set<string>;

function isAlive(pid: number): boolean {
	if (pid === process.pid) return true;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

/**
 * Take the agent's lock: one run per session at a time, across Pi processes too. A lock left by a
 * process that has died, or by a run of this process that has ended, is taken over. Returns a
 * release function; throws when the agent is busy.
 */
export function acquireLock(paths: SessionPaths, agent: string): () => void {
	mkdirSync(paths.dir, { recursive: true });
	const body = `${JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() })}\n`;
	for (let attempt = 0; attempt < 2; attempt++) {
		try {
			const fd = openSync(paths.lockFile, "wx");
			writeSync(fd, body);
			closeSync(fd);
			const key = resolve(paths.lockFile);
			HELD.add(key);
			return () => {
				HELD.delete(key);
				try {
					unlinkSync(paths.lockFile);
				} catch {
					// already gone
				}
			};
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
			let holder: { pid?: number } = {};
			try {
				holder = JSON.parse(readFileSync(paths.lockFile, "utf8"));
			} catch {
				// unreadable lock: treat as stale
			}
			const mineButEnded = holder.pid === process.pid && !HELD.has(resolve(paths.lockFile));
			if (typeof holder.pid === "number" && isAlive(holder.pid) && !mineButEnded) {
				throw new Error(`agent "${agent}" is already running (process ${holder.pid}); wait for it to finish`);
			}
			try {
				unlinkSync(paths.lockFile); // stale: its process is gone
			} catch {
				// someone else removed it; retry
			}
		}
	}
	throw new Error(`could not lock agent "${agent}"`);
}

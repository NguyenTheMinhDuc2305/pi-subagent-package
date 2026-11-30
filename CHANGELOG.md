# Changelog

## [0.4.2]

- Fixed: after `/reload` (or a session switch) while an agent ran in the background (e.g. started by the competition workflow), the agent kept running on the old extension and its session lock was never released (releasing came after a call that throws once the extension is stale). Every later run of that agent failed with `agent "…" is already running (process N)` until Pi was closed. Now the lock is released first, the calls after it cannot stop that, and agents started by an extension are stopped when Pi reloads or closes (their session keeps what they did and continues on the next call).
- A lock of this Pi process that no running agent holds any more is taken over instead of blocking the agent.
- Test: reloading Pi while an agent runs in the background (reproduced the stuck lock before the fix).

## [0.4.0]

- `subagents:run` pi.events channel: another extension runs an agent directly and gets a structured result (`status`, `output`, `error`, `model`, `pool`, `switches`, `sessionFile`, `priorMessages`), with live progress through `onProgress` and cancellation through `signal`. Same sessions, model/account, MCP and lock as the `subagent` tool (one shared implementation).
- Warning at startup when a project has agents in `.pi/agents/` but is not trusted, instead of ignoring them silently.
- e2e: a probe extension runs an agent through the channel (continued session, pool account, progress), an unknown agent fails cleanly, and the untrusted-project warning.

## [0.3.2]

- Fix MCP config loader resolution for managed installations without a local Pi SDK: fall back to the running Pi CLI package when `import.meta.resolve` cannot resolve the host-provided module.
- Add regression tests for normal resolution, missing local SDK, paths with spaces, malformed metadata and missing CLI paths.
- Add `node scripts/check-managed-install.mjs`: tests a packaged copy without node_modules in an isolated Pi config, without credentials or model calls.
- Browser tab access is still instruction-based, not an enforced ownership boundary.

## [0.3.1]

- Bundle the `browser` agent with `mcp: [browsermcp]`: available immediately after installation without creating a user agents folder. Requires an already configured and enabled BrowserMCP server; no MCP configuration or browser permissions are changed automatically.
- Browser instructions cover direct/indirect MCP discovery, new-tab ownership, cleanup, untrusted page content and stopping on pairing errors.
- Verify bundled agent discovery, MCP opt-in and inclusion in the package archive.

## [0.3.0]

- Explicit per-agent `mcp: [server-name]` allowlist. Uses global and trusted-project MCP config, rejects missing/disabled servers, and excludes unlisted servers.
- Loads MCP, codemode and tool-search SDK integrations, extends tool allowlists for MCP, and emits shutdown before disposing child sessions.
- BrowserMCP live test via production `runChild` succeeded with Anthropic OAuth. Browser tab isolation/cleanup remains the agent/server's responsibility.
- Unit tests for MCP declaration validation and server filtering.

## [0.2.1]

- Updated tool descriptions, commands and README for sticky account failover with custom-multi-account-package 0.3.1+: keep the last usable account even when shared, without load balancing. Account selection logic lives in the multi-account package; update both packages together.
- README explicitly marks load balancing as unresolved design (logic not yet settled) and clarifies that each child is an SDK session, not a new terminal window.
- E2E covers parallel agents sharing an account, failover to the next account even when the parent uses it, and retaining it across Pi restarts after the earlier account recovers.

- Package renamed from `pi-subagent-package` to `custom-pi-subagent-package` (GitHub repository: `pi-subagent-package`); it works with custom-multi-account-package (formerly pi-multiple-account-package). Commands, `subagent-package.json` and the session folder are unchanged.

## [0.2.0]

- With pi-multiple-account-package (0.3.0+): agents follow the account pool of their model instead of one account. Each run takes an account from the pool (its previous one when free, else one nobody uses, else the least used), so agents running side by side get different accounts; when the account runs out mid-run the request moves to a free one. The row and the answer's footer show the account, the pool and any change (`⇄ … → …`). `/agents` shows each agent's pool; `/agent-model <agent> <account>` saves the provider's model (the account is not pinned).
- Without that package nothing changes.
- Fixed: `npm run e2e` looked for the multi-account package in a folder that did not exist; it now finds the sibling folder.

## [0.1.0]

- `subagent` tool: delegate a task to a named agent (`{agent, task}`), or to several in parallel (`{tasks: [...]}`, up to 8, 4 at a time). Agents run in this Pi process through the Pi SDK, with their tool calls shown live in the tool row (Ctrl+O expands).
- Resumable agents: each agent keeps one Pi session per project and continues it on every call; `fresh: true` or `/agent-reset <agent>` starts over (the old session is archived). A lock keeps concurrent runs out of one session.
- Per-agent model and account: `/agent-model <agent> [provider/model[:thinking] | account | reset]`, saved in `subagent-package.json`; a model for one call with the tool's `model`. Providers registered in Pi (e.g. pi-multiple-account-package's `anthropic-account-N`) are available to agents. Model changes are recorded in the agent's session.
- `/agents` lists agents, their model (and where it comes from) and their session. The calling model gets the agent list in its system prompt.
- Agents: `scout`, `worker`, `reviewer`; user agents in `~/.pi/agent/agents/`, project agents in `.pi/agents/` (trusted projects).
- Unit tests and `npm run e2e` (real Pi with pi-multiple-account-package, fake accounts and upstream).

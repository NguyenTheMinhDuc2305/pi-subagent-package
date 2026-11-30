# custom-pi-subagent-package

Subagents for [Pi](https://pi.dev/) that **remember** and run on **the model and account you choose**.

- Each agent is a markdown file (instructions, tools, optional model and MCP servers).
- Each agent keeps **one Pi session per project** and continues it on every call, so it knows what it did before. `/agent-reset` starts it over.
- Each agent can use its own model and thinking level (`/agent-model`). With custom-multi-account-package it takes an account from the model's pool and keeps it, moving to the next account only when one runs out.
- Agents can use **MCP servers** you allow per agent (e.g. BrowserMCP for a browsing agent).
- Agents run inside this Pi process (Pi SDK), not in new terminal windows; their tool calls stream live into the chat.
- Other extensions can run agents directly through the **`subagents:run`** channel (custom-competition-package does).

## The three packages

This package is one of three that work together; each also works on its own.

| Package (repository) | What it does | Needs |
|---|---|---|
| custom-multi-account-package (`multi-account-package`) | Several logins per provider, account pools, automatic switch to the next account | — |
| **custom-pi-subagent-package** (`pi-subagent-package`) — this one | Named agents with persistent sessions, models, accounts and MCP servers | optional: multi-account (accounts for agents) |
| custom-competition-package (`competition-package`) | Durable multi-agent competition workflow | both others; this package **0.4.0+** |

## Requirements

- Pi **1.6 or 1.7** (tested with 1.6.0 and 1.7.0), Node ≥ 22.19.
- Optional: custom-multi-account-package 0.3.1+ for accounts per agent.
- Optional: an MCP server for agents that use one, e.g. BrowserMCP for the bundled `browser` agent.

## Install, update, uninstall

Quit Pi first, then in a terminal (PowerShell):

```powershell
# Install (follows main: updates bring the latest version)
pi install git:github.com/NguyenTheMinhDuc2305/pi-subagent-package
pi install git:github.com/NguyenTheMinhDuc2305/multi-account-package     # optional, recommended

# Update every installed package that follows main
pi update --extensions

# Optional: pin a released version instead
pi install git:github.com/NguyenTheMinhDuc2305/pi-subagent-package@v0.4.1

# Check what is installed
pi list

# Uninstall (agent sessions, saved model choices and your agent files are kept)
pi remove git:github.com/NguyenTheMinhDuc2305/pi-subagent-package
```

Then start Pi again. Installing a tag replaces an unpinned install of the same repository (and the other way round). For development, load a local checkout for one run only: `pi -e C:\path\to\custom-pi-subagent-package` (never together with an installed copy).

## Quick start

1. **See the agents**: `/agents`. Four come with the package: `scout` (read-only code recon), `worker` (implements and verifies), `reviewer` (read-only review), `browser` (browses with BrowserMCP).
2. **Use one**: just ask in the chat, e.g. *"Use scout to find where the config is loaded"*. The main model calls the `subagent` tool; you see the agent's progress live in that tool row (Ctrl+O expands it).
3. **Call it again later**: it continues its own session and remembers what it found.
4. **Choose its model** (optional): `/agent-model scout` opens a menu; `/agent-model scout anthropic/claude-opus-4-8:high` sets it directly.
5. **Start it over** when its memory is no longer useful: `/agent-reset scout` (the old session is archived, not deleted).

### Make your own agent

Create `~/.pi/agent/agents/researcher.md` (for every project) or `<project>/.pi/agents/researcher.md` (this project only; the project must be trusted):

```markdown
---
name: researcher
description: Researches a question and reports with sources
model: anthropic/claude-opus-4-8               # optional; default: your session's model
thinking: high                                 # optional: off, minimal, low, medium, high, xhigh, max
tools: read, grep, find, ls, bash              # optional allowlist; default: Pi's default tools
mcp: [browsermcp]                              # optional: MCP servers this agent may use
---
You are a researcher. …
```

`/agents` shows it at once (no restart needed). The calling model sees the list of agents and their descriptions, so a clear `description` matters.

### Set up the browser agent (BrowserMCP)

1. Install the [Browser MCP extension](https://chromewebstore.google.com/detail/bjfgambnhccakkhmkepdoekmckoijdlc) in Chrome and pin it.
2. Add the server to Pi under the name **`browsermcp`** (the bundled agent asks for this name):
   ```powershell
   pi mcp add browsermcp -- npx -y @browsermcp/mcp@latest
   pi mcp list
   ```
3. Start Pi, ask: *"Use browser to open example.com in a new tab, read its title, and close that tab."* The first time, the Chrome extension asks you to **Allow** the connection (check that the code matches).

The package never configures MCP servers or approves browser permissions for you.

## Agents: where they come from

| Where | Priority |
|---|---|
| this package's `agents/` (`browser`, `scout`, `worker`, `reviewer`) | lowest |
| `~/.pi/agent/agents/*.md` (or `$PI_CODING_AGENT_DIR/agents/`) | overrides the package |
| `<project>/.pi/agents/*.md` (trusted projects only) | highest |

A project agent with the same name replaces the others (custom-competition-package uses this: its `/init` copies its own `scout`, `reviewer`, … into the project). When a project has agents but is not trusted, Pi warns at startup that they are ignored: run `/trust`, then `/reload`.

Frontmatter fields: `name` (letters, digits, `-`, `_`), `description` (required), `model`, `thinking`, `tools` (comma list or YAML list), `mcp` (YAML list of server names). The body is appended to Pi's system prompt for that agent.

## The `subagent` tool

The main model calls it; you normally just ask in plain words.

```text
subagent({ agent: "researcher", task: "Find …" })
subagent({ agent: "researcher", task: "…", model: "anthropic/claude-opus-4-8:high" })   model for this call only
subagent({ agent: "researcher", task: "…", fresh: true })                               start its session over
subagent({ tasks: [{ agent: "researcher", task: "…" }, { agent: "scout", task: "…" }] })  in parallel
```

- An agent does **not** see your conversation: the task must say what it needs. It does see its own earlier calls.
- Parallel: up to 8 tasks, 4 at a time, one task per agent (an agent has one session).
- The answer ends with the model and account that ran it (and the pool, and any account change), whether the session continued, and the session file.

## Choosing an agent's model

| Command | Effect |
|---|---|
| `/agent-model researcher` | Menu of available models (TUI); prints the current one in `pi -p` |
| `/agent-model researcher openai-codex/gpt-6-luna:high` | Another model and thinking level |
| `/agent-model researcher anthropic-account-2` | Same model, another provider/account; with account pools this selects the model's pool (see below) |
| `/agent-model researcher reset` | Back to the agent file's model, else your session's |

Saved in `~/.pi/agent/subagent-package.json`; applies from the agent's next call, and its session continues on the new model. Which model wins, strongest first: the call's `model` → `/agent-model` → the agent file's `model:` → your session's current model and thinking level.

### Accounts (with custom-multi-account-package)

The agent's model picks a pool (by default all logins of the provider; see `/pool`). Routing works like the main session, **without load balancing**:

1. First run: the first ready, logged-in account by pool priority.
2. Later runs: its last usable account, **even if the main session, another agent or another Pi window uses it** (better prompt-cache reuse).
3. Limit, billing or login error: the next account in pool order, with shared cooldowns. If its account was removed or logged out: pool priority again.
4. After A → B it stays on B, also after Pi restarts; A recovering does not switch it back. To put the agents of a pool back on its first account (A works again): `/pool reset <pool>` (custom-multi-account-package 0.3.3 or later).

Several agents may share one account. `/agent-model researcher anthropic-account-2` selects the pool, it does not pin account 2. The live row shows automatic changes, e.g. `⇄ anthropic-account-2 → anthropic-account-3 (rate_limit (429))`. Load balancing between accounts is intentionally not implemented (its policy is undecided). Without the multi-account package, an agent uses its model's provider as given.

## MCP servers for agents

An agent gets MCP tools only when its file lists the servers: `mcp: [browsermcp]`. No `mcp:` means no MCP.

- Servers come from the same `mcp.json` files as Pi's (`~/.pi/agent/mcp.json`, and `<project>/.pi/mcp.json` in trusted projects). Only the listed servers are connected; a missing or disabled one fails the run with a clear error.
- The agent's tool allowlist is extended with the MCP tools and the `codemode` / `tool_search` helpers, so `direct`, `codemode` and `deferred` exposures all work. Connections are closed when the run ends.
- Works the same when your main session uses another MCP extension (e.g. `pi-mcp-adapter`): agents use Pi's own MCP integration.
- Browser pairing still needs your approval in Chrome. Tabs are not reserved per agent: agents are instructed to use and close only their own tabs.
- MCP servers run with your user's permissions; they are not sandboxed.

## Sessions

| Command | Effect |
|---|---|
| `/agents` | Every agent: where it is defined, its model (and why), its pool, session size and file |
| `/agent-reset researcher` | Start over; the old session is archived |

```
~/.pi/agent/subagent-sessions/<project>-<hash>/<agent>.jsonl
~/.pi/agent/subagent-sessions/<project>-<hash>/archive/<agent>.<time>.jsonl
```

They are ordinary Pi sessions: open one with `pi --session <file>` to read everything an agent did. A lock keeps two runs (even from two Pi windows) out of one agent's session; a lock left by a closed Pi is taken over. If a run is interrupted (Esc, Pi closed), the next call continues the same session.

## For extension authors: `subagents:run`

Run an agent from another extension, without asking the main model:

```ts
const result = await new Promise((reply) =>
	pi.events.emit("subagents:run", { agent: "planner", task: "…", model, fresh, signal, onProgress: (view) => {}, reply }),
);
// { status: "done" | "failed" | "aborted", output, error?, agent, model?, pool?, switches, sessionFile?, priorMessages }
```

Same as a tool call: the agent's persistent session, model and account, MCP servers and session lock (an agent already running elsewhere fails with the lock error; retry later). `onProgress` receives the live view (model, pool, tool calls, usage) as it changes; `signal` stops the run. Unknown agents fail with the list of agents.

## How it works

For each run the package creates a Pi session with the SDK (`createAgentSession`), like a `pi` you started yourself, with:

- a model runtime holding the providers your Pi registered (so `anthropic-account-2` and other extension providers resolve; their requests still go through the multi-account pools),
- the chosen model and thinking level,
- the agent's session file (`SessionManager.open`), so its earlier calls are in its context,
- the agent's instructions appended to Pi's system prompt, its tool allowlist, its MCP servers, and no other extensions or skills. When custom-multi-account-package is loaded, pool-backed search tools are handed to the child for its model's provider: Claude → `anthropic_web_search` (API key), Codex → `codex_web_search` (ChatGPT OAuth). An explicit `tools:` list must include the appropriate tool to allow search; if omitted, the provider's search tool is added to the default tool set. No other parent extension tools are inherited.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `/agents` does not list a project agent | The project is not trusted (Pi warns at startup): `/trust`, then `/reload`. Or the file is invalid: `/agents` lists problems |
| `Unknown agent: …` | Wrong name, or the agent is in another project's `.pi/agents/` |
| An agent says it has no browser / MCP tools | Its file has no `mcp: [browsermcp]`, or the server is named differently in `mcp.json` (`pi mcp list`), or Chrome is closed / the extension not allowed |
| `MCP server "…" is not configured` | Add it with `pi mcp add …`, or fix the name in the agent file |
| `… is already running` (lock) | That agent runs in another call or Pi window; wait. A lock from a closed Pi, or from a run of this Pi that has ended, is taken over automatically. Before 0.4.2 a `/reload` during a run could leave the lock held until Pi was closed: close that Pi window and open it again |
| The agent forgot earlier work | It was reset (`/agent-reset` or `fresh: true`), or it runs in another project (sessions are per project) |
| `… is not logged in` | Log in with `/login`, or choose another model with `/agent-model` |
| In Git Bash, `pi -p "/agents"` behaves strangely | Git Bash rewrites arguments starting with `/`. Use PowerShell, or type `//agents` |

## Limits

- Agents load no skills and no extensions other than the MCP servers they list.
- An agent cannot launch other agents, and cannot ask the caller questions.
- Agents run in this Pi process: closing or reloading Pi (`/reload`) stops them (their session is kept and continues on the next call).
- Browser tab isolation between agents is instruction-based.
- The live row and the `/agent-model` menu need the TUI; the automated tests cover the commands, the tool and the channel.
- The MCP integration reads Pi's MCP configuration through an internal module of the SDK; it is checked on Pi 1.6.0 and 1.7.0 and should be re-checked after Pi updates (`node scripts/check-managed-install.mjs`).

Planned: `skills:` and `extensions:` in agent files, to give an agent other extension tools (pool-backed web search already works).

## Testing

See [TESTING.md](TESTING.md): isolated test configuration, manual checks (accounts, resume, parallel runs, reset), failover with a fake upstream, and the live BrowserMCP diagnostic (`scripts/check-browsermcp.mjs`).

## Development

```bash
npm install
npm run check                             # tsc --noEmit
npm test                                  # unit tests
npm run e2e                               # real pi + the multi-account package (sibling folder) + fake accounts and upstream
node scripts/check-managed-install.mjs    # a packed copy without node_modules finds Pi's SDK and MCP config
node scripts/check-browsermcp.mjs --model anthropic/<model> [--preflight]   # live BrowserMCP check (real quota)
```

```
extensions/index.ts   Pi glue: subagent tool, /agents, /agent-model, /agent-reset, subagents:run, agent list in the prompt
src/child.ts          one run in an agent's session (Pi SDK)
src/mcp.ts            MCP servers for an agent (allowlist, Pi's MCP config and integrations)
src/agents.ts         agent files                                    (pure)
src/models.ts         which model an agent uses                      (pure)
src/sessions.ts       session files, archive, lock
src/settings.ts       saved /agent-model choices
src/progress.ts       live view from session events                  (pure)
src/render.ts         the tool row                                   (pure)
agents/               browser, scout, worker, reviewer
scripts/              e2e, managed-install check, BrowserMCP check
```

## License

MIT

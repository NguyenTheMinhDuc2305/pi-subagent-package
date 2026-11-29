# custom-pi-subagent-package

Subagents for [Pi](https://pi.dev/) that **remember** and run on **the model you choose**, keeping their account until failover is needed.

- Each agent keeps **one Pi session per project** and continues it on every call, so it knows what it did before. Start it over with `/agent-reset`.
- Each agent can use its own model: `/agent-model researcher anthropic/claude-opus-4-8:high`.
- With [custom-multi-account-package](https://github.com/NguyenTheMinhDuc2305/multi-account-package) installed too, an agent follows its model's **account pool**: it keeps its last usable account even when shared, and moves to the next account in pool order if its account runs out. There is **no load balancing**.
- Agents run in this Pi process (Pi SDK), not separate terminal windows: their tool calls stream into the subagent row.

## Install

Pinned GitHub releases:

```powershell
pi install git:github.com/NguyenTheMinhDuc2305/multi-account-package@v0.3.1
pi install git:github.com/NguyenTheMinhDuc2305/pi-subagent-package@v0.4.0
```

Version 0.3.1 bundles the `browser` agent; version 0.3.0 added per-agent MCP opt-in. For local development:

```bash
pi -e /path/to/custom-multi-account-package -e /path/to/custom-pi-subagent-package
# Or install the local checkouts:
pi install /path/to/custom-multi-account-package
pi install /path/to/custom-pi-subagent-package
```

Requires Pi 1.6 (Node ≥ 22.19). Use multi-account **0.3.1+** with subagent **0.2.1+** for the policy documented here; older tags still describe/use load balancing. The multi-account package remains optional.

After pushing these changes, the GitHub sources are `git:github.com/NguyenTheMinhDuc2305/multi-account-package` and `git:github.com/NguyenTheMinhDuc2305/pi-subagent-package`. Do not load both a local and GitHub copy of the same package.

## MCP for individual agents

**The `browser` agent is bundled from v0.3.1. No user `agents/` folder or manual agent file is required.** Configure the server named `browsermcp` in your Pi MCP settings and restart Pi after updating. `/agents` should show `browser (package)`.

Try: `Call browser to open a new example.com tab, read its title, and close that tab.`

The package does not install/configure the MCP server or approve Chrome permissions for you. If a user/project `browser.md` already exists, it overrides the bundled agent; check its `mcp:` setting.

For customization, agents opt into configured MCP servers like this:

```markdown
---
name: browser
description: Browse public pages using BrowserMCP
mcp: [browsermcp]
tools: read
---
Use BrowserMCP for browsing. Open your own new tab and close it when done.
Never access other agents' or the user's existing tabs without permission.
```

Optionally save this as `<agentDir>/agents/browser.md` (normally `~/.pi/agent/agents/browser.md`) to override the bundled agent. Configure `browsermcp` in that same agent directory's `mcp.json`; project MCP configuration is used only in trusted projects. Missing or disabled named servers fail the run. Other servers are not connected. No `mcp:` means no MCP.

The child loads Pi's MCP, codemode and tool-search integrations explicitly. Direct tools wait up to 30 seconds at prompt startup; indirect tools wait when used. Browser pairing still needs your approval in Chrome. MCP tools and discovery helpers are added alongside the agent's built-in tool allowlist. Connections are shut down at the end of the run. Browser tabs are NOT automatically cleaned up or reserved by this package: agents must use their own tabs, and tab isolation remains the MCP server's responsibility. MCP servers have the permissions of your user account, not a filesystem sandbox.

Compatibility note: Pi 1.6's MCP config loader is internal; this integration resolves it relative to the installed SDK. Re-test when upgrading Pi.

## Agents

An agent is a markdown file: frontmatter, then the agent's instructions.

```markdown
---
name: researcher
description: Researches a question and reports with sources
model: anthropic/claude-opus-4-8               # optional; default: your session's model
thinking: high                                 # optional
tools: read, grep, find, ls, bash              # optional allowlist; default: Pi's default tools
---
You are a researcher. …
```

| Where | Priority |
|---|---|
| this package's `agents/` (`browser`, `scout`, `worker`, `reviewer`) | lowest |
| `~/.pi/agent/agents/*.md` | overrides the package |
| `<project>/.pi/agents/*.md` (trusted projects only) | highest |

The calling model sees the list of agents (with their model) in its system prompt and calls the `subagent` tool. You can also just ask: "Use researcher to find …".

## The `subagent` tool

```text
subagent({ agent: "researcher", task: "Find …" })
subagent({ agent: "researcher", task: "…", model: "anthropic/claude-opus-4-8:high" })   model for this call only
subagent({ agent: "researcher", task: "…", fresh: true })                               start its session over
subagent({ tasks: [{ agent: "researcher", task: "…" }, { agent: "scout", task: "…" }] })  in parallel
```

- An agent does not see your conversation: the task must say what it needs. It does see its own earlier calls.
- Parallel: up to 8 tasks, 4 at a time, one task per agent (an agent has one session).
- The answer returned to the caller ends with which model and account ran it (and the pool, and any account change), whether the session continued, and the session file.

## Choosing an agent's model

| Command | Effect |
|---|---|
| `/agent-model researcher` | Menu of available models (TUI); shows the current one otherwise |
| `/agent-model researcher anthropic-account-2` | Same model on another account; with account pools this means the model's pool (see below) |
| `/agent-model researcher openai-codex/gpt-6-luna:high` | Another model and thinking level |
| `/agent-model researcher reset` | Back to the agent file's model, else your session's |

The choice is saved in `~/.pi/agent/subagent-package.json` and applies from the agent's next call; its session continues on the new model.

Which model an agent uses, strongest first: the call's `model` → `/agent-model` → the agent file's `model:` → your session's current model (and thinking level).

### Accounts (with custom-multi-account-package)

An agent is a separate **Pi SDK session**, not a new terminal window. Its model picks the pool (by default all logins of the provider, see `/pool`), and account routing works like the main session:

1. On its first run, choose a ready, logged-in account by pool priority.
2. On subsequent runs, keep its last usable account, **even when another agent, the main session or another Pi window uses it**. Do not switch merely to spread load.
3. If the account hits a limit, billing or login error, move to the next account in pool order, with the same cooldown handling as the main session. If the previous account was removed or logged out, choose by pool priority again.
4. After A → B, stay on B for later requests and calls, including normal Pi restarts. A recovering does not switch the agent back. Model/pool changes may require another account.

This is **sticky failover**, not a permanent account pin: errors can still move the session to another account. Several agents may share one account. Keeping an account helps cache reuse but does not guarantee a cache hit.

`/agent-model researcher anthropic-account-2` still selects the model's pool and is saved as `anthropic/<model>`; it is not a command to force the session onto account 2. `/agents` shows the pool, `/pool` shows occupancy, and the live row shows automatic changes, e.g. `⇄ anthropic-account-2 → anthropic-account-3 (rate_limit (429))`.

**Unresolved design — load balancing (logic not yet settled / chưa rõ logic):** how to distribute work across accounts without sacrificing session cache reuse is undecided. Free-account/least-used selection has been removed; agents are not automatically spread across accounts. Any future balancing policy needs to be specified and tested first.

Use custom-multi-account-package **0.3.1 or newer** for this behavior. Without that package an agent uses its model's provider as given.

## Sessions (resume)

| Command | Effect |
|---|---|
| `/agents` | Every agent: definition, model and where it comes from, session size and file |
| `/agent-reset researcher` | Start over; the old session is archived, not deleted |

Session files are ordinary Pi sessions:

```
~/.pi/agent/subagent-sessions/<project>-<hash>/<agent>.jsonl
~/.pi/agent/subagent-sessions/<project>-<hash>/archive/<agent>.<time>.jsonl
```

Open one to see everything an agent did: `pi --session <file>`. A lock keeps two runs (even from two Pi windows) out of one agent's session at the same time. If a run is interrupted (Esc, Pi closed), the next call continues the same session.

## How it works

For each run the package creates a Pi session with the SDK (`createAgentSession`), like a `pi` you started yourself, with:

- a model runtime holding the providers your Pi registered (so `anthropic-account-2` and other extension providers resolve),
- the chosen model and thinking level,
- the agent's session file (`SessionManager.open`), so earlier calls are in its context,
- the agent's instructions appended to Pi's system prompt, its tool allowlist, and no extensions.

## Building on this package

This package only runs subagents. Prompts, skills and other tools come from other Pi packages you build next to it.

### For your main session: works today

A Pi package can ship several kinds of resources at once (see Pi's `docs/packages.md`), and Pi loads them when the package is installed:

```
my-package/
├── package.json        "pi": { "extensions": [...], "skills": [...], "prompts": [...], "themes": [...] }
├── extensions/         code: tools, commands, hooks
├── skills/<name>/SKILL.md
├── prompts/*.md        become /<name> commands
└── themes/
```

Packages work together: a later package can call the `subagent` tool of this one, run agents directly through the `subagents:run` channel (below), and use the accounts and pools of custom-multi-account-package.

### Running agents from another extension: `subagents:run`

A workflow engine (e.g. [custom-competition-package](https://github.com/NguyenTheMinhDuc2305/competition-package)) runs an agent directly, without asking the main model to call the tool:

```ts
const result = await new Promise((reply) =>
	pi.events.emit("subagents:run", { agent: "planner", task: "…", signal, onProgress: (view) => {}, reply }),
);
// { status: "done" | "failed" | "aborted", output, error?, agent, model?, pool?, switches, sessionFile?, priorMessages }
```

The run is the same as a tool call: the agent's persistent session, its model and account (pools), its MCP servers, and the session lock (an agent already running elsewhere fails with the lock error; the caller decides whether to retry). `model` and `fresh` work as in the tool. Unknown agents fail with the list of agents.

When a project has agents in `.pi/agents/` but is not trusted, Pi now warns at startup that they are ignored (`/trust`, then `/reload`) instead of skipping them silently.

### For subagents: what is supported

Each agent runs in its own Pi session, created **isolated** (no extensions, no skills), so it gets only what it is given.

| You want | Today | Notes |
|---|---|---|
| Add an agent (`.md`: instructions, model, tools) | ✅ | In `~/.pi/agent/agents/` or `<project>/.pi/agents/` |
| Another package ships its own agents | ✅ via `/init` | e.g. custom-competition-package copies its agents into `<project>/.pi/agents/` |
| An agent uses **skills** | ❌ | Agent sessions are created with `noSkills: true` |
| An agent uses **MCP tools** | ✅ | Explicit `mcp: [server-name]` allowlist |
| An agent uses other extension tools | ❌ | General extension loading is still disabled |
| Prompt templates (`/commands`) | n/a | They are commands for the person typing; agents do not use them |

### Planned

Pi's SDK already has what is needed (`DefaultResourceLoader` takes `additionalSkillPaths` and `additionalExtensionPaths`):

1. **`skills:` in an agent file** (e.g. `skills: kaggle-submit, eda`): load only the listed skills for that agent.
2. **`extensions:` in an agent file**: load the extensions the agent needs, e.g. a package that provides web search tools.
3. **Agents shipped by other packages**, one of:
   - **(a) registered at runtime**: the other package's extension tells this package where its agents are. Agents always match the installed package version; nothing is copied.
   - **(b) copied into the repository** with an `/init` command into `.pi/agents/`, like competition-package does for prompts. Agents can then be edited per repository, but `/init` must run again to pick up a new package version.

   (a) suits agents shared across projects; (b) suits agents edited per competition.

## Limits

- Agents load no skills or arbitrary extensions yet. Only explicitly allowed MCP servers and their SDK integrations are loaded.
- An agent cannot launch other agents, and cannot ask the caller questions.
- Agents run in this Pi process: closing Pi stops them (their session is kept and continues on the next call).
- The live row and the `/agent-model` menu need the TUI; they are not covered by the automated tests (the commands and the tool are).

## Testing and BrowserMCP compatibility

See [TESTING.md](TESTING.md) for reproducible account/resume/parallel/failover checks and the live BrowserMCP diagnostic (`scripts/check-browsermcp.mjs`). Anthropic OAuth successfully called real BrowserMCP tools in an explicitly wired SDK session. Production subagents now support explicit `mcp:` configuration as described above; the standalone diagnostic remains useful for isolating connection errors.

## Development

```bash
npm install
npm run check      # tsc --noEmit
npm test           # unit tests
npm run e2e        # real pi + the multi-account package (sibling folder) + fake accounts and upstream (no real account)
```

```
extensions/index.ts   Pi glue: subagent tool, /agents, /agent-model, /agent-reset, agent list in the prompt
src/child.ts          one run in an agent's session (Pi SDK)
src/agents.ts         agent files                                    (pure)
src/models.ts         which model an agent uses                      (pure)
src/sessions.ts       session files, archive, lock
src/settings.ts       saved /agent-model choices
src/progress.ts       live view from session events                  (pure)
src/render.ts         the tool row                                   (pure)
agents/               scout, worker, reviewer
scripts/e2e.mjs       end-to-end check
```

## License

MIT

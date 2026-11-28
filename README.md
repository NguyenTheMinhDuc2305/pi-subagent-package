# pi-subagent-package

Subagents for [Pi](https://pi.dev/) that **remember** and run on **the model you choose**, spread over your accounts.

- Each agent keeps **one Pi session per project** and continues it on every call, so it knows what it did before. Start it over with `/agent-reset`.
- Each agent can use its own model: `/agent-model researcher anthropic/claude-opus-4-8:high`.
- With [pi-multiple-account-package](https://github.com/NguyenTheMinhDuc2305/multi-account-package) installed too, an agent follows its model's **account pool**: each run takes an account nobody else is using (its previous one when free), agents running side by side get different accounts, and an agent whose account runs out moves to the next one by itself.
- Agents run in this Pi process (Pi SDK): their tool calls stream into the subagent row, Claude Code style.

## Install

```bash
pi install git:github.com/NguyenTheMinhDuc2305/pi-subagent-package@v0.2.0
pi install git:github.com/NguyenTheMinhDuc2305/multi-account-package@v0.3.0   # optional: several accounts and pools
```

Requires Pi 1.6 (Node ≥ 22.19).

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
| this package's `agents/` (`scout`, `worker`, `reviewer`) | lowest |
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

### Accounts (with pi-multiple-account-package)

An agent follows a **pool, not an account**. Its model picks the pool (by default all logins of the provider, see that package's `/pool`), and each run takes an account from it:

1. the account it used last time, if nobody uses it now and it is not cooling down (its prompt cache is there);
2. else the first account by priority that nobody uses: not your main session, not another agent, not another Pi window;
3. else the least used one.

So `/agent-model researcher anthropic-account-2` is saved as `anthropic/<model>`: the account is not pinned. When the agent's account runs out during a run (limit, billing, login), the request goes to a free account of the pool and the row shows `⇄ anthropic-account-2 → anthropic-account-3 (rate_limit (429))`. `/agents` shows each agent's pool; `/pool` shows which agent uses which account.

Without that package an agent uses its model's provider as given.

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

Packages work together: a later package can call the `subagent` tool of this one, and use the accounts and pools of pi-multiple-account-package.

### For subagents: what is supported

Each agent runs in its own Pi session, created **isolated** (no extensions, no skills), so it gets only what it is given.

| You want | Today | Notes |
|---|---|---|
| Add an agent (`.md`: instructions, model, tools) | ✅ | In `~/.pi/agent/agents/` or `<project>/.pi/agents/` |
| Another package ships its own agents | ❌ | Only this package's `agents/` and the two folders above are read |
| An agent uses **skills** | ❌ | Agent sessions are created with `noSkills: true` |
| An agent uses **tools from extensions** (web search, MCP, …) | ❌ | Agent sessions load no extensions |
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

- Agents load no extensions and no skills yet (see [Planned](#planned)), so tools that extensions provide (e.g. web search tools) are not available to them.
- An agent cannot launch other agents, and cannot ask the caller questions.
- Agents run in this Pi process: closing Pi stops them (their session is kept and continues on the next call).
- The live row and the `/agent-model` menu need the TUI; they are not covered by the automated tests (the commands and the tool are).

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

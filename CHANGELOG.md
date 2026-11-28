# Changelog

## [0.1.0]

- `subagent` tool: delegate a task to a named agent (`{agent, task}`), or to several in parallel (`{tasks: [...]}`, up to 8, 4 at a time). Agents run in this Pi process through the Pi SDK, with their tool calls shown live in the tool row (Ctrl+O expands).
- Resumable agents: each agent keeps one Pi session per project and continues it on every call; `fresh: true` or `/agent-reset <agent>` starts over (the old session is archived). A lock keeps concurrent runs out of one session.
- Per-agent model and account: `/agent-model <agent> [provider/model[:thinking] | account | reset]`, saved in `subagent-package.json`; a model for one call with the tool's `model`. Providers registered in Pi (e.g. pi-multiple-account-package's `anthropic-account-N`) are available to agents. Model changes are recorded in the agent's session.
- `/agents` lists agents, their model (and where it comes from) and their session. The calling model gets the agent list in its system prompt.
- Agents: `scout`, `worker`, `reviewer`; user agents in `~/.pi/agent/agents/`, project agents in `.pi/agents/` (trusted projects).
- Unit tests and `npm run e2e` (real Pi with pi-multiple-account-package, fake accounts and upstream).

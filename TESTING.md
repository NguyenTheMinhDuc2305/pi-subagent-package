# Testing the account and subagent packages

## v0.3.2 managed-install regression

Run `node scripts/check-managed-install.mjs` from the checkout. It packs the current source, extracts it outside the repository without node_modules, and runs Pi with a fresh configuration and a probe extension. The probe resolves the host SDK and loads the selected MCP server configuration/factories. No model credentials, real browser connection or model call are needed. This isolates the managed-install resolution bug; it is not a full browser workflow test. Unit tests cover resolver fallback and invalid paths. Platform verified: Windows, Pi 1.6.0, Node 24.16.0.

## Update: opt-in MCP support

The current local implementation supports `mcp: [browsermcp]` in agent frontmatter. See README for configuration and limitations. A live test through the production `runChild` function with Anthropic OAuth (`claude-opus-5-5`) and BrowserMCP 2.5.0 successfully opened a new example.com tab, read **Example Domain**, and closed the tab, with `tools: [read]` plus the MCP allowlist. This validates the child executor; the complete parent `subagent` tool path with MCP has not yet been live-tested.

Unit tests now include MCP opt-in parsing and server allowlist validation. The historical results below describe version 0.2.1 before this integration; statements there about production MCP being unavailable apply only to that older version.

## 1. Automated checks (fake upstream; no real model quota)

Run in each repository:

```powershell
npm install
npm run check
npm test
npm run e2e
```

Keep the two repositories in sibling folders, or set `$env:MULTI_ACCOUNT_PKG` to the multi-account repository before running subagent E2E.

Latest local results for multi-account 0.3.1 + subagent 0.2.1:

| Check | Result |
|---|---|
| Multi-account type-check / unit tests | Pass / 82 passed |
| Multi-account E2E | 50 passed, 1 known failure |
| Subagent type-check / unit tests | Pass / 17 passed |
| Subagent E2E | 43 passed |

The known failure expects ~2 minutes from `Retry-After: 120`, but the Anthropic path reports the fallback ~5-minute cooldown. It remains unfixed; do not change the assertion just to make the suite green.

Subagent E2E starts separate Pi processes with fake credentials, while preserving the agent session and account state in a temporary config directory. It verifies:

- New agents choose by explicit pool priority, not occupancy.
- Parallel agents can share the same account.
- Account B returning 429 causes failover to C even when the parent holds C.
- Later calls still use C after B recovers and its cooldown is cleared, even though the parent still holds C and another account is idle.
- Agent history survives new Pi processes, model selection, and reset/archive operations.

## 2. Interactive test with real accounts

Use a **new PowerShell window** and an isolated Pi configuration, not a second copy of the extension in your main Pi config:

```powershell
$env:PI_CODING_AGENT_DIR = "C:\Save\pi-package-test-config"
New-Item -ItemType Directory -Force "C:\Save\pi-package-test-project" | Out-Null
Set-Location "C:\Save\pi-package-test-project"
pi -e "C:\Save\CUSTOM-PI\custom-multi-account-package" -e "C:\Save\CUSTOM-PI\custom-pi-subagent-package"
```

Adjust paths for your machine. Both local folders must have their npm dependencies installed. This isolates Pi settings, not filesystem access. Real prompts consume subscription quota or API credits. Do not log the same subscription into multiple slots; provider token rotation can invalidate another login, even with separate config directories.

Inside Pi:

```text
/login
/model
/switch-account list
/pool
/agents
```

Log in to two distinct accounts if testing manual switching. Choose a model actually listed by `/model`.

### Checklist

| Feature | Action | Evidence to inspect |
|---|---|---|
| Account names | `/label-account 1 Personal`, `/label-account 2 Work` | Names in `/switch-account list` and `/pool` |
| Manual switch | `/switch-account 2`, send a short prompt, then `/switch-account list` | Account 2 remains selected; model/thinking stay the same |
| Usage | `/usage` | Subscription windows or an explicit login error; API keys have no subscription windows |
| Agent execution | Ask: `Call scout to read the multi-account README and summarize it. Do not edit files.` | Actual `subagent` tool call, progress, account/pool footer, session file |
| Model choice | `/agent-model scout`, choose another logged-in model, then call scout | Child changes model, parent does not; history remains |
| Parallel work | Ask for one `subagent` call with scout and reviewer tasks, both read-only | Two result rows and separate histories; account sharing is expected |
| Reset | `/agent-reset scout`, confirm, call it again | New history; old JSONL file in `archive/`; saved model choice remains |

To test resume without the parent supplying the answer:

1. Ask: `Call scout and tell it to remember ORCHID-731 in its conversation only. Do not write files.`
2. Exit Pi. Start it again with the same command, config directory and project directory above, without resuming the parent conversation.
3. Ask: `Call scout and ask what test code it was told last time. Do not answer for it.` Do **not** repeat the code in this new prompt.
4. Scout should return `ORCHID-731`; its footer should say it continued its session. `/agents` gives the JSONL file for inspection.

Do not deliberately exhaust real accounts to test failover. Use E2E for deterministic 429/recovery tests. `/pool clear` clears a local cooldown; it cannot reset the provider's quota.

**Account selection is not a hard pin:** `/agent-model scout anthropic-account-2` currently saves the family/model and selects that model's pool, not a forced account 2. Existing agents keep their last usable account; new agents choose by pool priority.

## 3. BrowserMCP: verified compatibility versus package support

These are different questions:

| Question | Current result |
|---|---|
| Can an Anthropic-backed Pi SDK session declare and call a real BrowserMCP tool? | **Yes in the live test below.** |
| Does this package's production `runChild` currently load MCP? | **No.** It disables extension discovery and does not add `createMcpExtension()`. |
| Does installing BrowserMCP in the parent automatically give it to agents? | **No.** Provider/account inheritance is not tool inheritance. |
| Is BrowserMCP already the primary tool for packaged subagents? | **No.** That integration still needs implementation and package-level E2E tests. |

### Live result

Tested on Windows with Node 24.16.0, Pi SDK 1.6.0, `anthropic/claude-opus-5-5`, the configured **Anthropic OAuth** login, BrowserMCP server **2.5.0**, and Chrome Browser MCP extension **2.2.3**:

- SDK baseline without MCP: model responded successfully.
- Actual production `runChild`: completed, but reported `BROWSER_MCP_NOT_AVAILABLE`, consistent with its loader configuration.
- Separate diagnostic SDK session explicitly wired with `createMcpExtension()`: Anthropic called `mcp__browsermcp__browser` successfully.
- Real server operations: `help` → `tab new https://example.com` → `snapshot` → `tab close`.
- Browser reported title **Example Domain**. The reproducible script passed and closed its own new tab.

No mock BrowserMCP result was substituted, and no custom credential/header impersonation was added by the diagnostic. This shows no Anthropic tool rejection **for this account/model/request**; it does not prove that every account, model or historical restriction behaves the same.

### Reproduce the SDK diagnostic

Install the official [Browser MCP extension](https://chromewebstore.google.com/detail/bjfgambnhccakkhmkepdoekmckoijdlc), have Chrome open, and use a Pi config with a working Anthropic login. From this repository:

```powershell
npm install
# Replace the model with one available to your Anthropic login.
node scripts/check-browsermcp.mjs --model anthropic/claude-opus-5-5 --preflight
node scripts/check-browsermcp.mjs --model anthropic/claude-opus-5-5
```

- `--preflight` checks MCP tool registration without sending a model prompt.
- The full check uses real model quota. It prints calls, tool results and PASS/INCOMPLETE, and saves diagnostic sessions under a temporary directory printed in the output.
- It uses the credentials of the current `PI_CODING_AGENT_DIR` (or the default Pi config). It does not copy tokens into the repository or install BrowserMCP into Pi settings.
- `npx` downloads/starts the pinned official server when needed. BrowserMCP uses its normal local daemon/pairing state. If pairing is required, verify the code and click **Allow** yourself, then rerun; the script does not approve pairing for you.
- The script only permits help, opening a new example.com tab, snapshotting it, and closing that tab. It blocks other tools/actions and never requests existing tab contents, credentials or uploads.
- An MCP connection/pairing error is **not** an Anthropic API rejection. Check `ASSISTANT_END` for provider errors and `TOOL_RESULT` for server/browser errors.
- This script is a standalone SDK diagnostic, **not** a change to the production subagent loader. To test BrowserMCP as a real subagent tool, that loader still needs an explicit, scoped MCP integration.

### Parent session only (optional)

To add BrowserMCP to your **current Pi config**, use:

```powershell
pi mcp add browsermcp -- npx -y @browsermcp/mcp@2.5.0
pi mcp list
```

In Pi, `/reload`, then `/mcp`; select `browsermcp` and choose **direct** exposure if you want the model to see the browser tool immediately. This configures the parent only. Do not mistake it for subagent support.

Before adding BrowserMCP to production agents, decide which agents/servers are allowed, direct versus codemode exposure, approval boundaries, MCP connection cleanup, and how parallel agents own their browser tabs. Merely copying tool names is insufficient.

# jira-agent

Multi-agent pipeline orchestrated with **LangGraph.js** that takes a Jira ticket from refinement to a committed branch with tests, docs, version bump and a full quality report.

## Flow

```mermaid
graph TD
  START([start]) --> fetchTicket
  fetchTicket --> refine
  refine -- not ready --> clarify["clarify (human interrupt)"]
  clarify --> refine
  refine -- ready --> createBranch
  createBranch --> implement
  implement --> tests --> docs
  docs --> codeReview & deadCode & improvements & security & coverage
  codeReview & deadCode & improvements & security & coverage --> gate
  gate -- blocking & rounds left --> implement
  gate -- ok / no rounds left --> release["release (bump + changelog)"]
  release --> commit --> report --> END([end])
```

| Node | Kind | What it does |
|---|---|---|
| `fetchTicket` | deterministic | Reads summary, description (ADF → text), type, labels and acceptance criteria via Jira REST v3 |
| `refine` | agent (read-only repo tools, structured output) | Decides if the ticket is implementable; returns issues, questions and an implementation plan. Optionally posts questions as a Jira comment |
| `clarify` | human-in-the-loop | `interrupt()` pauses the graph until answers arrive; then back to `refine` |
| `createBranch` | deterministic | Branch named by `BRANCH_TEMPLATE` (default `feature/<KEY>-<slug>`) from `BASE_BRANCH`, requires a clean working tree |
| `implement` | agent (smart model, write tools) | Implements the ticket; in fix rounds it receives the blocking findings |
| `tests` | agent (write tools) | Adds tests following repo conventions and runs them until green |
| `docs` | agent (write tools) | Updates README/docs/TSDoc and Storybook stories when relevant |
| `codeReview` · `deadCode` · `improvements` · `security` · `coverage` | 5 agents **in parallel**, read-only | Return structured findings (`severity`, `file`, `line`, `blocking`). Dead code uses knip, security uses `npm audit`, coverage reads `coverage-summary.json` for the changed files |
| `gate` | deterministic | Collects blocking findings; loops back to `implement` up to `MAX_FIX_ROUNDS` |
| `release` | LLM decides, code applies | SemVer bump (`npm version` or a changeset) + Keep a Changelog entry |
| `commit` | deterministic | Commits locally; pushes only if `GIT_PUSH=true` |
| `report` | deterministic | Markdown report in `REPORT_DIR`; optional Jira comment |

### Design decisions

- **Version bump runs after review, not before.** Fix rounds change the code, so bumping/changelog at the end avoids rewriting them on every loop.
- **Writers are sequential, analyzers are parallel.** Tests and docs edit files (parallel writes would conflict); the five analyzers only read, so they fan out and fan in at `gate`.
- **Deterministic where possible.** Git, Jira, version bump and coverage maths are plain code; LLMs only decide and write content.
- **Sandboxed tools.** File tools cannot leave the repo or touch `.git`; commands run without a shell and only if they match `ALLOWED_COMMANDS`.

## Setup

The pipeline is generic: everything project-specific lives in an **env file**, so there is one per target project and no code changes per repo.

```bash
npm install
cp .env.example .env   # or envs/<project>.env, one per target project
```

| Group | Variables |
|---|---|
| LLM backend | `LLM_PROVIDER` (`anthropic` · `claude-code` · `fake`), `SMART_MODEL`, `FAST_MODEL`, `CLAUDE_CODE_BIN`, `CLAUDE_CODE_TIMEOUT_MIN` |
| Credentials (required) | `ANTHROPIC_API_KEY` (only for `anthropic`), `JIRA_BASE_URL`, `JIRA_EMAIL`, `JIRA_API_TOKEN` (optional: `LANGSMITH_API_KEY`) |
| Target repo (required) | `REPO_PATH` (the `--repo` flag overrides it) |
| Branches | `BASE_BRANCH` (required), `BRANCH_PREFIX`, `BRANCH_TEMPLATE` (`{prefix}{key}-{slug}`; also `{type}`), `GIT_REMOTE`, `GIT_PULL`, `GIT_PUSH` |
| Project commands | `TEST_CMD`, `COVERAGE_CMD`, `COVERAGE_SUMMARY`, `DEAD_CODE_CMD`, `AUDIT_CMD`, `ALLOWED_COMMANDS` |

Missing required variables stop the run before any Jira, LLM or git call. Credentials are removed from the environment of the commands run inside the target repo. For monorepos with changesets set `VERSION_STRATEGY=changesets` and `CHANGESET_PACKAGES`.

## Run

```bash
npm start -- LK-123                              # uses .env
npm start -- LK-123 --env envs/my-app.env        # another project
ENV_FILE=envs/my-app.env npm start -- LK-123     # same, via variable
npm start -- LK-123 --repo ../my-app             # override REPO_PATH
```

If the ticket is unclear the CLI shows the questions and waits for your answers, then continues. The state is checkpointed per ticket (`thread_id = ticket key`).

### LLM providers

All LLM calls go through `runAgent` / `runStructured` in `src/llm.ts`; `LLM_PROVIDER` picks the backend:

| `LLM_PROVIDER` | Cost | How it works |
|---|---|---|
| `anthropic` (default) | API tokens | LangChain agents with the sandboxed repo tools of `src/tools/repo.ts` |
| `claude-code` | Your Claude Code login (e.g. Pro/Max subscription limits), no API billing | Runs `claude -p` in the target repo. Read-only nodes get `Read,Grep,Glob`; writer nodes also `Edit,Write` and `Bash` limited to `ALLOWED_COMMANDS`; anything else is denied (`--permission-mode dontAsk`). Structured nodes use `--json-schema`. API keys are removed from its environment so it never falls back to API billing |
| `fake` | Free | Canned answers, no model. Refinement asks one question first so the clarification pause is exercised. Evidence commands (knip, audit, coverage) and Jira comments are skipped. Git, version bump and commit still run: point `REPO_PATH` at a throwaway repo |

For `claude-code`, install the CLI and log in once by running `claude`. Check the terms of your plan: a subscription is for your own use.

### LangGraph Studio

```bash
npx @langchain/langgraph-cli dev
```

`langgraph.json` exposes the graph as `jira_flow`; Studio lets you watch each node, inspect state and answer the clarification interrupt from the UI. The only required input is `ticketKey`; `repoPath` is optional and defaults to `REPO_PATH`. Studio loads `.env` (`"env"` in `langgraph.json`); point it at another file to switch project.

## Extending

- **Persistent checkpoints:** swap `MemorySaver` in `src/cli.ts` for `@langchain/langgraph-checkpoint-sqlite` or Postgres so paused tickets survive restarts (e.g. answers arriving hours later from Jira).
- **Open a PR:** add a node after `commit` using the GitHub/Bitbucket API, with the report as PR body.
- **Approval before commit:** add another `interrupt()` node between `gate` and `release`.
- **Model per agent:** each node asks for `"smart"` or `"fast"`; configure via `SMART_MODEL` / `FAST_MODEL`.

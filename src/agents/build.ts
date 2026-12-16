import { config } from "../config.js";
import type { S, U } from "../state.js";
import { assertCleanTree, createBranch as gitCreateBranch } from "../tools/git.js";
import { runAgent } from "../llm.js";
import { COMMON_RULES, log, ticketContext } from "./common.js";

const slug = (t: string) =>
  t
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 40)
    .replace(/^-|-$/g, "");

/** Work branch name from BRANCH_TEMPLATE (placeholders: {prefix} {key} {slug} {type}). */
export function branchName(ticketKey: string, summary: string, type: string) {
  const values: Record<string, string> = {
    prefix: config.git.branchPrefix,
    key: ticketKey,
    slug: slug(summary),
    type: slug(type),
  };
  return config.git.branchTemplate.replace(/\{(prefix|key|slug|type)\}/g, (_m, k: string) => values[k]);
}

/** Node 4: work branch from BASE_BRANCH, named by BRANCH_TEMPLATE (deterministic, no LLM). */
export async function createBranch(s: S): Promise<U> {
  await assertCleanTree(s.repoPath);
  const base = config.git.baseBranch;
  const branch = branchName(s.ticketKey, s.ticket!.summary, s.ticket!.type);
  await gitCreateBranch(s.repoPath, base, branch);
  log("createBranch", `${branch} (from ${base})`);
  return { baseBranch: base, branch };
}

/** Node 5: implementation agent. Also used for fix rounds when the gate finds blocking issues. */
export async function implement(s: S): Promise<U> {
  const fixing = s.blocking.length > 0;
  const task = fixing
    ? `${ticketContext(s)}

## Previous implementation
${s.implementationSummary}

## Blocking findings to fix (round ${s.fixRound + 1})
${s.blocking.map((b, i) => `${i + 1}. [${b.severity}] ${b.title}${b.file ? ` (${b.file}${b.line ? `:${b.line}` : ""})` : ""}\n   ${b.detail}`).join("\n")}

Fix every blocking finding. Then run typecheck/lint/tests and make sure they pass.`
    : `${ticketContext(s)}

Implement this ticket. Run typecheck, lint and existing tests (\`${config.cmd.test}\`) before finishing and fix what you break.`;

  const summary = await runAgent({
    model: "smart",
    access: "write",
    repo: s.repoPath,
    recursionLimit: 150,
    fake: fixing ? `(fake) fixed ${s.blocking.length} finding(s)` : `(fake) implemented ${s.ticketKey}, no files changed`,
    systemPrompt: `You are a senior software engineer implementing a Jira ticket in an existing codebase.
${COMMON_RULES}
- Explore first (list_files, grep, read_file), then implement.
- Do NOT write new tests here (another agent does it) but keep existing tests green.
When done, answer with a concise summary: what changed, files touched, decisions taken, anything left open.`,
    task,
  });
  log("implement", fixing ? `fix round ${s.fixRound + 1} done` : "implementation done");
  return fixing
    ? { implementationSummary: `${s.implementationSummary}\n\n### Fix round ${s.fixRound + 1}\n${summary}`, fixRound: s.fixRound + 1, blocking: [] }
    : { implementationSummary: summary };
}

/** Node 6: tests agent — writes tests for the change and makes them pass. */
export async function writeTests(s: S): Promise<U> {
  const summary = await runAgent({
    model: "fast",
    access: "write",
    repo: s.repoPath,
    recursionLimit: 120,
    fake: "(fake) no tests written",
    systemPrompt: `You are a test engineer. Add or update automated tests for the change described below.
${COMMON_RULES}
- Detect the test stack (Vitest/Jest/Testing Library/Cypress/Playwright…) and mirror existing test files (location, naming, helpers, mocks).
- Cover the acceptance criteria, edge cases and error paths of the CHANGED code. Prefer behaviour over implementation details.
- Do not change production code unless a test reveals a real bug; if so, fix it minimally and report it.
- Run the tests (\`${config.cmd.test}\`) until they pass.
Answer with: tests added/updated, what they cover, final test result.`,
    task: `${ticketContext(s)}\n\n## Implementation summary\n${s.implementationSummary}`,
  });
  log("tests", "tests written");
  return { testsSummary: summary };
}

/** Node 7: docs agent. */
export async function writeDocs(s: S): Promise<U> {
  const summary = await runAgent({
    model: "fast",
    access: "write",
    repo: s.repoPath,
    recursionLimit: 60,
    fake: "(fake) no docs touched",
    systemPrompt: `You are a technical writer embedded in the dev team. Update documentation for the change.
${COMMON_RULES}
- Update what already exists: README sections, docs/ folder, ADRs, JSDoc/TSDoc on new public functions/components/hooks.
- If the repo uses Storybook and the change adds or modifies a UI component, add/update its stories.
- Don't create documentation files nobody will read; prefer extending existing ones. Documentation in English.
Answer with the list of docs touched.`,
    task: `${ticketContext(s)}\n\n## Implementation summary\n${s.implementationSummary}`,
  });
  log("docs", "docs updated");
  return { docsSummary: summary };
}

import { promises as fs } from "node:fs";
import path from "node:path";
import { config } from "../config.js";
import { runStructured } from "../llm.js";
import { FindingSchema, type Finding, type FindingItem, type S, type U } from "../state.js";
import { run, truncate } from "../tools/exec.js";
import { changedFiles, diffVsBase } from "../tools/git.js";
import { log, ticketContext } from "./common.js";

/**
 * Factory for read-only analyzer agents. They run IN PARALLEL, never write to the repo,
 * and return structured findings that the gate uses to decide whether to loop back.
 */
function analyzer(key: string, systemPrompt: string, evidence?: (s: S) => Promise<string>) {
  return async (s: S): Promise<U> => ({ findings: { [key]: await analyze(key, systemPrompt, s, evidence) } });
}

async function analyze(key: string, systemPrompt: string, s: S, evidence?: (s: S) => Promise<string>): Promise<Finding> {
  const [diff, extra] = await Promise.all([diffVsBase(s.repoPath, s.baseBranch), evidence ? evidence(s) : ""]);
  const finding = await runStructured({
    model: "fast",
    access: "read",
    repo: s.repoPath,
    schema: FindingSchema,
    recursionLimit: 50,
    fake: { summary: `(fake) ${key}: no findings`, items: [] },
    systemPrompt: `${systemPrompt}

Only report issues in or caused by THIS change (the diff). Be specific: file, line, why, how to fix.
Mark "blocking" only for things a strict reviewer would not let merge. No nitpicks as blocking.
If everything is fine, return an empty items list.`,
    task: `${ticketContext(s)}\n\n## Diff vs ${s.baseBranch}\n\`\`\`diff\n${diff}\n\`\`\`${extra ? `\n\n## Tool evidence\n${extra}` : ""}`,
  });
  log(key, `${finding.items.length} finding(s), ${finding.items.filter((i) => i.blocking).length} blocking`);
  return finding;
}

/** Evidence commands (knip, audit, coverage) are skipped in fake mode: they can take minutes and nobody reads them. */
const evidenceCmd = (cmd: string, repo: string) =>
  config.llm.provider === "fake" ? Promise.resolve({ code: 0, stdout: "", stderr: "(skipped: LLM_PROVIDER=fake)" }) : run(cmd, repo);

export const codeReview = analyzer(
  "codeReview",
  `You are a strict senior code reviewer. Check correctness against the acceptance criteria, error handling,
edge cases, types, readability, naming, consistency with the codebase, performance (unnecessary renders,
N+1 calls, heavy loops), accessibility for UI changes, and that tests really assert the behaviour.`,
);

export const deadCode = analyzer(
  "deadCode",
  `You hunt dead code: unused exports, files, components, props, variables, feature flags, dependencies,
unreachable branches and leftovers (console.log, commented code, TODOs added by this change).
Use the tool evidence (knip or similar) but verify each item with grep before reporting it.
Dead code that existed before this change is "info" and never blocking.`,
  async (s) => {
    const r = await evidenceCmd(config.cmd.deadCode, s.repoPath);
    return `\`${config.cmd.deadCode}\` (exit ${r.code}):\n${truncate(r.stdout || r.stderr, 15_000)}`;
  },
);

export const improvements = analyzer(
  "improvements",
  `You suggest code improvements for the changed code: simplification, duplication that can reuse existing
helpers/components in the repo, better abstractions, typing, idiomatic framework usage, maintainability.
These are suggestions: blocking only if the change duplicates something that clearly must be reused.`,
);

export const security = analyzer(
  "security",
  `You are an application security reviewer (OWASP Top 10, frontend and Node). Look for: XSS
(dangerouslySetInnerHTML, innerHTML, bypassSecurityTrust*), injection, secrets or tokens in code, sensitive
data in logs/localStorage/URLs, missing authz checks, unsafe redirects, insecure deps added by the change,
prototype pollution, unsafe eval/new Function, permissive CORS/CSP. Any high/critical is blocking.`,
  async (s) => {
    const r = await evidenceCmd(config.cmd.audit, s.repoPath);
    let summary = r.stdout;
    try {
      const j = JSON.parse(r.stdout);
      summary = JSON.stringify(j.metadata?.vulnerabilities ?? j, null, 2);
    } catch {
      /* keep raw */
    }
    return `\`${config.cmd.audit}\` (exit ${r.code}):\n${truncate(summary, 10_000)}`;
  },
);

/** Coverage: runs the coverage command, computes per-changed-file metrics, then asks the LLM to interpret. */
export const coverage = async (s: S): Promise<U> => {
  const r = await evidenceCmd(config.cmd.coverage, s.repoPath);
  const files = await changedFiles(s.repoPath, s.baseBranch);
  let table = "";
  const under: FindingItem[] = [];
  try {
    const raw = JSON.parse(await fs.readFile(path.join(s.repoPath, config.cmd.coverageSummary), "utf8"));
    const rows: string[] = [`total: lines ${raw.total?.lines?.pct}% · branches ${raw.total?.branches?.pct}%`];
    for (const [abs, m] of Object.entries<any>(raw)) {
      if (abs === "total") continue;
      const rel = path.relative(path.resolve(s.repoPath), abs);
      if (!files.includes(rel)) continue;
      rows.push(`${rel}: lines ${m.lines.pct}% · branches ${m.branches.pct}% · functions ${m.functions.pct}%`);
      if (m.lines.pct < config.cmd.coverageThreshold)
        under.push({
          title: `Coverage below ${config.cmd.coverageThreshold}% in ${rel}`,
          severity: "medium",
          file: rel,
          detail: `Line coverage is ${m.lines.pct}%. Add tests for the uncovered paths of this change.`,
          blocking: true,
        });
    }
    table = rows.join("\n");
  } catch (e) {
    table = `Could not read ${config.cmd.coverageSummary}: ${(e as Error).message}\nCommand output (exit ${r.code}):\n${truncate(r.stdout + r.stderr, 8_000)}`;
  }

  const f = await analyze(
    "coverage",
    `You analyze test coverage of the change. Using the per-file coverage and the code, identify which
changed logic is untested (branches, error paths, edge cases) and which tests would add the most value.
Threshold for changed files: ${config.cmd.coverageThreshold}% lines.`,
    s,
    async () => table,
  );
  return { findings: { coverage: { ...f, items: [...under, ...f.items] } } };
};

export const ANALYZERS = { codeReview, deadCode, improvements, security, coverage } as const;

/** Gate: collect blocking findings and decide (via the router in graph.ts) whether to loop back to implement. */
export function gate(s: S): U {
  const blocking = Object.values(s.findings).flatMap((f) => f.items.filter((i) => i.blocking));
  log("gate", blocking.length ? `${blocking.length} blocking finding(s)` : "no blocking findings");
  return { blocking };
}

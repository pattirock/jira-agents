import { execFile } from "node:child_process";

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

/**
 * Pipeline credentials are never handed to child processes: neither the target repo's commands
 * (tests, scripts, npm hooks) nor the Claude Code CLI, which without an API key in its
 * environment uses the logged-in subscription instead of billing the API.
 */
const SECRET_VARS = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "JIRA_API_TOKEN", "JIRA_EMAIL", "LANGSMITH_API_KEY"];
const childEnv = () => {
  const e = { ...process.env };
  for (const k of SECRET_VARS) delete e[k];
  return e;
};

/** Runs a binary with argv WITHOUT a shell (no pipes, no redirections, no injection). `input` is written to stdin. */
export function runArgs(cmd: string, args: string[], cwd: string, timeoutMs = 10 * 60_000, input?: string): Promise<ExecResult> {
  return new Promise((resolve) => {
    const child = execFile(cmd, args, { cwd, timeout: timeoutMs, maxBuffer: 50 * 1024 * 1024, env: childEnv() }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as any).code === "number" ? (err as any).code : 1) : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr || (err && !stderr ? err.message : "")) });
    });
    child.stdin?.end(input ?? "");
  });
}

/** Runs a command line (split into argv, still no shell). */
export function run(cmdLine: string, cwd: string, timeoutMs?: number): Promise<ExecResult> {
  const [cmd, ...args] = splitArgs(cmdLine);
  return runArgs(cmd, args, cwd, timeoutMs);
}

/** Minimal argv splitter supporting "double" and 'single' quotes. */
export function splitArgs(line: string): string[] {
  const out: string[] = [];
  const re = /"((?:\\.|[^"\\])*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line))) out.push(m[1]?.replace(/\\"/g, '"') ?? m[2] ?? m[3]);
  return out;
}

export const truncate = (s: string, max = 20_000) =>
  s.length > max ? `${s.slice(0, max)}\n…[truncated ${s.length - max} chars]` : s;

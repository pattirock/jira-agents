import { config } from "../config.js";
import { runArgs, truncate } from "./exec.js";

async function git(repo: string, ...args: string[]) {
  const r = await runArgs("git", args, repo);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")} failed:\n${r.stderr || r.stdout}`);
  return r.stdout.trim();
}

export const currentBranch = (repo: string) => git(repo, "rev-parse", "--abbrev-ref", "HEAD");

export async function assertCleanTree(repo: string) {
  const status = await git(repo, "status", "--porcelain");
  if (status) throw new Error(`Working tree at ${repo} is not clean. Commit or stash first:\n${status}`);
}

export async function branchExists(repo: string, name: string) {
  const r = await runArgs("git", ["rev-parse", "--verify", "--quiet", name], repo);
  return r.code === 0;
}

export async function createBranch(repo: string, base: string, name: string) {
  await git(repo, "check-ref-format", "--branch", name);
  await git(repo, "checkout", base);
  // pull is best-effort: repos without remote must still work
  if (config.git.pull) await runArgs("git", ["pull", "--ff-only", config.git.remote, base], repo);
  if (await branchExists(repo, name)) await git(repo, "checkout", name);
  else await git(repo, "checkout", "-b", name);
}

/** Diff of everything done on the branch (committed + working tree + new files) vs base. */
export async function diffVsBase(repo: string, base: string, max = 60_000) {
  await runArgs("git", ["add", "-N", "."], repo); // make untracked files visible to diff
  const diff = await git(repo, "diff", base);
  return truncate(diff, max);
}

export async function changedFiles(repo: string, base: string) {
  await runArgs("git", ["add", "-N", "."], repo);
  const out = await git(repo, "diff", "--name-only", base);
  return out.split("\n").filter(Boolean);
}

export async function commitAll(repo: string, message: string) {
  await git(repo, "add", "-A");
  await git(repo, "commit", "-m", message);
  return git(repo, "rev-parse", "--short", "HEAD");
}

export const push = (repo: string, branch: string) => git(repo, "push", "-u", config.git.remote, branch);

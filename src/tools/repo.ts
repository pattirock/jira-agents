import { tool } from "@langchain/core/tools";
import * as z from "zod";
import { promises as fs } from "node:fs";
import path from "node:path";
import { config } from "../config.js";
import { run, runArgs, truncate } from "./exec.js";

/** Resolve a repo-relative path and refuse anything outside the repo. */
function safe(root: string, p: string) {
  const abs = path.resolve(root, p);
  if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error(`Path outside repo: ${p}`);
  if (abs.split(path.sep).includes(".git")) throw new Error("Access to .git is not allowed");
  return abs;
}

export function readTools(repo: string) {
  const root = path.resolve(repo);

  const readFile = tool(
    async ({ file, fromLine, toLine }) => {
      const txt = await fs.readFile(safe(root, file), "utf8");
      const lines = txt.split("\n");
      const a = Math.max(1, fromLine ?? 1);
      const b = Math.min(lines.length, toLine ?? lines.length);
      return truncate(lines.slice(a - 1, b).map((l, i) => `${a + i}\t${l}`).join("\n"), 40_000);
    },
    {
      name: "read_file",
      description: "Read a file of the repo (path relative to repo root). Returns numbered lines.",
      schema: z.object({ file: z.string(), fromLine: z.number().optional(), toLine: z.number().optional() }),
    },
  );

  const listFiles = tool(
    async ({ dir }) => {
      const r = await runArgs("git", ["ls-files", "--cached", "--others", "--exclude-standard", "--", dir || "."], root);
      return truncate(r.stdout || "(empty)", 15_000);
    },
    {
      name: "list_files",
      description: "List tracked/untracked (non-ignored) files under a directory of the repo.",
      schema: z.object({ dir: z.string().default(".") }),
    },
  );

  const grep = tool(
    async ({ pattern, glob }) => {
      const args = ["grep", "-n", "-I", "--untracked", "-E", pattern];
      if (glob) args.push("--", glob);
      const r = await runArgs("git", args, root);
      return truncate(r.stdout || "No matches", 15_000);
    },
    {
      name: "grep",
      description: "Search the repo with an extended regex (git grep). Optional glob like 'src/**/*.ts'.",
      schema: z.object({ pattern: z.string(), glob: z.string().optional() }),
    },
  );

  return [readFile, listFiles, grep];
}

export function writeTools(repo: string) {
  const root = path.resolve(repo);

  const writeFile = tool(
    async ({ file, content }) => {
      const abs = safe(root, file);
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, content, "utf8");
      return `Wrote ${file} (${content.length} chars)`;
    },
    {
      name: "write_file",
      description: "Create or fully overwrite a file in the repo.",
      schema: z.object({ file: z.string(), content: z.string() }),
    },
  );

  const editFile = tool(
    async ({ file, oldText, newText }) => {
      const abs = safe(root, file);
      const txt = await fs.readFile(abs, "utf8");
      const count = txt.split(oldText).length - 1;
      if (count !== 1) return `ERROR: oldText found ${count} times in ${file}; it must be unique. Add more context.`;
      await fs.writeFile(abs, txt.replace(oldText, newText), "utf8");
      return `Edited ${file}`;
    },
    {
      name: "edit_file",
      description: "Replace one exact, unique snippet in a file. Prefer this over write_file for existing files.",
      schema: z.object({ file: z.string(), oldText: z.string(), newText: z.string() }),
    },
  );

  const runCommand = tool(
    async ({ command }) => {
      const ok = config.cmd.allowed.some((p) => command === p || command.startsWith(p + " "));
      if (!ok) return `ERROR: command not allowed. Allowed prefixes: ${config.cmd.allowed.join(" | ")}`;
      const r = await run(command, root);
      return truncate(`exit ${r.code}\n--- stdout ---\n${r.stdout}\n--- stderr ---\n${r.stderr}`, 20_000);
    },
    {
      name: "run_command",
      description:
        "Run an allow-listed project command in the repo (no shell: no pipes/redirects). Use it to run tests, typecheck and lint.",
      schema: z.object({ command: z.string() }),
    },
  );

  return [...readTools(repo), writeFile, editFile, runCommand];
}

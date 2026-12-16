import { Command, MemorySaver } from "@langchain/langgraph";
import { createInterface } from "node:readline/promises";
import path from "node:path";
import { assertConfig, config, envFile } from "./config.js";
import { builder } from "./graph.js";

const USAGE = "Usage: npm start -- <TICKET-KEY> [--env <file>] [--repo <path>]";

/** Parses `<TICKET-KEY> [--flag value]...` without mistaking a flag value for the ticket key. */
function parseArgs(argv: string[]) {
  const flags: Record<string, string> = {};
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) flags[argv[i].slice(2)] = argv[++i] ?? "";
    else positional.push(argv[i]);
  }
  return { flags, positional };
}

/**
 * Runs the whole pipeline and pauses for human answers when the ticket needs clarification.
 * Repo, branches, credentials and commands come from the env file (see src/config.ts).
 */
async function main() {
  const { flags, positional } = parseArgs(process.argv.slice(2));
  const ticketKey = positional[0];
  if (!ticketKey) {
    console.error(USAGE);
    process.exit(1);
  }
  const repoPath = flags.repo ? path.resolve(flags.repo) : config.repoPath;
  assertConfig(repoPath);
  console.log(`\x1b[2mConfig: ${envFile} · repo ${repoPath} · base ${config.git.baseBranch}\x1b[0m`);

  const graph = builder.compile({ checkpointer: new MemorySaver() });
  const cfg = { configurable: { thread_id: ticketKey }, recursionLimit: 100 };
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  // Buffered line reader: also works when answers are piped in (stdin may end before the question is asked).
  const lines = rl[Symbol.asyncIterator]();
  const ask = async (prompt: string) => {
    process.stdout.write(prompt);
    const next = await lines.next();
    if (next.done) throw new Error("stdin closed before the clarification questions were answered");
    return next.value;
  };

  let input: any = { ticketKey, repoPath };
  while (true) {
    for await (const _ of await graph.stream(input, { ...cfg, streamMode: "updates" })) {
      /* nodes log their own progress */
    }
    const snapshot = await graph.getState(cfg);
    const pending = snapshot.tasks.flatMap((t) => t.interrupts ?? []);
    if (!pending.length) break;

    const payload = pending[0].value as { questions: string[]; issues: string[] };
    console.log(`\n\x1b[33m⏸  ${ticketKey} needs clarification\x1b[0m`);
    payload.issues.forEach((i) => console.log(`  • ${i}`));
    console.log("");
    const answers: string[] = [];
    for (const [i, q] of payload.questions.entries()) {
      answers.push(`Q: ${q}\nA: ${await ask(`${i + 1}. ${q}\n> `)}`);
    }
    input = new Command({ resume: answers.join("\n") });
  }
  rl.close();

  const final = (await graph.getState(cfg)).values;
  console.log(`\n\x1b[32m✔ Done\x1b[0m  branch=${final.branch}  commit=${final.commitSha}  version=${final.newVersion}`);
  console.log(`  Report: ${final.reportPath}`);
  if (final.blocking?.length) console.log(`  \x1b[31m${final.blocking.length} blocking finding(s) need human review\x1b[0m`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

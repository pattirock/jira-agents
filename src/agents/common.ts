import { createAgent } from "langchain";
import type { StructuredToolInterface } from "@langchain/core/tools";
import { llm } from "../llm.js";
import type { S } from "../state.js";

export const log = (node: string, msg: string) => console.log(`\x1b[36m[${node}]\x1b[0m ${msg}`);

export function ticketContext(s: S) {
  const t = s.ticket!;
  const clar = s.clarifications.length
    ? `\n## Clarifications from the ticket owner\n${s.clarifications.map((c, i) => `${i + 1}. ${c}`).join("\n")}`
    : "";
  const plan = s.refinement?.plan ? `\n## Agreed plan\n${s.refinement.plan}` : "";
  return `# ${t.key} — ${t.summary}
Type: ${t.type}${t.labels.length ? ` · Labels: ${t.labels.join(", ")}` : ""}

## Description
${t.description || "(empty)"}

## Acceptance criteria
${t.acceptanceCriteria || "(none in a dedicated field — check the description)"}${clar}${plan}`;
}

/** Tool-using agent that returns its final text answer. */
export async function runToolAgent(opts: {
  model: "smart" | "fast";
  tools: StructuredToolInterface[];
  systemPrompt: string;
  task: string;
  recursionLimit?: number;
}): Promise<string> {
  const agent = createAgent({ model: llm(opts.model), tools: opts.tools, systemPrompt: opts.systemPrompt });
  const res = await agent.invoke(
    { messages: [{ role: "user", content: opts.task }] },
    { recursionLimit: opts.recursionLimit ?? 80 },
  );
  const last = res.messages.at(-1);
  return typeof last?.content === "string" ? last.content : JSON.stringify(last?.content ?? "");
}

export const COMMON_RULES = `Rules:
- You work inside a git repository. All paths are relative to the repo root.
- Follow the existing conventions of the codebase (structure, naming, lint rules, test framework). Read before you write.
- Keep changes minimal and focused on the ticket. Do not refactor unrelated code.
- Never touch secrets, .env files, lockfiles (unless installing is required) or CI configuration unless the ticket asks for it.`;

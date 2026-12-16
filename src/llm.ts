import { ChatAnthropic } from "@langchain/anthropic";
import type { BaseMessage } from "@langchain/core/messages";
import { createAgent } from "langchain";
import * as z from "zod";
import { config } from "./config.js";
import { runArgs, truncate } from "./tools/exec.js";
import { readTools, writeTools } from "./tools/repo.js";

/**
 * Single entry point for every LLM call of the pipeline. LLM_PROVIDER picks the backend:
 *  - anthropic   → Claude API through LangChain (billed per token, uses ANTHROPIC_API_KEY)
 *  - claude-code → headless Claude Code CLI (`claude -p`) with its own login, e.g. a Pro/Max subscription
 *  - fake        → canned answers, no model at all: to develop and test the graph for free
 */

export type ModelKind = "smart" | "fast";
/** What the agent may do in the target repo. */
export type Access = "none" | "read" | "write";

interface AgentOpts {
  model: ModelKind;
  access: Access;
  repo: string;
  systemPrompt: string;
  task: string;
  /** LangChain step limit (anthropic provider). */
  recursionLimit?: number;
}

/** Tool-using agent that returns its final text answer. */
export async function runAgent(o: AgentOpts & { fake: string }): Promise<string> {
  switch (config.llm.provider) {
    case "fake":
      return o.fake;
    case "claude-code":
      return (await claudeCode(o)).result;
    default: {
      const agent = createAgent({ model: chat(o.model), tools: toolsFor(o), systemPrompt: o.systemPrompt });
      const res = await agent.invoke({ messages: [{ role: "user", content: o.task }] }, { recursionLimit: o.recursionLimit ?? 80 });
      return textOf(res.messages.at(-1));
    }
  }
}

/** Agent (or single call when access is "none") whose answer is validated against a zod schema. */
export async function runStructured<T extends z.ZodObject>(o: AgentOpts & { schema: T; fake: z.infer<T> }): Promise<z.infer<T>> {
  switch (config.llm.provider) {
    case "fake":
      return o.fake;
    case "claude-code": {
      // The CLI validates schemas as draft-07 and rejects the 2020-12 `$schema` URI zod emits by default.
      const { $schema: _ignored, ...jsonSchema } = z.toJSONSchema(o.schema, { target: "draft-7" });
      const out = await claudeCode(o, jsonSchema);
      return o.schema.parse(out.structured ?? parseJson(out.result));
    }
    default: {
      if (o.access === "none") {
        return (await chat(o.model)
          .withStructuredOutput(o.schema)
          .invoke([
            { role: "system", content: o.systemPrompt },
            { role: "user", content: o.task },
          ])) as z.infer<T>;
      }
      const agent = createAgent({ model: chat(o.model), tools: toolsFor(o), systemPrompt: o.systemPrompt, responseFormat: o.schema });
      const res = await agent.invoke({ messages: [{ role: "user", content: o.task }] }, { recursionLimit: o.recursionLimit ?? 50 });
      return o.schema.parse(res.structuredResponse);
    }
  }
}

// ---------- anthropic (LangChain) ----------

const chat = (kind: ModelKind) =>
  new ChatAnthropic({
    apiKey: config.anthropic.apiKey,
    model: kind === "smart" ? config.smartModel : config.fastModel,
    maxTokens: 16000,
  });

const toolsFor = (o: AgentOpts) => (o.access === "write" ? writeTools(o.repo) : o.access === "read" ? readTools(o.repo) : []);

function textOf(msg: BaseMessage | undefined): string {
  const c = msg?.content;
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.map((b: any) => (b?.type === "text" ? b.text : "")).join("").trim();
  return "";
}

// ---------- claude-code (headless CLI) ----------

/**
 * Runs `claude -p` inside the target repo. Tools are limited per access level and, for writes, Bash is
 * restricted to ALLOWED_COMMANDS; `dontAsk` denies anything not allowed instead of waiting for a prompt.
 * The prompt goes through stdin (diffs can be large). API keys are stripped from its environment
 * (see tools/exec.ts), so it uses the CLI's own login.
 */
async function claudeCode(o: AgentOpts, jsonSchema?: object): Promise<{ result: string; structured?: unknown }> {
  const readOnly = ["Read", "Grep", "Glob"];
  const tools = o.access === "write" ? [...readOnly, "Edit", "Write", "Bash"] : o.access === "read" ? readOnly : [];
  const allowed = o.access === "write" ? [...tools.filter((t) => t !== "Bash"), ...config.cmd.allowed.map((p) => `Bash(${p}:*)`)] : tools;

  const args = [
    "-p",
    "--output-format", "json",
    "--model", o.model === "smart" ? config.smartModel : config.fastModel,
    "--append-system-prompt", o.systemPrompt,
    "--tools", tools.join(","),
    "--permission-mode", "dontAsk",
    "--no-session-persistence",
  ];
  if (allowed.length) args.push("--allowedTools", ...allowed);
  if (jsonSchema) args.push("--json-schema", JSON.stringify(jsonSchema));

  const r = await runArgs(config.llm.claudeBin, args, o.repo, config.llm.claudeTimeoutMin * 60_000, o.task);
  if (r.stderr.includes("ENOENT"))
    throw new Error(`Claude Code CLI not found ("${config.llm.claudeBin}"). Install it and run \`claude\` once to log in, or set CLAUDE_CODE_BIN.`);

  let out: any;
  try {
    out = JSON.parse(r.stdout);
  } catch {
    throw new Error(`claude -p failed (exit ${r.code}):\n${truncate(r.stderr || r.stdout, 4_000)}`);
  }
  if (out.is_error || r.code !== 0) throw new Error(`claude -p returned an error: ${truncate(String(out.result ?? r.stderr), 4_000)}`);
  return { result: String(out.result ?? ""), structured: out.structured_output };
}

/** Fallback when the CLI returns the JSON as text (optionally inside a ```json fence). */
function parseJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const raw = fenced ? fenced[1] : text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  return JSON.parse(raw);
}

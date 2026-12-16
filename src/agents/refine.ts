import { interrupt } from "@langchain/langgraph";
import path from "node:path";
import { runStructured } from "../llm.js";
import { assertConfig, config } from "../config.js";
import { RefinementSchema, type S, type U } from "../state.js";
import { addComment, getTicket } from "../tools/jira.js";
import { log, ticketContext } from "./common.js";

/** Node 1: read the Jira ticket. */
export async function fetchTicket(s: S): Promise<U> {
  // Same checks as the CLI, so runs started from LangGraph Studio also fail fast on a bad env file.
  const repoPath = s.repoPath ? path.resolve(s.repoPath) : config.repoPath;
  assertConfig(repoPath);
  const ticket = await getTicket(s.ticketKey);
  log("fetchTicket", `${ticket.key}: ${ticket.summary}`);
  return { ticket, repoPath };
}

/** Node 2: refinement agent — is the ticket implementable? It can peek at the repo to ground its questions. */
export async function refine(s: S): Promise<U> {
  const refinement = await runStructured({
    model: "fast",
    access: "read",
    repo: s.repoPath,
    schema: RefinementSchema,
    recursionLimit: 40,
    // Fake mode asks one question first, so the clarification interrupt gets exercised too.
    fake: s.clarifications.length
      ? { ready: true, issues: [], questions: [], plan: "(fake) plan: no real changes" }
      : { ready: false, issues: ["(fake) acceptance criteria need confirming"], questions: ["(fake) Is the scope correct?"], plan: "" },
    task: ticketContext(s),
    systemPrompt: `You are a senior engineer doing ticket refinement before development.
Decide whether the ticket is clear enough to implement WITHOUT guessing. Check:
- The goal and the expected behaviour are explicit.
- There are testable acceptance criteria (or they can be derived unambiguously).
- No contradictions, missing designs/endpoints/copies, or undefined edge cases that change the implementation.
- The scope is a single deliverable (otherwise suggest splitting).
You may explore the repository with the tools to check that referenced components/endpoints exist.
Do NOT ask about things you can find in the code. Ask few, concrete, answerable questions.
If ready, write a short implementation plan (areas/files to touch, approach, test strategy).`,
  });
  log("refine", refinement.ready ? "ticket is ready" : `${refinement.questions.length} question(s)`);

  if (!refinement.ready && config.jira.postComments) {
    await addComment(
      s.ticketKey,
      `🤖 Refinement agent: the ticket needs clarification before development.\n\n${refinement.questions
        .map((q, i) => `${i + 1}. ${q}`)
        .join("\n")}`,
    );
  }
  return { refinement };
}

/** Node 3 (human-in-the-loop): pause the graph until someone answers the questions. */
export function clarify(s: S): U {
  const answer = interrupt({
    type: "clarification",
    ticket: s.ticketKey,
    issues: s.refinement?.issues ?? [],
    questions: s.refinement?.questions ?? [],
  }) as string;
  return { clarifications: [answer] };
}

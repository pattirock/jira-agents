import { END, START, StateGraph } from "@langchain/langgraph";
import { config } from "./config.js";
import { State, type S } from "./state.js";
import { clarify, fetchTicket, refine } from "./agents/refine.js";
import { createBranch, implement, writeDocs, writeTests } from "./agents/build.js";
import { ANALYZERS, gate } from "./agents/analyzers.js";
import { commit, release, report } from "./agents/release.js";

const analyzerNames = Object.keys(ANALYZERS) as (keyof typeof ANALYZERS)[];

/**
 *  fetchTicket → refine ──(not ready)──► clarify (interrupt) ─┐
 *                  ▲ └──(ready)──► createBranch → implement → tests → docs
 *                  └──────────────────────────────────────────┘          │
 *                                           ┌──────── fan-out (parallel) ┘
 *              codeReview · deadCode · improvements · security · coverage
 *                                           └──────── fan-in ──► gate
 *     gate ──(blocking && rounds left)──► implement (fix) → tests → docs → analyzers…
 *     gate ──(ok / no rounds left)──► release (bump + changelog) → commit → report → END
 */
export const builder = new StateGraph(State)
  .addNode("fetchTicket", fetchTicket)
  .addNode("refine", refine)
  .addNode("clarify", clarify)
  .addNode("createBranch", createBranch)
  .addNode("implement", implement)
  .addNode("tests", writeTests)
  .addNode("docs", writeDocs)
  .addNode("codeReview", ANALYZERS.codeReview)
  .addNode("deadCode", ANALYZERS.deadCode)
  .addNode("improvements", ANALYZERS.improvements)
  .addNode("security", ANALYZERS.security)
  .addNode("coverage", ANALYZERS.coverage)
  .addNode("gate", gate)
  .addNode("release", release)
  .addNode("commit", commit)
  .addNode("report", report)

  .addEdge(START, "fetchTicket")
  .addEdge("fetchTicket", "refine")
  .addConditionalEdges("refine", (s: S) => (s.refinement?.ready ? "createBranch" : "clarify"), ["createBranch", "clarify"])
  .addEdge("clarify", "refine")
  .addEdge("createBranch", "implement")
  .addEdge("implement", "tests")
  .addEdge("tests", "docs")
  // fan-out: the five read-only analyzers run in parallel
  .addEdge("docs", "codeReview")
  .addEdge("docs", "deadCode")
  .addEdge("docs", "improvements")
  .addEdge("docs", "security")
  .addEdge("docs", "coverage")
  // fan-in: gate waits for all of them
  .addEdge(analyzerNames, "gate")
  .addConditionalEdges(
    "gate",
    (s: S) => (s.blocking.length > 0 && s.fixRound < config.maxFixRounds ? "implement" : "release"),
    ["implement", "release"],
  )
  .addEdge("release", "commit")
  .addEdge("commit", "report")
  .addEdge("report", END);

/** Compiled without checkpointer: used by LangGraph Studio / `langgraph dev`, which injects its own. */
export const graph = builder.compile();

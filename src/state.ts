import { Annotation } from "@langchain/langgraph";
import * as z from "zod";

export interface Ticket {
  key: string;
  summary: string;
  type: string;
  description: string;
  acceptanceCriteria: string;
  labels: string[];
}

export const RefinementSchema = z.object({
  ready: z.boolean().describe("true only if the ticket can be implemented without guessing"),
  issues: z.array(z.string()).describe("Problems found: missing AC, contradictions, ambiguity, scope too big"),
  questions: z.array(z.string()).describe("Concrete questions for the ticket owner. Empty if ready"),
  plan: z.string().describe("Short implementation plan (files/areas to touch). Empty if not ready"),
});
export type Refinement = z.infer<typeof RefinementSchema>;

export const SEVERITIES = ["info", "low", "medium", "high", "critical"] as const;

export const FindingItemSchema = z.object({
  title: z.string(),
  severity: z.enum(SEVERITIES),
  file: z.string().optional(),
  line: z.number().optional(),
  detail: z.string().describe("What is wrong and how to fix it"),
  blocking: z.boolean().describe("true if this must be fixed before the branch can be merged"),
});

export const FindingSchema = z.object({
  summary: z.string().describe("2-3 sentence verdict"),
  items: z.array(FindingItemSchema),
});
export type Finding = z.infer<typeof FindingSchema>;
export type FindingItem = z.infer<typeof FindingItemSchema>;

const replace = <T>(d: T) => Annotation<T>({ reducer: (_a, b) => b, default: () => d });

export const State = Annotation.Root({
  // inputs
  ticketKey: Annotation<string>,
  repoPath: Annotation<string>,

  // refinement
  ticket: replace<Ticket | null>(null),
  refinement: replace<Refinement | null>(null),
  clarifications: Annotation<string[]>({ reducer: (a, b) => a.concat(b), default: () => [] }),

  // git
  baseBranch: replace<string>(""),
  branch: replace<string>(""),

  // build
  implementationSummary: replace<string>(""),
  testsSummary: replace<string>(""),
  docsSummary: replace<string>(""),
  fixRound: replace<number>(0),

  // analysis (each analyzer writes its own key; merged in parallel)
  findings: Annotation<Record<string, Finding>>({
    reducer: (a, b) => ({ ...a, ...b }),
    default: () => ({}),
  }),
  blocking: replace<FindingItem[]>([]),

  // release
  newVersion: replace<string>(""),
  commitSha: replace<string>(""),
  reportPath: replace<string>(""),
});

export type S = typeof State.State;
export type U = typeof State.Update;

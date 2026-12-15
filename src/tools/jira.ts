import { config } from "../config.js";
import type { Ticket } from "../state.js";

function headers() {
  const { email, token } = config.jira;
  if (!config.jira.baseUrl || !email || !token) throw new Error("Missing JIRA_BASE_URL / JIRA_EMAIL / JIRA_API_TOKEN");
  return {
    Authorization: `Basic ${Buffer.from(`${email}:${token}`).toString("base64")}`,
    Accept: "application/json",
    "Content-Type": "application/json",
  };
}

/** Atlassian Document Format -> plain text (good enough for LLM context). */
export function adfToText(node: any): string {
  if (!node) return "";
  if (typeof node === "string") return node;
  if (node.type === "text") return node.text ?? "";
  if (node.type === "hardBreak") return "\n";
  if (node.type === "mention") return node.attrs?.text ?? "@user";
  const inner = (node.content ?? []).map(adfToText).join("");
  switch (node.type) {
    case "paragraph":
    case "heading":
      return `${inner}\n`;
    case "listItem":
      return `- ${inner.trim()}\n`;
    case "codeBlock":
      return `\n\`\`\`\n${inner}\n\`\`\`\n`;
    default:
      return inner;
  }
}

export async function getTicket(key: string): Promise<Ticket> {
  const fields = ["summary", "description", "issuetype", "labels", config.jira.acField].filter(Boolean).join(",");
  const res = await fetch(`${config.jira.baseUrl}/rest/api/3/issue/${encodeURIComponent(key)}?fields=${fields}`, {
    headers: headers(),
  });
  if (!res.ok) throw new Error(`Jira ${res.status} reading ${key}: ${await res.text()}`);
  const data: any = await res.json();
  const f = data.fields;
  const ac = config.jira.acField ? f[config.jira.acField] : null;
  return {
    key: data.key,
    summary: f.summary ?? "",
    type: f.issuetype?.name ?? "Task",
    description: adfToText(f.description).trim(),
    acceptanceCriteria: (typeof ac === "string" ? ac : adfToText(ac)).trim(),
    labels: f.labels ?? [],
  };
}

export async function addComment(key: string, text: string) {
  const body = {
    body: {
      type: "doc",
      version: 1,
      content: text.split("\n\n").map((p) => ({ type: "paragraph", content: [{ type: "text", text: p }] })),
    },
  };
  const res = await fetch(`${config.jira.baseUrl}/rest/api/3/issue/${encodeURIComponent(key)}/comment`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Jira ${res.status} commenting ${key}: ${await res.text()}`);
}

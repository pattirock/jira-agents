import { ChatAnthropic } from "@langchain/anthropic";
import { config } from "./config.js";

export const llm = (kind: "smart" | "fast" = "fast") =>
  new ChatAnthropic({
    apiKey: config.anthropic.apiKey,
    model: kind === "smart" ? config.smartModel : config.fastModel,
    maxTokens: 16000,
  });

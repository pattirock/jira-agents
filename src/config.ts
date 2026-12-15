import dotenv from "dotenv";
import path from "node:path";

/**
 * All project-specific settings (target repo, branches, credentials, commands) come from an env file,
 * so the same pipeline can run against any repo / Jira project.
 *
 * Env file resolution: `--env <file>` CLI flag → `ENV_FILE` variable → `.env`.
 * Use one env file per target project, e.g. `npm start -- LK-123 --env envs/warehouse.env`.
 */
const envFlag = process.argv.indexOf("--env");
export const envFile = path.resolve(envFlag >= 0 ? process.argv[envFlag + 1] : process.env.ENV_FILE || ".env");
dotenv.config({ path: envFile });

const env = (k: string, d = "") => process.env[k]?.trim() || d;
const bool = (k: string, d = false) => (process.env[k] ? process.env[k] === "true" : d);
const list = (k: string, d = "") =>
  env(k, d)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

export const config = {
  anthropic: {
    apiKey: env("ANTHROPIC_API_KEY"),
  },
  smartModel: env("SMART_MODEL", "claude-opus-5-5"),
  fastModel: env("FAST_MODEL", "claude-sonnet-5-5"),

  /** Target repository the agents work on. `--repo` on the CLI overrides it. */
  repoPath: env("REPO_PATH") ? path.resolve(env("REPO_PATH")) : "",

  jira: {
    baseUrl: env("JIRA_BASE_URL").replace(/\/$/, ""),
    email: env("JIRA_EMAIL"),
    token: env("JIRA_API_TOKEN"),
    acField: env("JIRA_AC_FIELD"),
    postComments: bool("JIRA_POST_COMMENTS"),
  },

  git: {
    /** Branch the work branch is created from (required). */
    baseBranch: env("BASE_BRANCH"),
    branchPrefix: env("BRANCH_PREFIX", "feature/"),
    /** Work branch name. Placeholders: {prefix} {key} {slug} {type}. A template without placeholders is a fixed name. */
    branchTemplate: env("BRANCH_TEMPLATE", "{prefix}{key}-{slug}"),
    remote: env("GIT_REMOTE", "origin"),
    /** `git pull --ff-only` of the base branch before branching (best-effort). */
    pull: bool("GIT_PULL", true),
    push: bool("GIT_PUSH"),
  },

  cmd: {
    test: env("TEST_CMD", "npm test"),
    coverage: env("COVERAGE_CMD", "npx vitest run --coverage --coverage.reporter=json-summary"),
    coverageSummary: env("COVERAGE_SUMMARY", "coverage/coverage-summary.json"),
    coverageThreshold: Number(env("COVERAGE_THRESHOLD", "80")),
    deadCode: env("DEAD_CODE_CMD", "npx knip --reporter json"),
    audit: env("AUDIT_CMD", "npm audit --json"),
    allowed: list(
      "ALLOWED_COMMANDS",
      "npm test,npm run,npx vitest,npx jest,npx tsc,npx eslint,npx knip,npx prettier,git status,git diff,git log",
    ),
  },

  release: {
    strategy: env("VERSION_STRATEGY", "npm") as "npm" | "changesets",
    changesetPackages: list("CHANGESET_PACKAGES"),
  },

  maxFixRounds: Number(env("MAX_FIX_ROUNDS", "2")),
  reportDir: env("REPORT_DIR", "./reports"),
};

/** Fail fast, before any LLM/Jira/git call, if a required variable is missing from the env file. */
export function assertConfig(repoPath = config.repoPath) {
  const required: Record<string, string> = {
    ANTHROPIC_API_KEY: config.anthropic.apiKey,
    JIRA_BASE_URL: config.jira.baseUrl,
    JIRA_EMAIL: config.jira.email,
    JIRA_API_TOKEN: config.jira.token,
    BASE_BRANCH: config.git.baseBranch,
    "REPO_PATH (or --repo)": repoPath,
  };
  const missing = Object.entries(required)
    .filter(([, v]) => !v)
    .map(([k]) => k);
  if (missing.length) throw new Error(`Missing required settings in ${envFile}: ${missing.join(", ")}. See .env.example`);
  if (config.release.strategy === "changesets" && !config.release.changesetPackages.length)
    throw new Error(`VERSION_STRATEGY=changesets requires CHANGESET_PACKAGES in ${envFile}`);
}

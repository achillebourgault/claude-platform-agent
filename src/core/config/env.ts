import { readFileSync } from "node:fs";
import type { PermissionMode } from "@anthropic-ai/claude-agent-sdk";
import { apiKey } from "./api-key.js";

export function appVersion(): string {
    return (JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")) as { version: string }).version;
}

/**
 * Variables specific to a Claude Code / Claude Desktop session (account, organization, internal channels).
 * When `pclaude` is started from a terminal of that application they are inherited and distort the request
 * (the API answered "Credit balance is too low" despite a valid key): they are not passed to the SDK.
 */
const SESSION_ENV = /^(CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_PREVIEW_.*|CLAUDE_AGENT_SDK_.*|CLAUDE_CODE_(ACCOUNT_UUID|ORGANIZATION_UUID|USER_EMAIL|ENTRYPOINT|EXECPATH|SESSION_ID|SESSION_ATTENDED|SIMPLE|REPORT_FINDINGS|DISABLE_CRON|DISABLE_TERMINAL_TITLE|SDK_HAS_HOST_AUTH_REFRESH|HOST_.*|CHILD_.*|MESSAGING_.*|DESKTOP_.*|EMIT_.*|ENABLE_.*|STARTER_.*|STARTUP_.*|TERMINAL_.*))$/;

/** How deep in a chain of agents this process runs: absent for a person, 1 inside a session a person opened, and so on. */
export const LEVEL_ENV = "PCLAUDE_LEVEL";
/** "1" inside a session that runs with bypassPermissions. */
export const BYPASS_ENV = "PCLAUDE_BYPASS";

export function currentLevel(): number {
    return Number(process.env[LEVEL_ENV]) || 0;
}

/** The environment of a session started from here: the only place that gets pclaude's key. */
export function sdkEnv(permissionMode: PermissionMode): Record<string, string | undefined> {
    return {
        ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !SESSION_ENV.test(key))),
        ANTHROPIC_API_KEY: apiKey(),
        [LEVEL_ENV]: String(currentLevel() + 1),
        [BYPASS_ENV]: permissionMode === "bypassPermissions" ? "1" : "0",
    };
}

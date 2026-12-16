import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PCLAUDE_HOME } from "./settings.js";

const VARIABLE = "ANTHROPIC_API_KEY";

/**
 * pclaude's own key. It is not kept in an environment variable: every program would see it, and Claude Code would spend
 * API credits instead of using its plan.
 */
export const API_KEY_PATH = join(PCLAUDE_HOME, "api-key");

export const API_KEY_HELP = `No usable API key. Create one on https://platform.claude.com/settings/keys, then run "npm run setup" in the project folder.`;

export function ownApiKey(): string | undefined {
    try {
        return readFileSync(API_KEY_PATH, "utf8").trim() || undefined;
    } catch {
        return undefined;
    }
}

export function saveApiKey(key: string): void {
    mkdirSync(PCLAUDE_HOME, { recursive: true });
    writeFileSync(API_KEY_PATH, `${key}\n`, { mode: 0o600 });
    chmodSync(API_KEY_PATH, 0o600); // the mode above only applies to a new file
}

/** The user variable on Windows: a terminal opened before it was defined does not see it. */
export function registryApiKey(): string | undefined {
    if (process.platform !== "win32") return undefined;
    try {
        const out = execFileSync("reg", ["query", "HKCU\\Environment", "/v", VARIABLE], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
        return /ANTHROPIC_API_KEY\s+REG_(?:EXPAND_)?SZ\s+(.+)/.exec(out)?.[1]?.trim();
    } catch {
        return undefined;
    }
}

/** The key every program of the user sees. */
export const sharedApiKey = (): string | undefined => process.env[VARIABLE] || registryApiKey();

export const apiKey = (): string | undefined => ownApiKey() ?? sharedApiKey();

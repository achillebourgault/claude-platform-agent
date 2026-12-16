import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { errorText } from "../format.js";
import { oneOf, parseAutoCompact, parseCacheTtl, parseEffort, parseModel, parsePermissionMode } from "./models.js";

type Json = Record<string, unknown>;

/** pclaude's own files: its configuration, its spending and the agents it runs in the background. */
export const PCLAUDE_HOME = process.env.PCLAUDE_HOME ?? join(homedir(), ".pclaude");
export const CONFIG_PATH = join(PCLAUDE_HOME, "config.json");
/** Claude Code's own folder. */
export const CLAUDE_HOME = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
/** Claude Code's user settings: read for the defaults pclaude does not set itself, never written. */
export const CLAUDE_SETTINGS_PATH = join(CLAUDE_HOME, "settings.json");

interface Setting<T> {
    fallback: T;
    parse(text: string): T;
    /** Where Claude Code keeps the equivalent. */
    fromClaude?(settings: Json): unknown;
}

function setting<T>(fallback: T, parse: (text: string) => T, fromClaude?: (settings: Json) => unknown): Setting<T> {
    return { fallback, parse, fromClaude };
}

function numberWhere(expected: string, valid: (n: number) => boolean): (text: string) => number {
    return (text) => {
        if (!valid(Number(text))) throw new Error(`Expected ${expected}, not ${text}`);
        return Number(text);
    };
}

const count = numberWhere("a whole number, 1 or more", (n) => Number.isInteger(n) && n >= 1);
const amount = numberWhere("an amount in USD, or 0 for no limit", (n) => Number.isFinite(n) && n >= 0);

const parseBoolean = (text: string): boolean => oneOf("value", ["true", "false"])(text) === "true";

const SETTINGS = {
    model: setting("sonnet", parseModel, (s) => s.model),
    effort: setting("medium", parseEffort, (s) => s.effortLevel),
    "permission-mode": setting("auto", parsePermissionMode, (s) => (s.permissions as Json | undefined)?.defaultMode),
    thinking: setting(false, parseBoolean, (s) => s.alwaysThinkingEnabled),
    "cache-ttl": setting("auto", parseCacheTtl, (s) => s.promptCacheTtl),
    /** In tokens (100k to 1m); 0 lets the SDK choose. */
    "auto-compact": setting(0, parseAutoCompact, (s) => s.autoCompactWindow),
    /** Whether an agent may start other agents. */
    delegate: setting(true, parseBoolean),
    /** How many levels of agents may start agents: 1 lets a session start some, which cannot start more. */
    "max-depth": setting(1, count),
    "max-agents": setting(8, count),
    /** Ceiling in USD for each run of a pclaude agent; 0 means none. */
    "agent-budget": setting(0, amount),
    /** Ceiling in USD for everything pclaude spends in one billing cycle; 0 means none. */
    "monthly-budget": setting(0, amount),
    /** The day of the month the plan's credits renew; a month too short for it starts its cycle on its last day. */
    "billing-day": setting(1, numberWhere("a day of the month, 1 to 31", (n) => Number.isInteger(n) && n >= 1 && n <= 31)),
    /** Whether an interactive session says when a newer pclaude is on the remote (checked once a day). */
    "check-updates": setting(true, parseBoolean),
};

type SettingKey = keyof typeof SETTINGS;
type Config = { [K in SettingKey]: ReturnType<(typeof SETTINGS)[K]["parse"]> };

export const CONFIG_KEYS = Object.keys(SETTINGS) as SettingKey[];

/** A missing file is an empty object. */
function readJson(path: string): Json {
    let text: string;
    try {
        text = readFileSync(path, "utf8");
    } catch {
        return {};
    }
    const raw: unknown = JSON.parse(text);
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error("expected a JSON object");
    return raw as Json;
}

/** pclaude's own file must be valid: overwriting or ignoring a damaged one would lose the user's settings. */
function readOwn(): Json {
    try {
        return readJson(CONFIG_PATH);
    } catch (error) {
        throw new Error(`${CONFIG_PATH} cannot be read: ${errorText(error)}`);
    }
}

function readClaude(): Json {
    try {
        return readJson(CLAUDE_SETTINGS_PATH);
    } catch {
        return {};
    }
}

function parseAs(key: SettingKey, value: unknown): unknown {
    try {
        return SETTINGS[key].parse(String(value));
    } catch (error) {
        throw new Error(`${key}: ${errorText(error)}`);
    }
}

function resolve(key: SettingKey, own: Json, claude: Json): { value: unknown; source: string } {
    if (own[key] !== undefined) {
        try {
            return { value: parseAs(key, own[key]), source: "pclaude" };
        } catch (error) {
            throw new Error(`${CONFIG_PATH}: ${errorText(error)}`);
        }
    }
    const { fallback, fromClaude }: Setting<unknown> = SETTINGS[key];
    const inherited = fromClaude?.(claude);
    if (inherited !== undefined) {
        try {
            return { value: parseAs(key, inherited), source: "Claude Code" };
        } catch {
            // a value only Claude Code understands: pclaude's default applies
        }
    }
    return { value: fallback, source: "default" };
}

/** Each setting with where it comes from: pclaude's configuration, else Claude Code's, else the default. */
export function explainConfig(): { key: SettingKey; value: unknown; source: string }[] {
    const own = readOwn();
    const claude = readClaude();
    return CONFIG_KEYS.map((key) => ({ key, ...resolve(key, own, claude) }));
}

export function loadConfig(): Config {
    return Object.fromEntries(explainConfig().map(({ key, value }) => [key, value])) as Config;
}

/** Without a value, the setting goes back to Claude Code's value or the default. */
export function setConfigValue(key: string, value: string | undefined): void {
    const known = CONFIG_KEYS.find((k) => k === key);
    if (!known) throw new Error(`Unknown key: ${key} (${CONFIG_KEYS.join(", ")})`);
    const own = readOwn();
    if (value === undefined) delete own[known];
    else {
        parseAs(known, value);
        own[known] = value;
    }
    mkdirSync(PCLAUDE_HOME, { recursive: true, mode: 0o700 });
    writeFileSync(CONFIG_PATH, JSON.stringify(own, null, 2) + "\n", "utf8");
}

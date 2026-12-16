import { statSync } from "node:fs";
import * as path from "node:path";
import { parseArgs, type ParseArgsOptionsConfig } from "node:util";
import { oneOf, parseAutoCompact, parseCacheTtl, parseEffort, parseModel, parsePermissionMode } from "../config/models.js";
import { errorText } from "../format.js";
import { defaultOptions, OUTPUT_FORMATS, type RunOptions } from "../sdk/options.js";

/** A command that was typed wrong: exit code 2. */
export class UsageError extends Error {}

/** Runs a check on what the user typed. */
function checked<T>(check: () => T): T {
    try {
        return check();
    } catch (error) {
        throw new UsageError(errorText(error));
    }
}

export function parse<T extends ParseArgsOptionsConfig>(args: string[], options: T) {
    return checked(() => parseArgs({ args, options, allowPositionals: true, strict: true }));
}

/** The value of a flag, checked; undefined when it was not given. */
export function flag<T>(value: string | undefined, check: (text: string) => T): T | undefined {
    return value === undefined ? undefined : checked(() => check(value));
}

export function numberFlag(name: string, value: string | undefined, expected: string, valid: (n: number) => boolean): number | undefined {
    return flag(value, (text) => {
        if (!valid(Number(text))) throw new Error(`${name} expects ${expected}.`);
        return Number(text);
    });
}

export const isCount = (n: number): boolean => Number.isInteger(n) && n > 0;

export function folder(name: string, value: string): string {
    const resolved = path.resolve(value);
    if (!statSync(resolved, { throwIfNoEntry: false })?.isDirectory()) throw new UsageError(`${name}: not a folder: ${resolved}`);
    return resolved;
}

/** "Bash(git log:*),Read" or "Read Edit" → ["Bash(git log:*)", "Read", "Edit"] (commas inside parentheses are kept). */
export function splitList(value: string): string[] {
    return value.split(/[\s,]+(?![^(]*\))/).filter(Boolean);
}

const text = { type: "string" } as const;
const list = { type: "string", multiple: true } as const;
const on = { type: "boolean" } as const;

/** The flags that a conversation and a background agent have in common. */
export const SHARED_FLAGS = {
    model: { ...text, short: "m" },
    effort: { ...text, short: "e" },
    "permission-mode": text,
    "add-dir": list,
    "allowed-tools": list,
    "disallowed-tools": list,
    "append-system-prompt": text,
    "max-turns": text,
    "max-budget": text,
    thinking: on,
    "no-thinking": on,
    "cache-ttl": text,
    "auto-compact": text,
    "mcp-config": text,
} as const;

type FlagValue<F> = F extends { multiple: true } ? string[] : F extends { type: "boolean" } ? boolean : string;
type SharedValues = { [K in keyof typeof SHARED_FLAGS]?: FlagValue<(typeof SHARED_FLAGS)[K]> };

/** A --mcp-config file, by its full path: an agent may read it from another folder. */
function mcpFile(value: string): string {
    const resolved = path.resolve(value);
    if (!statSync(resolved, { throwIfNoEntry: false })?.isFile()) throw new Error(`--mcp-config: no such file: ${resolved}`);
    return resolved;
}

/** The shared flags, checked. */
export function readShared(values: SharedValues) {
    return {
        model: flag(values.model, parseModel),
        effort: flag(values.effort, parseEffort),
        permissionMode: flag(values["permission-mode"], parsePermissionMode),
        addDirs: values["add-dir"] ?? [],
        allowedTools: (values["allowed-tools"] ?? []).flatMap(splitList),
        disallowedTools: (values["disallowed-tools"] ?? []).flatMap(splitList),
        appendSystemPrompt: values["append-system-prompt"],
        maxTurns: numberFlag("--max-turns", values["max-turns"], "a positive integer", isCount),
        maxBudgetUsd: numberFlag("--max-budget", values["max-budget"], "an amount in USD > 0", (n) => Number.isFinite(n) && n > 0),
        thinking: values["no-thinking"] ? false : values.thinking,
        cacheTtl: flag(values["cache-ttl"], parseCacheTtl),
        autoCompact: flag(values["auto-compact"], parseAutoCompact),
        mcpConfig: flag(values["mcp-config"], mcpFile),
    };
}

/** The options of a conversation: what the command line says, else the configuration. */
export function parseRun(args: string[]): RunOptions | "help" | "version" {
    const known = args.map((arg) => arg.replace(/^--(dis)?allowedTools(?==|$)/, "--$1allowed-tools")); // Claude Code's spelling
    const { values, positionals } = parse(known, {
        ...SHARED_FLAGS,
        print: { ...on, short: "p" },
        interactive: { ...on, short: "i" }, // accepted for compatibility: the session is interactive whenever the terminal is
        continue: { ...on, short: "c" },
        resume: { ...text, short: "r" },
        "fork-session": on,
        "output-format": text,
        help: { ...on, short: "h" },
        version: { ...on, short: "v" },
    });
    if (values.help) return "help";
    if (values.version) return "version";
    const defaults = defaultOptions();
    const shared = readShared(values);
    return {
        ...defaults,
        ...shared,
        model: shared.model ?? defaults.model,
        effort: shared.effort ?? defaults.effort,
        permissionMode: shared.permissionMode ?? defaults.permissionMode,
        thinking: shared.thinking ?? defaults.thinking,
        cacheTtl: shared.cacheTtl ?? defaults.cacheTtl,
        autoCompact: shared.autoCompact ?? defaults.autoCompact,
        prompt: positionals.join(" ").trim(),
        print: values.print ?? false,
        continueLast: values.continue ?? false,
        resume: values.resume,
        forkSession: values["fork-session"] ?? false,
        outputFormat: flag(values["output-format"], oneOf("output format", OUTPUT_FORMATS)) ?? "text",
    };
}

async function readStdin(): Promise<string> {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Uint8Array));
    return Buffer.concat(chunks).toString("utf8").trim();
}

/** A text given as an argument, or on stdin when there is none (or "-"). */
export async function textFrom(words: string[], what: string): Promise<string> {
    const given = words.join(" ").trim();
    const found = given && given !== "-" ? given : process.stdin.isTTY ? "" : await readStdin();
    if (!found) throw new UsageError(`Missing ${what} (argument or stdin).`);
    return found;
}

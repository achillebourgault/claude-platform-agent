import type { EffortLevel, PermissionMode } from "@anthropic-ai/claude-agent-sdk";

/** A parser for a closed list of values, whatever their case. */
export function oneOf<T extends string>(what: string, values: readonly T[]): (text: string) => T {
    return (text) => {
        const value = values.find((v) => v.toLowerCase() === text.toLowerCase());
        if (value === undefined) throw new Error(`Invalid ${what}: ${text} (${values.join(", ")})`);
        return value;
    };
}

export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const satisfies readonly EffortLevel[];
export type Effort = (typeof EFFORTS)[number];
export const parseEffort = oneOf("effort", EFFORTS);

export const PERMISSION_MODES = ["default", "acceptEdits", "bypassPermissions", "plan", "dontAsk", "auto"] as const satisfies readonly PermissionMode[];
export const parsePermissionMode = oneOf<PermissionMode>("permission mode", PERMISSION_MODES);

/** Prompt cache lifetime: auto = 1h in an interactive session, 5m in -p mode. */
const CACHE_TTLS = ["auto", "5m", "1h"] as const;
export type CacheTtl = (typeof CACHE_TTLS)[number];
export const parseCacheTtl = oneOf("cache-ttl", CACHE_TTLS);

/** The aliases, with the version behind each while the SDK's model list is not known yet. */
const KNOWN_MODELS: Record<string, string> = {
    opus: "claude-opus-5-5",
    sonnet: "claude-sonnet-5-5",
    haiku: "claude-haiku-5-5",
    fable: "claude-fable-5-2",
};
export const MODEL_ALIASES = Object.keys(KNOWN_MODELS);

/** An alias, or a full model id (claude-...). */
export function parseModel(text: string): string {
    const alias = MODEL_ALIASES.find((a) => a === text.toLowerCase());
    if (!alias && !/^claude-[\w.\-[\]]+$/i.test(text)) throw new Error(`Invalid model: ${text} (${MODEL_ALIASES.join(", ")} or a claude-... id)`);
    return alias ?? text;
}

/** "claude-sonnet-5-5" and the alias "sonnet" → "Sonnet 5.5". */
export function prettyModel(id: string): string {
    const name = id.replace(/\[.*\]$/, "");
    const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
    const modern = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(name);
    if (modern) return `${cap(modern[1]!)} ${modern[2]}${modern[3] ? "." + modern[3] : ""}`;
    const legacy = /^claude-(\d+)(?:-(\d{1,2}))?-([a-z]+)(?:-\d{8})?$/.exec(name);
    if (legacy) return `${cap(legacy[3]!)} ${legacy[1]}${legacy[2] ? "." + legacy[2] : ""}`;
    const known = KNOWN_MODELS[name];
    return known ? prettyModel(known) : cap(name);
}

/** Auto-compact window in tokens from "auto", "300k", "1m" or "250000"; 0 means automatic. */
export function parseAutoCompact(text: string): number {
    const value = text.trim().toLowerCase();
    if (value === "auto" || value === "0") return 0;
    const match = /^(\d+(?:\.\d+)?)([km]?)$/.exec(value);
    if (!match) throw new Error("auto-compact: auto, or a token count such as 300k, 500000 or 1m");
    const tokens = Math.round(Number(match[1]) * { m: 1_000_000, k: 1_000, "": 1 }[match[2] as "m" | "k" | ""]);
    if (tokens < 100_000 || tokens > 1_000_000) throw new Error("auto-compact: between 100k and 1m tokens");
    return tokens;
}

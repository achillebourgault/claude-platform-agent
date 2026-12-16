import { CLAUDE_SETTINGS_PATH, CONFIG_PATH, explainConfig, setConfigValue } from "../config/settings.js";
import { bold, dim, line } from "../ui/style.js";
import { UsageError } from "./options.js";

/** Settings where 0 has a meaning of its own. */
const ZERO_TEXT: Record<string, string> = { "auto-compact": "auto", "agent-budget": "no limit", "monthly-budget": "no limit" };

export function displayConfig(): void {
    line(`${bold("Configuration")} ${dim(CONFIG_PATH)}`);
    for (const { key, value, source } of explainConfig()) {
        const text = (value === 0 && ZERO_TEXT[key]) || String(value) || "none"; // an empty list is ""
        line(`  ${key.padEnd(17)}${text.padEnd(22)}${dim(source)}`);
    }
    line(dim(`  What you do not set here comes from Claude Code (${CLAUDE_SETTINGS_PATH}).`));
}

/** pclaude config [show] | set <key> <value> | unset <key> */
export function configCommand(args: string[]): number {
    const [action = "show", key, value] = args;
    const expected = { show: 1, set: 3, unset: 2 }[action];
    if (args.length > 0 && args.length !== expected) {
        throw new UsageError("Usage: pclaude config [show] | pclaude config set <key> <value> | pclaude config unset <key>");
    }
    if (key) setConfigValue(key, value);
    displayConfig();
    return 0;
}

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, parse, resolve } from "node:path";
import { CLAUDE_HOME } from "./settings.js";

export const API_INSTRUCTIONS_FILE = "CLAUDE-API.md";

/** What CLAUDE-API.md files change: their text for the system prompt, and the CLAUDE.md files they replace. */
export interface ApiInstructions {
    prompt: string;
    replaced: string[];
}

const MARKDOWN_LINK = /\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g;

const samePath = (a: string, b: string): boolean => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);

/** True when the first non-empty line of `text`, read from `folder`, links to `target`. */
export function linksTo(text: string, folder: string, target: string): boolean {
    const first = text.split(/\r?\n/).find((row) => row.trim() !== "") ?? "";
    for (const [, href] of first.matchAll(MARKDOWN_LINK)) {
        const path = decodeURI(href!.split("#")[0]!);
        if (path && samePath(resolve(folder, path), target)) return true;
    }
    return false;
}

/** The folders where Claude Code looks for CLAUDE.md: the user's, then each folder from the root down to `cwd`. */
function memoryFolders(cwd: string): string[] {
    const projects: string[] = [];
    for (let dir = resolve(cwd); ; dir = dirname(dir)) {
        projects.unshift(dir, join(dir, ".claude"));
        if (dir === parse(dir).root) break;
    }
    return [CLAUDE_HOME, ...projects];
}

/**
 * A CLAUDE-API.md gives pclaude its own instructions. Next to a CLAUDE.md it replaces it, unless its first line links
 * to that CLAUDE.md: then both are read.
 */
export function apiInstructions(cwd: string): ApiInstructions {
    const sections: string[] = [];
    const replaced: string[] = [];
    for (const folder of new Set(memoryFolders(cwd))) {
        const file = join(folder, API_INSTRUCTIONS_FILE);
        if (!existsSync(file)) continue;
        const text = readFileSync(file, "utf8");
        const claudeMd = join(folder, "CLAUDE.md");
        if (existsSync(claudeMd) && !linksTo(text, folder, claudeMd)) replaced.push(claudeMd);
        sections.push(`Contents of ${file} (instructions for this agent, they override default behavior: follow them exactly as written):\n\n${text.trim()}`);
    }
    return { prompt: sections.join("\n\n"), replaced };
}

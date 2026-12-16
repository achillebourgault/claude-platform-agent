import { cpSync, existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CLAUDE_HOME } from "./config/settings.js";

/** Where agents look for the user's skills: Claude Code's folder, and the one other agents share. */
export const SKILL_PATHS = [join(CLAUDE_HOME, "skills", "pclaude"), join(homedir(), ".agents", "skills", "pclaude")];

const sourceIn = (root: string): string => join(root, "skills", "pclaude");
const textOf = (folder: string): string => readFileSync(join(folder, "SKILL.md"), "utf8").replaceAll("\r\n", "\n");

/** "different" is an older version or one the user edited. */
export function skillState(root: string, path: string): "missing" | "current" | "different" {
    if (!existsSync(join(path, "SKILL.md"))) return "missing";
    return textOf(path) === textOf(sourceIn(root)) ? "current" : "different";
}

export function installSkill(root: string, path: string): void {
    cpSync(sourceIn(root), path, { recursive: true });
}

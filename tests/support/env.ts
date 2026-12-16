import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Import this before anything from src/: modules read PCLAUDE_HOME and CLAUDE_CONFIG_DIR when they load,
 * and node runs every test file in a process of its own, so this gives the file a home that is only its own.
 */
export const root = mkdtempSync(join(tmpdir(), "pc-"));
export const home = join(root, "h");
export const claudeDir = join(root, "c");
export const userHome = join(root, "u");
export const apiKey = "sk-ant-test-unit";

for (const dir of [home, claudeDir, userHome]) mkdirSync(dir, { recursive: true });

for (const name of Object.keys(process.env)) {
    if (/^(ANTHROPIC_|CLAUDE|PCLAUDE_)/i.test(name)) delete process.env[name];
}
Object.assign(process.env, {
    PCLAUDE_HOME: home,
    CLAUDE_CONFIG_DIR: claudeDir,
    HOME: userHome,
    USERPROFILE: userHome,
    ANTHROPIC_API_KEY: apiKey,
});

process.on("exit", () => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

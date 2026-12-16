import type { PermissionMode } from "@anthropic-ai/claude-agent-sdk";
import { BYPASS_ENV, currentLevel } from "./env.js";
import { loadConfig } from "./settings.js";

/** Throws when the configuration forbids starting this agent from here; returns the new agent's level. */
export function checkPolicy(options: { permissionMode: PermissionMode }, active: number): number {
    const config = loadConfig();
    const level = currentLevel();
    if (active >= config["max-agents"]) {
        throw new Error(`${active} agents are already working (max-agents). Wait for one, or raise it: pclaude config set max-agents <n>`);
    }
    if (level === 0) return 1; // a person, or an agent pclaude did not start
    if (level > config["max-depth"]) throw new Error("This agent was started by another agent and may not start more (max-depth). Do the work yourself.");
    if (!config.delegate) throw new Error("The user's configuration does not let agents start other agents (delegate).");
    if (options.permissionMode === "bypassPermissions" && process.env[BYPASS_ENV] !== "1") {
        throw new Error("Only an agent that runs with bypassPermissions may start another one with it.");
    }
    return level + 1;
}

/** Tells a session how to start other agents; undefined when the configuration does not let it. */
export function delegationPrompt(): string | undefined {
    const config = loadConfig();
    if (!config.delegate || currentLevel() + 1 > config["max-depth"]) return undefined;
    return `# Starting other agents
From the shell, \`pclaude\` runs separate Claude agents in the background, each with its own conversation, paid with the user's Claude Platform credits.
\`pclaude start [-m model] "<self-contained task>"\` prints an id. \`pclaude wait <id>...\` returns the results (run it as a background command if you have other work). \`pclaude send <id> "<message>"\` continues the conversation, \`pclaude logs <id>\` shows what the agent did, \`pclaude stop <id>\` stops it.
\`start --worktree\` gives an agent its own git worktree, for edits in parallel: \`pclaude diff <id>\` shows its changes, \`pclaude apply <id>\` brings them to the checkout.
Use them when the user asks for another agent or model, or for long independent work. For an ordinary subtask, your own subagent tool is cheaper.`;
}

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import * as path from "node:path";
import type { SDKControlGetContextUsageResponse } from "@anthropic-ai/claude-agent-sdk";
import { listAgents } from "../../../agents/launcher.js";
import { readEvents } from "../../../agents/store.js";
import { eventLines, reportLines } from "../../../agents/commands/view.js";
import { prettyModel } from "../../../core/config/models.js";
import { compact, truncate } from "../../../core/format.js";
import { currentReport, cycleLine } from "../../../core/spending/report.js";
import { screen } from "../../../core/ui/screen.js";
import { bold, dim, green, line, red, yellow } from "../../../core/ui/style.js";
import type { CommandContext, SlashCommand } from "./command.js";

type ContextUsage = SDKControlGetContextUsageResponse;
type ContextCategory = ContextUsage["categories"][number];

/** 256-color palette for the context categories, by category id (the SDK colors are theme names). */
const CATEGORY_COLORS: Record<string, number> = {
    system_prompt: 246,
    system_tools: 244,
    mcp_tools: 75,
    mcp_instructions: 110,
    custom_agents: 141,
    memory_files: 180,
    skills: 215,
    messages: 209,
    autocompact_buffer: 240,
    compact_buffer: 240,
};

const DETAILS_MIN_WIDTH = 44;

async function status({ session }: CommandContext): Promise<void> {
    const [account, servers] = await Promise.all([session.ask((q) => q.accountInfo()), session.ask((q) => q.mcpServerStatus())]);
    const rows = {
        folder: process.cwd(),
        model: session.modelLabel(),
        effort: session.effort,
        permissions: session.permissionMode,
        session: session.sessionId ?? "none yet",
        account: account && ([account.apiKeySource ?? account.tokenSource, account.apiProvider, account.organization].filter(Boolean).join(" · ") || "unknown"),
        "MCP servers": servers && `${servers.filter((s) => s.status === "connected").length}/${servers.length} connected`,
        usage: session.usage.summary(),
    };
    line(bold("Status"));
    for (const [key, value] of Object.entries(rows)) if (value) line(`  ${dim(key.padEnd(13))}${value}`);
}

/** Text in the color of its category; free space is left dim. */
function paint(category: ContextCategory | undefined, text: string): string {
    if (!category || category.kind === "free") return dim(text);
    return `\x1b[38;5;${CATEGORY_COLORS[category.id ?? ""] ?? 252}m${text}\x1b[39m`;
}

/** Context usage like Claude Code: a grid of squares, one color per category, details on the right. */
async function context({ session }: CommandContext): Promise<void> {
    const usage = await session.ask((q) => q.getContextUsage({ detail: "summary" }));
    if (!usage) throw new Error("The SDK did not return the context usage.");
    const grid = contextGrid(usage);
    const details = contextDetails(usage);
    const gridWidth = (usage.gridRows[0]?.length ?? 0) * 2 - 1;
    const sideBySide = screen.columns >= gridWidth + 4 + DETAILS_MIN_WIDTH;
    const rows = sideBySide
        ? Array.from({ length: Math.max(grid.length, details.length) }, (_, i) => `${grid[i] ?? " ".repeat(gridWidth)}   ${details[i] ?? ""}`)
        : [...grid, "", ...details];
    line();
    for (const row of rows) line(` ${row}`);
    line();
}

function contextGrid(usage: ContextUsage): string[] {
    const byName = new Map(usage.categories.map((c) => [c.name, c]));
    return usage.gridRows.map((row) =>
        row
            .map((cell) => {
                const category = byName.get(cell.categoryName);
                const free = category?.kind === "free" || !cell.isFilled;
                return paint(category, category?.kind === "buffer" ? "⛝" : free ? "⛶" : cell.squareFullness >= 0.7 ? "⛁" : "⛀");
            })
            .join(" "),
    );
}

function contextDetails(usage: ContextUsage): string[] {
    const window = usage.maxTokens >= 1_000_000 ? `${+(usage.maxTokens / 1_000_000).toFixed(1)}m` : compact(usage.maxTokens);
    const percent = (tokens: number): string => `${((tokens / Math.max(1, usage.maxTokens)) * 100).toFixed(1)}%`;
    const shown = usage.categories.filter((c) => c.kind !== "deferred" && (c.tokens > 0 || c.kind === "free"));
    return [
        bold(prettyModel(usage.model)),
        dim(usage.model),
        `${compact(usage.totalTokens)}/${window} tokens (${Math.round(usage.percentage)}%)`,
        "",
        dim("Estimated usage by category"),
        ...shown.map((c) => `${paint(c, c.kind === "free" ? "⛶" : c.kind === "buffer" ? "⛝" : "⛁")} ${c.name}: ${dim(`${compact(c.tokens)} (${percent(c.tokens)})`)}`),
        ...(usage.skills ? ["", dim(`${usage.skills.totalSkills} skills`)] : []),
        ...(usage.memoryFiles.length > 0 ? [dim(`${usage.memoryFiles.length} memory files (CLAUDE.md…)`)] : []),
    ];
}

async function mcp({ session }: CommandContext): Promise<void> {
    const servers = await session.ask((q) => q.mcpServerStatus());
    if (!servers?.length) return line(dim("No MCP servers configured (add them in .mcp.json or your Claude settings)."));
    for (const s of servers) {
        const mark = s.status === "connected" ? green("●") : s.status === "failed" ? red("●") : yellow("●");
        const error = s.error ? "  " + red(truncate(s.error, Math.max(20, screen.columns - 14 - s.name.length - s.status.length))) : "";
        line(`  ${mark} ${bold(s.name)}  ${dim(s.status)}${error}`);
    }
}

async function subagents({ session }: CommandContext): Promise<void> {
    const list = await session.ask((q) => q.supportedAgents());
    if (!list?.length) return line(dim("No agents available yet (send a message first, or define them in .claude/agents/)."));
    for (const a of list) {
        const model = a.model ? ` (${a.model})` : "";
        line(`  ${bold(a.name)}${dim(model)}  ${dim(truncate(a.description, Math.max(20, screen.columns - 8 - a.name.length - model.length)))}`);
    }
}

/** Shows what a background agent (pclaude start) is doing or did, whoever started it. */
async function threads({ term, arg }: CommandContext): Promise<void> {
    const agents = (await listAgents()).slice(0, 20);
    if (agents.length === 0) return line(dim("No background agents yet. Ask for one, or use: pclaude start"));
    let agent = agents.find((a) => a.spec.id === arg || a.spec.name === arg);
    if (!agent) {
        const options = agents.map(({ spec, state }) => ({ label: `${spec.id} ${spec.name}`, description: state.status }));
        const picked = await term.choose({ title: "Background agents", options });
        if (picked === undefined) return;
        agent = agents[picked]!;
    }
    const { id } = agent.spec;
    for (const event of readEvents(id).slice(-60)) for (const row of eventLines(id, event, false)) line(row);
    line();
    line(reportLines(agent)[0]);
}

function memory(): void {
    const files = [path.join(homedir(), ".claude", "CLAUDE.md"), path.resolve("CLAUDE.md"), path.resolve(".claude", "CLAUDE.md"), path.resolve("CLAUDE.local.md")];
    line(bold("Memory files (CLAUDE.md)"));
    for (const file of files) {
        if (existsSync(file)) line(`  ${green("✓")} ${file}${dim(`  ${readFileSync(file, "utf8").split("\n").length} lines`)}`);
        else line(dim(`  · ${file}`));
    }
    line(dim("  Ask the agent to edit them, or open them in your editor."));
}

function cost({ session }: CommandContext): void {
    const now = new Date();
    line(session.usage.summary());
    line(dim(cycleLine(currentReport(now), now)));
}

export const INFO_COMMANDS: readonly SlashCommand[] = [
    { name: "status", description: "Show model, session, account and MCP status", run: status },
    { name: "context", description: "Show how full the context window is", run: context },
    { name: "mcp", description: "List MCP servers and their status", run: mcp },
    { name: "agents", description: "List the available subagent types", run: subagents },
    { name: "threads", description: "Show the thread of a background agent (menu, or /threads <id>)", run: threads },
    { name: "memory", description: "Show the CLAUDE.md files in use", run: memory },
    { name: "cost", aliases: ["usage"], description: "Show tokens, cache reuse and estimated cost", run: cost },
];

import { readFileSync } from "node:fs";
import type { CanUseTool, McpServerConfig, Options, PermissionMode } from "@anthropic-ai/claude-agent-sdk";
import { delegationPrompt } from "../config/delegation.js";
import { sdkEnv } from "../config/env.js";
import { apiInstructions } from "../config/instructions.js";
import type { CacheTtl, Effort } from "../config/models.js";
import { loadConfig } from "../config/settings.js";
import { asRecord } from "./content.js";

// The SDK warns on stderr that canUseTool is skipped in bypassPermissions and for bare --allowed-tools names. Both are
// what the user chose, and the warning would be drawn over the interface.
const emitWarning = process.emitWarning.bind(process) as (...args: unknown[]) => void;
process.emitWarning = ((...args: unknown[]) => {
    if (asRecord(args[1]).code !== "CLAUDE_SDK_CAN_USE_TOOL_SHADOWED") emitWarning(...args);
}) as typeof process.emitWarning;

export const OUTPUT_FORMATS = ["text", "json", "stream-json"] as const;

/** How to run a conversation, from the configuration and the command line. */
export interface RunOptions {
    cwd: string;
    model: string;
    effort: Effort;
    permissionMode: PermissionMode;
    thinking: boolean;
    cacheTtl: CacheTtl;
    /** In tokens; 0 is the SDK's choice. */
    autoCompact: number;
    prompt: string;
    print: boolean;
    continueLast: boolean;
    resume?: string;
    addDirs: string[];
    allowedTools: string[];
    disallowedTools: string[];
    appendSystemPrompt?: string;
    mcpConfig?: string;
    forkSession: boolean;
    outputFormat: (typeof OUTPUT_FORMATS)[number];
    maxTurns?: number;
    maxBudgetUsd?: number;
}

export function defaultOptions(): RunOptions {
    const config = loadConfig();
    return {
        cwd: process.cwd(),
        model: config.model,
        effort: config.effort,
        permissionMode: config["permission-mode"],
        thinking: config.thinking,
        cacheTtl: config["cache-ttl"],
        autoCompact: config["auto-compact"],
        prompt: "",
        print: false,
        continueLast: false,
        addDirs: [],
        allowedTools: [],
        disallowedTools: [],
        forkSession: false,
        outputFormat: "text",
    };
}

/** Which conversation a query starts with: a new one, a stored one (resume) or the most recent one (continueLast). */
export interface OpenRequest {
    resume?: string;
    continueLast?: boolean;
    /** --fork-session: resume into a copy of the stored conversation. */
    fork?: boolean;
}

/** Reads a --mcp-config file: either { "mcpServers": {...} } or the server map itself. */
function readMcpConfig(file: string): Record<string, McpServerConfig> {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    const servers = asRecord(parsed).mcpServers ?? parsed;
    if (typeof servers !== "object" || servers === null) throw new Error(`${file}: no MCP servers found`);
    return servers as Record<string, McpServerConfig>;
}

/** The SDK options for one query(). */
export function queryOptions(opts: RunOptions, request: OpenRequest, interactive: boolean, canUseTool: CanUseTool): Options {
    const instructions = apiInstructions(opts.cwd);
    const append = [instructions.prompt, opts.appendSystemPrompt, delegationPrompt()].filter(Boolean).join("\n\n");
    return {
        cwd: opts.cwd,
        model: opts.model,
        effort: opts.effort,
        permissionMode: opts.permissionMode,
        settingSources: ["user", "project", "local"],
        tools: { type: "preset", preset: "claude_code" },
        systemPrompt: { type: "preset", preset: "claude_code", append: append || undefined },
        enableFileCheckpointing: true,
        allowedTools: opts.allowedTools,
        disallowedTools: opts.disallowedTools,
        mcpServers: opts.mcpConfig ? readMcpConfig(opts.mcpConfig) : undefined,
        env: sdkEnv(opts.permissionMode),
        settings: {
            // 1h when interactive (long pauses), 5m for one-shot
            promptCacheTtl: opts.cacheTtl !== "auto" ? opts.cacheTtl : interactive ? "1h" : "5m",
            autoCompactWindow: opts.autoCompact || undefined,
            claudeMdExcludes: instructions.replaced.length > 0 ? instructions.replaced : undefined,
        },
        includePartialMessages: true,
        canUseTool,
        additionalDirectories: opts.addDirs,
        allowDangerouslySkipPermissions: opts.permissionMode === "bypassPermissions" || undefined,
        thinking: opts.thinking ? { type: "adaptive", display: "summarized" } : undefined,
        maxTurns: opts.maxTurns,
        maxBudgetUsd: opts.maxBudgetUsd,
        resume: request.resume,
        continue: request.continueLast,
        forkSession: request.fork,
    };
}

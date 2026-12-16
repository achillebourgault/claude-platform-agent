import type { PermissionMode, PermissionUpdate } from "@anthropic-ai/claude-agent-sdk";
import type { CacheTtl, Effort } from "../core/config/models.js";

/** The git worktree an agent works in, made by `pclaude start --worktree`. */
export interface WorktreeInfo {
    /** The checkout the agent was started from, where its changes are applied. */
    repo: string;
    base: string;
    branch: string;
    path: string;
}

/** What an agent was started with. Written once. */
export interface AgentSpec {
    id: string;
    /** Proves to the agent's process that a request comes from someone who can read this file. */
    token: string;
    name: string;
    cwd: string;
    model?: string;
    effort?: Effort;
    permissionMode: PermissionMode;
    allowedTools: string[];
    disallowedTools: string[];
    addDirs: string[];
    appendSystemPrompt?: string;
    maxTurns?: number;
    maxBudgetUsd?: number;
    /** Absent: the configured default. */
    thinking?: boolean;
    cacheTtl?: CacheTtl;
    autoCompact?: number;
    mcpConfig?: string;
    worktree?: WorktreeInfo;
    /** 1 for an agent started by a person or a foreign agent, 2 for one started by a pclaude session, and so on. */
    level: number;
    createdAt: number;
}

/** working: in a turn; waiting: blocked on a request; the others: no process, ready for a message. */
export type AgentStatus = "working" | "waiting" | "done" | "failed" | "stopped";

export interface AgentRequest {
    id: string;
    kind: "permission" | "question" | "plan";
    tool: string;
    input: Record<string, unknown>;
    reason?: string;
}

export interface AgentState {
    status: AgentStatus;
    /** The SDK session of the conversation, once it exists. */
    sessionId?: string;
    turns: number;
    queued: number;
    requests: AgentRequest[];
    /** What the agent answered since it last started working: one final message per turn. */
    result: string;
    error?: string;
    warning?: string;
    deniedTools: string[];
    /** Estimate given by the SDK, for the whole conversation. */
    costUsd?: number;
    tokens?: number;
    /** "Don't ask again" answers, applied to the following turns. */
    grants: PermissionUpdate[];
    startedAt: number;
    endedAt?: number;
}

/** A background agent. */
export interface Agent {
    spec: AgentSpec;
    state: AgentState;
}

export type AgentEventBody =
    | { type: "user"; text: string }
    | { type: "text"; text: string }
    /** Something that happened to the conversation itself, such as a compaction. */
    | { type: "note"; text: string }
    | { type: "tool"; tool: string; detail: string }
    | { type: "output"; text: string; failed: boolean }
    | { type: "request"; request: AgentRequest }
    | { type: "answer"; requestId: string; text: string }
    | { type: "end"; status: AgentStatus; error?: string; seconds: number };

/** One line of the agent's thread. */
export type AgentEvent = AgentEventBody & { n: number; at: number };

export interface TurnOutcome {
    status: "done" | "failed" | "stopped";
    result: string;
    error?: string;
    deniedTools?: string[];
    costUsd?: number;
    tokens?: number;
}

/** What a turn reports while it runs. */
export interface TurnContext {
    spec: AgentSpec;
    state: Readonly<AgentState>;
    prompt: string;
    emit(event: AgentEventBody): void;
    update(change: Partial<AgentState>): void;
}

/** One turn of an agent. */
export interface Turn {
    done: Promise<TurnOutcome>;
    stop(): void;
    /** Adds a message to the running turn; false when it is too late. */
    steer(text: string): boolean;
    answer(requestId: string | undefined, words: string[], remember: boolean): void;
}

export function isActive(status: AgentStatus): boolean {
    return status === "working" || status === "waiting";
}

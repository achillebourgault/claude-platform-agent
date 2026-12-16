import type { SDKMessage, SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import { compactionText, contentText, toolSummary } from "../../core/sdk/content.js";
import type { TurnContext, TurnOutcome } from "../types.js";

/** Adds a message of the Agent SDK, or of `claude --output-format stream-json` (same format), to the agent's thread. */
export function reportMessage(message: SDKMessage, context: TurnContext): void {
    if (message.type === "system" && message.subtype === "init") {
        context.update({ sessionId: message.session_id });
        return;
    }
    if (message.type === "system" && message.subtype === "compact_boundary") {
        context.emit({ type: "note", text: compactionText(message.compact_metadata) });
        return;
    }
    if (message.type === "system" && message.subtype === "status" && message.compact_result === "failed") {
        context.emit({ type: "note", text: `Compaction failed${message.compact_error ? `: ${message.compact_error}` : ""}` });
        return;
    }
    if ((message.type !== "assistant" && message.type !== "user") || message.parent_tool_use_id !== null) return;
    const content = message.message.content;
    if (typeof content === "string") return;
    for (const block of content) {
        if (block.type === "text" && message.type === "assistant" && block.text.trim()) context.emit({ type: "text", text: block.text.trim() });
        else if (block.type === "tool_use") context.emit({ type: "tool", tool: block.name, detail: toolSummary(block.name, block.input) });
        else if (block.type === "tool_result") context.emit({ type: "output", text: contentText(block.content), failed: block.is_error === true });
    }
}

export function outcomeOf(result: SDKResultMessage): TurnOutcome {
    const common = {
        costUsd: result.total_cost_usd,
        deniedTools: [...new Set(result.permission_denials.map((d) => d.tool_name))],
    };
    if (result.subtype !== "success") return { ...common, status: "failed", result: "", error: [result.subtype, ...result.errors].join("\n") };
    if (result.is_error) return { ...common, status: "failed", result: "", error: result.result };
    return { ...common, status: "done", result: result.result };
}

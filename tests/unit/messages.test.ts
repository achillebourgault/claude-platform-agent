import "../support/env.js";
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { SDKMessage, SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import { outcomeOf, reportMessage } from "../../src/agents/process/messages.js";
import { commandText } from "../../src/core/sdk/content.js";
import type { AgentEventBody, AgentState, TurnContext } from "../../src/agents/types.js";

function collect(...messages: object[]): { events: AgentEventBody[]; updates: Partial<AgentState>[] } {
    const events: AgentEventBody[] = [];
    const updates: Partial<AgentState>[] = [];
    const context = { emit: (event: AgentEventBody) => events.push(event), update: (change: Partial<AgentState>) => updates.push(change) } as unknown as TurnContext;
    for (const message of messages) reportMessage(message as SDKMessage, context);
    return { events, updates };
}

const assistant = (content: unknown[], parent: string | null = null) => ({ type: "assistant", parent_tool_use_id: parent, message: { content } });
const user = (content: unknown, parent: string | null = null) => ({ type: "user", parent_tool_use_id: parent, message: { content } });

describe("reportMessage", () => {
    test("remembers the conversation from the init message", () => {
        assert.deepEqual(collect({ type: "system", subtype: "init", session_id: "abc" }).updates, [{ sessionId: "abc" }]);
    });

    test("turns the assistant's text and tool calls into thread entries, in order", () => {
        const { events } = collect(
            assistant([
                { type: "text", text: "  Looking at it.  " },
                { type: "tool_use", id: "t1", name: "Read", input: { file_path: "src/a.ts" } },
                { type: "text", text: "   " },
            ]),
        );
        assert.deepEqual(events, [
            { type: "text", text: "Looking at it." },
            { type: "tool", tool: "Read", detail: "src/a.ts" },
        ]);
    });

    test("turns tool results into outputs, whatever shape the content has, and flags the failures", () => {
        const { events } = collect(
            user([
                { type: "tool_result", tool_use_id: "t1", content: "plain" },
                { type: "tool_result", tool_use_id: "t2", content: [{ type: "text", text: "one" }, { type: "image" }], is_error: true },
                { type: "tool_result", tool_use_id: "t3", content: undefined },
            ]),
        );
        assert.deepEqual(events, [
            { type: "output", text: "plain", failed: false },
            { type: "output", text: "one\n[image]", failed: true },
            { type: "output", text: "", failed: false },
        ]);
    });

    test("leaves out the work of subagents, the user's own text, and text the user message carries", () => {
        const { events } = collect(
            assistant([{ type: "text", text: "inside a subagent" }], "toolu_1"),
            user([{ type: "text", text: "typed by the user" }]),
            user("a string"),
            { type: "stream_event" },
            { type: "system", subtype: "status" },
        );
        assert.deepEqual(events, []);
    });
});

function result(fields: Record<string, unknown>): SDKResultMessage {
    return { type: "result", subtype: "success", is_error: false, result: "The answer", total_cost_usd: 0.5, permission_denials: [], errors: [], ...fields } as unknown as SDKResultMessage;
}

test("a compaction is a note of the thread, with the sizes before and after", () => {
    const { events } = collect(
        { type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "manual", pre_tokens: 82_500, post_tokens: 3_800 } },
        { type: "system", subtype: "status", status: null, compact_result: "failed", compact_error: "Too short" },
    );
    assert.deepEqual(events, [
        { type: "note", text: "Conversation compacted (manual) · 82.5k → 3.8k tokens" },
        { type: "note", text: "Compaction failed: Too short" },
    ]);
});

test("a slash command stored in a conversation reads as it was typed, and its output as plain text", () => {
    assert.equal(commandText("<command-name>/compact</command-name>\n<command-message>compact</command-message>\n<command-args>keep the API</command-args>"), "/compact keep the API");
    assert.equal(commandText("<command-name>/context</command-name>\n<command-message>context</command-message>\n<command-args></command-args>"), "/context");
    assert.equal(commandText("<local-command-stdout>Compacted </local-command-stdout>"), "Compacted");
    assert.equal(commandText("Plain <b>text</b>"), "Plain <b>text</b>");
});

describe("outcomeOf", () => {
    test("is done with the final message and the cost", () => {
        assert.deepEqual(outcomeOf(result({})), { costUsd: 0.5, deniedTools: [], status: "done", result: "The answer" });
    });

    test("lists each denied tool once", () => {
        const denials = ["Bash", "Write", "Bash"].map((tool_name) => ({ tool_name, tool_use_id: "x", tool_input: {} }));
        assert.deepEqual(outcomeOf(result({ permission_denials: denials })).deniedTools, ["Bash", "Write"]);
    });

    test("fails with the message when the result is flagged as an error", () => {
        const outcome = outcomeOf(result({ is_error: true, result: "Credit balance is too low" }));
        assert.equal(outcome.status, "failed");
        assert.equal(outcome.error, "Credit balance is too low");
        assert.equal(outcome.result, "");
    });

    test("fails with the subtype and every error when the run did not succeed", () => {
        const outcome = outcomeOf(result({ subtype: "error_max_turns", errors: ["Reached 5 turns", "Stopped"] }));
        assert.equal(outcome.status, "failed");
        assert.equal(outcome.error, "error_max_turns\nReached 5 turns\nStopped");
    });
});

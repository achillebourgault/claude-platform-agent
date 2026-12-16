import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { plural, truncate } from "../../core/format.js";
import { MarkdownStream } from "../../core/ui/markdown.js";
import { screen } from "../../core/ui/screen.js";
import { accent, bold, cyan, dim, green, italic, line, magenta, red, yellow } from "../../core/ui/style.js";
import type { Terminal } from "../terminal/terminal.js";
import { fit, wrap } from "../../core/ui/text.js";
import { asRecord, compactionText, contentText, toolSummary } from "../../core/sdk/content.js";

type MessageOf<T extends SDKMessage["type"]> = Extract<SDKMessage, { type: T }>;

const API_ERROR_HINTS: Record<string, string> = {
    billing_error: "insufficient API credit: add credit at console.anthropic.com (Billing)",
    authentication_failed: "the API key was rejected: run npm run setup to change it",
    rate_limit: "rate limit reached, try again later",
    model_not_found: "unknown model, or not available with this key",
};

const READ_TOOLS = new Set(["Read", "Glob", "Grep", "NotebookRead", "LS"]);
const WRITE_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);

/** Rough characters per token, to show a live token count while streaming. */
const TOKEN_CHARS = 3.5;

/** The first `max` rows, and how many more there are. */
function firstRows(rows: string[], max: number): string[] {
    return rows.length > max ? [...rows.slice(0, max), `… +${rows.length - max} lines`] : rows;
}

/** How the result of a tool is summarized under its call: a few rows and their color. */
function resultPreview(name: string, rows: string[], isError: boolean): [string[], (text: string) => string] {
    if (isError) return [rows.length > 0 ? rows.slice(0, 4) : ["error"], red];
    if (READ_TOOLS.has(name)) return [[plural(rows.length, "line")], dim];
    if (WRITE_TOOLS.has(name)) return [["✓ file updated"], green];
    const [max, empty] = name === "Bash" ? [6, "(no output)"] : [3, "ok"];
    return [rows.length > 0 ? firstRows(rows, max) : [empty], dim];
}

const newMarkdown = (): MarkdownStream => new MarkdownStream(() => screen.columns);
const thought = (text: string): string => dim(italic(`  ✻ ${text}`));
const dateText = (epochSeconds: number): string => new Date(epochSeconds * 1000).toLocaleString("en-US");

/** One empty line between two blocks of the reply (text, thinking, a tool call and its result), never two. */
function gap(): void {
    if (!screen.endsWithBlank()) line();
}

function printLines(lines: string[]): void {
    if (lines.length > 0) line(lines.join("\n"));
}

/**
 * Rendering of SDK events.
 * No duplicates: text and thinking are shown from the stream_event messages; the full `assistant`
 * message is used for tool calls (complete input) and as a fallback when a message was not streamed.
 */
export class Renderer {
    private markdown: MarkdownStream | undefined;
    private thinking = "";
    private thinkingOpen = false;
    private readonly streamedMessages = new Set<string>();
    private currentStreamId = "";
    /** Tool calls by id. */
    private readonly tools = new Map<string, { name: string; input: unknown }>();
    /** The call whose line was printed last: a result for another call repeats its line first. */
    private lastCall = "";

    constructor(private readonly term: Terminal) {}

    handle(message: SDKMessage): void {
        if (message.type === "assistant") this.assistant(message);
        else if (message.type === "user") this.toolResults(message);
        else if (message.type === "system") this.system(message);
        else if (message.type === "stream_event" && message.parent_tool_use_id === null) this.stream(message.event);
        else if (message.type === "rate_limit_event" && message.rate_limit_info.status !== "allowed") {
            const { rateLimitType = "", status, resetsAt } = message.rate_limit_info;
            line(yellow(`⚠ usage limit ${rateLimitType}: ${status}${resetsAt ? ` (resets ${dateText(resetsAt)})` : ""}`));
        }
    }

    private stream(event: MessageOf<"stream_event">["event"]): void {
        if (event.type === "message_start") this.currentStreamId = event.message.id;
        else if (event.type === "content_block_start") this.startBlock(event.content_block);
        else if (event.type === "content_block_delta") this.delta(event.delta);
        else if (event.type === "content_block_stop") this.closeBlocks();
    }

    private startBlock(block: { type: string; name?: string }): void {
        const activity = { text: "Writing", thinking: "Thinking", tool_use: `Preparing ${block.name}` }[block.type];
        if (!activity) return;
        this.closeBlocks();
        if (block.type !== "tool_use") this.streamedMessages.add(this.currentStreamId);
        this.term.status.setActivity(activity);
    }

    private delta(delta: { type: string; text?: string; thinking?: string; partial_json?: string }): void {
        const text = delta.text ?? delta.thinking ?? delta.partial_json ?? "";
        this.term.status.addTokens(text.length / TOKEN_CHARS);
        if (delta.type === "text_delta") this.writeText(text);
        else if (delta.type === "thinking_delta") this.writeThinking(text);
    }

    private writeText(text: string): void {
        if (!this.markdown) {
            gap();
            this.markdown = newMarkdown();
        }
        printLines(this.markdown.push(text));
        this.term.setPartial(this.markdown.partial);
    }

    private writeThinking(text: string): void {
        if (!this.thinkingOpen) gap();
        this.thinkingOpen = true;
        const parts = (this.thinking + text).split("\n");
        this.thinking = parts.pop()!;
        const width = Math.max(30, Math.min(screen.columns - 6, 100));
        for (const part of parts.filter((p) => p.trim())) for (const row of wrap(part, width)) line(thought(row));
        this.term.setPartial(this.thinking && thought(this.thinking));
    }

    /** Ends the text or thinking block being streamed (also at the end of a turn). */
    closeBlocks(): void {
        if (this.markdown) printLines(this.markdown.flush());
        this.markdown = undefined;
        if (this.thinking.trim()) line(thought(this.thinking.trim()));
        this.thinking = "";
        this.thinkingOpen = false;
        this.term.setPartial("");
    }

    private assistant(message: MessageOf<"assistant">): void {
        const isSub = message.parent_tool_use_id !== null;
        const missed = !isSub && !this.streamedMessages.delete(message.message.id);
        for (const block of message.message.content) {
            if (block.type === "tool_use") {
                this.closeBlocks();
                this.tools.set(block.id, { name: block.name, input: block.input });
                this.term.status.setActivity(`Running: ${block.name}`);
                if (block.name === "AskUserQuestion") continue; // the question is shown by the menu
                this.toolCall(block.name, block.input, isSub);
                if (!isSub) this.lastCall = block.id;
            } else if (missed && block.type === "text") {
                this.writeText(block.text);
                this.closeBlocks();
            } else if (missed && block.type === "thinking" && block.thinking) {
                gap();
                line(thought(truncate(block.thinking, 300)));
            }
        }
        if (!message.error) return;
        this.closeBlocks();
        const hint = API_ERROR_HINTS[message.error];
        line(red(`✗ API error: ${message.error}${hint ? " — " + hint : ""}`));
    }

    private callLine(name: string, input: unknown, isSub: boolean): void {
        const indent = isSub ? "    " : "";
        if (!isSub) gap();
        line(fit(`${indent}${isSub ? dim("↳ ") : ""}${magenta("●")} ${bold(name)}${dim("(")}${toolSummary(name, input)}${dim(")")}`, screen.columns - 6 + indent.length));
    }

    private toolCall(name: string, input: unknown, isSub: boolean): void {
        const width = screen.columns - 6;
        const indent = isSub ? "    " : "";
        this.callLine(name, input, isSub);
        const data = asRecord(input);
        if (name === "TodoWrite" && Array.isArray(data.todos)) {
            for (const { status, activeForm, content } of data.todos.map(asRecord)) {
                const row = status === "completed" ? dim(`☒ ${content}`) : status === "in_progress" ? bold(accent(`◐ ${activeForm ?? content}`)) : `☐ ${content}`;
                line(fit(`${indent}  ${row}`, screen.columns - 2));
            }
        }
        if (name !== "Edit") return;
        for (const [text, mark, paint] of [[data.old_string, "-", red], [data.new_string, "+", green]] as const) {
            const rows = String(text ?? "").split("\n");
            for (const row of rows.slice(0, 4)) line(indent + paint(fit(`    ${mark} ${row}`, width)));
            if (rows.length > 4) line(indent + dim(`      … +${rows.length - 4} lines`));
        }
    }

    private toolResults(message: MessageOf<"user">): void {
        const { content } = message.message;
        if (message.parent_tool_use_id !== null || typeof content === "string") return;
        for (const block of content) {
            if (block.type !== "tool_result") continue;
            this.closeBlocks();
            this.term.status.setActivity("Thinking");
            const call = this.tools.get(block.tool_use_id);
            const name = call?.name ?? "";
            if (name === "AskUserQuestion" || name === "TodoWrite") continue;
            if (call && block.tool_use_id !== this.lastCall) this.callLine(name, call.input, false);
            this.lastCall = block.tool_use_id;
            const text = contentText(block.content).trim();
            const [rows, paint] = resultPreview(name, text ? text.split("\n") : [], block.is_error === true);
            rows.forEach((row, i) => line(dim(i === 0 ? "  ⎿ " : "    ") + paint(fit(row, screen.columns - 8))));
        }
    }

    private system(message: MessageOf<"system">): void {
        switch (message.subtype) {
            case "api_retry": {
                const status = message.error_status ? `HTTP ${message.error_status}: ` : "";
                const wait = message.usage_limit ? ` — usage limit, resumes ${dateText(message.usage_limit.resets_at)}` : "";
                line(yellow(`⟳ retry ${message.attempt}/${message.max_retries} (${status}${message.error})${wait}`));
                break;
            }
            case "permission_denied":
                line(yellow(`⛔ ${message.tool_name} denied: ${truncate(message.message, 160)}`));
                break;
            case "status":
                if (message.status === "compacting") this.term.status.setActivity("Compacting conversation");
                else if (message.compact_result === "failed") line(red(`Compaction failed${message.compact_error ? ": " + truncate(message.compact_error, 160) : ""}`));
                break;
            case "compact_boundary": {
                const [what, sizes] = compactionText(message.compact_metadata).split(" · ");
                line(cyan(`⌁ ${what}`) + dim(` · ${sizes}`));
            }
        }
    }
}

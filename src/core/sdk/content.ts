import type { PermissionUpdate } from "@anthropic-ai/claude-agent-sdk";
import { compact, truncate } from "../format.js";

export function asRecord(value: unknown): Record<string, unknown> {
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

/** The text of a message or of a tool result; anything else it holds is named: [image]. */
export function contentText(content: unknown): string {
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return "";
    return content.map(asRecord).map((block) => (typeof block.text === "string" ? block.text : `[${block.type ?? "data"}]`)).join("\n");
}

export interface Question {
    question: string;
    header: string;
    options: { label: string; description: string }[];
    multiSelect: boolean;
}

/** The questions of an AskUserQuestion call. */
export function questionsIn(input: unknown): Question[] | undefined {
    const { questions } = asRecord(input);
    const valid = Array.isArray(questions) && questions.map(asRecord).every((q) => typeof q.question === "string" && Array.isArray(q.options));
    return valid ? (questions as Question[]) : undefined;
}

/** What a tool call is about, in one short line. */
export function toolSummary(name: string, input: unknown): string {
    const data = asRecord(input);
    if (name === "TodoWrite" && Array.isArray(data.todos)) return `${data.todos.length} tasks`;
    const main = ["command", "file_path", "path", "pattern", "url", "query", "description", "prompt", "skill"].map((key) => data[key]).find((value) => typeof value === "string" && value);
    return truncate(String(questionsIn(data)?.[0]?.question ?? main ?? JSON.stringify(data)), 160);
}

/** A slash command as the SDK stores it in the conversation, as typed: "/compact focus on the API". Its output as plain text. */
export function commandText(text: string): string {
    const tag = (name: string): string | undefined => new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text)?.[1]?.trim();
    const name = tag("command-name");
    if (name) return [name, tag("command-args")].filter(Boolean).join(" ");
    return tag("local-command-stdout") ?? tag("local-command-stderr") ?? text;
}

/** "Conversation compacted (manual) · 82.5k → 3.8k tokens" */
export function compactionText({ trigger, pre_tokens, post_tokens }: { trigger: string; pre_tokens: number; post_tokens?: number }): string {
    const sizes = post_tokens === undefined ? `was ${compact(pre_tokens)}` : `${compact(pre_tokens)} → ${compact(post_tokens)}`;
    return `Conversation compacted (${trigger === "auto" ? "automatic" : "manual"}) · ${sizes} tokens`;
}

/** The SDK's "don't ask again" rules, kept out of the settings files: they only last as long as the session. */
export function forThisSession(suggestions: PermissionUpdate[]): PermissionUpdate[] {
    return suggestions.map((update) => ({ ...update, destination: "session" }));
}

import { getSessionMessages, listSessions } from "@anthropic-ai/claude-agent-sdk";
import { plural, truncate } from "../../core/format.js";
import { screen } from "../../core/ui/screen.js";
import { bold, dim, line } from "../../core/ui/style.js";
import { asRecord, commandText } from "../../core/sdk/content.js";

interface StoredSession {
    id: string;
    title: string;
    date: string;
    branch: string | undefined;
}

/** The latest sessions of the current folder, most recent first. */
export async function recentSessions(limit: number): Promise<StoredSession[]> {
    return (await listSessions({ dir: process.cwd(), limit })).map((s) => ({
        id: s.sessionId,
        title: truncate(s.customTitle ?? s.summary ?? s.firstPrompt ?? "(untitled)", 70),
        date: new Date(s.lastModified).toLocaleString("en-US", { dateStyle: "short", timeStyle: "short" }),
        branch: s.gitBranch,
    }));
}

export async function displaySessions(): Promise<void> {
    const sessions = await recentSessions(15);
    if (sessions.length === 0) return line(dim("No sessions in this folder."));
    line(bold(`Recent sessions (${process.cwd()})`));
    for (const s of sessions) line(`  ${s.id}  ${dim(s.date)}  ${s.title}${s.branch ? dim(`  [${s.branch}]`) : ""}`);
    line(dim("\nResume: pclaude -r <id>   or   pclaude -c (most recent)"));
}

interface TranscriptEntry {
    role: "user" | "assistant";
    uuid: string;
    text: string;
    tools: string[];
}

/** The visible conversation of a session, whatever its folder: user and assistant turns of the main thread, tool results left out. */
export async function loadTranscript(sessionId: string): Promise<TranscriptEntry[]> {
    return (await getSessionMessages(sessionId)).flatMap((m) => {
        if ((m.type !== "user" && m.type !== "assistant") || m.parent_tool_use_id !== null) return [];
        const { content } = asRecord(m.message);
        const blocks = typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content.map(asRecord) : [];
        const valuesOf = (type: string, key: string): string[] => blocks.filter((block) => block.type === type).map((block) => String(asRecord(block)[key]));
        const text = commandText(valuesOf("text", "text").join("\n")).trim();
        const tools = valuesOf("tool_use", "name");
        return text || tools.length > 0 ? [{ role: m.type, uuid: m.uuid, text, tools }] : [];
    });
}

export function toMarkdown(entries: TranscriptEntry[], title: string): string {
    const parts = entries.flatMap((e) => [e.role === "user" ? "## You" : "## Claude", e.text, ...e.tools.map((tool) => `> tool: ${tool}`)]);
    return [`# ${title}`, ...parts.filter(Boolean)].join("\n\n") + "\n";
}

/** Reminds what the resumed conversation was about: its last few exchanges, shortened. */
export async function showRecent(sessionId: string): Promise<void> {
    let spoken: TranscriptEntry[];
    try {
        spoken = (await loadTranscript(sessionId)).filter((e) => e.text);
    } catch {
        return; // only a reminder: a missing or unreadable transcript is not an error
    }
    const last = spoken.slice(-4);
    if (last.length === 0) return;
    if (spoken.length > last.length) line(dim(`  … ${plural(spoken.length - last.length, "earlier message")}`));
    for (const e of last) line(dim(`  ${e.role === "user" ? ">" : "●"} ${truncate(e.text.replace(/\*\*|`|^#+\s*/gm, ""), Math.max(40, screen.columns - 10))}`));
    line();
}

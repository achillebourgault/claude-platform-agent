import { writeFileSync } from "node:fs";
import * as path from "node:path";
import { truncate } from "../../../core/format.js";
import { displaySessions, loadTranscript, recentSessions, showRecent, toMarkdown } from "../../session/history.js";
import type { Session, UserTurn } from "../../session/session.js";
import { copyToClipboard } from "../../../core/ui/clipboard.js";
import { screen } from "../../../core/ui/screen.js";
import { dim, green, line } from "../../../core/ui/style.js";
import type { CommandContext, SlashCommand } from "./command.js";

const NOTHING_SENT = "Nothing to show yet: send a message first.";

function clear({ session }: CommandContext): void {
    session.restart({});
    screen.clearHistory();
}

async function resume({ session, term, arg }: CommandContext): Promise<void> {
    let target = { id: arg, title: arg };
    if (!arg) {
        const previous = (await recentSessions(20)).filter((s) => s.id !== session.sessionId);
        if (previous.length === 0) return line(dim("No previous sessions in this folder."));
        const picked = await term.choose({
            title: "Resume a session",
            context: [`${previous.length} most recent in ${process.cwd()}`],
            options: previous.map((s) => ({ label: s.title, description: [s.date, s.branch, s.id.slice(0, 8)].filter(Boolean).join(" · ") })),
        });
        if (picked === undefined) return;
        target = previous[picked]!;
    }
    session.restart({ resume: target.id });
    line(dim(`↺ resumed: ${target.title}`));
    await showRecent(target.id);
}

async function rename({ session, term, arg }: CommandContext): Promise<void> {
    if (!session.storedId) return line(dim(NOTHING_SENT));
    const title = arg || (await term.readText("New title for this session"));
    if (!title) return;
    await session.rename(title);
    line(dim(`session renamed: ${title}`));
}

async function fork({ session }: CommandContext): Promise<void> {
    if (!session.storedId) return line(dim(NOTHING_SENT));
    const id = await session.fork();
    if (id) line(dim(`↺ continuing in a copy of this conversation (${id.slice(0, 8)}); the original is untouched`));
}

async function exportConversation({ session, arg }: CommandContext): Promise<void> {
    const id = session.storedId;
    if (!id) return line(dim(NOTHING_SENT));
    const entries = await loadTranscript(id);
    const file = path.resolve(arg || `pclaude-${id.slice(0, 8)}.md`);
    writeFileSync(file, toMarkdown(entries, `Conversation ${id}`), "utf8");
    line(dim(`exported ${entries.length} messages → ${file}`));
}

async function copy({ session }: CommandContext): Promise<void> {
    const reply = session.lastReply;
    if (!reply) return line(dim("No reply to copy yet."));
    if (!(await copyToClipboard(reply))) throw new Error("Could not reach the system clipboard.");
    line(dim(`copied the last reply (${reply.length} characters)`));
}

async function rewind({ session, term }: CommandContext): Promise<void> {
    const turns = [...session.turns].reverse();
    if (turns.length === 0 || !session.sessionId) return line(dim("Nothing to rewind: no message was sent in this conversation yet."));
    const picked = await term.choose({
        title: "Rewind to before…",
        context: ["Pick the message to go back to. Everything from it onwards is undone."],
        options: turns.map((t) => ({ label: truncate(t.text, 80) })),
    });
    if (picked === undefined) return;
    const turn = turns[picked]!;
    const rewindFiles = (dryRun: boolean) => session.ask((q) => q.rewindFiles(turn.uuid, { dryRun }));
    const preview = await rewindFiles(true);
    const files = preview?.canRewind ? `${preview.filesChanged?.length ?? 0} file(s), +${preview.insertions ?? 0} −${preview.deletions ?? 0}` : (preview?.error ?? "no file checkpoint");
    const choice = await term.choose({
        title: "What to restore?",
        context: [`Code changes since that message: ${files}`],
        options: [
            { label: "Conversation and code" },
            { label: "Conversation only", description: "files stay as they are" },
            { label: "Code only", description: "the conversation continues" },
        ],
    });
    if (choice === undefined) return;
    if (choice !== 1) {
        const result = await rewindFiles(false);
        if (!result?.canRewind) throw new Error(`Could not restore the code: ${result?.error ?? "unknown error"}`);
        line(green(`✓ code restored (${files})`));
    }
    if (choice !== 2) {
        await rewindConversation(session, session.sessionId, turn);
        term.setInput(turn.text);
        line(dim("↺ conversation rewound; the message is back in the input box"));
    }
}

/** Continues in a copy of the conversation cut just before the turn. */
async function rewindConversation(session: Session, sessionId: string, turn: UserTurn): Promise<void> {
    const entries = await loadTranscript(sessionId);
    const index = entries.findIndex((e) => e.uuid === turn.uuid);
    if (index < 0) throw new Error("Could not locate that message in the stored conversation.");
    if (index === 0) session.restart({});
    else await session.fork(entries[index - 1]!.uuid);
}

export const CONVERSATION_COMMANDS: readonly SlashCommand[] = [
    { name: "sessions", description: "List the sessions of this folder", run: displaySessions },
    { name: "resume", description: "Pick a previous session to resume (or /resume <id>)", run: resume },
    { name: "rename", description: "Rename this session", run: rename },
    { name: "fork", description: "Continue in a copy of this conversation", run: fork },
    { name: "rewind", description: "Go back to an earlier message (and restore the files)", run: rewind },
    { name: "export", description: "Save the conversation as a Markdown file", run: exportConversation },
    { name: "copy", description: "Copy the last reply to the clipboard", run: copy },
    { name: "clear", aliases: ["new"], description: "Start a new, empty conversation", run: clear },
    { name: "exit", aliases: ["quit", "q"], description: "Quit", run: ({ session }) => session.close() },
];

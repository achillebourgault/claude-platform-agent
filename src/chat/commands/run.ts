import type { PermissionMode } from "@anthropic-ai/claude-agent-sdk";
import { API_KEY_HELP, apiKey } from "../../core/config/api-key.js";
import { errorText, plural } from "../../core/format.js";
import { loadConfig } from "../../core/config/settings.js";
import { pendingUpdate } from "../../core/update.js";
import { recentSessions, showRecent } from "../session/history.js";
import type { RunOptions } from "../../core/sdk/options.js";
import { Session } from "../session/session.js";
import { screen } from "../../core/ui/screen.js";
import { dim, errLine, line, stdinIsTTY } from "../../core/ui/style.js";
import { Terminal } from "../terminal/terminal.js";
import { textFrom } from "../../core/cli/options.js";
import { runShell } from "./shell.js";
import { findSlashCommand, SLASH_COMMANDS } from "./slash/index.js";

/** Modes Shift+Tab cycles through, as in Claude Code. */
const CYCLE_MODES: PermissionMode[] = ["default", "acceptEdits", "plan", "auto"];

/** A second interrupt within this delay quits. */
const DOUBLE_INTERRUPT_MS = 1500;

const reportError = (error: unknown): void => errLine(errorText(error));

export async function runAgent(options: RunOptions): Promise<number> {
    if (!apiKey()) throw new Error(API_KEY_HELP);
    if (!stdinIsTTY() && !options.prompt) {
        options.prompt = await textFrom([], "prompt");
        options.print = true;
    }

    const interactive = !options.print && stdinIsTTY();
    const quiet = options.outputFormat !== "text";
    let lastInterrupt = 0;

    /** Enter: a !shell command, a slash command (ours, or the SDK's sent as a message), or a message. */
    const handleInput = async (text: string): Promise<void> => {
        try {
            if (text.startsWith("!") && text.length > 1) return session.addContext(await runShell(text.slice(1).trim()));
            const slash = text.startsWith("/") ? findSlashCommand(text) : undefined;
            if (slash) return await term.echoCommand(text, async () => slash.command.run({ session, term, addDirs: options.addDirs, arg: slash.arg }));
            session.submit(text);
        } catch (error) {
            reportError(error);
        }
    };

    const term: Terminal = new Terminal(
        {
            onSubmit: (text) => void handleInput(text),
            onSendNow: (text, interrupt) => void session.sendNow(text, interrupt),
            onInterrupt: () => {
                const now = Date.now();
                if (now - lastInterrupt < DOUBLE_INTERRUPT_MS) session.close();
                else session.interrupt();
                lastInterrupt = now;
            },
            onExit: () => session.close(),
            onCycleMode: () => {
                const next = CYCLE_MODES[(CYCLE_MODES.indexOf(session.permissionMode) + 1) % CYCLE_MODES.length] ?? "default";
                session.setPermissionMode(next).catch(reportError);
            },
            isBusy: () => session.busy,
        },
        interactive,
        SLASH_COMMANDS,
    );

    const session = new Session(options, term, interactive);
    if (!quiet) term.start();
    if (interactive && loadConfig()["check-updates"]) {
        void pendingUpdate().then((behind) => {
            if (behind > 0) line(dim(`↑ A newer pclaude is available (${plural(behind, "new commit")}): run pclaude update`));
        });
    }

    try {
        session.open({ resume: options.resume, fork: options.resume ? options.forkSession : undefined, continueLast: options.continueLast });
        if (interactive) void session.listModels(); // the exact model version arrives with the list and refreshes the header
        const resumed = options.resume ?? (options.continueLast ? (await recentSessions(1))[0]?.id : undefined);
        if (resumed && !quiet) await showRecent(resumed);
        if (options.prompt) session.submit(options.prompt);
        await session.consume();
        return session.hadError ? 1 : 0;
    } finally {
        session.close();
        if (interactive && session.storedId) screen.setFarewell([dim("Resume this session with:"), `pclaude -r ${session.storedId}`]);
        else screen.discardReplay();
        term.close();
    }
}

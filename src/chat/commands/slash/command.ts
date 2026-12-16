import type { Session } from "../../session/session.js";
import type { CommandInfo } from "../../terminal/completions.js";
import type { Terminal } from "../../terminal/terminal.js";

/** What a command receives: the live session, the terminal, and the text typed after the command name. */
export interface CommandContext {
    session: Session;
    term: Terminal;
    /** The --add-dir folders, which the session reads again when it is reopened. */
    addDirs: string[];
    arg: string;
}

/** A /command that the CLI handles itself. What it throws is shown to the user. */
export interface SlashCommand extends CommandInfo {
    aliases?: readonly string[];
    run(context: CommandContext): Promise<void> | void;
}

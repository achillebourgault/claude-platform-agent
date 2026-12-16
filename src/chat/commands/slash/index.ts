import { accent, bold, dim, line } from "../../../core/ui/style.js";
import type { CommandContext, SlashCommand } from "./command.js";
import { CONVERSATION_COMMANDS } from "./conversation.js";
import { INFO_COMMANDS } from "./info.js";
import { SETTINGS_COMMANDS } from "./settings.js";

function help({ term }: CommandContext): void {
    const width = Math.max(...SLASH_COMMANDS.map((c) => c.name.length)) + 2;
    line(bold("Commands"));
    for (const c of SLASH_COMMANDS) line(`  ${accent("/" + c.name.padEnd(width))}${dim(c.description)}`);
    const { sdkCommands } = term.completions;
    if (sdkCommands.length > 0) {
        line();
        line(bold("Provided by the SDK (skills, custom commands)"));
        line(`  ${dim([...sdkCommands].sort().map((c) => "/" + c).join("  "))}`);
    }
    line();
    line(bold("Keys"));
    line(`  ${dim("Enter queue · Ctrl+S send now · Ctrl+X interrupt and send · Ctrl+J new line")}`);
    line(`  ${dim("Esc interrupt · Tab complete a command · Ctrl+C twice to quit")}`);
}

/** In the order /help and the completions list them. Any other /command goes to the SDK (/compact, /init, skills…). */
export const SLASH_COMMANDS: readonly SlashCommand[] = [
    { name: "help", description: "List the commands and keys", run: help },
    ...SETTINGS_COMMANDS,
    ...CONVERSATION_COMMANDS,
    ...INFO_COMMANDS,
];

/** The command of ours that "/name …" calls, if any, with its argument. */
export function findSlashCommand(text: string): { command: SlashCommand; arg: string } | undefined {
    const [name = "", ...rest] = text.slice(1).trim().split(/\s+/);
    const command = SLASH_COMMANDS.find((c) => [c.name, ...(c.aliases ?? [])].includes(name.toLowerCase()));
    return command && { command, arg: rest.join(" ") };
}

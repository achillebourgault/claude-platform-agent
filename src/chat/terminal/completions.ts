import * as fs from "node:fs";
import * as path from "node:path";
import { accent, dim } from "../../core/ui/style.js";
import { fit } from "../../core/ui/text.js";

export interface CommandInfo {
    name: string;
    description: string;
}

export interface Suggestion {
    label: string;
    description: string;
    /** Text that replaces everything from `from` to the end of the input. */
    insert: string;
    from: number;
    /** Whether Enter completes it instead of sending the message. */
    onEnter: boolean;
}

const VISIBLE_ROWS = 8;
const MAX_FILE_SUGGESTIONS = 50;

function fileSuggestions(partial: string, from: number): Suggestion[] {
    const slash = Math.max(partial.lastIndexOf("/"), partial.lastIndexOf("\\"));
    const dir = partial.slice(0, slash + 1);
    const prefix = partial.slice(slash + 1).toLowerCase();
    let entries: fs.Dirent[];
    try {
        entries = fs.readdirSync(path.resolve(dir || "."), { withFileTypes: true });
    } catch {
        return [];
    }
    const showHidden = prefix.startsWith(".");
    return entries
        .filter((e) => e.name.toLowerCase().startsWith(prefix) && (showHidden || !e.name.startsWith(".")) && e.name !== "node_modules")
        .sort((x, y) => Number(y.isDirectory()) - Number(x.isDirectory()) || x.name.localeCompare(y.name))
        .slice(0, MAX_FILE_SUGGESTIONS)
        .map((e) => {
            const name = "@" + dir + e.name + (e.isDirectory() ? "/" : "");
            return { label: name, description: e.isDirectory() ? "folder" : "file", insert: e.isDirectory() ? name : name + " ", from, onEnter: false };
        });
}

/** The completions offered for the end of the input (a /command, or a file name after "@") and the highlighted one. */
export class Completions {
    /** The commands the SDK offers (skills, custom commands) that the CLI does not handle itself. */
    sdkCommands: string[] = [];
    private options: Suggestion[] = [];
    private index = 0;
    private seenText = "";

    constructor(private readonly localCommands: readonly CommandInfo[]) {}

    setSdkCommands(names: string[]): void {
        const local = new Set(this.localCommands.map((c) => c.name));
        this.sdkCommands = names.filter((name) => !local.has(name) && !name.startsWith("_"));
    }

    private commandSuggestions(text: string): Suggestion[] {
        const prefix = text.slice(1).toLowerCase();
        return [...this.localCommands, ...this.sdkCommands.map((name) => ({ name, description: "SDK command" }))]
            .filter((c) => c.name.toLowerCase().startsWith(prefix))
            .map((c) => ({ label: "/" + c.name, description: c.description, insert: "/" + c.name + " ", from: 0, onEnter: c.name !== text.slice(1) }));
    }

    /** Recomputes the completions for `text` (none when undefined); the first is highlighted again when the text changed. */
    update(text: string | undefined): Suggestion[] {
        if (text === undefined) return (this.options = []);
        if (this.seenText !== text) {
            this.seenText = text;
            this.index = 0;
        }
        const mention = /(^|\s)@(\S*)$/.exec(text);
        if (/^\/\S*$/.test(text)) this.options = this.commandSuggestions(text);
        else this.options = mention ? fileSuggestions(mention[2]!, text.length - mention[2]!.length - 1) : [];
        return this.options;
    }

    get selected(): Suggestion {
        return this.options[Math.min(this.index, this.options.length - 1)]!;
    }

    move(step: 1 | -1): void {
        this.index = (this.index + (step === 1 ? 1 : this.options.length - 1)) % this.options.length;
    }

    /** The list drawn over the history: a window of rows around the highlighted completion. */
    render(width: number): string[] {
        const { options } = this;
        if (options.length === 0) return [];
        const selected = Math.min(this.index, options.length - 1);
        const start = Math.max(0, Math.min(selected - Math.floor(VISIBLE_ROWS / 2), options.length - VISIBLE_ROWS));
        const labelWidth = Math.min(48, Math.max(...options.map((c) => c.label.length))) + 3;
        return options.slice(start, start + VISIBLE_ROWS).map((c, i) => {
            const label = c.label.padEnd(labelWidth);
            const name = start + i === selected ? accent("❯ " + label) : "  " + label;
            return fit(name + dim(c.description), width);
        });
    }
}

import type * as readline from "node:readline";
import type { Cell } from "../../core/ui/screen.js";
import { accent, dim } from "../../core/ui/style.js";
import { fit, visibleWidth } from "../../core/ui/text.js";

/** Ctrl+letter shortcuts, as the editing action they stand for. */
const CTRL_KEYS: Record<string, string> = { a: "home", e: "end", u: "cutToLineStart", k: "cutToLineEnd", w: "cutWord" };

/** Multi-line editor with history. Pure logic, no I/O. */
export class LineEditor {
    text = "";
    cursor = 0;
    private history: string[] = [];
    private historyIndex = -1;
    private draft = "";

    constructor(private readonly placeholder = "") {}

    /** True while an entry recalled from the history is shown. */
    get isRecalling(): boolean {
        return this.historyIndex !== -1;
    }

    get isEmpty(): boolean {
        return this.text.length === 0;
    }

    /** Editing actions by key name; `byWord` is set when Ctrl or Alt is held. */
    private readonly actions: Record<string, (byWord: boolean) => void> = {
        backspace: () => this.cursor > 0 && this.cut(this.cursor - 1, this.cursor),
        delete: () => this.cut(this.cursor, this.cursor + 1),
        left: (byWord) => (this.cursor = byWord ? this.wordStart() : Math.max(0, this.cursor - 1)),
        right: (byWord) => (this.cursor = byWord ? this.wordEnd() : Math.min(this.text.length, this.cursor + 1)),
        up: () => this.vertical(-1),
        down: () => this.vertical(1),
        home: () => (this.cursor = this.lineStart()),
        end: () => (this.cursor = this.lineEnd()),
        tab: () => this.insert("  "),
        enter: () => this.insert("\n"), // Ctrl+J
        cutToLineStart: () => this.cut(this.lineStart(), this.cursor),
        cutToLineEnd: () => this.cut(this.cursor, this.lineEnd()),
        cutWord: () => this.cut(this.wordStart(), this.cursor),
    };

    /** Applies an editing key: cursor movement, deletion or a typed character; other keys are ignored. */
    handleKey(str: string | undefined, key: readline.Key): void {
        const action = this.actions[(key.ctrl && CTRL_KEYS[key.name ?? ""]) || key.name || ""];
        if (action) action(Boolean(key.ctrl || key.meta));
        else if (str && !key.ctrl && !key.meta && str >= " " && str !== "\x7f") this.insert(str);
    }

    insert(value: string): void {
        const clean = value.replace(/\r\n?/g, "\n");
        this.text = this.text.slice(0, this.cursor) + clean + this.text.slice(this.cursor);
        this.cursor += clean.length;
        this.historyIndex = -1;
    }

    clear(): void {
        this.text = "";
        this.cursor = 0;
        this.historyIndex = -1;
    }

    /** Replaces the whole text and puts the cursor at its end. */
    set(text: string): void {
        this.clear();
        this.insert(text);
    }

    submit(): string {
        const value = this.text;
        if (value.trim() && this.history[this.history.length - 1] !== value) this.history.push(value);
        this.clear();
        return value;
    }

    /** Visible rows plus the caret position inside them (the terminal draws the caret itself). */
    render(width: number, maxRows: number, prefix = accent("> "), pad = "  "): { rows: string[]; caret: Cell } {
        const { lines, line, col } = this.locate();
        const avail = Math.max(10, width - visibleWidth(prefix));
        let from = 0;
        if (lines.length > maxRows) from = Math.min(Math.max(0, line - Math.floor(maxRows / 2)), lines.length - maxRows);
        const rows: string[] = [];
        let caret: Cell = { row: 0, col: visibleWidth(prefix) };
        for (let i = from; i < Math.min(lines.length, from + maxRows); i++) {
            const content = lines[i]!;
            const lead = i === 0 ? prefix : pad;
            if (i !== line) {
                rows.push(lead + fit(content, avail));
                continue;
            }
            const leadWidth = visibleWidth(lead);
            if (this.text.length === 0 && this.placeholder) {
                rows.push(lead + dim(this.placeholder));
                caret = { row: rows.length - 1, col: leadWidth };
                continue;
            }
            const start = col >= avail - 1 ? col - avail + 2 : 0;
            rows.push(lead + content.slice(start, start + avail - 1));
            caret = { row: rows.length - 1, col: leadWidth + visibleWidth(content.slice(start, col)) };
        }
        return { rows, caret };
    }

    /** Deletes the text between `from` and `to` and leaves the cursor at `from`. */
    private cut(from: number, to: number): void {
        this.text = this.text.slice(0, from) + this.text.slice(to);
        this.cursor = from;
    }

    private lineStart(): number {
        return this.text.lastIndexOf("\n", this.cursor - 1) + 1;
    }

    private lineEnd(): number {
        const next = this.text.indexOf("\n", this.cursor);
        return next === -1 ? this.text.length : next;
    }

    private wordStart(): number {
        let i = this.cursor;
        while (i > 0 && /\s/.test(this.text[i - 1]!)) i--;
        while (i > 0 && !/\s/.test(this.text[i - 1]!)) i--;
        return i;
    }

    private wordEnd(): number {
        let i = this.cursor;
        while (i < this.text.length && /\s/.test(this.text[i]!)) i++;
        while (i < this.text.length && !/\s/.test(this.text[i]!)) i++;
        return i;
    }

    private locate(): { lines: string[]; line: number; col: number } {
        const before = this.text.slice(0, this.cursor).split("\n");
        return { lines: this.text.split("\n"), line: before.length - 1, col: before[before.length - 1]!.length };
    }

    /** Up/Down: the same column on the line above/below, or the history from the first/last line. */
    private vertical(step: -1 | 1): void {
        const { lines, line, col } = this.locate();
        const target = line + step;
        if (target < 0 || target >= lines.length) return this.recall(step);
        const offset = lines.slice(0, target).reduce((sum, l) => sum + l.length + 1, 0);
        this.cursor = offset + Math.min(col, lines[target]!.length);
    }

    /** Older (-1) or newer (1) history entry; past the newest, the text typed before recalling comes back. */
    private recall(step: -1 | 1): void {
        const count = this.history.length;
        if (count === 0 || (step === 1 && this.historyIndex === -1)) return;
        if (this.historyIndex === -1) this.draft = this.text;
        const index = this.historyIndex === -1 ? count - 1 : Math.max(0, this.historyIndex + step);
        this.historyIndex = index < count ? index : -1;
        this.text = index < count ? this.history[index]! : this.draft;
        this.cursor = this.text.length;
    }
}

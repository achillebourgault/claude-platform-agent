import { fit, hardWrap, highlightColumns, sliceColumns, stripAnsi } from "./text.js";

/** A position on the screen, 0-based (the caret's row counts from the top of the footer). */
export interface Cell {
    row: number;
    col: number;
}

/** What is drawn around the history; the terminal replaces all of it at each update. */
interface Layers {
    /** Transient lines right after the history (streaming line, queued messages). */
    tail: string[];
    /** Rows drawn over the bottom of the history area (completions), so nothing moves. */
    overlay: string[];
    /** The fixed rows at the bottom (status, input, keys). */
    footer: string[];
    /** Where the terminal's own caret goes in the footer; hidden when absent. */
    caret?: Cell;
}

interface Sink {
    write(data: string): unknown;
    columns?: number;
    rows?: number;
}

const MAX_HISTORY = 5000;
const NO_LAYERS: Layers = { tail: [], overlay: [], footer: [] };

const splitRows = (lines: string[]): string[] => lines.flatMap((l) => l.split("\n"));

/**
 * Full-screen display on the terminal's alternate screen. The CLI owns every row: from the top, the header,
 * the scrollable history then the tail, with the overlay over the bottom of that area, and the footer.
 * Only the rows that changed are rewritten. On exit the screen is restored and the history is printed
 * again as plain text, followed by the farewell lines.
 * Without a terminal (pipe, redirection) lines are written as is.
 */
export class Screen {
    private sink: Sink = process.stdout;
    private fancy = false;
    private header: string[] = [];
    private history: string[] = [];
    private lastBlank = true;
    private replayFrom = 0;
    private farewell: string[] = [];
    /** The history wrapped to `cacheWidth` columns. */
    private rowsCache: string[] | undefined;
    private cacheWidth = 0;
    private layers: Layers = NO_LAYERS;
    private reply: { next: string; rest: string } | undefined;
    private offset = 0;
    private maxOffset = 0;
    private selection: { anchor: Cell; head: Cell } | undefined;
    /** The last frame written, and the same before selection highlighting (what a selection copies). */
    private previous: string[] = [];
    private base: string[] = [];
    private caretShown = "";
    private timer: NodeJS.Timeout | undefined;
    private resizeHook: (() => void) | undefined;
    private onResize = (): void => {
        this.previous = [];
        this.rowsCache = undefined;
        this.sink.write("\x1b[2J");
        this.resizeHook?.();
        this.flush();
    };

    /** Called after the window size changed, so the footer can be laid out again for the new width. */
    onResized(hook: () => void): void {
        this.resizeHook = hook;
    }

    get isFancy(): boolean {
        return this.fancy;
    }

    get columns(): number {
        return this.sink.columns || Number(process.env.COLUMNS) || 100;
    }

    get rows(): number {
        return this.sink.rows || Number(process.env.LINES) || 30;
    }

    /** How many rows the view is scrolled up from the bottom. */
    get scrolledBy(): number {
        return this.offset;
    }

    /** Height of the history area, for page-sized scrolling. */
    get pageSize(): number {
        return Math.max(1, this.rows - this.layers.footer.length - 1);
    }

    /** Terminal tab/window title (OSC 0). An empty title hands it back to the terminal. */
    setTitle(title: string): void {
        if (this.fancy) this.sink.write(`\x1b]0;${title}\x07`);
    }

    enable(sink: Sink = process.stdout): void {
        if (this.fancy) return;
        this.sink = sink;
        this.fancy = true;
        sink.write("\x1b[?1049h\x1b[2J\x1b[H\x1b[?25l\x1b[?2004h\x1b[?1002h\x1b[?1006h"); // alternate screen, hidden cursor, bracketed paste, mouse tracking
        process.stdout.on("resize", this.onResize);
    }

    println(text: string): void {
        this.lastBlank = text.split("\n").at(-1)!.trim() === "";
        if (!this.fancy) {
            this.sink.write(text + "\n");
            return;
        }
        const lines = text.split("\n").map((l) => this.indented(l));
        const rows = lines.flatMap((l) => hardWrap(l, this.wrapWidth()));
        this.history.push(...lines);
        if (this.history.length > MAX_HISTORY + 1000) {
            this.history = this.history.slice(-MAX_HISTORY);
            this.replayFrom = Math.max(0, this.replayFrom - 1000);
            this.rowsCache = undefined;
        } else this.rowsCache?.push(...rows);
        if (this.offset > 0) this.offset += rows.length;
        this.schedule();
    }

    /** True when the last printed line is empty (or nothing was printed yet). */
    endsWithBlank(): boolean {
        return this.lastBlank;
    }

    /** Until endReply(), printed lines are shown as the reply to a command: `first` before the first, `rest` before the others. */
    beginReply(first: string, rest: string): void {
        this.reply = { next: first, rest };
    }

    endReply(): void {
        this.reply = undefined;
    }

    private indented(text: string): string {
        if (!this.reply) return text;
        const prefix = this.reply.next;
        this.reply.next = this.reply.rest;
        return prefix + text;
    }

    /** Nothing printed so far will be printed again on exit. */
    discardReplay(): void {
        this.replayFrom = this.history.length;
        this.farewell = [];
    }

    /** Empties the history (the /clear command). */
    clearHistory(): void {
        this.history = [];
        this.lastBlank = true;
        this.replayFrom = 0;
        this.rowsCache = undefined;
        this.offset = 0;
        this.previous = [];
        this.schedule();
    }

    setFarewell(lines: string[]): void {
        this.farewell = lines;
    }

    /** Rows pinned above the history (not part of the replay on exit). */
    setHeader(lines: string[]): void {
        this.header = lines;
        this.schedule();
    }

    setLayers(layers: Layers): void {
        this.layers = { tail: splitRows(layers.tail), overlay: splitRows(layers.overlay), footer: splitRows(layers.footer), caret: layers.caret };
        this.schedule();
    }

    /**
     * A mouse report (screen coordinates): the wheel scrolls the history, dragging selects text.
     * Returns the selected text when the button is released at the end of a drag, "" otherwise.
     */
    mouse(button: number, row: number, col: number, pressed: boolean): string {
        if (button & 64) {
            this.scroll((button & 1 ? -1 : 1) * 3);
            return "";
        }
        if ((button & 3) !== 0) return "";
        if (button & 32) {
            if (pressed && this.selection) {
                this.selection.head = { row, col };
                this.schedule();
            }
            return "";
        }
        if (pressed) {
            this.selection = { anchor: { row, col }, head: { row, col } };
            this.schedule();
            return "";
        }
        const text = this.selectedText();
        this.selection = undefined;
        this.schedule();
        return text;
    }

    /** The selection from its first cell to just after its last, or nothing when the mouse did not move. */
    private selectionRange(): { from: Cell; to: Cell } | undefined {
        if (!this.selection) return undefined;
        const { anchor: a, head: b } = this.selection;
        const forward = a.row < b.row || (a.row === b.row && a.col <= b.col);
        const [from, to] = forward ? [a, b] : [b, a];
        if (from.row === to.row && from.col === to.col) return undefined;
        return { from, to: { row: to.row, col: to.col + 1 } };
    }

    private selectedText(): string {
        const range = this.selectionRange();
        if (!range) return "";
        const rows: string[] = [];
        for (let r = range.from.row; r <= range.to.row; r++) {
            const from = r === range.from.row ? range.from.col : 0;
            const to = r === range.to.row ? range.to.col : Number.MAX_SAFE_INTEGER;
            rows.push(sliceColumns(stripAnsi(this.base[r] ?? ""), from, to).trimEnd());
        }
        return rows.join("\n").replace(/\n+$/, "");
    }

    scroll(delta: number): void {
        this.offset = Math.max(0, Math.min(this.maxOffset, this.offset + delta));
        this.schedule();
    }

    scrollToBottom(): void {
        this.offset = 0;
    }

    flush(): void {
        if (!this.fancy) return;
        clearTimeout(this.timer);
        this.timer = undefined;
        const frame = this.frame();
        let out = "";
        for (let r = 0; r < frame.length; r++) {
            if (this.previous[r] !== frame[r]) out += `\x1b[${r + 1};1H${frame[r]}\x1b[K`;
        }
        this.previous = frame;
        const cursor = this.cursorSequence();
        if (out || cursor !== this.caretShown) this.sink.write("\x1b[?2026h" + out + cursor + "\x1b[?2026l");
        this.caretShown = cursor;
    }

    dispose(): void {
        if (!this.fancy) return;
        this.fancy = false;
        clearTimeout(this.timer);
        this.sink.write("\x1b]0;\x07\x1b[0 q\x1b[?1006l\x1b[?1002l\x1b[?25h\x1b[?2004l\x1b[?1049l");
        process.stdout.off("resize", this.onResize);
        const replay = [...this.history.slice(this.replayFrom), ...this.farewell];
        if (replay.length > 0) this.sink.write(replay.join("\n") + "\n");
        this.history = [];
    }

    /** Shows the terminal's own bar caret in the input, or hides it when no input is active. */
    private cursorSequence(): string {
        const { caret, footer } = this.layers;
        if (!caret) return "\x1b[?25l";
        const row = this.rows - Math.min(footer.length, this.rows - 1) + caret.row + 1;
        return `\x1b[5 q\x1b[${row};${caret.col + 1}H\x1b[?25h`;
    }

    private wrapWidth(): number {
        return Math.max(1, this.columns - 1);
    }

    private historyRows(): string[] {
        const width = this.wrapWidth();
        if (!this.rowsCache || this.cacheWidth !== width) {
            this.cacheWidth = width;
            this.rowsCache = this.history.flatMap((text) => hardWrap(text, width));
        }
        return this.rowsCache;
    }

    private frame(): string[] {
        const total = this.rows;
        const width = this.wrapWidth();
        const footer = this.layers.footer.slice(-(total - 1)).map((l) => fit(l, width));
        const height = total - footer.length;

        const all = [...this.header.map((l) => fit(l, width)), ...this.historyRows(), ...this.layers.tail.flatMap((t) => hardWrap(t, width))];
        this.maxOffset = Math.max(0, all.length - height);
        this.offset = Math.min(this.offset, this.maxOffset);
        const end = all.length - this.offset;
        const area = all.slice(Math.max(0, end - height), end);
        while (area.length < height) area.push("");

        const overlay = this.layers.overlay.slice(-height).map((l) => fit(l, width));
        area.splice(height - overlay.length, overlay.length, ...overlay);
        this.base = [...area, ...footer];
        const range = this.selectionRange();
        if (!range) return this.base;
        return this.base.map((text, r) => {
            if (r < range.from.row || r > range.to.row) return text;
            const from = r === range.from.row ? range.from.col : 0;
            const to = r === range.to.row ? range.to.col : Math.max(from + 1, stripAnsi(text).length);
            return highlightColumns(text, from, to);
        });
    }

    private schedule(): void {
        this.timer ??= setTimeout(() => this.flush(), 12);
    }
}

export const screen = new Screen();

process.on("exit", () => screen.dispose());

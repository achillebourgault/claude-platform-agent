import * as path from "node:path";
import * as readline from "node:readline";
import { PassThrough } from "node:stream";
import { truncate, plural } from "../../core/format.js";
import { bannerLines } from "./banner.js";
import { copyToClipboard, pasteImage } from "../../core/ui/clipboard.js";
import { Completions, type CommandInfo, type Suggestion } from "./completions.js";
import { LineEditor } from "./editor.js";
import { handleSelectKey, renderSelect, type SelectModal, type SelectResult, type SelectSpec } from "./menu.js";
import { screen, type Cell } from "../../core/ui/screen.js";
import { StatusBar } from "./status.js";
import { accent, bold, cyan, dim, line, magenta, red, stdinIsTTY, stdoutIsTTY, yellow } from "../../core/ui/style.js";
import { fit, visibleWidth } from "../../core/ui/text.js";

export interface TerminalHandlers {
    /** Enter: a message was submitted (or a /command). */
    onSubmit(text: string): void;
    /** Ctrl+S (interrupt=false) or Ctrl+X (interrupt=true): send now; `text` may be empty. */
    onSendNow(text: string, interrupt: boolean): void;
    /** Esc or Ctrl+C while the agent is working. */
    onInterrupt(): void;
    /** Shift+Tab: next permission mode. */
    onCycleMode(): void;
    onExit(): void;
    isBusy(): boolean;
}

/** The settings of the conversation, shown under the input. */
export interface TerminalInfo {
    model: string;
    effort: string;
    mode: string;
}

type TextModal = { kind: "text"; label: string; resolve: (text: string | null) => void };
type Modal = ({ kind: "select" } & SelectModal) | TextModal;

const MOUSE_REPORT = /\x1b\[<(\d+);(\d+);(\d+)([Mm])/g;

/** How Claude Code shows each permission mode, so that the one in force is never in doubt. */
const MODE_LABELS: Record<string, [string, (text: string) => string]> = {
    default: ["⏵ ask before acting", cyan],
    acceptEdits: ["⏵⏵ accept edits on", magenta],
    plan: ["⏸ plan mode on", cyan],
    auto: ["⏵⏵ auto mode on", accent],
    dontAsk: ["⏵⏵ don't ask on: only what is allowed runs", yellow],
    bypassPermissions: ["⏵⏵ bypass permissions on", red],
};

function modeLabel(mode: string): string {
    const [text, color] = MODE_LABELS[mode] ?? [mode, dim];
    return color(text);
}

/** A horizontal rule across the footer, with an optional label after its first two dashes. */
function rule(width: number, label = "", color: (s: string) => string = dim): string {
    const text = label ? ` ${label} ` : "";
    return color("──") + (label ? color(text) : "") + color("─".repeat(Math.max(0, width - 2 - text.length)));
}

/**
 * Interactive terminal: live footer (status, input, help), arrow-key menus and shortcuts.
 * Without a terminal (`fancy` false) nothing dynamic is shown and questions return null.
 */
export class Terminal {
    readonly fancy: boolean;
    private readonly editor = new LineEditor("Ask anything, or type / for commands");
    /** The editor of text modals (readText, the free-text row of a menu). */
    private readonly textEditor = new LineEditor();
    readonly completions: Completions;
    readonly status = new StatusBar(() => this.render());
    private info: TerminalInfo = { model: "", effort: "", mode: "" };
    private modal: Modal | undefined;
    private pasting = false;
    private held: string[] = [];
    private partial = "";
    private lastCtrlC = 0;
    private started = false;
    /** Keys only: mouse reports are taken out of stdin before readline parses it. */
    private readonly keys = new PassThrough();
    private readonly onData = (chunk: Buffer | string): void => {
        const rest = chunk.toString("utf8").replace(MOUSE_REPORT, (_all, button: string, x: string, y: string, kind: string) => {
            const selected = screen.mouse(Number(button), Number(y) - 1, Number(x) - 1, kind === "M");
            if (selected) this.copy(selected);
            return "";
        });
        if (rest) this.keys.write(rest);
    };

    constructor(
        private readonly handlers: TerminalHandlers,
        private readonly interactive: boolean,
        commands: readonly CommandInfo[],
    ) {
        this.fancy = stdinIsTTY() && stdoutIsTTY;
        this.completions = new Completions(commands);
    }

    start(): void {
        if (!this.fancy || this.started) return;
        this.started = true;
        screen.enable();
        screen.onResized(() => this.render());
        screen.setTitle(`pclaude · ${path.basename(process.cwd())}`);
        readline.emitKeypressEvents(this.keys);
        process.stdin.setRawMode?.(true);
        this.keys.on("keypress", this.onKeypress);
        process.stdin.on("data", this.onData);
        process.stdin.on("end", () => this.handlers.onExit());
        process.stdin.resume();
        this.render();
    }

    close(): void {
        if (!this.started) return;
        this.started = false;
        this.status.dispose();
        this.keys.off("keypress", this.onKeypress);
        process.stdin.off("data", this.onData);
        process.stdin.setRawMode?.(false);
        process.stdin.pause();
        screen.dispose();
    }

    setInfo(patch: Partial<TerminalInfo>): void {
        this.info = { ...this.info, ...patch };
        if (this.interactive) screen.setHeader(bannerLines(this.info.model));
        this.render();
    }

    /** Puts text in the input box (rewinding gives the message back). */
    setInput(text: string): void {
        this.editor.set(text);
        this.render();
    }

    /** Puts a message that was not sent back in the input box, before what has been typed since. */
    restoreInput(text: string): void {
        this.editor.set(this.editor.isEmpty ? text : `${text}\n\n${this.editor.text}`);
        this.render();
    }

    /** Shows a typed command like Claude Code does; what the command prints appears under it as its reply. */
    echoCommand(text: string, run: () => Promise<void>): Promise<void> {
        screen.println(`\x1b[48;5;237m${bold("❯ " + text)}\x1b[49m`);
        screen.beginReply(dim("  ⎿  "), "     ");
        return run().finally(() => screen.endReply());
    }

    setHeld(messages: string[]): void {
        this.held = messages;
        this.render();
    }

    setPartial(text: string): void {
        this.partial = text;
        this.render();
    }

    endWork(): void {
        this.status.end();
        this.partial = "";
        this.render();
    }

    echoUser(text: string): void {
        screen.scrollToBottom();
        if (!screen.endsWithBlank()) line();
        line(accent("> ") + bold(text.split("\n").join("\n  ")));
        line();
    }

    select(spec: SelectSpec, signal?: AbortSignal): Promise<SelectResult | null> {
        return this.openModal(signal, (resolve) => ({
            kind: "select",
            spec,
            cursor: spec.initial ?? 0,
            checked: new Set(),
            ...(spec.slider ? { slider: spec.slider.initial } : {}),
            resolve,
        }));
    }

    /** The index of the option picked in a menu; undefined when it was cancelled. */
    async choose(spec: SelectSpec, signal?: AbortSignal): Promise<number | undefined> {
        return (await this.select(spec, signal))?.picked[0];
    }

    readText(label: string, signal?: AbortSignal): Promise<string | null> {
        return this.openModal(signal, (resolve) => {
            this.textEditor.clear();
            return { kind: "text", label, resolve };
        });
    }

    /** Shows the modal `create` returns until it resolves; null without a terminal or when `signal` aborts. */
    private openModal<T>(signal: AbortSignal | undefined, create: (resolve: (value: T | null) => void) => Modal): Promise<T | null> {
        if (!this.fancy) return Promise.resolve(null);
        return new Promise((resolve) => {
            const onAbort = (): void => finish(null);
            const finish = (value: T | null): void => {
                signal?.removeEventListener("abort", onAbort);
                this.modal = undefined;
                this.render();
                resolve(value);
            };
            if (signal?.aborted) return finish(null);
            signal?.addEventListener("abort", onAbort, { once: true });
            this.modal = create(finish);
            this.render();
        });
    }

    /** The free-text row of a menu: a text prompt, then back to the menu on Esc. */
    private askOther(menu: SelectModal): void {
        const back = this.modal;
        this.textEditor.clear();
        this.modal = {
            kind: "text",
            label: menu.spec.other ?? "",
            resolve: (text) => {
                if (text === null) {
                    this.modal = back;
                    return;
                }
                this.modal = undefined;
                menu.resolve({ picked: [...menu.checked], other: text });
            },
        };
    }

    private readonly onKeypress = (str: string | undefined, key: readline.Key | undefined): void => {
        const k: readline.Key = key ?? { sequence: str ?? "" };
        if (k.name === "paste-start" || k.sequence === "\x1b[200~") {
            this.pasting = true;
            return;
        }
        if (k.name === "paste-end" || k.sequence === "\x1b[201~") {
            this.pasting = false;
            return;
        }
        if (k.ctrl && k.name === "c") return this.onCtrlC();
        if (this.modal?.kind === "select") handleSelectKey(this.modal, str, k, (menu) => this.askOther(menu));
        else if (this.modal?.kind === "text") this.textKey(this.modal, str, k);
        else this.inputKey(str, k);
        this.render();
    };

    private inputKey(str: string | undefined, k: readline.Key): void {
        if (k.name === "escape") {
            if (this.handlers.isBusy()) this.handlers.onInterrupt();
            else this.editor.clear();
            return;
        }
        if (k.ctrl && k.name === "s") return this.sendNow(false);
        if (k.ctrl && k.name === "x") return this.sendNow(true);
        if (k.ctrl && k.name === "d" && this.editor.isEmpty) return this.handlers.onExit();
        if (k.shift && k.name === "tab") return this.handlers.onCycleMode();
        if ((k.meta || k.ctrl) && k.name === "v" && this.interactive) return void this.pasteImage();
        if (k.name === "pageup") return screen.scroll(screen.pageSize - 1);
        if (k.name === "pagedown") return screen.scroll(-(screen.pageSize - 1));
        if (!this.interactive) return;
        if (this.suggestions().length > 0) {
            if (k.name === "up" || k.name === "down") return this.completions.move(k.name === "down" ? 1 : -1);
            const chosen = this.completions.selected;
            if (k.name === "tab" || (k.name === "return" && !this.pasting && chosen.onEnter)) {
                return this.editor.set(this.editor.text.slice(0, chosen.from) + chosen.insert);
            }
        }
        this.editKey(this.editor, str, k, (text) => this.handlers.onSubmit(text));
    }

    private textKey(modal: TextModal, str: string | undefined, k: readline.Key): void {
        if (k.name === "escape") modal.resolve(null);
        else this.editKey(this.textEditor, str, k, modal.resolve);
    }

    /** Enter submits the trimmed text, if any (while pasting it starts a new line); other keys edit. */
    private editKey(editor: LineEditor, str: string | undefined, k: readline.Key, submit: (text: string) => void): void {
        if (k.name !== "return") return editor.handleKey(str, k);
        if (this.pasting) return editor.insert("\n");
        const text = editor.submit().trim();
        if (text) submit(text);
    }

    /** The completions for the input, when it is shown and not recalling the history. */
    private suggestions(): Suggestion[] {
        return this.completions.update(this.interactive && !this.modal && !this.editor.isRecalling ? this.editor.text : undefined);
    }

    /** Alt+V / Ctrl+V: attaches the clipboard image as "[Image #n]" in the message. */
    private async pasteImage(): Promise<void> {
        const placeholder = await pasteImage();
        if (!placeholder) return this.status.flash.show("No image in the clipboard");
        this.editor.insert(placeholder + " ");
        this.render();
    }

    private sendNow(interrupt: boolean): void {
        const text = this.interactive ? this.editor.submit().trim() : "";
        this.handlers.onSendNow(text, interrupt);
    }

    private copy(text: string): void {
        void copyToClipboard(text).then((ok) =>
            this.status.notice.show(ok ? `✓ copied ${plural(text.length, "char")} to clipboard` : "✗ could not reach the clipboard"),
        );
    }

    private onCtrlC(): void {
        if (this.modal || this.handlers.isBusy()) {
            this.modal?.resolve(null);
            // a permission prompt belongs to a running turn; a command menu (/resume...) does not
            if (this.handlers.isBusy()) this.handlers.onInterrupt();
            return;
        }
        if (!this.editor.isEmpty) {
            this.editor.clear();
            this.render();
            return;
        }
        const now = Date.now();
        if (now - this.lastCtrlC < 2000) return this.handlers.onExit();
        this.lastCtrlC = now;
        this.status.flash.show("Press Ctrl+C again to quit");
    }

    private render(): void {
        if (!this.fancy || !this.started) return;
        const cols = screen.columns - 1;
        const tail = this.partial ? [this.partial, ""] : [];
        for (const message of this.held.slice(-3)) tail.push(dim("  ⏳ queued: ") + truncate(message, cols - 16));
        this.suggestions();
        screen.setLayers({ tail, overlay: this.completions.render(cols), ...this.footer(cols) });
    }

    private footer(cols: number): { footer: string[]; caret?: Cell } {
        const modal = this.modal;
        if (modal?.kind === "select") return { footer: renderSelect(modal, cols) };
        if (modal?.kind === "text") return this.around(this.textEditor, 4, [rule(cols, modal.label, accent)], [dim("Enter confirm · Esc back")]);
        const status = this.status.render(cols, screen.scrolledBy);
        if (!this.interactive) return { footer: ["", status, this.keysLine(cols)] };
        return this.around(this.editor, 6, ["", status, rule(cols)], [rule(cols), this.keysLine(cols)]);
    }

    /** The editor's rows between `above` and `below`, with its caret. */
    private around(editor: LineEditor, maxRows: number, above: string[], below: string[]): { footer: string[]; caret: Cell } {
        const { rows, caret } = editor.render(screen.columns - 1, maxRows);
        return { footer: [...above, ...rows, ...below], caret: { row: above.length + caret.row, col: caret.col } };
    }

    /**
     * The permission mode first, in its color, then the keys, and model · effort on the right. When the line is too
     * narrow the keys go first, then the model: the mode always shows.
     */
    private keysLine(cols: number): string {
        if (this.status.flash.text) return " " + yellow(this.status.flash.text);
        if (!this.interactive) return dim(" Esc: interrupt · Ctrl+C ×2: quit");
        const mode = ` ${modeLabel(this.info.mode)}${dim(" (shift+tab to cycle)")}`;
        const keys = this.handlers.isBusy() ? "Ctrl+S send now · Ctrl+X interrupt and send · Esc stop" : "/ for commands · Ctrl+J new line";
        const right = [this.info.model, this.info.effort && `effort ${this.info.effort}`].filter(Boolean).join(" · ") + " ";
        for (const [left, end] of [[`${mode}${dim(` · ${keys}`)}`, right], [mode, right]]) {
            const gap = cols - visibleWidth(left!) - end!.length;
            if (gap >= 2) return left + " ".repeat(gap) + dim(end!);
        }
        return fit(mode, cols);
    }

}

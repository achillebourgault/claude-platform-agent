import { screen } from "./screen.js";

/** PCLAUDE_FORCE_TTY=1 is only for automated tests. */
const forced = process.env.PCLAUDE_FORCE_TTY === "1";
export const stdinIsTTY = (): boolean => process.stdin.isTTY === true || forced;
export const stdoutIsTTY = process.stdout.isTTY === true || forced;

const colorEnabled = stdoutIsTTY && !process.env.NO_COLOR;

function style(open: string | number, close: number): (text: string) => string {
    return (text) => (colorEnabled ? `\x1b[${open}m${text}\x1b[${close}m` : text);
}

export const bold = style(1, 22);
/** Secondary text: a light gray like Claude Code uses (the terminal's faint attribute is much darker). */
export const dim = style("38;5;246", 39);
export const italic = style(3, 23);
export const underline = style(4, 24);
export const red = style(31, 39);
export const green = style(32, 39);
export const yellow = style(33, 39);
export const magenta = style(35, 39);
export const cyan = style(36, 39);
/** Highlights a value inside a sentence (model name, effort...), like the blue Claude Code uses. */
export const hl = style("38;5;111", 39);
export const accent = style("38;5;209", 39);
export const codeColor = style("38;5;180", 39);

export function line(text = ""): void {
    screen.println(text);
}

export function errLine(text: string): void {
    if (screen.isFancy) screen.println(red(text));
    else process.stderr.write(red(text) + "\n");
}

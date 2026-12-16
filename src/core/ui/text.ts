const ANSI_RE = /\x1b\[[0-9;?]*[A-Za-z]/g;
const ANSI_SPLIT = /(\x1b\[[0-9;?]*[A-Za-z])/;

export function stripAnsi(s: string): string {
    return s.replace(ANSI_RE, "");
}

/** Code points shown on two columns: CJK, full-width forms, emoji. */
const WIDE_RANGES = [
    [0x1100, 0x115f],
    [0x2e80, 0xa4cf],
    [0xac00, 0xd7a3],
    [0xf900, 0xfaff],
    [0xfe30, 0xfe6f],
    [0xff00, 0xff60],
    [0xffe0, 0xffe6],
    [0x1f300, 0x1faff],
    [0x20000, 0x3fffd],
] as const;

/** Columns a character takes: 0 for control and combining characters, 2 for wide (CJK, emoji) ones. */
function charWidth(ch: string): number {
    const cp = ch.codePointAt(0)!;
    if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0;
    if ((cp >= 0x300 && cp <= 0x36f) || (cp >= 0x200b && cp <= 0x200f) || (cp >= 0xfe00 && cp <= 0xfe0f)) return 0;
    return WIDE_RANGES.some(([from, to]) => cp >= from && cp <= to) ? 2 : 1;
}

export function visibleWidth(s: string): number {
    let width = 0;
    for (const ch of stripAnsi(s)) width += charWidth(ch);
    return width;
}

export function fit(s: string, max: number): string {
    if (max <= 0) return "";
    if (visibleWidth(s) <= max) return s;
    let out = "";
    let width = 0;
    for (const part of s.split(ANSI_SPLIT)) {
        if (part.startsWith("\x1b[")) {
            out += part;
            continue;
        }
        for (const ch of part) {
            const w = charWidth(ch);
            if (width + w > max - 1) return out + "…\x1b[0m";
            out += ch;
            width += w;
        }
    }
    return out;
}

export function padEnd(s: string, width: number): string {
    return s + " ".repeat(Math.max(0, width - visibleWidth(s)));
}

export function wrap(text: string, width: number, first = "", next = first): string[] {
    const words = text.split(/ +/).filter(Boolean);
    const lines: string[] = [];
    let current = first;
    let currentWidth = visibleWidth(first);
    let hasWord = false;
    for (const word of words) {
        const w = visibleWidth(word);
        if (hasWord && currentWidth + 1 + w > width) {
            lines.push(current);
            current = next + word;
            currentWidth = visibleWidth(next) + w;
        } else {
            current += (hasWord ? " " : "") + word;
            currentWidth += (hasWord ? 1 : 0) + w;
        }
        hasWord = true;
    }
    lines.push(current);
    return lines;
}

const SGR = /^\x1b\[([0-9;]*)m$/;
/** The style attribute each SGR parameter turns off, or on (any foreground color counts as "fg"). */
const SGR_OFF: Record<string, string> = { "22": "weight", "23": "italic", "24": "underline", "27": "inverse", "39": "fg" };
const SGR_ON: Record<string, string> = { "1": "weight", "2": "weight", "3": "italic", "4": "underline", "7": "inverse" };

/** Breaks a styled string into rows of at most `width` columns, carrying the active styles over each break. */
export function hardWrap(s: string, width: number): string[] {
    if (visibleWidth(s) <= width) return [s];
    const rows: string[] = [];
    const active = new Map<string, string>();
    let current = "";
    let used = 0;
    const reopen = (): string => [...active.values()].join("");
    const track = (code: string): void => {
        const n = SGR.exec(code)?.[1];
        if (n === undefined) return;
        if (n === "0" || n === "") active.clear();
        else if (SGR_OFF[n]) active.delete(SGR_OFF[n]);
        else if (SGR_ON[n]) active.set(SGR_ON[n], code);
        else if (/^(3[0-7]|9[0-7]|38;.*)$/.test(n)) active.set("fg", code);
    };
    for (const part of s.split(ANSI_SPLIT)) {
        if (part.startsWith("\x1b[")) {
            current += part;
            track(part);
            continue;
        }
        for (const ch of part) {
            const w = charWidth(ch);
            if (used + w > width) {
                rows.push(current + (active.size > 0 ? "\x1b[0m" : ""));
                current = reopen();
                used = 0;
            }
            current += ch;
            used += w;
        }
    }
    rows.push(current);
    return rows;
}

/** The part of a plain string between display columns [from, to). */
export function sliceColumns(plain: string, from: number, to: number): string {
    let col = 0;
    let out = "";
    for (const ch of plain) {
        const w = charWidth(ch);
        if (col + w > from && col < to) out += ch;
        col += w;
    }
    return out;
}

/** Plain version of a line with the columns [from, to) in reverse video. */
export function highlightColumns(line: string, from: number, to: number): string {
    const plain = stripAnsi(line);
    const before = sliceColumns(plain, 0, from);
    const middle = sliceColumns(plain, from, to);
    const after = sliceColumns(plain, to, Number.MAX_SAFE_INTEGER);
    return `${before}\x1b[7m${middle}\x1b[27m${after}`;
}

import { accent, bold, codeColor, dim, italic, underline } from "./style.js";
import { fit, padEnd, visibleWidth, wrap } from "./text.js";

function inlineText(s: string): string {
    return s
        .replace(/\*\*(.+?)\*\*/g, (_m, t: string) => bold(t))
        .replace(/__(.+?)__/g, (_m, t: string) => bold(t))
        .replace(/(^|[\s(])\*(?!\s)([^*]+?)(?<!\s)\*(?=[\s).,;:!?]|$)/g, (_m, pre: string, t: string) => pre + italic(t))
        .replace(/(^|[\s(])_(?!\s)([^_]+?)(?<!\s)_(?=[\s).,;:!?]|$)/g, (_m, pre: string, t: string) => pre + italic(t))
        .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, (_m, t: string, u: string) => `${underline(t)} ${dim("(" + u + ")")}`);
}

function renderInline(s: string): string {
    return s
        .split(/(`+[^`]+`+)/)
        .map((part, i) => (i % 2 === 1 ? codeColor(part.replace(/^`+|`+$/g, "")) : inlineText(part)))
        .join("");
}

/**
 * Streaming Markdown renderer: feed it chunks of text, get back the completed lines
 * already formatted. The line in progress stays available through `partial`.
 */
export class MarkdownStream {
    private buffer = "";
    private inCode = false;
    private table: string[] = [];
    private first = true;
    private lastBlank = true;

    constructor(
        private readonly columns: () => number,
        private readonly firstPrefix = accent("● "),
        private readonly indent = "  ",
    ) {}

    get partial(): string {
        if (!this.buffer) return "";
        return (this.first ? this.firstPrefix : this.indent) + this.buffer;
    }

    push(chunk: string): string[] {
        const lines = (this.buffer + chunk).split("\n");
        this.buffer = lines.pop()!;
        return lines.flatMap((raw) => this.consume(raw.replace(/\r$/, "")));
    }

    flush(): string[] {
        const out = this.buffer ? this.consume(this.buffer) : [];
        this.buffer = "";
        return [...out, ...this.decorate(this.finishTable())];
    }

    private get width(): number {
        return Math.max(30, Math.min(this.columns() - 4, 110));
    }

    private consume(raw: string): string[] {
        if (!this.inCode && /^\s*\|.*\|\s*$/.test(raw)) {
            this.table.push(raw);
            return [];
        }
        return this.decorate([...this.finishTable(), ...this.block(raw)]);
    }

    private decorate(lines: string[]): string[] {
        const out: string[] = [];
        for (const text of lines) {
            const blank = text.trim() === "";
            if (blank && this.lastBlank) continue;
            this.lastBlank = blank;
            if (blank) out.push("");
            else if (this.first) {
                this.first = false;
                out.push(this.firstPrefix + text);
            } else out.push(this.indent + text);
        }
        return out;
    }

    private block(raw: string): string[] {
        if (this.inCode) {
            if (/^\s*```/.test(raw)) {
                this.inCode = false;
                return [dim("╰─")];
            }
            return [dim("│ ") + codeColor(raw.replace(/\t/g, "  "))];
        }
        const fence = /^\s*```\s*([\w+#.-]*)/.exec(raw);
        if (fence) {
            this.inCode = true;
            return [dim("╭─ " + (fence[1] || "code"))];
        }
        if (!raw.trim()) return [""];

        let m: RegExpExecArray | null;
        if ((m = /^(#{1,6})\s+(.*)$/.exec(raw))) {
            const text = renderInline(m[2]!);
            return ["", ...wrap(m[1]!.length <= 2 ? bold(accent(text)) : bold(text), this.width)];
        }
        if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(raw)) return [dim("─".repeat(Math.min(this.width, 60)))];
        if ((m = /^>\s?(.*)$/.exec(raw))) return wrap(dim(renderInline(m[1]!)), this.width, dim("▎ "), dim("▎ "));
        if ((m = /^(\s*)[-*+]\s+(?:\[( |x|X)\]\s+)?(.*)$/.exec(raw))) {
            const pad = " ".repeat(m[1]!.length);
            const mark = m[2] === undefined ? (m[1]!.length >= 2 ? "◦" : "•") : m[2] === " " ? "☐" : "☑";
            return wrap(renderInline(m[3]!), this.width, `${pad}${accent(mark)} `, `${pad}  `);
        }
        if ((m = /^(\s*)(\d+)[.)]\s+(.*)$/.exec(raw))) {
            const pad = " ".repeat(m[1]!.length);
            const label = `${m[2]}.`.padEnd(4); // fixed marker width so the text of every item starts in the same column
            return wrap(renderInline(m[3]!), this.width, `${pad}${accent(label)}`, pad + " ".repeat(label.length));
        }
        return wrap(renderInline(raw.trim()), this.width);
    }

    private finishTable(): string[] {
        if (this.table.length === 0) return [];
        const rows = this.table.map((r) =>
            r
                .trim()
                .replace(/^\||\|$/g, "")
                .split("|")
                .map((c) => c.trim()),
        );
        this.table = [];
        const sep = rows.findIndex((r) => r.every((c) => /^:?-{2,}:?$/.test(c)));
        const cells = rows.filter((_r, i) => i !== sep).map((r) => r.map(renderInline));
        const hasHeader = sep === 1;
        const ncol = Math.max(...cells.map((r) => r.length));
        const widths = Array.from({ length: ncol }, (_v, c) => Math.max(1, ...cells.map((r) => visibleWidth(r[c] ?? ""))));
        const total = (): number => widths.reduce((a, b) => a + b, 0) + 3 * ncol + 1;
        while (total() > this.width + 2 && Math.max(...widths) > 8) {
            widths[widths.indexOf(Math.max(...widths))]!--;
        }
        const border = (l: string, m: string, r: string): string => dim(l + widths.map((w) => "─".repeat(w + 2)).join(m) + r);
        const format = (r: string[], head: boolean): string =>
            dim("│ ") +
            widths
                .map((w, c) => {
                    const padded = padEnd(fit(r[c] ?? "", w), w);
                    return head ? bold(padded) : padded;
                })
                .join(dim(" │ ")) +
            dim(" │");
        const out = [border("┌", "┬", "┐")];
        cells.forEach((r, i) => {
            out.push(format(r, hasHeader && i === 0));
            if (hasHeader && i === 0) out.push(border("├", "┼", "┤"));
        });
        out.push(border("└", "┴", "┘"));
        return out;
    }
}

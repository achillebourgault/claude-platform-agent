import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PCLAUDE_HOME } from "../config/settings.js";

/** Where a turn ran: an interactive session, a one-shot (-p) run, or a background agent. */
export const SOURCES = ["session", "print", "agent"] as const;
export type Source = (typeof SOURCES)[number];

/** What one finished turn cost, as written on one line of the ledger. */
export interface LedgerEntry {
    /** Epoch milliseconds. */
    t: number;
    usd: number;
    session: string;
    source: Source;
    /** The id of the background agent, when the source is "agent". */
    agent?: string;
    cwd: string;
    /** USD per model. */
    models: Record<string, number>;
    /** The id of the SDK result this comes from: two lines with the same one are the same money. */
    result?: string;
}

/** The entry on a line of the ledger, or undefined for a damaged or foreign line. */
export function parseLine(text: string): LedgerEntry | undefined {
    try {
        const entry = JSON.parse(text) as LedgerEntry;
        const valid = Number.isFinite(entry.t) && Number.isFinite(entry.usd) && entry.usd >= 0 && SOURCES.includes(entry.source);
        return valid ? { ...entry, models: entry.models ?? {} } : undefined;
    } catch {
        return undefined;
    }
}

/**
 * An append-only record of spending: one JSON line per turn, one file per local calendar month. Several processes can
 * append at the same time (each line is a single append), and a line that is damaged or cut is skipped.
 */
export class Ledger {
    constructor(private readonly dir: string) {}

    private file(date: Date): string {
        return join(this.dir, `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}.jsonl`);
    }

    /** A line that starts with a line break, so that a line left cut by a crash never swallows the next one. */
    append(entry: LedgerEntry): void {
        mkdirSync(this.dir, { recursive: true, mode: 0o700 });
        appendFileSync(this.file(new Date(entry.t)), "\n" + JSON.stringify(entry) + "\n", "utf8");
    }

    /** The entries with `from <= t < to`, oldest file first, each result counted once. */
    read(from: Date, to: Date): LedgerEntry[] {
        const seen = new Set<string>();
        const entries: LedgerEntry[] = [];
        for (let month = new Date(from.getFullYear(), from.getMonth(), 1); month < to; month = new Date(month.getFullYear(), month.getMonth() + 1, 1)) {
            for (const entry of this.month(month)) {
                if (entry.t < from.getTime() || entry.t >= to.getTime() || (entry.result && seen.has(entry.result))) continue;
                if (entry.result) seen.add(entry.result);
                entries.push(entry);
            }
        }
        return entries;
    }

    private month(date: Date): LedgerEntry[] {
        let text: string;
        try {
            text = readFileSync(this.file(date), "utf8");
        } catch {
            return []; // nothing was spent that month
        }
        return text.split("\n").flatMap((line) => parseLine(line) ?? []);
    }
}

export const ledger = new Ledger(join(PCLAUDE_HOME, "spending"));

export function total(entries: readonly LedgerEntry[]): number {
    return entries.reduce((sum, entry) => sum + entry.usd, 0);
}

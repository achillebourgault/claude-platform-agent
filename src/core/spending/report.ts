import { prettyModel } from "../config/models.js";
import { loadConfig } from "../config/settings.js";
import { plural, usd } from "../format.js";
import { bold, dim, line } from "../ui/style.js";
import { budgetState } from "./budget.js";
import { cycleAt, daysLeft, previousCycle, resetText, shortDate } from "./cycle.js";
import { ledger, SOURCES, total, type LedgerEntry, type Source } from "./ledger.js";

/** What `pclaude usage --json` prints. Dates are local, YYYY-MM-DD; a cycle ends the day before `end`. */
interface UsageReport {
    cycle: { start: string; end: string; daysLeft: number };
    spent: number;
    budget: number;
    remaining: number | null;
    share: number | null;
    turns: number;
    bySource: Record<Source, number>;
    byModel: { model: string; usd: number }[];
    previousCycle: { start: string; end: string; spent: number };
    note: string;
}

const NOTE =
    "Estimates by the Agent SDK of what went through pclaude, not an invoice. Claude Code is not counted. The real balance and its expiry are on https://platform.claude.com/spending/billing";

const SOURCE_LABELS: Record<Source, string> = { session: "interactive sessions", print: "one-shot (-p) runs", agent: "background agents" };

/** YYYY-MM-DD of a local date, the Swedish format. */
export const isoDay = (date: Date): string => date.toLocaleDateString("sv-SE");
const localDay = (iso: string): Date => new Date(`${iso}T00:00`);

/** `entries` are those of the current and the previous cycle. */
export function buildReport(entries: readonly LedgerEntry[], now: Date, billingDay: number, budget: number): UsageReport {
    const cycle = cycleAt(now, billingDay);
    const previous = previousCycle(cycle, billingDay);
    const current = entries.filter((e) => e.t >= cycle.start.getTime());
    const { spent, remaining = null } = budgetState(total(current), budget);
    const models = new Map<string, number>();
    for (const entry of current) for (const [model, cost] of Object.entries(entry.models)) models.set(model, (models.get(model) ?? 0) + cost);
    return {
        cycle: { start: isoDay(cycle.start), end: isoDay(cycle.end), daysLeft: daysLeft(now, cycle.end) },
        spent,
        budget,
        remaining,
        share: budget > 0 ? spent / budget : null,
        turns: current.length,
        bySource: Object.fromEntries(SOURCES.map((source) => [source, total(current.filter((e) => e.source === source))])) as Record<Source, number>,
        byModel: [...models].map(([model, cost]) => ({ model, usd: cost })).sort((a, b) => b.usd - a.usd),
        previousCycle: { start: isoDay(previous.start), end: isoDay(previous.end), spent: total(entries.filter((e) => e.t < cycle.start.getTime())) },
        note: NOTE,
    };
}

export function currentReport(now: Date): UsageReport {
    const config = loadConfig();
    const day = config["billing-day"];
    const cycle = cycleAt(now, day);
    return buildReport(ledger.read(previousCycle(cycle, day).start, cycle.end), now, day, config["monthly-budget"]);
}

/** The cycle in one line, for /cost. */
export function cycleLine({ spent, budget, cycle }: UsageReport, now: Date): string {
    return `This billing cycle: ${usd(spent)}${budget > 0 ? ` of ${usd(budget)}` : ""} through pclaude · resets ${resetText(localDay(cycle.end), now)}`;
}

/** "Dec 1 to Dec 31" */
function span(cycle: { start: string; end: string }, now: Date): string {
    const last = localDay(cycle.end);
    last.setDate(last.getDate() - 1);
    return `${shortDate(localDay(cycle.start), now)} to ${shortDate(last, now)}`;
}

export function printReport(report: UsageReport, now: Date): void {
    const { cycle, spent, budget, remaining, share, previousCycle: previous } = report;
    const row = (key: string, value: string): void => line(`  ${dim(key.padEnd(22))}${value}`);
    line(bold("Spending through pclaude"));
    row("billing cycle", `${span(cycle, now)}, resets ${resetText(localDay(cycle.end), now)}`);
    row("spent", `${usd(spent)} over ${plural(report.turns, "turn")}`);
    row("monthly budget", budget > 0 ? `${usd(budget)}, ${usd(remaining ?? 0)} left (${Math.round((share ?? 0) * 100)}% used)` : dim("none: pclaude config set monthly-budget <usd>"));
    row("last cycle", `${usd(previous.spent)} (${span(previous, now)})`);
    if (spent > 0) {
        line();
        for (const source of SOURCES) if (report.bySource[source] > 0) row(SOURCE_LABELS[source], usd(report.bySource[source]));
        for (const { model, usd: cost } of report.byModel) row(prettyModel(model), usd(cost));
    }
    line();
    line(dim(`  ${report.note}`));
}

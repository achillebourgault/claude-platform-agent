import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { budgetNotice, budgetState, limitIsStale, smallestLimit } from "../../src/core/spending/budget.js";
import { cycleAt, daysLeft, previousCycle } from "../../src/core/spending/cycle.js";
import { Ledger, parseLine, type LedgerEntry } from "../../src/core/spending/ledger.js";
import { buildReport, isoDay } from "../../src/core/spending/report.js";
import { TurnMeter, type ResultCost } from "../../src/core/spending/recorder.js";

const at = (y: number, m: number, d: number, h = 12): Date => new Date(y, m - 1, d, h);
const span = (now: Date, day: number): string[] => {
    const cycle = cycleAt(now, day);
    return [isoDay(cycle.start), isoDay(cycle.end)];
};

test("a cycle starts on the billing day of this month, or of the last one", () => {
    assert.deepEqual(span(at(2026, 12, 16), 1), ["2026-12-01", "2027-01-01"]);
    assert.deepEqual(span(at(2026, 12, 16), 15), ["2026-12-15", "2027-01-15"]);
    assert.deepEqual(span(at(2026, 12, 16), 20), ["2026-11-20", "2026-12-20"]);
    assert.deepEqual(span(at(2026, 12, 15, 0), 15), ["2026-12-15", "2027-01-15"]);
    assert.deepEqual(span(at(2026, 12, 14, 23), 15), ["2026-11-15", "2026-12-15"]);
});

test("a cycle crosses the year in both directions", () => {
    assert.deepEqual(span(at(2027, 1, 3), 20), ["2026-12-20", "2027-01-20"]);
    assert.deepEqual(span(at(2026, 12, 25), 20), ["2026-12-20", "2027-01-20"]);
    assert.deepEqual(span(at(2027, 1, 1, 0), 1), ["2027-01-01", "2027-02-01"]);
    assert.deepEqual(span(at(2026, 12, 31, 23), 1), ["2026-12-01", "2027-01-01"]);
});

test("a month too short for the billing day starts its cycle on its last day", () => {
    assert.deepEqual(span(at(2026, 2, 28), 31), ["2026-02-28", "2026-03-31"]);
    assert.deepEqual(span(at(2026, 2, 27), 31), ["2026-01-31", "2026-02-28"]);
    assert.deepEqual(span(at(2028, 2, 29), 31), ["2028-02-29", "2028-03-31"]);
    assert.deepEqual(span(at(2028, 2, 28), 30), ["2028-01-30", "2028-02-29"]);
    assert.deepEqual(span(at(2026, 2, 28), 29), ["2026-02-28", "2026-03-29"]);
    assert.deepEqual(span(at(2028, 2, 29), 29), ["2028-02-29", "2028-03-29"]);
    assert.deepEqual(span(at(2026, 4, 30), 31), ["2026-04-30", "2026-05-31"]);
    assert.deepEqual(span(at(2026, 5, 15), 31), ["2026-04-30", "2026-05-31"]);
    assert.deepEqual(span(at(2026, 3, 31, 0), 31), ["2026-03-31", "2026-04-30"]);
});

test("cycles follow one another without a gap or an overlap", () => {
    for (const day of [1, 15, 28, 29, 30, 31]) {
        let cycle = cycleAt(at(2025, 1, 1), day);
        for (let i = 0; i < 30; i++) {
            const next = cycleAt(cycle.end, day);
            assert.equal(next.start.getTime(), cycle.end.getTime(), `day ${day}, after ${isoDay(cycle.start)}`);
            assert.equal(previousCycle(next, day).start.getTime(), cycle.start.getTime());
            assert.ok(cycle.start < cycle.end);
            cycle = next;
        }
    }
});

test("days left counts calendar days up to the reset", () => {
    assert.equal(daysLeft(at(2026, 12, 16), cycleAt(at(2026, 12, 16), 1).end), 16);
    assert.equal(daysLeft(at(2026, 12, 31, 23), cycleAt(at(2026, 12, 31), 1).end), 1);
    assert.equal(daysLeft(at(2026, 12, 1, 0), cycleAt(at(2026, 12, 1), 1).end), 31);
});

const result = (total: number, models: Record<string, number>, since?: Record<string, number>): ResultCost => ({
    total_cost_usd: total,
    modelUsage: Object.fromEntries(Object.entries(models).map(([model, costUSD]) => [model, { costUSD }])),
    ...(since ? { model_usage_since_last_result: Object.fromEntries(Object.entries(since).map(([model, costUSD]) => [model, { costUSD }])) } : {}),
});

test("a turn costs what the SDK says it spent since the previous result, whatever the totals start from", () => {
    const meter = new TurnMeter(true);
    assert.deepEqual(meter.measure(result(10.5, { sonnet: 10.5 }, { sonnet: 0.5 })), { usd: 0.5, models: { sonnet: 0.5 } });
    assert.deepEqual(meter.measure(result(10.7, { sonnet: 10.2, haiku: 0.5 }, { sonnet: 0.1, haiku: 0.1 })), { usd: 0.2, models: { sonnet: 0.1, haiku: 0.1 } });
});

test("a resumed query that has only the first result of the stored session spent nothing", () => {
    assert.equal(new TurnMeter(true).measure(result(7, { sonnet: 7 }, {})), undefined);
});

test("without the per-result figure, a new query is measured by the totals", () => {
    const meter = new TurnMeter(false);
    assert.deepEqual(meter.measure(result(0.4, { sonnet: 0.4 })), { usd: 0.4, models: { sonnet: 0.4 } });
    const second = meter.measure(result(1, { sonnet: 0.8, haiku: 0.2 }));
    assert.ok(typeof second === "object" && Math.abs(second.usd - 0.6) < 1e-9);
    assert.equal(meter.measure(result(1, { sonnet: 0.8, haiku: 0.2 })), undefined);
});

test("without the per-result figure, the first result of a resumed query is not guessed", () => {
    const meter = new TurnMeter(true);
    assert.equal(meter.measure(result(9, { sonnet: 9 })), "unknown");
    const next = meter.measure(result(9.3, { sonnet: 9.3 }));
    assert.ok(typeof next === "object" && Math.abs(next.usd - 0.3) < 1e-9);
});

test("a total that goes back down (/clear) counts from zero again", () => {
    const meter = new TurnMeter(false);
    meter.measure(result(2, { sonnet: 2 }));
    assert.deepEqual(meter.measure(result(0.25, { sonnet: 0.25 })), { usd: 0.25, models: { sonnet: 0.25 } });
});

test("results without cost (crash, nothing spent) record nothing", () => {
    const meter = new TurnMeter(false);
    assert.equal(meter.measure(result(0, {}, {})), undefined);
    assert.equal(meter.measure({ total_cost_usd: Number.NaN, modelUsage: {} }), undefined);
});

const entry = (t: Date, usd: number, extra: Partial<LedgerEntry> = {}): LedgerEntry => ({ t: t.getTime(), usd, session: "s", source: "session", cwd: "c", models: { sonnet: usd }, ...extra });

const everything = (ledger: Ledger): LedgerEntry[] => ledger.read(at(2026, 11, 1), at(2027, 2, 1));

function withLedger(run: (ledger: Ledger, dir: string) => void): void {
    const dir = mkdtempSync(join(tmpdir(), "pclaude-ledger-"));
    try {
        run(new Ledger(dir), dir);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

test("the ledger returns what was appended in a period, across months", () => {
    withLedger((ledger) => {
        ledger.append(entry(at(2026, 11, 30, 23), 1));
        ledger.append(entry(at(2026, 12, 1, 0), 2));
        ledger.append(entry(at(2026, 12, 31, 23), 4));
        ledger.append(entry(at(2027, 1, 1, 0), 8));
        const read = (from: Date, to: Date): number[] => ledger.read(from, to).map((e) => e.usd);
        assert.deepEqual(read(at(2026, 12, 1, 0), at(2027, 1, 1, 0)), [2, 4]);
        assert.deepEqual(read(at(2026, 11, 1, 0), at(2027, 2, 1, 0)), [1, 2, 4, 8]);
        assert.deepEqual(read(at(2026, 10, 1, 0), at(2026, 11, 1, 0)), []);
    });
});

test("damaged, cut and foreign lines are skipped and the others still count", () => {
    withLedger((ledger, dir) => {
        const good = (usd: number): string => JSON.stringify(entry(at(2026, 12, 5), usd));
        const file = join(dir, "2026-12.jsonl");
        writeFileSync(file, [good(1), "{not json", '{"t":1,"usd":"x"}', "[]", "null", '{"t":1,"usd":-3,"source":"session"}', good(2), '{"t":17,"usd":1,"source":"nope"}', ""].join("\n") + "\n");
        appendFileSync(file, good(4).slice(0, 30));
        assert.deepEqual(everything(ledger).map((e) => e.usd), [1, 2]);
    });
});

test("a line cut by a crash does not swallow the next entry", () => {
    withLedger((ledger, dir) => {
        appendFileSync(join(dir, "2026-12.jsonl"), JSON.stringify(entry(at(2026, 12, 5), 1)).slice(0, 40));
        ledger.append(entry(at(2026, 12, 6), 2));
        assert.deepEqual(everything(ledger).map((e) => e.usd), [2]);
    });
});

test("a line that is still being written is not read yet", () => {
    withLedger((ledger, dir) => {
        const file = join(dir, "2026-12.jsonl");
        ledger.append(entry(at(2026, 12, 5), 1));
        assert.equal(everything(ledger).length, 1);
        const second = JSON.stringify(entry(at(2026, 12, 6), 2));
        appendFileSync(file, "\n" + second.slice(0, 20));
        assert.equal(everything(ledger).length, 1);
        appendFileSync(file, second.slice(20) + "\n");
        assert.deepEqual(everything(ledger).map((e) => e.usd), [1, 2]);
    });
});

test("two lines for the same result count once", () => {
    withLedger((ledger) => {
        ledger.append(entry(at(2026, 12, 5), 1, { result: "r1" }));
        ledger.append(entry(at(2026, 12, 5), 1, { result: "r1" }));
        ledger.append(entry(at(2026, 12, 5), 1, { result: "r2" }));
        ledger.append(entry(at(2026, 12, 5), 1));
        ledger.append(entry(at(2026, 12, 5), 1));
        assert.equal(everything(ledger).length, 4);
    });
});

test("parseLine keeps optional fields and rejects what is not an entry", () => {
    const parsed = parseLine(JSON.stringify(entry(at(2026, 12, 5), 1, { source: "agent", agent: "k3x9f", result: "u" })));
    assert.equal(parsed?.agent, "k3x9f");
    assert.equal(parsed?.result, "u");
    assert.equal(parseLine(""), undefined);
    assert.equal(parseLine(JSON.stringify({ t: 1, usd: Number.NaN, source: "print" })), undefined);
});

test("the budget state follows what is spent", () => {
    assert.equal(budgetState(50, 0).level, "ok");
    assert.equal(budgetState(50, 0).remaining, undefined);
    assert.equal(budgetState(0, 100).level, "ok");
    assert.equal(budgetState(79.99, 100).level, "ok");
    assert.equal(budgetState(80, 100).level, "warn");
    assert.equal(budgetState(99.99, 100).level, "warn");
    assert.equal(budgetState(100, 100).level, "exceeded");
    assert.equal(budgetState(130, 100).remaining, 0);
    assert.equal(budgetState(0.1 + 0.2, 0.3).level, "exceeded");
    assert.equal(budgetState(25, 100).remaining, 75);
});

test("the SDK limit is the smallest of the limits that exist", () => {
    assert.equal(smallestLimit(undefined, undefined), undefined);
    assert.equal(smallestLimit(5, undefined), 5);
    assert.equal(smallestLimit(undefined, 3, 0), 3);
    assert.equal(smallestLimit(5, 3, 4), 3);
});

test("an open query is reopened only when its limit no longer fits the budget", () => {
    assert.equal(limitIsStale(undefined, 0, undefined, 0), false);
    assert.equal(limitIsStale(50, 0, 50, 100), false);
    assert.equal(limitIsStale(50, 10, 40, 100), false);
    assert.equal(limitIsStale(50, 10, 40.005, 100), false);
    assert.equal(limitIsStale(50, 10, 44, 100), true);
    assert.equal(limitIsStale(50, 10, 20, 100), true);
    assert.equal(limitIsStale(50, 10, 200, 300), true);
    assert.equal(limitIsStale(undefined, 0, 40, 100), true);
    assert.equal(limitIsStale(40, 0, undefined, 0), true);
    assert.equal(limitIsStale(0.01, 0, 0.0105, 0.0105), false);
});

test("messages give the amounts, the reset date and the command", () => {
    const now = at(2026, 12, 16);
    const cycle = cycleAt(now, 1);
    const exceeded = budgetNotice(budgetState(100.5, 100), cycle, now)!;
    assert.match(exceeded, /\$100.50 spent of \$100.00 since Dec 1/);
    assert.match(exceeded, /Jan 1, 2027 \(in 16 days\)/);
    assert.match(exceeded, /pclaude config set monthly-budget/);
    assert.equal(budgetNotice(budgetState(50, 100), cycle, now), undefined);
    assert.match(budgetNotice(budgetState(85, 100), cycle, now)!, /85% .*\$85\.00 of \$100\.00, \$15\.00 left/);
});

test("the report covers the current cycle, splits it and totals the previous one", () => {
    const now = at(2026, 12, 16);
    const entries = [
        entry(at(2026, 11, 20), 3, { models: { haiku: 3 } }),
        entry(at(2026, 11, 30, 23), 2, { models: { haiku: 2 } }),
        entry(at(2026, 12, 2), 4, { models: { sonnet: 3, haiku: 1 } }),
        entry(at(2026, 12, 10), 6, { source: "agent", agent: "k3x9f", models: { sonnet: 6 } }),
        entry(at(2026, 12, 15), 0.5, { source: "print", models: { sonnet: 0.5 } }),
    ];
    const report = buildReport(entries, now, 1, 20);
    assert.equal(report.spent, 10.5);
    assert.equal(report.turns, 3);
    assert.equal(report.remaining, 9.5);
    assert.equal(report.share, 0.525);
    assert.deepEqual(report.bySource, { session: 4, print: 0.5, agent: 6 });
    assert.deepEqual(report.byModel, [
        { model: "sonnet", usd: 9.5 },
        { model: "haiku", usd: 1 },
    ]);
    assert.deepEqual(report.previousCycle, { start: "2026-11-01", end: "2026-12-01", spent: 5 });
    assert.deepEqual(report.cycle, { start: "2026-12-01", end: "2027-01-01", daysLeft: 16 });
    assert.equal(buildReport(entries, now, 1, 0).remaining, null);
});

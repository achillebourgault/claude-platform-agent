import { errorText } from "../format.js";
import { standing } from "./budget.js";
import { ledger, type LedgerEntry } from "./ledger.js";

type Costs = Record<string, number>;

interface TurnCost {
    usd: number;
    /** USD per model. */
    models: Costs;
}

/** The part of an SDK result message that carries money. */
export interface ResultCost {
    total_cost_usd: number;
    modelUsage: Record<string, { costUSD: number }>;
    model_usage_since_last_result?: unknown;
}

function costsOf(usage: unknown): Costs | undefined {
    if (typeof usage !== "object" || usage === null) return undefined;
    const costs = Object.entries(usage).map(([model, entry]) => [model, (entry as { costUSD?: unknown } | null)?.costUSD] as const);
    return costs.every(([, cost]) => Number.isFinite(cost)) ? (Object.fromEntries(costs) as Costs) : undefined;
}

function costOf(models: Costs): TurnCost | undefined {
    const spent = Object.entries(models).filter(([, cost]) => cost > 0);
    return spent.length > 0 ? { usd: spent.reduce((sum, [, cost]) => sum + cost, 0), models: Object.fromEntries(spent) } : undefined;
}

/**
 * What each result of one query() cost. total_cost_usd and modelUsage are cumulative, and after a resume or a fork
 * they start from the totals of the stored session (work done before, possibly in Claude Code, which pclaude did not pay).
 * The SDK also gives the spend since the previous result, which does not include that history: it is used when present.
 * Without it, a query that starts from nothing is measured by the difference between results, and the first result
 * of a resumed one cannot be measured: it is left out rather than guessed.
 */
export class TurnMeter {
    private before: { total: number; models: Costs } | undefined;

    constructor(resumed: boolean) {
        if (!resumed) this.before = { total: 0, models: {} };
    }

    /** Undefined when the result cost nothing, "unknown" when its cost cannot be told from the session's earlier costs. */
    measure(result: ResultCost): TurnCost | "unknown" | undefined {
        const { before } = this;
        const total = result.total_cost_usd || 0;
        const models = costsOf(result.modelUsage) ?? {};
        const since = costsOf(result.model_usage_since_last_result);
        this.before = { total, models };
        if (since) return costOf(since);
        if (!before) return total > 0 ? "unknown" : undefined;
        if (total < before.total) return costOf(models);
        const cost = costOf(Object.fromEntries(Object.entries(models).map(([model, usd]) => [model, usd - (before.models[model] ?? 0)])));
        const spent = total - before.total;
        return cost && Math.abs(cost.usd - spent) < 1e-6 ? cost : costOf({ unknown: spent });
    }
}

/** Writes what each result of one query() cost to the ledger. A query has one recorder: it follows that query's totals. */
export class SpendingRecorder {
    private readonly meter: TurnMeter;
    private readonly shown = new Set<string>();

    constructor(
        private readonly origin: Pick<LedgerEntry, "source" | "agent" | "cwd">,
        resumed: boolean,
    ) {
        this.meter = new TurnMeter(resumed);
    }

    /** The cost in USD, and what to show the user: a cost that is not counted, or the budget being close or reached. */
    record(result: ResultCost & { session_id: string; uuid: string }): { usd: number; notices: string[] } {
        const notices: string[] = [];
        const once = (kind: string, notice: string): void => {
            if (!this.shown.has(kind)) notices.push(notice);
            this.shown.add(kind);
        };
        const cost = this.meter.measure(result);
        if (cost === "unknown") notices.push("The cost of this turn could not be measured: it is missing from pclaude usage and from the monthly budget.");
        else if (cost) {
            try {
                ledger.append({ t: Date.now(), usd: cost.usd, session: result.session_id, ...this.origin, models: cost.models, result: result.uuid });
            } catch (error) {
                once("ledger", `The spending ledger could not be written (${errorText(error)}): this turn is not counted.`);
            }
        }
        try {
            const { level, notice } = standing();
            if (notice) once(level, notice);
        } catch {
            // a configuration that cannot be read is reported by the commands that need it
        }
        return { usd: typeof cost === "object" ? cost.usd : 0, notices };
    }
}

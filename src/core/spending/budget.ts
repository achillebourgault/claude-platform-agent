import { loadConfig } from "../config/settings.js";
import { usd } from "../format.js";
import { cycleAt, resetText, shortDate, type Cycle } from "./cycle.js";
import { ledger, total } from "./ledger.js";

/** Share of the budget after which a warning is shown. */
const WARN_SHARE = 0.8;
const EPSILON = 1e-9;

interface BudgetState {
    level: "ok" | "warn" | "exceeded";
    spent: number;
    /** 0 when there is none. */
    budget: number;
    /** What is left of the budget; undefined when there is none. */
    remaining: number | undefined;
}

export function budgetState(spent: number, budget: number): BudgetState {
    if (budget === 0) return { level: "ok", spent, budget, remaining: undefined };
    const level = spent >= budget - EPSILON ? "exceeded" : spent >= budget * WARN_SHARE ? "warn" : "ok";
    return { level, spent, budget, remaining: Math.max(0, budget - spent) };
}

/** What to tell the user when the budget is close or reached. */
export function budgetNotice({ level, spent, budget, remaining = 0 }: BudgetState, cycle: Cycle, now: Date): string | undefined {
    if (level === "ok") return undefined;
    const reset = resetText(cycle.end, now);
    if (level === "warn") return `${Math.floor((spent / budget) * 100)}% of the monthly budget is used: ${usd(spent)} of ${usd(budget)}, ${usd(remaining)} left until ${reset}.`;
    return `Monthly budget reached: ${usd(spent)} spent of ${usd(budget)} since ${shortDate(cycle.start, now)} (pclaude's own estimate). It resets on ${reset}. To go on now: pclaude config set monthly-budget <usd>`;
}

/** Where the spending of the current cycle stands against the monthly budget. */
export function standing(now = new Date()): BudgetState & { notice: string | undefined } {
    const config = loadConfig();
    const cycle = cycleAt(now, config["billing-day"]);
    const state = budgetState(total(ledger.read(cycle.start, cycle.end)), config["monthly-budget"]);
    return { ...state, notice: budgetNotice(state, cycle, now) };
}

/** The monthly budget and what is left of it; throws when it is used up. */
export function checkRoom(): BudgetState {
    const state = standing();
    if (state.level === "exceeded") throw new Error(state.notice);
    return state;
}

/** The smallest of the limits that exist, for the SDK's maxBudgetUsd. */
export function smallestLimit(...limits: (number | undefined)[]): number | undefined {
    const smallest = Math.min(...limits.map((limit) => limit || Infinity));
    return smallest === Infinity ? undefined : smallest;
}

/**
 * Whether the budget part of an open query's limit no longer fits what is left of the monthly budget.
 * The SDK counts a query's limit from its own start and cannot change it, so the query has to be reopened: when
 * the budget was raised or removed (the limit would stop it too early), or when other agents spent meanwhile
 * (the limit would let it go far past the budget).
 */
export function limitIsStale(openLimit: number | undefined, spentInQuery: number, remaining: number | undefined, budget: number): boolean {
    if (remaining === undefined || openLimit === undefined) return remaining !== openLimit;
    const wanted = spentInQuery + remaining;
    return openLimit < wanted - 0.01 || openLimit > wanted + Math.max(1, budget * 0.05);
}

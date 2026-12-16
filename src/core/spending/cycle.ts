import { plural } from "../format.js";

/** A billing cycle in local time: from `start` (included) to `end` (excluded), both at midnight. */
export interface Cycle {
    start: Date;
    end: Date;
}

/** The day a cycle starts in a month; a month too short for `billingDay` starts it on its last day. */
function startIn(year: number, month: number, billingDay: number): Date {
    const last = new Date(year, month + 1, 0);
    return new Date(last.getFullYear(), last.getMonth(), Math.min(billingDay, last.getDate()));
}

function cycleFrom(start: Date, billingDay: number): Cycle {
    return { start, end: startIn(start.getFullYear(), start.getMonth() + 1, billingDay) };
}

/** The cycle that contains `now`. */
export function cycleAt(now: Date, billingDay: number): Cycle {
    const thisMonth = startIn(now.getFullYear(), now.getMonth(), billingDay);
    return cycleFrom(thisMonth <= now ? thisMonth : startIn(now.getFullYear(), now.getMonth() - 1, billingDay), billingDay);
}

export function previousCycle(cycle: Cycle, billingDay: number): Cycle {
    return cycleFrom(startIn(cycle.start.getFullYear(), cycle.start.getMonth() - 1, billingDay), billingDay);
}

/** Calendar days from today to the day the cycle ends, so 1 on the last day. */
export function daysLeft(now: Date, end: Date): number {
    const utc = (date: Date): number => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
    return Math.max(1, Math.round((utc(end) - utc(now)) / 86_400_000));
}

/** "Jan 1", with the year when it is not the current one. */
export function shortDate(date: Date, now: Date): string {
    const text = date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
    return date.getFullYear() === now.getFullYear() ? text : `${text}, ${date.getFullYear()}`;
}

/** "Jan 1, 2027 (in 16 days)" */
export function resetText(end: Date, now: Date): string {
    const days = daysLeft(now, end);
    return `${shortDate(end, now)} (${days === 1 ? "tomorrow" : `in ${plural(days, "day")}`})`;
}

export function errorText(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

export function plural(count: number, noun: string): string {
    return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** The text on one line, cut to `max` characters. */
export function truncate(text: string, max: number): string {
    const flat = text.replace(/\s+/g, " ").trim();
    return flat.length > max ? flat.slice(0, max - 1) + "…" : flat;
}

/** 950, 12.3k, 250k */
export function compact(n: number): string {
    if (n < 1000) return String(Math.round(n));
    return n < 100_000 ? (n / 1000).toFixed(1) + "k" : Math.round(n / 1000) + "k";
}

/** Small amounts keep the digits that matter. */
export const usd = (amount: number): string => `$${amount.toFixed(amount > 0 && amount < 0.01 ? 4 : 2)}`;

/** 8s, 3m05s, 2h10m */
export function duration(ms: number): string {
    const seconds = Math.max(0, Math.round(ms / 1000));
    const two = (n: number): string => String(n).padStart(2, "0");
    if (seconds < 60) return `${seconds}s`;
    const minutes = Math.floor(seconds / 60);
    return minutes < 60 ? `${minutes}m${two(seconds % 60)}s` : `${Math.floor(minutes / 60)}h${two(minutes % 60)}m`;
}

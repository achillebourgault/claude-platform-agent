const INTERVAL_MS = 25;

/** Polls `check` until it returns a value other than undefined, false or null; fails with `what` after `timeoutMs`. */
export async function until<T>(what: string, check: () => T | Promise<T>, timeoutMs = 30_000): Promise<Exclude<T, undefined | false | null>> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const value = await check();
        if (value !== undefined && value !== false && value !== null) return value as Exclude<T, undefined | false | null>;
        if (Date.now() > deadline) throw new Error(`Timed out after ${timeoutMs} ms waiting for: ${what}`);
        await new Promise((resolve) => setTimeout(resolve, INTERVAL_MS));
    }
}

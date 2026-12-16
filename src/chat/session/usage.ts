import type { SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import { compact, duration, plural, usd } from "../../core/format.js";
import { dim, green, red, yellow } from "../../core/ui/style.js";

const ZERO = { input: 0, output: 0, cacheRead: 0, cacheCreate: 0, thinking: 0, cost: 0 };
type Totals = typeof ZERO;

/** Totals of the query so far (modelUsage is cumulative). */
function totalsOf(result: SDKResultMessage): Totals {
    const totals = { ...ZERO, cost: result.total_cost_usd };
    for (const usage of Object.values(result.modelUsage)) {
        totals.input += usage.inputTokens;
        totals.output += usage.outputTokens;
        totals.cacheRead += usage.cacheReadInputTokens;
        totals.cacheCreate += usage.cacheCreationInputTokens;
        totals.thinking += usage.thinkingTokens ?? 0;
    }
    return totals;
}

const fmt = (n: number): string => n.toLocaleString("en-US");

/** Token and cost totals of one query, and the summary line printed under each answer. */
export class Usage {
    private totals = ZERO;

    /** For /status and /cost. */
    summary(): string {
        const t = this.totals;
        const parts = [`${fmt(t.input)} in`, `${fmt(t.output)} out`, `cache: ${fmt(t.cacheRead)} read / ${fmt(t.cacheCreate)} written`];
        if (t.thinking) parts.push(`thinking ${fmt(t.thinking)}`);
        if (t.cost > 0) parts.push(`≈ ${usd(t.cost)} (SDK estimate)`);
        return parts.join(" · ");
    }

    /**
     * Takes the totals of a finished turn and returns its outcome (status, time, tokens, cache, cost), then the errors
     * and denials to print in the conversation.
     */
    report(result: SDKResultMessage, interrupted: boolean): { outcome: string; notes: string[] } {
        const now = totalsOf(result);
        const turn = Object.fromEntries(Object.entries(now).map(([key, value]) => [key, value - this.totals[key as keyof Totals]])) as Totals;
        this.totals = now;
        const [mark, outcome] =
            interrupted ? [yellow("⏹"), "interrupted"]
            : result.subtype !== "success" ? [red("✗"), result.subtype]
            : result.is_error ? [red("✗"), "finished with error"]
            : [green("✓"), "done"];
        const time = result.duration_ms < 60_000 ? `${(result.duration_ms / 1000).toFixed(1)}s` : duration(result.duration_ms);
        const parts = [outcome, time, `↑ ${compact(turn.input)}`, `↓ ${compact(turn.output)}`];
        const cached = turn.cacheRead + turn.cacheCreate;
        if (cached > 0) parts.push(`cache ${Math.round((turn.cacheRead / (turn.input + cached)) * 100)}% (${compact(turn.cacheRead)} read, ${compact(turn.cacheCreate)} new)`);
        if (turn.thinking) parts.push(`✻ ${compact(turn.thinking)}`);
        if (now.cost > 0) parts.push(`≈ ${usd(turn.cost)}`);
        if (now.cost - turn.cost > 0.00005) parts.push(`total ≈ ${usd(now.cost)}`);
        const notes = result.subtype !== "success" && !interrupted ? result.errors.map((error) => red(`  ${error}`)) : [];
        if (result.permission_denials.length > 0) notes.push(yellow(`  ${plural(result.permission_denials.length, "action")} denied by permissions`));
        return { outcome: `${mark} ${dim(parts.join(" · "))}`, notes };
    }
}

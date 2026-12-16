import { compact, duration } from "../../core/format.js";
import { accent, dim, green } from "../../core/ui/style.js";
import { fit, visibleWidth } from "../../core/ui/text.js";

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/** A short message that clears itself after a moment. */
class Fading {
    text = "";
    private timer: NodeJS.Timeout | undefined;

    constructor(private readonly changed: () => void) {}

    show(text: string): void {
        this.text = text;
        this.cancel();
        this.timer = setTimeout(() => {
            this.text = "";
            this.changed();
        }, 2500);
        this.changed();
    }

    cancel(): void {
        clearTimeout(this.timer);
    }
}

/** The transient part of the footer: the spinner while the agent works, a notice and a flash message. */
export class StatusBar {
    /** Shown at the right of the status row (the clipboard confirmation). */
    readonly notice: Fading;
    /** Shown instead of the key hints ("Press Ctrl+C again to quit"). */
    readonly flash: Fading;
    private working = false;
    private start = 0;
    private activity = "Thinking";
    private tokens = 0;
    /** How the last turn ended, shown until the next one starts. */
    private outcome = "";
    private frame = 0;
    private spinner: NodeJS.Timeout | undefined;

    /** `changed` is called whenever what the bar shows changed. */
    constructor(private readonly changed: () => void) {
        this.notice = new Fading(changed);
        this.flash = new Fading(changed);
    }

    begin(): void {
        if (this.working) return;
        this.working = true;
        this.outcome = "";
        this.start = Date.now();
        this.tokens = 0;
        this.activity = "Thinking";
        this.spinner = setInterval(() => {
            this.frame = (this.frame + 1) % SPINNER.length;
            this.changed();
        }, 100);
        this.changed();
    }

    end(): void {
        this.working = false;
        this.stopSpinner();
    }

    setOutcome(text: string): void {
        this.outcome = text;
        this.changed();
    }

    setActivity(label: string): void {
        this.activity = label;
        this.changed();
    }

    addTokens(count: number): void {
        this.tokens += count;
    }

    /** Stops the timers (the texts stay as they are). */
    dispose(): void {
        this.stopSpinner();
        this.notice.cancel();
        this.flash.cancel();
    }

    /** Scroll position or work in progress on the left, the notice on the right. */
    render(width: number, scrolledBy: number): string {
        const left = fit(this.describe(scrolledBy), width);
        if (!this.notice.text) return left;
        const notice = green(this.notice.text);
        return left + " ".repeat(Math.max(1, width - visibleWidth(left) - visibleWidth(notice))) + notice;
    }

    private stopSpinner(): void {
        clearInterval(this.spinner);
        this.spinner = undefined;
    }

    private describe(scrolledBy: number): string {
        if (scrolledBy > 0) return dim(`  ↓ ${scrolledBy} lines below · PgDn to scroll back down`);
        if (!this.working) return this.outcome;
        const parts = [duration(Date.now() - this.start)];
        if (this.tokens > 0) parts.push(`↓ ~${compact(this.tokens)} tokens`);
        parts.push("Esc to interrupt");
        return `${accent(SPINNER[this.frame]!)} ${accent(this.activity + "…")} ${dim("(" + parts.join(" · ") + ")")}`;
    }
}

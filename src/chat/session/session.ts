import { randomUUID } from "node:crypto";
import {
    forkSession,
    query,
    renameSession,
    type CanUseTool,
    type ModelInfo,
    type PermissionMode,
    type Query,
    type SDKMessage,
    type SDKResultMessage,
    type SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { prettyModel, type Effort } from "../../core/config/models.js";
import { errorText } from "../../core/format.js";
import { checkRoom, limitIsStale, smallestLimit } from "../../core/spending/budget.js";
import { SpendingRecorder } from "../../core/spending/recorder.js";
import { dim, errLine, line, yellow } from "../../core/ui/style.js";
import { screen } from "../../core/ui/screen.js";
import type { Terminal } from "../terminal/terminal.js";
import { InputQueue, userMessage } from "../../core/sdk/input.js";
import { queryOptions, type OpenRequest, type RunOptions } from "../../core/sdk/options.js";
import { createCanUseTool } from "./prompts.js";
import { Renderer } from "./renderer.js";
import { Usage } from "./usage.js";

export interface UserTurn {
    uuid: string;
    text: string;
}

type Priority = SDKUserMessage["priority"];

const MODEL_LIST_TIMEOUT_MS = 15_000;
/** 0 would mean no limit. */
const MIN_LIMIT_USD = 0.0001;

/**
 * One conversation with the SDK: a single streaming-input query() fed by a message queue.
 * The SDK handles tools, sessions and permissions; this class only connects the terminal to its events.
 */
export class Session {
    busy = false;
    hadError = false;
    model: string;
    effort: Effort;
    /** In tokens; 0 is the SDK's choice. The SDK reads it at start: restart to apply. */
    autoCompact: number;
    permissionMode: PermissionMode;
    sessionId: string | undefined;
    /** Text of the last complete assistant reply (for /copy). */
    lastReply = "";
    /** The user messages sent in this conversation, oldest first (for /rewind). */
    readonly turns: UserTurn[] = [];
    usage = new Usage();

    private q: Query | undefined;
    private request: OpenRequest = {};
    private input = new InputQueue();
    private readonly renderer: Renderer;
    private readonly canUseTool: CanUseTool;
    /** Messages typed while the agent works, sent together when it is done (or now, with Ctrl+S). */
    private held: string[] = [];
    /** Output of !commands, prepended to the next message so the agent sees it. */
    private readonly notes: string[] = [];
    private pendingRestart: OpenRequest | undefined;
    private closing = false;
    private initShown = false;
    private interrupted = false;
    private modelInfos: ModelInfo[] | undefined;
    private recorder!: SpendingRecorder;
    /** What the open query has cost so far, as the ledger counts it. */
    private queryCost = 0;
    /** What the conversation cost in the queries it was reopened from: --max-budget covers them all. */
    private earlierCost = 0;
    /** The part of the open query's budget limit that comes from the monthly budget. */
    private budgetCap: number | undefined;
    /** A message waiting for the query to be reopened with a budget limit that fits; the conversation goes on. */
    private resend: { text: string; priority: Priority } | undefined;

    constructor(
        private readonly opts: RunOptions,
        private readonly term: Terminal,
        private readonly interactive: boolean,
    ) {
        this.model = opts.model;
        this.effort = opts.effort;
        this.autoCompact = opts.autoCompact;
        this.permissionMode = opts.permissionMode;
        this.renderer = new Renderer(term);
        this.canUseTool = createCanUseTool(term);
        term.setInfo({ model: this.modelLabel(), effort: opts.effort, mode: opts.permissionMode });
    }

    /**
     * Starts the SDK process right away, so the context (CLAUDE.md, tools, MCP, skills) is built before the
     * first message. No request is sent and no session is created until a message is.
     */
    open(request: OpenRequest): void {
        const { resend } = this;
        this.resend = undefined;
        if (resend) {
            this.earlierCost += this.queryCost;
        } else {
            this.earlierCost = 0;
            this.usage = new Usage();
            this.held = [];
            this.turns.length = 0;
            this.lastReply = "";
            this.sessionId = undefined;
        }
        this.request = request;
        this.input = new InputQueue();
        this.recorder = new SpendingRecorder({ source: this.interactive ? "session" : "print", cwd: this.opts.cwd }, Boolean(request.resume || request.continueLast));
        this.queryCost = 0;
        this.budgetCap = this.openRoom();
        this.initShown = false;
        this.busy = false;
        const { model, effort, autoCompact, permissionMode } = this;
        const options = queryOptions({ ...this.opts, model, effort, autoCompact, maxBudgetUsd: this.budgetLimit() }, request, this.interactive, this.canUseTool);
        this.q = query({ prompt: this.input, options: { ...options, permissionMode } });
        this.q.supportedCommands().then(
            (commands) => this.term.completions.setSdkCommands(commands.map((c) => c.name)),
            () => undefined,
        );
        if (resend) this.send(resend.text, resend.priority);
    }

    private budgetLimit(): number | undefined {
        const own = this.opts.maxBudgetUsd;
        return smallestLimit(own && Math.max(MIN_LIMIT_USD, own - this.earlierCost), this.budgetCap);
    }

    /** What is left of the monthly budget when a query opens; none when it is used up (sending is refused then). */
    private openRoom(): number | undefined {
        try {
            return checkRoom().remaining;
        } catch {
            return undefined;
        }
    }

    /** True until a message is sent (and when not resuming): there is then no session and no history. */
    get isEmpty(): boolean {
        return this.turns.length === 0 && !this.request.resume && !this.request.continueLast;
    }

    /** The id of the conversation once something is stored under it. */
    get storedId(): string | undefined {
        return this.isEmpty ? undefined : this.sessionId;
    }

    /** Handles the SDK's messages until the session is closed, reopening it after each restart(). */
    async consume(): Promise<void> {
        while (this.q && !this.closing) {
            try {
                for await (const message of this.q) this.handle(message);
            } catch (error) {
                if (!this.closing && !this.pendingRestart && !this.hadError) throw error;
            }
            const restart = this.pendingRestart;
            if (!restart || this.closing) return;
            this.pendingRestart = undefined;
            this.open(restart);
        }
    }

    /** Reopens the SDK process. An empty conversation is left alone unless `force` (settings that only apply at start). */
    restart(request: OpenRequest, force = false): void {
        if (!force && this.isEmpty && !request.resume) return; // already a fresh conversation
        this.pendingRestart = request;
        this.stop();
    }

    /** Reopens the same conversation, to apply settings that the SDK only reads at start. */
    reload(): void {
        this.restart(this.storedId ? { resume: this.storedId } : this.request, true);
    }

    close(): void {
        this.closing = true;
        this.stop();
    }

    private stop(): void {
        this.input.close();
        this.q?.close();
    }

    /** Enter: sends the message, or holds it until the agent is done. */
    submit(text: string): void {
        if (!this.busy) return this.send(text);
        this.held.push(text);
        this.term.setHeld(this.held);
    }

    /** Ctrl+S / Ctrl+X: sends the held messages and `text` now (Ctrl+X interrupts the current answer first). */
    async sendNow(text: string, interrupt: boolean): Promise<void> {
        const joined = this.takeHeld(text);
        if (!joined) return;
        if (!this.busy) return this.send(joined);
        if (interrupt) {
            this.interrupted = true;
            await this.q?.interrupt();
        }
        this.send(joined, interrupt ? "now" : "next");
    }

    interrupt(): void {
        if (!this.busy) return;
        this.interrupted = true;
        line(dim("⏹ interrupting…"));
        void this.q?.interrupt();
    }

    /** Text to prepend to the next message (output of a !command the agent has not seen yet). */
    addContext(note: string): void {
        this.notes.push(note);
    }

    private takeHeld(...more: string[]): string {
        const parts = [...this.held, ...more].filter(Boolean);
        this.held = [];
        this.term.setHeld([]);
        return parts.join("\n\n");
    }

    /** Sends a message, unless the monthly budget is used up: it is then given back. */
    private send(text: string, priority?: Priority): void {
        try {
            const { budget, remaining } = checkRoom();
            // while the agent works the message joins its turn: reopening would cut that turn short
            if (!this.busy && limitIsStale(this.budgetCap, this.queryCost, remaining, budget)) return this.reopenAndSend(text, priority);
        } catch (error) {
            return this.decline(text, error);
        }
        this.busy = true;
        if (!this.raw) {
            this.term.echoUser(text);
            this.term.status.begin();
        }
        const uuid = randomUUID();
        this.turns.push({ uuid, text });
        this.input.push(userMessage([...this.notes.splice(0), text].join("\n\n"), priority, uuid));
    }

    /** The SDK cannot change a query's budget limit: the conversation is reopened with one that fits what is left. */
    private reopenAndSend(text: string, priority: Priority): void {
        this.busy = true;
        this.resend = { text, priority };
        if (!this.raw) line(dim("↺ what is left of the monthly budget changed: reopening the conversation with the new limit"));
        this.reload();
    }

    private decline(text: string, error: unknown): void {
        errLine(errorText(error));
        if (this.interactive) return this.term.restoreInput(text);
        this.hadError = true;
        this.input.close();
    }

    async setModel(model: string): Promise<void> {
        await this.q?.setModel(model);
        this.model = model;
        this.term.setInfo({ model: this.modelLabel() });
    }

    async setEffort(effort: Effort): Promise<void> {
        await this.q?.applyFlagSettings({ effortLevel: effort });
        this.effort = effort;
        this.term.setInfo({ effort });
    }

    async setPermissionMode(mode: PermissionMode): Promise<void> {
        // Entering or leaving bypassPermissions reopens the conversation: the SDK only allows it when started with it,
        // and the agents this session starts must know whether it still runs with it.
        const reopen = mode !== this.permissionMode && (mode === "bypassPermissions" || this.permissionMode === "bypassPermissions");
        if (reopen && this.busy) throw new Error(`Wait for the answer to end to switch ${mode === "bypassPermissions" ? "to" : "from"} bypassPermissions.`);
        if (reopen) {
            this.opts.permissionMode = mode;
            this.reload();
        } else await this.q?.setPermissionMode(mode);
        this.permissionMode = mode;
        this.term.setInfo({ mode });
    }

    /** Display name with version, e.g. "Sonnet 5.5" (from the SDK's model list once it is known). */
    modelLabel(): string {
        const info = this.modelInfos?.find((m) => m.value === this.model);
        return prettyModel(info?.resolvedModel ?? this.model);
    }

    /** Models offered by the SDK (cached). */
    async listModels(): Promise<ModelInfo[]> {
        if (this.modelInfos) return this.modelInfos;
        const timeout = new Promise<ModelInfo[]>((resolve) => setTimeout(() => resolve([]), MODEL_LIST_TIMEOUT_MS));
        const models = (await this.ask((q) => Promise.race([q.supportedModels(), timeout]))) ?? [];
        if (models.length > 0) {
            this.modelInfos = models;
            this.term.setInfo({ model: this.modelLabel() });
        }
        return models;
    }

    /** A request to the running SDK process; undefined when there is none or it fails. */
    async ask<T>(call: (q: Query) => Promise<T>): Promise<T | undefined> {
        try {
            return this.q && (await call(this.q));
        } catch {
            return undefined;
        }
    }

    async rename(title: string): Promise<void> {
        if (this.sessionId) await renameSession(this.sessionId, title, { dir: process.cwd() });
    }

    /** Continues in a copy of the conversation, up to a message or entire, and returns its id. */
    async fork(upToMessageId?: string): Promise<string | undefined> {
        if (!this.sessionId) return undefined;
        const { sessionId } = await forkSession(this.sessionId, { dir: process.cwd(), ...(upToMessageId ? { upToMessageId } : {}) });
        this.restart({ resume: sessionId });
        return sessionId;
    }

    /** --output-format json / stream-json: machine-readable output, no interface. */
    private get raw(): boolean {
        return this.opts.outputFormat !== "text";
    }

    private handle(message: SDKMessage): void {
        if ("session_id" in message && message.session_id) this.sessionId = message.session_id;
        // recorded before anything is sent again, shown after the summary of the turn
        const notices = message.type === "result" ? this.recordSpending(message) : [];
        if (this.raw) this.writeRaw(message);
        else if (message.type === "result") this.onResult(message);
        else this.show(message);
        for (const notice of notices) {
            if (this.raw) process.stderr.write(`${notice}\n`);
            else line(yellow(`⚠ ${notice}`));
        }
    }

    private recordSpending(result: SDKResultMessage): string[] {
        const { usd, notices } = this.recorder.record(result);
        this.queryCost += usd;
        return notices;
    }

    private writeRaw(message: SDKMessage): void {
        if (this.opts.outputFormat === "stream-json" || message.type === "result") process.stdout.write(JSON.stringify(message) + "\n");
        if (message.type !== "result") return;
        this.busy = false;
        if (message.subtype !== "success" || message.is_error) this.hadError = true;
        this.input.close();
    }

    private show(message: SDKMessage): void {
        if (message.type === "system" && message.subtype === "init") {
            if (this.initShown) return;
            this.initShown = true;
            this.term.setInfo({ model: prettyModel(message.model), mode: message.permissionMode });
            if (message.apiKeySource !== "ANTHROPIC_API_KEY") line(yellow(`⚠ authentication: ${message.apiKeySource} (this is not your API key)`));
            this.term.completions.setSdkCommands(message.slash_commands);
            void this.verifyEffort();
            return;
        }
        if (message.type === "assistant" && message.parent_tool_use_id === null) {
            const text = message.message.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n").trim();
            if (text) this.lastReply = text;
        }
        this.renderer.handle(message);
    }

    private onResult(result: SDKResultMessage): void {
        if (!this.busy) return; // a result nobody asked for (resuming a session): nothing to report
        const interrupted = this.interrupted && result.subtype !== "success";
        this.interrupted = false;
        this.busy = false;
        this.renderer.closeBlocks();
        this.term.endWork();
        const { outcome, notes } = this.usage.report(result, interrupted);
        // Full screen: the outcome stays above the input box until the next turn; otherwise it follows the answer.
        if (screen.isFancy) this.term.status.setOutcome(outcome);
        const shown = screen.isFancy ? notes : [outcome, ...notes];
        if (shown.length > 0) {
            line();
            for (const row of shown) line(row);
            line();
        }
        if (!interrupted && (result.subtype !== "success" || result.is_error)) this.hadError = true;

        if (this.held.length > 0) this.send(this.takeHeld());
        else if (!this.interactive) this.input.close(); // -p mode: a single turn
    }

    /** Warns when the model ignores or does not offer the chosen effort level. */
    private async verifyEffort(): Promise<void> {
        const models = await this.listModels();
        const info = models.find((m) => m.value === this.model) ?? models.find((m) => m.resolvedModel === this.model);
        if (!info) return;
        const levels = info.supportedEffortLevels;
        if (info.supportsEffort === false) {
            line(yellow(`⚠ ${info.displayName} does not support effort: "${this.effort}" will be ignored by the model.`));
        } else if (levels && !levels.includes(this.effort)) {
            line(yellow(`⚠ ${info.displayName} does not support effort "${this.effort}" (levels: ${levels.join(", ")}); the SDK will use the closest one.`));
        }
    }
}

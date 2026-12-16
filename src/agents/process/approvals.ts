import type { CanUseTool, PermissionResult, PermissionUpdate } from "@anthropic-ai/claude-agent-sdk";
import { forThisSession, questionsIn, type Question } from "../../core/sdk/content.js";
import type { AgentRequest } from "../types.js";

interface Waiting {
    request: AgentRequest;
    questions: Question[] | undefined;
    suggestions: PermissionUpdate[];
    settle: (result: PermissionResult) => void;
}

interface Listener {
    asked(request: AgentRequest): void;
    changed(pending: AgentRequest[]): void;
    granted(updates: PermissionUpdate[]): void;
}

/** Holds the permission prompts, questions and plans of a turn until someone answers them (`pclaude answer`). */
export class Approvals {
    private readonly waiting = new Map<string, Waiting>();
    private count = 0;

    constructor(
        private readonly prefix: string,
        private readonly listener: Listener,
    ) {}

    readonly canUseTool: CanUseTool = (toolName, input, options) =>
        new Promise((resolve) => {
            const id = `${this.prefix}${++this.count}`;
            const settle = (result: PermissionResult): void => {
                options.signal.removeEventListener("abort", cancel);
                this.waiting.delete(id);
                resolve(result);
                this.listener.changed(this.pending);
            };
            const cancel = (): void => settle({ behavior: "deny", message: "Cancelled before it was answered." });
            const questions = toolName === "AskUserQuestion" ? questionsIn(input) : undefined;
            const request: AgentRequest = {
                id,
                kind: questions ? "question" : toolName === "ExitPlanMode" ? "plan" : "permission",
                tool: toolName,
                input,
                ...(options.decisionReason ? { reason: options.decisionReason } : {}),
            };
            this.waiting.set(id, { request, questions, suggestions: options.suppressAlwaysAllowRule ? [] : (options.suggestions ?? []), settle });
            if (options.signal.aborted) {
                cancel();
                return;
            }
            options.signal.addEventListener("abort", cancel, { once: true });
            this.listener.asked(request);
            this.listener.changed(this.pending);
        });

    private get pending(): AgentRequest[] {
        return [...this.waiting.values()].map((w) => w.request);
    }

    /** For a question, `words` are the answers in order; otherwise "allow" or "deny", then an optional reason. */
    answer(requestId: string | undefined, words: string[], remember: boolean): void {
        const { request, questions, suggestions, settle } = this.find(requestId);
        if (questions) {
            if (words.length !== questions.length || words.some((w) => !w)) {
                throw new Error(`Give one answer per question, in order: ${questions.map((q) => `"${q.question}"`).join(", ")}`);
            }
            const answers = Object.fromEntries(questions.map((q, i) => [q.question, words[i]!]));
            settle({ behavior: "allow", updatedInput: { ...request.input, answers } });
            return;
        }
        const [decision, ...reason] = words;
        if (decision === "deny") {
            settle({ behavior: "deny", message: reason.length > 0 ? `Denied: ${reason.join(" ")}` : "Denied." });
            return;
        }
        if (decision !== "allow") throw new Error(`Answer this ${request.kind} with allow or deny.`);
        if (remember && suggestions.length === 0) throw new Error("This request cannot be remembered: answer it without --remember.");
        if (remember) this.listener.granted(suggestions);
        settle({ behavior: "allow", updatedInput: request.input, ...(remember ? { updatedPermissions: forThisSession(suggestions) } : {}) });
    }

    private find(requestId: string | undefined): Waiting {
        const ids = [...this.waiting.keys()];
        if (ids.length === 0) throw new Error("Nothing is waiting for an answer.");
        if (requestId === undefined && ids.length > 1) throw new Error(`Several requests are waiting: choose one with --request (${ids.join(", ")}).`);
        const entry = this.waiting.get(requestId ?? ids[0]!);
        if (!entry) throw new Error(`No request ${requestId} (waiting: ${ids.join(", ")}).`);
        return entry;
    }
}

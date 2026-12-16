import { randomUUID } from "node:crypto";
import { query, type PermissionMode, type PermissionUpdate } from "@anthropic-ai/claude-agent-sdk";
import { errorText } from "../../core/format.js";
import { InputQueue, userMessage } from "../../core/sdk/input.js";
import { defaultOptions, queryOptions, type RunOptions } from "../../core/sdk/options.js";
import { checkRoom, smallestLimit } from "../../core/spending/budget.js";
import { SpendingRecorder } from "../../core/spending/recorder.js";
import { Approvals } from "./approvals.js";
import type { AgentSpec, Turn, TurnContext, TurnOutcome } from "../types.js";
import { outcomeOf, reportMessage } from "./messages.js";

const STOP_TIMEOUT_MS = 5000;
const STDERR_TAIL = 2000;

/** What the "don't ask again" answers of the earlier turns allow. */
function applyGrants(grants: readonly PermissionUpdate[], mode: PermissionMode): { tools: string[]; dirs: string[]; mode: PermissionMode } {
    const applied = { tools: [] as string[], dirs: [] as string[], mode };
    for (const grant of grants) {
        if (grant.type === "addRules" && grant.behavior === "allow") {
            applied.tools.push(...grant.rules.map((rule) => (rule.ruleContent ? `${rule.toolName}(${rule.ruleContent})` : rule.toolName)));
        } else if (grant.type === "addDirectories") {
            applied.dirs.push(...grant.directories);
        } else if (grant.type === "setMode") {
            applied.mode = grant.mode;
        }
    }
    return applied;
}

function runOptions(spec: AgentSpec, grants: readonly PermissionUpdate[]): RunOptions {
    const defaults = defaultOptions();
    const granted = applyGrants(grants, spec.permissionMode);
    return {
        ...defaults,
        cwd: spec.cwd,
        model: spec.model ?? defaults.model,
        effort: spec.effort ?? defaults.effort,
        permissionMode: granted.mode,
        allowedTools: [...spec.allowedTools, ...granted.tools],
        disallowedTools: spec.disallowedTools,
        addDirs: [...spec.addDirs, ...granted.dirs],
        appendSystemPrompt: spec.appendSystemPrompt,
        maxTurns: spec.maxTurns,
        maxBudgetUsd: spec.maxBudgetUsd,
        thinking: spec.thinking ?? defaults.thinking,
        cacheTtl: spec.cacheTtl ?? defaults.cacheTtl,
        autoCompact: spec.autoCompact ?? defaults.autoCompact,
        mcpConfig: spec.mcpConfig,
    };
}

/** A turn of the Agent SDK: it can be answered and steered while it works. */
export function startTurn(context: TurnContext): Turn {
    const { spec, state } = context;
    const approvals = new Approvals(`r${state.turns + 1}-`, {
        asked: (request) => context.emit({ type: "request", request }),
        changed: (requests) => context.update({ requests, status: requests.length > 0 ? "waiting" : "working" }),
        granted: (updates) => context.update({ grants: [...state.grants, ...updates] }),
    });
    const { remaining } = checkRoom();
    const options = { ...runOptions(spec, state.grants), maxBudgetUsd: smallestLimit(spec.maxBudgetUsd, remaining) };
    const resume = state.sessionId;
    const recorder = new SpendingRecorder({ source: "agent", agent: spec.id, cwd: spec.cwd }, Boolean(resume));
    const input = new InputQueue();
    let open = true;
    let stopped = false;
    let stderr = "";
    const q = query({
        prompt: input,
        options: {
            ...queryOptions(options, { resume }, false, approvals.canUseTool),
            ...(resume ? {} : { sessionId: randomUUID(), title: spec.name }),
            includePartialMessages: false,
            stderr: (text) => void (stderr = (stderr + text).slice(-STDERR_TAIL)),
        },
    });
    const finish = (): void => {
        open = false;
        input.close();
    };

    const run = async (): Promise<TurnOutcome> => {
        const results: string[] = []; // a steered message can get a reply of its own
        let outcome: TurnOutcome | undefined;
        let failure = "The agent process exited without a result.";
        try {
            for await (const message of q) {
                if (message.type === "system" && message.subtype === "init" && message.apiKeySource !== "ANTHROPIC_API_KEY") {
                    context.update({ warning: `Authenticated with "${message.apiKeySource}" instead of your API key: this may not use your Claude Platform credits.` });
                }
                reportMessage(message, context);
                if (message.type !== "result") continue;
                const { notices } = recorder.record(message);
                const fresh = notices.filter((notice) => !state.warning?.includes(notice));
                if (fresh.length > 0) context.update({ warning: [state.warning, ...fresh].filter(Boolean).join("\n") });
                outcome = outcomeOf(message);
                if (outcome.result) results.push(outcome.result);
                outcome.result = results.join("\n\n");
                if (!message.queued_turn_count) finish();
            }
        } catch (error) {
            failure = errorText(error);
        }
        finish();
        if (stopped) return { ...outcome, status: "stopped", result: outcome?.result ?? "", error: undefined };
        return outcome ?? { status: "failed", result: "", error: [failure, stderr.trim()].filter(Boolean).join("\n") };
    };

    input.push(userMessage(context.prompt));
    return {
        done: run(),
        stop: () => {
            stopped = true;
            const forced = setTimeout(() => q.close(), STOP_TIMEOUT_MS);
            forced.unref();
            q.interrupt().catch(() => q.close());
        },
        steer: (text) => {
            if (open) input.push(userMessage(text, "next"));
            return open;
        },
        answer: (requestId, words, remember) => approvals.answer(requestId, words, remember),
    };
}

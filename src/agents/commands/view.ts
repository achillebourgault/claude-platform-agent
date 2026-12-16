import { compact, duration, errorText, truncate, usd } from "../../core/format.js";
import type { Question } from "../../core/sdk/content.js";
import { bold, cyan, dim, green, red, yellow } from "../../core/ui/style.js";
import { readEvents } from "../store.js";
import { summaryLine, worktreeExists } from "../worktree/worktree.js";
import { isActive, type Agent, type AgentEvent, type AgentRequest, type AgentState, type AgentStatus, type WorktreeInfo } from "../types.js";

const SHORT = 300;
const OUTPUT_SHORT = 120;

const PAINT: Record<AgentStatus, (text: string) => string> = { working: cyan, waiting: yellow, done: green, failed: red, stopped: dim };

function usage(state: AgentState): string[] {
    if (state.costUsd) return [`≈ ${usd(state.costUsd)}`];
    return state.tokens ? [`${compact(state.tokens)} tokens`] : [];
}

function headline({ spec, state }: Agent): string {
    const time = duration((isActive(state.status) ? Date.now() : (state.endedAt ?? state.startedAt)) - state.startedAt);
    const place = spec.worktree ? [worktreeExists(spec.worktree) ? "worktree" : "worktree discarded"] : [];
    return `${bold(spec.id)} ${PAINT[state.status](state.status)} ${dim([time, ...usage(state), ...place].join(" · "))}`;
}

export function listLines(agents: Agent[]): string[] {
    return agents.map((agent) => `${headline(agent)}  ${truncate(agent.spec.name, 70)}`);
}

function indent(text: string, by: string): string {
    return text.split("\n").join(`\n${by}`);
}

/** What is asked, and the command that answers it. */
function requestLines(id: string, request: AgentRequest, several: boolean): string[] {
    const which = several ? ` --request ${request.id}` : "";
    if (request.kind === "question") {
        const questions = request.input.questions as Question[];
        return [
            ...questions.flatMap((q) => [`? ${q.question}`, ...q.options.map((o) => `    ${o.label}${o.description ? dim(` (${o.description})`) : ""}`)]),
            `  → pclaude answer ${id}${which} ${questions.map(() => '"<answer>"').join(" ")}`,
        ];
    }
    const what = request.kind === "plan" ? `plan:\n${String(request.input.plan ?? "")}` : `${request.tool} ${JSON.stringify(request.input)}`;
    return [
        `? ${what}`,
        ...(request.reason ? [dim(`  ${request.reason}`)] : []),
        `  → pclaude answer ${id}${which} allow   or   deny "<what to do instead>"`,
    ];
}

function worktreeLine(id: string, info: WorktreeInfo): string {
    try {
        return summaryLine(id, info);
    } catch (error) {
        return `worktree: changes unavailable (${errorText(error)})`;
    }
}

/** The outcome of an agent, as `pclaude wait` prints it: short, with the full final message. */
export function reportLines(agent: Agent): string[] {
    const { spec, state } = agent;
    const lines = [headline(agent)];
    if (state.warning) lines.push(yellow(`! ${state.warning}`));
    if (state.deniedTools.length > 0) lines.push(yellow(`! denied by permissions: ${state.deniedTools.join(", ")}`));
    for (const request of state.requests) lines.push(...requestLines(spec.id, request, state.requests.length > 1));
    if (state.status === "working") {
        const last = readEvents(spec.id).findLast((event) => event.type === "tool" || event.type === "text" || event.type === "user");
        if (last && last.type !== "user") lines.push(...eventLines(spec.id, last, false));
    }
    if (isActive(state.status)) return lines;
    if (state.error) lines.push(red(state.error));
    if (state.result) lines.push(state.result);
    if (spec.worktree) lines.push(dim(worktreeLine(spec.id, spec.worktree)));
    return lines;
}

/** One entry of the thread. Short unless `full`, so that reading a long thread stays cheap. */
export function eventLines(id: string, event: AgentEvent, full: boolean): string[] {
    const cut = (text: string, max: number): string => (full ? text : truncate(text, max));
    switch (event.type) {
        case "user":
            return [bold(`> ${indent(cut(event.text, SHORT), "  ")}`)];
        case "text":
            return [`● ${indent(cut(event.text, SHORT), "  ")}`];
        case "note":
            return [dim(`  ⌁ ${event.text}`)];
        case "tool":
            return [dim(`  ${event.tool}${event.detail ? `: ${event.detail}` : ""}`)];
        case "output": {
            if (!full && !event.failed) return [];
            const text = indent(cut(event.text.trim(), OUTPUT_SHORT), "    ");
            return text ? [event.failed ? red(`    ${text}`) : dim(`    ${text}`)] : [];
        }
        case "request":
            return requestLines(id, event.request, true).map(yellow);
        case "answer":
            return [dim(`  answered: ${event.text}`)];
        case "end":
            return [`${PAINT[event.status](event.status)} ${dim(`after ${duration(event.seconds * 1000)}`)}${event.error ? ` ${red(cut(event.error, SHORT))}` : ""}`];
    }
}

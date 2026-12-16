import type { CanUseTool, PermissionResult } from "@anthropic-ai/claude-agent-sdk";
import { truncate } from "../../core/format.js";
import { screen } from "../../core/ui/screen.js";
import { bold, cyan, dim, green, line, red } from "../../core/ui/style.js";
import type { Terminal } from "../terminal/terminal.js";
import { forThisSession, questionsIn, type Question } from "../../core/sdk/content.js";

type Input = Record<string, unknown>;

const deny = (message: string): PermissionResult => ({ behavior: "deny", message });
const CANCELLED: PermissionResult = { behavior: "deny", message: "The user did not answer (cancelled, or no interactive terminal).", interrupt: true };

const MAX_DETAIL_ROWS = 6;

function toolDetail(input: Input): string[] {
    const main = input.command ?? input.file_path ?? input.path ?? input.url ?? input.pattern;
    const rows = (typeof main === "string" ? main : JSON.stringify(input, null, 1)).split("\n");
    const shown = rows.slice(0, MAX_DETAIL_ROWS).map((r) => (r.length > 300 ? r.slice(0, 299) + "…" : r));
    return rows.length > MAX_DETAIL_ROWS ? [...shown, `… +${rows.length - MAX_DETAIL_ROWS} lines`] : shown;
}

/** AskUserQuestion is answered through updatedInput.answers. */
async function askQuestions(term: Terminal, input: Input, questions: Question[], signal: AbortSignal): Promise<PermissionResult> {
    const answers: Record<string, string> = {};
    for (const [index, q] of questions.entries()) {
        const title = questions.length > 1 ? `${q.header} (${index + 1}/${questions.length})` : q.header;
        const result = await term.select({ title, context: [bold(q.question)], options: q.options, multi: q.multiSelect, other: "Other (type your answer)…" }, signal);
        if (!result) return CANCELLED;
        const answer = [...result.picked.map((i) => q.options[i]!.label), result.other].filter(Boolean).join(", ");
        answers[q.question] = answer;
        line();
        line(`${cyan("?")} ${dim(q.header + " —")} ${q.question}`);
        line(`  ${green("↳")} ${bold(answer)}`);
    }
    return { behavior: "allow", updatedInput: { ...input, answers } };
}

async function reviewPlan(term: Terminal, input: Input, signal: AbortSignal): Promise<PermissionResult> {
    const context = String(input.plan ?? "").split("\n").slice(0, 14);
    const choice = await term.choose({ title: "Proposed plan", context, options: [{ label: "Approve the plan" }, { label: "Reject" }, { label: "Reject and say what to change" }] }, signal);
    if (choice === undefined) return CANCELLED;
    if (choice === 0) {
        line(green("✓ plan approved"));
        return { behavior: "allow", updatedInput: input };
    }
    if (choice === 1) return deny("Plan rejected by the user.");
    const feedback = await term.readText("What should change?", signal);
    return feedback === null ? CANCELLED : deny(`Plan rejected: ${feedback}`);
}

async function confirmTool(term: Terminal, tool: string, input: Input, { signal, suggestions, decisionReason, blockedPath }: Parameters<CanUseTool>[2]): Promise<PermissionResult> {
    const detail = toolDetail(input);
    const context = [bold(tool), ...detail];
    if (decisionReason) context.push(dim(decisionReason));
    if (blockedPath) context.push(dim(`path: ${blockedPath}`));
    const options = ["Yes", "Yes, and don't ask again this session", "No", "No, and tell Claude what to do instead"].map((label) => ({ label }));
    const choice = await term.choose({ title: "Permission required", context, options }, signal);
    if (choice === undefined) return CANCELLED;

    const summary = truncate(`${tool} ${detail[0] ?? ""}`, screen.columns - 40);
    if (!screen.endsWithBlank()) line();
    if (choice <= 1) {
        line(dim(`  ${green("✓")} allowed${choice === 1 ? " for this session" : ""}: ${summary}`));
        return { behavior: "allow", updatedInput: input, ...(choice === 1 && suggestions ? { updatedPermissions: forThisSession(suggestions) } : {}) };
    }
    const reason = choice === 3 ? await term.readText("What should Claude do instead?", signal) : undefined;
    if (reason === null) return CANCELLED;
    line(dim(`  ${red("✗")} denied: ${summary}`));
    return deny(reason === undefined ? "Denied by the user." : `Denied by the user: ${reason}`);
}

export function createCanUseTool(term: Terminal): CanUseTool {
    return (tool, input, options) => {
        const questions = tool === "AskUserQuestion" ? questionsIn(input) : undefined;
        if (questions) return askQuestions(term, input, questions, options.signal);
        return tool === "ExitPlanMode" ? reviewPlan(term, input, options.signal) : confirmTool(term, tool, input, options);
    };
}

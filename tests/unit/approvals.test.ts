import "../support/env.js";
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { PermissionResult, PermissionUpdate } from "@anthropic-ai/claude-agent-sdk";
import { Approvals } from "../../src/agents/process/approvals.js";
import type { AgentRequest } from "../../src/agents/types.js";

const suggestion: PermissionUpdate = { type: "addRules", rules: [{ toolName: "Write" }], behavior: "allow", destination: "localSettings" };

function setup() {
    const asked: AgentRequest[] = [];
    const changes: AgentRequest[][] = [];
    const granted: PermissionUpdate[][] = [];
    const approvals = new Approvals("r1-", {
        asked: (request) => asked.push(request),
        changed: (pending) => changes.push(pending),
        granted: (updates) => granted.push(updates),
    });
    const ask = (tool: string, input: Record<string, unknown>, extra: { suggestions?: PermissionUpdate[]; decisionReason?: string; suppressAlwaysAllowRule?: boolean; signal?: AbortSignal } = {}): Promise<PermissionResult> =>
        approvals.canUseTool(tool, input, { signal: new AbortController().signal, toolUseID: "tu", ...extra } as Parameters<typeof approvals.canUseTool>[2]) as Promise<PermissionResult>;
    return { approvals, ask, asked, changes, granted };
}

const questions = [{ question: "Which database?", header: "DB", multiSelect: false, options: [{ label: "PostgreSQL", description: "" }, { label: "SQLite", description: "" }] }];

describe("permission requests", () => {
    test("wait for an answer, announce themselves with numbered ids, and are allowed with their input", async () => {
        const { approvals, ask, asked, changes } = setup();
        const result = ask("Write", { file_path: "a.txt" }, { decisionReason: "Writes outside the project" });
        assert.deepEqual(asked, [{ id: "r1-1", kind: "permission", tool: "Write", input: { file_path: "a.txt" }, reason: "Writes outside the project" }]);
        assert.equal(changes.at(-1)?.length, 1);
        approvals.answer(undefined, ["allow"], false);
        assert.deepEqual(await result, { behavior: "allow", updatedInput: { file_path: "a.txt" } });
        assert.deepEqual(changes.at(-1), []);
        const next = ask("Edit", {});
        assert.equal(asked[1]?.id, "r1-2");
        approvals.answer("r1-2", ["deny"], false);
        await next;
    });

    test("are denied with the reason that was given, or a plain Denied", async () => {
        const { approvals, ask } = setup();
        const first = ask("Bash", { command: "rm -rf /" });
        approvals.answer(undefined, ["deny", "use", "git", "clean"], false);
        assert.deepEqual(await first, { behavior: "deny", message: "Denied: use git clean" });
        const second = ask("Bash", {});
        approvals.answer(undefined, ["deny"], false);
        assert.deepEqual(await second, { behavior: "deny", message: "Denied." });
    });

    test("can be remembered for the session when the SDK suggested a rule", async () => {
        const { approvals, ask, granted } = setup();
        const result = ask("Write", { file_path: "a.txt" }, { suggestions: [suggestion] });
        approvals.answer(undefined, ["allow"], true);
        assert.deepEqual(await result, { behavior: "allow", updatedInput: { file_path: "a.txt" }, updatedPermissions: [{ ...suggestion, destination: "session" }] });
        assert.deepEqual(granted, [[suggestion]]);
    });

    test("cannot be remembered without a suggestion or when the SDK forbids it, and stay pending", async () => {
        const { approvals, ask } = setup();
        const none = ask("Write", {});
        assert.throws(() => approvals.answer(undefined, ["allow"], true), /cannot be remembered/);
        approvals.answer(undefined, ["allow"], false);
        await none;
        const forbidden = ask("Write", {}, { suggestions: [suggestion], suppressAlwaysAllowRule: true });
        assert.throws(() => approvals.answer(undefined, ["allow"], true), /cannot be remembered/);
        approvals.answer(undefined, ["deny"], false);
        await forbidden;
    });

    test("refuse an answer that is neither allow nor deny, and keep waiting", async () => {
        const { approvals, ask } = setup();
        const result = ask("ExitPlanMode", { plan: "Do the thing" });
        assert.throws(() => approvals.answer(undefined, ["perhaps"], false), /Answer this plan with allow or deny/);
        approvals.answer(undefined, ["allow"], false);
        assert.equal((await result).behavior, "allow");
    });

    test("are cancelled when the turn is aborted, or already was", async () => {
        const { ask, changes } = setup();
        const controller = new AbortController();
        const result = ask("Write", {}, { signal: controller.signal });
        controller.abort();
        assert.deepEqual(await result, { behavior: "deny", message: "Cancelled before it was answered." });
        assert.deepEqual(changes.at(-1), []);

        const aborted = new AbortController();
        aborted.abort();
        assert.equal((await ask("Write", {}, { signal: aborted.signal })).behavior, "deny");
    });
});

describe("answering", () => {
    test("says that nothing is waiting, or which request to choose when several are", async () => {
        const { approvals, ask } = setup();
        assert.throws(() => approvals.answer(undefined, ["allow"], false), /Nothing is waiting for an answer/);
        const one = ask("Write", {});
        const two = ask("Edit", {});
        assert.throws(() => approvals.answer(undefined, ["allow"], false), /Several requests are waiting: choose one with --request \(r1-1, r1-2\)/);
        assert.throws(() => approvals.answer("r1-9", ["allow"], false), /No request r1-9 \(waiting: r1-1, r1-2\)/);
        approvals.answer("r1-2", ["deny"], false);
        assert.equal((await two).behavior, "deny");
        approvals.answer(undefined, ["deny"], false);
        await one;
    });
});

describe("questions", () => {
    test("are recognised, and answered with one answer per question, keyed by the question", async () => {
        const { approvals, ask, asked } = setup();
        const result = ask("AskUserQuestion", { questions });
        assert.equal(asked[0]?.kind, "question");
        assert.throws(() => approvals.answer(undefined, [], false), /one answer per question.*Which database\?/);
        assert.throws(() => approvals.answer(undefined, ["PostgreSQL", "extra"], false), /one answer per question/);
        assert.throws(() => approvals.answer(undefined, [""], false), /one answer per question/);
        approvals.answer(undefined, ["SQLite"], false);
        assert.deepEqual(await result, { behavior: "allow", updatedInput: { questions, answers: { "Which database?": "SQLite" } } });
    });

    test("that are malformed are an ordinary permission request", () => {
        const { ask, asked } = setup();
        void ask("AskUserQuestion", { questions: "what?" });
        assert.equal(asked[0]?.kind, "permission");
    });
});

import { home } from "../support/env.js";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { appendEvent, initialState } from "../../src/agents/store.js";
import type { AgentEvent, AgentRequest, AgentState } from "../../src/agents/types.js";
import { eventLines, listLines, reportLines } from "../../src/agents/commands/view.js";
import { makeAgent } from "../support/agents.js";

afterEach(() => rmSync(join(home, "agents"), { recursive: true, force: true }));

function listed(state: Partial<AgentState>, name = "Review the module") {
    const spec = makeAgent({ name });
    return { spec, state: { ...initialState(spec.createdAt), ...state } };
}

const permission: AgentRequest = { id: "r1-1", kind: "permission", tool: "Write", input: { file_path: "a.txt" }, reason: "Outside the project" };
const question: AgentRequest = {
    id: "r1-2",
    kind: "question",
    tool: "AskUserQuestion",
    input: { questions: [{ question: "Which database?", options: [{ label: "PostgreSQL", description: "Shared" }, { label: "SQLite", description: "" }] }] },
};

describe("reportLines", () => {
    test("for a finished agent: the headline, then the full answer", () => {
        const agent = listed({ status: "done", result: "Line one\nLine two", costUsd: 0.0123, startedAt: 1000, endedAt: 66_000 });
        assert.deepEqual(reportLines(agent), [`${agent.spec.id} done 1m05s · ≈ $0.01`, "Line one\nLine two"]);
    });

    test("for a failed agent: the error, then whatever it had said", () => {
        const lines = reportLines(listed({ status: "failed", error: "It broke", result: "Partial", tokens: 12_345, startedAt: 0, endedAt: 4000 }));
        assert.match(lines[0]!, /failed 4s · 12\.3k tokens/);
        assert.deepEqual(lines.slice(1), ["It broke", "Partial"]);
    });

    test("shows the warning and the tools that were denied", () => {
        const lines = reportLines(listed({ status: "done", warning: "Authenticated with something else", deniedTools: ["Bash", "Write"] }));
        assert.equal(lines[1], "! Authenticated with something else");
        assert.equal(lines[2], "! denied by permissions: Bash, Write");
    });

    test("for an agent that waits: the request and the command that answers it, without the result", () => {
        const agent = listed({ status: "waiting", requests: [permission], result: "not yet" });
        const lines = reportLines(agent);
        assert.equal(lines.length, 4);
        assert.equal(lines[1], `? Write {"file_path":"a.txt"}`);
        assert.equal(lines[2], "  Outside the project");
        assert.equal(lines[3], `  → pclaude answer ${agent.spec.id} allow   or   deny "<what to do instead>"`);
    });

    test("names the request to answer when several wait", () => {
        const agent = listed({ status: "waiting", requests: [permission, question] });
        const text = reportLines(agent).join("\n");
        assert.ok(text.includes(`pclaude answer ${agent.spec.id} --request r1-1 allow`));
        assert.ok(text.includes(`pclaude answer ${agent.spec.id} --request r1-2 "<answer>"`));
    });

    test("for a question: the options, and one placeholder per question", () => {
        const agent = listed({ status: "waiting", requests: [question] });
        assert.deepEqual(reportLines(agent).slice(1), ["? Which database?", "    PostgreSQL (Shared)", "    SQLite", `  → pclaude answer ${agent.spec.id} "<answer>"`]);
    });

    test("for a plan: the plan itself", () => {
        const lines = reportLines(listed({ status: "waiting", requests: [{ id: "r1-1", kind: "plan", tool: "ExitPlanMode", input: { plan: "1. Do it" } }] }));
        assert.equal(lines[1], "? plan:\n1. Do it");
    });

    test("for an agent that works: the last thing it did", () => {
        const agent = listed({ status: "working" });
        appendEvent(agent.spec.id, { n: 1, at: 1, type: "user", text: "Go" });
        assert.equal(reportLines(agent).length, 1, "a message from the user is not progress");
        appendEvent(agent.spec.id, { n: 2, at: 2, type: "tool", tool: "Read", detail: "src/a.ts" });
        appendEvent(agent.spec.id, { n: 3, at: 3, type: "output", text: "contents", failed: false });
        assert.deepEqual(reportLines(agent).slice(1), ["  Read: src/a.ts"]);
    });
});

describe("eventLines", () => {
    const event = (body: object): AgentEvent => ({ n: 1, at: 1, ...body }) as AgentEvent;
    const long = "word ".repeat(100).trim();

    test("shorten a long message unless asked for everything, on one line", () => {
        const [short] = eventLines("abc", event({ type: "text", text: long }), false);
        assert.ok(short!.length < 310 && short!.endsWith("…"));
        assert.equal(eventLines("abc", event({ type: "text", text: long }), true)[0], `● ${long}`);
        assert.deepEqual(eventLines("abc", event({ type: "user", text: "line 1\nline 2" }), true), ["> line 1\n  line 2"]);
    });

    test("show tools with their detail, and outputs only when asked for or when they failed", () => {
        assert.deepEqual(eventLines("abc", event({ type: "tool", tool: "Read", detail: "a.ts" }), false), ["  Read: a.ts"]);
        assert.deepEqual(eventLines("abc", event({ type: "tool", tool: "Glob", detail: "" }), false), ["  Glob"]);
        assert.deepEqual(eventLines("abc", event({ type: "output", text: "fine", failed: false }), false), []);
        assert.deepEqual(eventLines("abc", event({ type: "output", text: "fine\nmore", failed: false }), true), ["    fine\n    more"]);
        assert.deepEqual(eventLines("abc", event({ type: "output", text: "boom", failed: true }), false), ["    boom"]);
        assert.deepEqual(eventLines("abc", event({ type: "output", text: "  \n", failed: true }), true), []);
    });

    test("show the requests, the answers and the end of each turn", () => {
        assert.ok(eventLines("abc", event({ type: "request", request: permission }), false)[0]!.startsWith("? Write"));
        assert.deepEqual(eventLines("abc", event({ type: "answer", requestId: "r1-1", text: "allow" }), false), ["  answered: allow"]);
        assert.deepEqual(eventLines("abc", event({ type: "end", status: "done", seconds: 75 }), false), ["done after 1m15s"]);
        assert.deepEqual(eventLines("abc", event({ type: "end", status: "failed", seconds: 3, error: "No credit" }), false), ["failed after 3s No credit"]);
    });
});

describe("listLines", () => {
    test("one line per agent: id, state, time and name, the name cut when long", () => {
        const first = listed({ status: "done", startedAt: 0, endedAt: 3_700_000 }, "x".repeat(100));
        const second = listed({ status: "failed", startedAt: 0, endedAt: 1000 });
        const [a, b] = listLines([first, second]);
        assert.ok(a!.startsWith(`${first.spec.id} done 1h01m  `));
        assert.ok(a!.endsWith("…") && a!.length < 120);
        assert.equal(b, `${second.spec.id} failed 1s  Review the module`);
    });
});

import { home } from "../support/env.js";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { agentDir, appendEvent, createAgent, findAgent, initialState, listSpecs, newIdentity, pruneAgents, readEvents, readState } from "../../src/agents/store.js";
import type { AgentSpec } from "../../src/agents/types.js";
import { makeAgent } from "../support/agents.js";

const DAY = 24 * 3600 * 1000;

afterEach(() => rmSync(join(home, "agents"), { recursive: true, force: true }));

describe("identities", () => {
    test("are short ids from letters and digits that cannot be misread, with a long random token", () => {
        const seen = new Set<string>();
        for (let i = 0; i < 200; i++) {
            const { id, token } = newIdentity();
            assert.match(id, /^[a-hjkmnp-z2-9]{5}$/);
            assert.match(token, /^[0-9a-f]{32}$/);
            seen.add(token);
        }
        assert.equal(seen.size, 200);
    });

    test("never reuse the id of an agent that exists", () => {
        const first = makeAgent();
        for (let i = 0; i < 50; i++) assert.notEqual(newIdentity().id, first.id);
    });
});

describe("an agent's folder", () => {
    test("holds its spec and its state, readable only by its owner", () => {
        const spec = makeAgent({ name: "Reviewer" });
        assert.ok(existsSync(join(agentDir(spec.id), "agent.json")));
        assert.equal(readState(spec).status, "working");
        if (process.platform !== "win32") assert.equal((statSync(join(agentDir(spec.id), "agent.json")).mode & 0o077), 0);
    });

    test("is not created where the agents' folder cannot be written, with a message that says what to do", () => {
        const spec: AgentSpec = { ...makeAgent(), id: "blocked" };
        mkdirSync(join(home, "agents"), { recursive: true });
        writeFileSync(agentDir("blocked"), "a file where a folder should be");
        assert.throws(() => createAgent(spec), /Cannot write to .*agents.*sandbox, run it outside/);
    });

    test("gives its state even while the agent's process is writing it", async () => {
        const spec = makeAgent({}, { status: "done" });
        const store = new URL("../../src/agents/store.ts", import.meta.url).href;
        const script = `const { writeState } = await import("${store}"); process.stdout.write("ready"); for (;;) writeState("${spec.id}", ${JSON.stringify(readState(spec))});`;
        const writer = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "inherit"] });
        await once(writer.stdout, "data");
        const statuses = Array.from({ length: 2000 }, () => readState(spec).status);
        writer.kill();
        await once(writer, "exit");
        assert.equal(writer.signalCode, "SIGTERM", "it was writing until the end");
        assert.deepEqual([...new Set(statuses)], ["done"]);
    });

    test("gives a fresh state when the state file is missing or damaged", () => {
        const spec = makeAgent({ createdAt: 1234 });
        writeFileSync(join(agentDir(spec.id), "state.json"), "{ half");
        assert.deepEqual(readState(spec), initialState(1234));
        rmSync(join(agentDir(spec.id), "state.json"));
        assert.deepEqual(readState(spec), initialState(1234));
    });

    test("keeps the events in order, and leaves a line that is still being written", () => {
        const spec = makeAgent();
        assert.deepEqual(readEvents(spec.id), []);
        appendEvent(spec.id, { n: 1, at: 1, type: "user", text: "Hello" });
        appendEvent(spec.id, { n: 2, at: 2, type: "text", text: "Hi" });
        writeFileSync(join(agentDir(spec.id), "log.jsonl"), `{"n":1,"at":1,"type":"user","text":"Hello"}\n{"n":2,"at":2,"type":"te`);
        assert.deepEqual(readEvents(spec.id).map((event) => event.n), [1]);
    });
});

test("a damaged line does not hide the rest of the thread", () => {
    const spec = makeAgent();
    appendEvent(spec.id, { n: 1, at: 1, type: "user", text: "Hello" });
    appendFileSync(join(agentDir(spec.id), "log.jsonl"), "{ half\n");
    appendEvent(spec.id, { n: 2, at: 2, type: "text", text: "Hi" });
    assert.deepEqual(readEvents(spec.id).map((event) => event.n), [1, 2]);
});

describe("finding agents", () => {
    test("lists the latest first and skips folders without a spec", () => {
        const old = makeAgent({ createdAt: 1000 });
        const recent = makeAgent({ createdAt: 3000 });
        const middle = makeAgent({ createdAt: 2000 });
        mkdirSync(join(home, "agents", "junk"));
        assert.deepEqual(listSpecs().map((spec) => spec.id), [recent.id, middle.id, old.id]);
    });

    test("lists nothing when no agent was ever started", () => {
        assert.deepEqual(listSpecs(), []);
    });

    test("finds an agent by id, or by name (the latest that has it), and says what to do otherwise", () => {
        const first = makeAgent({ name: "audit", createdAt: 1000 });
        const second = makeAgent({ name: "audit", createdAt: 2000 });
        assert.equal(findAgent(first.id).id, first.id);
        assert.equal(findAgent("audit").id, second.id);
        assert.throws(() => findAgent("nobody"), /No agent "nobody"\. "pclaude agents" lists them\./);
    });
});

describe("pruneAgents", () => {
    test("forgets the agents that ended more than 30 days ago, and only them", () => {
        const now = Date.now();
        makeAgent({ createdAt: now - 40 * DAY }, { status: "done", endedAt: now - 31 * DAY });
        const recentlyEnded = makeAgent({ createdAt: now - 40 * DAY }, { status: "failed", endedAt: now - 29 * DAY });
        const stillRunning = makeAgent({ createdAt: now - 40 * DAY }, { status: "working" });
        makeAgent({ createdAt: now - 31 * DAY }, { status: "stopped" });
        const fresh = makeAgent({}, { status: "done", endedAt: now });
        pruneAgents();
        assert.deepEqual(
            listSpecs().map((spec) => spec.id).sort(),
            [recentlyEnded.id, stillRunning.id, fresh.id].sort(),
        );
    });
});


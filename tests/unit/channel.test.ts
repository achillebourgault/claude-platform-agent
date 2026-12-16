import { home } from "../support/env.js";
import assert from "node:assert/strict";
import { createConnection, createServer } from "node:net";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { ChannelServer, currentState, request, watch, type Reply, type Update, type AgentCommand } from "../../src/agents/process/channel.js";
import { agentDir, writeState } from "../../src/agents/store.js";
import type { AgentSpec, AgentState } from "../../src/agents/types.js";
import { makeAgent } from "../support/agents.js";
import { until } from "../support/wait.js";

const servers: ChannelServer[] = [];

afterEach(async () => {
    for (const server of servers.splice(0)) await server.close();
    rmSync(join(home, "agents"), { recursive: true, force: true });
});

async function serve(spec: AgentSpec, state: AgentState, handle: (command: Exclude<AgentCommand, { do: "watch" }>) => Reply = () => ({ ok: true })): Promise<ChannelServer> {
    const server = new ChannelServer(spec, () => state, handle);
    assert.equal(await server.listen(), true);
    servers.push(server);
    return server;
}

const address = (spec: AgentSpec): string => (process.platform === "win32" ? `\\\\.\\pipe\\pclaude-${spec.id}-${spec.token.slice(0, 8)}` : join(agentDir(spec.id), "socket"));

function liveState(spec: AgentSpec): AgentState {
    return { status: "working", turns: 0, queued: 0, requests: [], result: "", deniedTools: [], grants: [], startedAt: spec.createdAt };
}

describe("commands", () => {
    test("reach the agent's process, which answers them", async () => {
        const spec = makeAgent();
        const received: AgentCommand[] = [];
        await serve(spec, liveState(spec), (command) => {
            received.push(command);
            return command.do === "stop" ? { ok: false, error: "No." } : { ok: true };
        });
        assert.deepEqual(await request(spec, { do: "send", text: "hello", delivery: "steer" }), { ok: true });
        assert.deepEqual(await request(spec, { do: "answer", words: ["allow"], remember: true, requestId: "r1-1" }), { ok: true });
        assert.deepEqual(await request(spec, { do: "stop" }), { ok: false, error: "No." });
        assert.deepEqual(received, [
            { do: "send", text: "hello", delivery: "steer" },
            { do: "answer", words: ["allow"], remember: true, requestId: "r1-1" },
            { do: "stop" },
        ]);
    });

    test("get no reply, and reach nothing, when the agent has no process", async () => {
        const spec = makeAgent();
        assert.equal(await request(spec, { do: "stop" }), undefined);
    });

    test("with the wrong token are dropped without being run", async () => {
        const spec = makeAgent();
        let handled = 0;
        await serve(spec, liveState(spec), () => (handled++, { ok: true }));
        assert.equal(await request({ ...spec, token: `${spec.token.slice(0, -1)}${spec.token.endsWith("a") ? "b" : "a"}` }, { do: "stop" }), undefined);
        assert.equal(handled, 0);
        assert.deepEqual(await request(spec, { do: "stop" }), { ok: true });
    });

    test("that are not even JSON do not take the process down", async () => {
        const spec = makeAgent();
        await serve(spec, liveState(spec));
        const socket = createConnection(address(spec));
        await new Promise<void>((resolve) => socket.once("connect", resolve));
        socket.write("this is not json\n");
        socket.on("error", () => undefined);
        await new Promise<void>((resolve) => socket.once("close", resolve));
        assert.deepEqual(await request(spec, { do: "stop" }), { ok: true });
    });
});

describe("watching", () => {
    test("gives the state at once, then every update, and ends when the process closes", async () => {
        const spec = makeAgent();
        const state = liveState(spec);
        const server = await serve(spec, state);
        const updates: Update[] = [];
        const watching = (async () => {
            for await (const update of watch(spec)) updates.push(update);
        })();
        await until("the first state", () => updates.length === 1);
        assert.ok("state" in updates[0]! && updates[0].state.status === "working");

        server.publish({ event: { n: 1, at: 1, type: "text", text: "progress" } });
        server.publish({ state: { ...state, status: "done" } });
        await until("both updates", () => updates.length === 3);
        assert.deepEqual(updates[1], { event: { n: 1, at: 1, type: "text", text: "progress" } });
        await server.close();
        servers.length = 0;
        await watching;
    });

    test("yields nothing when nobody serves the agent", async () => {
        const spec = makeAgent();
        const updates: Update[] = [];
        for await (const update of watch(spec)) updates.push(update);
        assert.deepEqual(updates, []);
    });
});

test("a process that ends with a connection open counts as no process, not as an error", async () => {
    const spec = makeAgent();
    const server = createServer((socket) => setTimeout(() => socket.destroy(), 5).unref()); // what was sent is never read
    await new Promise<void>((resolve) => server.listen(address(spec), resolve));
    for (let i = 0; i < 20; i++) {
        assert.equal(await request(spec, { do: "stop" }), undefined);
        for await (const update of watch(spec)) assert.fail(JSON.stringify(update));
    }
    await new Promise((resolve) => server.close(resolve));
});

describe("serving", () => {
    test("is refused to a second process: one process per agent", async () => {
        const spec = makeAgent();
        await serve(spec, liveState(spec));
        const second = new ChannelServer(spec, () => liveState(spec), () => ({ ok: true }));
        assert.equal(await second.listen(), false);
    });

    test("takes over the address left behind by a process that was killed", { skip: process.platform === "win32" }, async () => {
        const spec = makeAgent();
        writeFileSync(address(spec), "");
        await serve(spec, liveState(spec));
        assert.deepEqual(await request(spec, { do: "stop" }), { ok: true });
    });
});

describe("currentState", () => {
    test("is the process's own state while it runs", async () => {
        const spec = makeAgent();
        await serve(spec, { ...liveState(spec), status: "waiting", turns: 4 });
        writeState(spec.id, { ...liveState(spec), status: "working", turns: 1 });
        const state = await currentState(spec);
        assert.equal(state.status, "waiting");
        assert.equal(state.turns, 4);
    });

    test("is what is on disk for an agent at rest", async () => {
        const spec = makeAgent({}, { status: "done", result: "All done", endedAt: 5 });
        const state = await currentState(spec);
        assert.equal(state.status, "done");
        assert.equal(state.result, "All done");
    });

    test("reports an agent that is marked as working but has no process as failed, with the reason", async () => {
        const spec = makeAgent({}, { status: "working", requests: [{ id: "r1-1", kind: "permission", tool: "Write", input: {} }] });
        const state = await currentState(spec);
        assert.equal(state.status, "failed");
        assert.deepEqual(state.requests, []);
        assert.match(state.error ?? "", /process is gone/);
        assert.equal((await currentState(makeAgent({}, { status: "waiting" }))).status, "failed");
    });
});

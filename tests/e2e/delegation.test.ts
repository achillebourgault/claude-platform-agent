import assert from "node:assert/strict";
import { test } from "node:test";
import { Sandbox } from "../support/sandbox.js";

async function inSandbox(body: (sandbox: Sandbox) => Promise<void>): Promise<void> {
    const sandbox = await Sandbox.create();
    try {
        await body(sandbox);
    } finally {
        await sandbox.close();
    }
}

const asAgent = (level: number, extra: Record<string, string> = {}) => ({ env: { PCLAUDE_LEVEL: String(level), ...extra } });

async function levels(sandbox: Sandbox): Promise<Record<string, number>> {
    const agents = JSON.parse((await sandbox.run(["agents", "--json"])).stdout) as { id: string; level: number }[];
    return Object.fromEntries(agents.map((agent) => [agent.id, agent.level]));
}

test("an agent that was itself started by an agent may not start more, unless max-depth allows it", async () => {
    await inSandbox(async (sandbox) => {
        const refused = await sandbox.run(["start", "Delegate"], asAgent(2));
        assert.equal(refused.code, 1);
        assert.match(refused.stderr, /max-depth/);
        assert.equal(sandbox.api.requests.length, 0);
        assert.deepEqual(await levels(sandbox), {}, "no agent was created");

        assert.equal((await sandbox.run(["config", "set", "max-depth", "2"])).code, 0);
        const id = await sandbox.start(["Delegate"], asAgent(2));
        assert.equal((await sandbox.run(["wait", id, "--timeout", "60"])).code, 0);
        assert.deepEqual(await levels(sandbox), { [id]: 3 });
    });
});

test("a session may start agents, which are one level deeper; a person starts any", async () => {
    await inSandbox(async (sandbox) => {
        const fromPerson = await sandbox.start(["By a person"]);
        const fromSession = await sandbox.start(["By a session"], asAgent(1));
        await sandbox.run(["wait", fromPerson, fromSession, "--timeout", "60"]);
        assert.deepEqual(await levels(sandbox), { [fromPerson]: 1, [fromSession]: 2 });
    });
});

test("delegate false keeps agents from starting agents, not a person", async () => {
    await inSandbox(async (sandbox) => {
        await sandbox.run(["config", "set", "delegate", "false"]);
        const refused = await sandbox.run(["start", "Delegate"], asAgent(1));
        assert.equal(refused.code, 1);
        assert.match(refused.stderr, /\(delegate\)/);
        const id = await sandbox.start(["By a person"]);
        assert.equal((await sandbox.run(["wait", id, "--timeout", "60"])).code, 0);
    });
});

test("only an agent that runs with bypassPermissions may start another with it", async () => {
    await inSandbox(async (sandbox) => {
        const refused = await sandbox.run(["start", "--permission-mode", "bypassPermissions", "Do anything"], asAgent(1));
        assert.equal(refused.code, 1);
        assert.match(refused.stderr, /bypassPermissions/);

        const allowed = await sandbox.start(["--permission-mode", "bypassPermissions", "Do anything"], asAgent(1, { PCLAUDE_BYPASS: "1" }));
        assert.equal((await sandbox.run(["wait", allowed, "--timeout", "60"])).code, 0);
        const person = await sandbox.start(["--permission-mode", "bypassPermissions", "As a person"]);
        assert.equal((await sandbox.run(["wait", person, "--timeout", "60"])).code, 0);
    });
});

test("max-agents counts the agents working at the same time, whoever started them", async () => {
    await inSandbox(async (sandbox) => {
        await sandbox.run(["config", "set", "max-agents", "2"]);
        const gates = [sandbox.api.gate(), sandbox.api.gate()];
        sandbox.api.on((request) => request.lastUserText === "One", { text: "One", hold: gates[0] });
        sandbox.api.on((request) => request.lastUserText === "Two", { text: "Two", hold: gates[1] });
        const first = await sandbox.start(["One"]);
        const second = await sandbox.start(["Two"]);
        await Promise.all(gates.map((gate) => gate.reached));

        const refused = await sandbox.run(["start", "Three"]);
        assert.equal(refused.code, 1);
        assert.match(refused.stderr, /2 agents are already working \(max-agents\)/);
        const fromSession = await sandbox.run(["start", "Three"], asAgent(1));
        assert.equal(fromSession.code, 1);

        assert.equal((await sandbox.run(["stop", first])).code, 0);
        const third = await sandbox.start(["Three"]);
        for (const gate of gates) gate.release();
        await sandbox.run(["stop", second, third]);
        assert.equal(Object.keys(await levels(sandbox)).length, 3);
    });
});

test("a session is told how to start agents only when it may", async () => {
    await inSandbox(async (sandbox) => {
        const first = await sandbox.run(["-p", "--output-format", "json", "Hello"]);
        assert.equal(first.code, 0, first.stderr);
        assert.match(JSON.stringify(sandbox.api.requests.at(-1)!.body.system), /pclaude start \[-m model\]/);

        const deep = await sandbox.run(["-p", "--output-format", "json", "Hello again"], asAgent(1));
        assert.equal(deep.code, 0, deep.stderr);
        assert.doesNotMatch(JSON.stringify(sandbox.api.requests.at(-1)!.body.system), /pclaude start/);

        await sandbox.run(["config", "set", "delegate", "false"]);
        assert.equal((await sandbox.run(["-p", "Hello once more"])).code, 0);
        assert.doesNotMatch(JSON.stringify(sandbox.api.requests.at(-1)!.body.system), /pclaude start/);
    });
});

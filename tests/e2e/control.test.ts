import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Sandbox } from "../support/sandbox.js";
import { until } from "../support/wait.js";

let sandbox: Sandbox;
before(async () => void (sandbox = await Sandbox.create()));
after(() => sandbox.close());

test("wait exits 1 when an agent failed, and shows why", async () => {
    sandbox.api.on((request) => request.lastUserText === "Break", { error: { status: 400, type: "invalid_request_error", message: "The request was refused" } });
    const id = await sandbox.start(["Break"]);
    const waited = await sandbox.run(["wait", id, "--timeout", "60"]);
    assert.equal(waited.code, 1, waited.stdout);
    assert.match(waited.stdout, /failed/);
    assert.match(waited.stdout, /refused/);
    assert.equal(sandbox.state(id).status, "failed");
});

test("wait exits 4 when the time is up and the agent still works", async () => {
    const gate = sandbox.api.gate();
    sandbox.api.on((request) => request.lastUserText === "Slow", { text: "Slow answer", hold: gate });
    const id = await sandbox.start(["Slow"]);
    await gate.reached;
    const waited = await sandbox.run(["wait", id, "--timeout", "0.3"]);
    assert.equal(waited.code, 4, waited.stdout);
    assert.match(waited.stdout, /working/);
    gate.release();
    assert.equal((await sandbox.run(["wait", id, "--timeout", "60"])).code, 0);
});

test("wait on several agents: all must be done, unless --any", async () => {
    const gate = sandbox.api.gate();
    sandbox.api.on((request) => request.lastUserText === "Quick", { text: "Quick answer" });
    sandbox.api.on((request) => request.lastUserText === "Delayed", { text: "Delayed answer", hold: gate });
    const quick = await sandbox.start(["Quick"]);
    const delayed = await sandbox.start(["Delayed"]);
    await gate.reached;

    const any = await sandbox.run(["wait", quick, delayed, "--any", "--timeout", "60"]);
    assert.equal(any.code, 0, any.stdout);
    assert.match(any.stdout, /Quick answer/);
    const all = await sandbox.run(["wait", quick, delayed, "--timeout", "0.3"]);
    assert.equal(all.code, 4);

    gate.release();
    const done = await sandbox.run(["wait", quick, delayed, "--timeout", "60", "--json"]);
    assert.equal(done.code, 0, done.stdout);
    const agents = JSON.parse(done.stdout) as { id: string; status: string; result: string; token?: string }[];
    assert.deepEqual(agents.map((agent) => agent.status), ["done", "done"]);
    assert.ok(agents.every((agent) => agent.token === undefined), "the token never leaves the agent's folder");
});

test("an agent whose process died is reported as failed, and send brings it back", async () => {
    const gate = sandbox.api.gate();
    sandbox.api.on((request) => request.lastUserText === "Hold on", { text: "Holding on", hold: gate });
    const id = await sandbox.start(["Hold on"]);
    await gate.reached;
    const sessionId = await until("the conversation to be known", () => sandbox.state(id).sessionId);
    const runner = await until("the runner pid", () => sandbox.runnerPid(id));
    process.kill(runner, "SIGKILL");
    await until("the runner to be gone", () => {
        try {
            process.kill(runner, 0);
            return undefined;
        } catch {
            return true;
        }
    });
    assert.equal(sandbox.state(id).status, "working", "nobody updated the file: the process was killed");

    const waited = await sandbox.run(["wait", id, "--timeout", "30"]);
    assert.equal(waited.code, 1, waited.stdout);
    assert.match(waited.stdout, /failed/);
    assert.match(waited.stdout, /process is gone/);
    const listed = JSON.parse((await sandbox.run(["agents", "--json"])).stdout) as { id: string; status: string }[];
    assert.equal(listed.find((agent) => agent.id === id)?.status, "failed");

    gate.release();
    const again = await sandbox.run(["send", id, "Are you back?", "--wait"]);
    assert.equal(again.code, 0, again.stdout + again.stderr);
    assert.match(again.stdout, /Echo: Are you back\?/);
    assert.equal(sandbox.state(id).sessionId, sessionId, "the same conversation goes on");
});

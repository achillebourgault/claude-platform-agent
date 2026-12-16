import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Sandbox } from "../support/sandbox.js";

let sandbox: Sandbox;
before(async () => void (sandbox = await Sandbox.create()));
after(() => sandbox.close());

test("start prints an id, wait returns the answer with exit code 0", async () => {
    sandbox.api.always((request) => ({ text: `Answer to: ${request.lastUserText}` }));
    const id = await sandbox.start(["Summarize the project"]);
    assert.match(id, /^[a-z0-9]{5}$/);

    const waited = await sandbox.run(["wait", id, "--timeout", "60"]);
    assert.equal(waited.code, 0, waited.stderr);
    assert.match(waited.stdout, new RegExp(`${id} done`));
    assert.match(waited.stdout, /Answer to: Summarize the project/);

    const state = sandbox.state(id);
    assert.equal(state.status, "done");
    assert.equal(state.turns, 1);
    assert.ok(state.sessionId);
    assert.equal(sandbox.api.keys.at(-1), sandbox.apiKey);
});

test("logs shows the thread, as text and as raw events", async () => {
    sandbox.api.always({ text: "The report is ready." });
    const id = await sandbox.start(["--name", "reporter", "Write the report"]);
    await sandbox.run(["wait", id, "--timeout", "60"]);

    const text = await sandbox.run(["logs", id]);
    assert.equal(text.code, 0, text.stderr);
    assert.match(text.stdout, /> Write the report/);
    assert.match(text.stdout, /● The report is ready\./);
    assert.match(text.stdout, /done after/);

    const raw = await sandbox.run(["logs", id, "--json"]);
    const events = raw.stdout.trim().split("\n").map((row) => JSON.parse(row) as { type: string; n: number });
    assert.deepEqual(events.map((event) => event.type), ["user", "text", "end"]);
    assert.deepEqual(events.map((event) => event.n), [1, 2, 3]);

    const byName = await sandbox.run(["wait", "reporter", "--timeout", "60"]);
    assert.equal(byName.code, 0);
    assert.match(byName.stdout, /The report is ready\./);
});

test("send continues the same conversation, not a new one", async () => {
    sandbox.api.always((request) => ({ text: `Reply ${request.userTexts.length}: ${request.lastUserText}` }));
    const id = await sandbox.start(["First question"]);
    await sandbox.run(["wait", id, "--timeout", "60"]);
    const first = sandbox.state(id);
    const callsBefore = sandbox.api.requests.length;

    const sent = await sandbox.run(["send", id, "Second question", "--wait"]);
    assert.equal(sent.code, 0, sent.stderr);
    assert.match(sent.stdout, /Reply 2: Second question/);

    const resumed = sandbox.api.requests.slice(callsBefore).at(-1)!;
    assert.deepEqual(resumed.userTexts, ["First question", "Second question"]);
    assert.equal(sandbox.state(id).sessionId, first.sessionId);
    assert.equal(sandbox.state(id).turns, 2);
    assert.equal(sandbox.events(id).filter((event) => event.type === "user").length, 2);
});

test("a message sent while the agent works is queued and answered after the turn", async () => {
    const gate = sandbox.api.gate();
    sandbox.api.on((request) => request.lastUserText === "Long job", { text: "Long job finished", hold: gate });
    sandbox.api.on((request) => request.lastUserText.includes("Then this"), (request) => ({ text: `Handled: ${request.lastUserText}` }));
    const id = await sandbox.start(["Long job"]);
    await gate.reached;

    const sent = await sandbox.run(["send", id, "Then this"]);
    assert.equal(sent.code, 0, sent.stderr);
    assert.equal(sandbox.state(id).queued, 1);
    gate.release();

    const waited = await sandbox.run(["wait", id, "--timeout", "60"]);
    assert.equal(waited.code, 0, waited.stdout);
    assert.match(waited.stdout, /Long job finished/);
    assert.match(waited.stdout, /Handled: Then this/);
    assert.equal(sandbox.state(id).turns, 2);
});

test("start takes the options of a conversation, and send changes the model and effort from the next turn", async () => {
    const models: string[] = [];
    sandbox.api.always((request) => (models.push(request.model), { text: `Answer to: ${request.lastUserText}` }));
    const mcp = join(sandbox.work, "servers.json");
    writeFileSync(mcp, JSON.stringify({ mcpServers: {} }));
    const id = await sandbox.start(["-m", "sonnet", "--thinking", "--cache-ttl", "1h", "--auto-compact", "200k", "--mcp-config", "servers.json", "First"]);
    assert.equal((await sandbox.run(["wait", id, "--timeout", "60"])).code, 0);
    const sent = await sandbox.run(["send", id, "-m", "haiku", "-e", "low", "Second", "--wait"]);
    assert.equal(sent.code, 0, sent.stderr);
    assert.match(sent.stdout, /Answer to: Second/);

    const [agent] = JSON.parse((await sandbox.run(["agents", "--json"])).stdout) as Record<string, unknown>[];
    assert.deepEqual(
        { model: agent!.model, effort: agent!.effort, thinking: agent!.thinking, cacheTtl: agent!.cacheTtl, autoCompact: agent!.autoCompact, mcpConfig: agent!.mcpConfig },
        { model: "haiku", effort: "low", thinking: true, cacheTtl: "1h", autoCompact: 200_000, mcpConfig: mcp },
    );
    assert.ok(models.includes("claude-sonnet-5-5") && models.at(-1) === "claude-haiku-5-5", models.join(", "));
    assert.equal((await sandbox.run(["start", "--mcp-config", "missing.json", "Task"])).code, 2);
});

test("a message can be a command: /compact leaves a note in the thread", async () => {
    sandbox.api.always({ text: "Fine." });
    const id = await sandbox.start(["Something to compact later"]);
    await sandbox.run(["wait", id, "--timeout", "60"]);
    assert.equal((await sandbox.run(["send", id, "/compact keep the names", "--wait"])).code, 0);
    assert.match((await sandbox.run(["logs", id])).stdout, /> \/compact keep the names\n {2}⌁ Conversation compacted \(manual\)/);
});

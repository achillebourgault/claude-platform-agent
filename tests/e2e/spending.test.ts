import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Sandbox } from "../support/sandbox.js";

let sandbox: Sandbox;
before(async () => void (sandbox = await Sandbox.create()));
after(() => sandbox.close());

interface Usage {
    spent: number;
    turns: number;
    bySource: { session: number; print: number; agent: number };
}

async function usage(): Promise<Usage> {
    const { code, stdout, stderr } = await sandbox.run(["usage", "--json"]);
    assert.equal(code, 0, stderr);
    return JSON.parse(stdout) as Usage;
}

const near = (actual: number, expected: number, what: string): void => assert.ok(Math.abs(actual - expected) < 1e-9, `${what}: ${actual} instead of ${expected}`);

/** What one call of the fake API costs. */
let unit = 0;

test("a one-shot run is counted, in every output format", async () => {
    assert.equal((await usage()).spent, 0);
    assert.equal((await sandbox.run(["-p", "One"])).code, 0);
    const first = await usage();
    unit = first.spent;
    assert.ok(unit > 0);
    assert.equal(first.turns, 1);
    const json = await sandbox.run(["-p", "--output-format", "json", "Two"]);
    assert.equal(json.code, 0, json.stderr);
    const second = await usage();
    assert.equal(second.turns, 2);
    near(second.bySource.print, 2 * unit, "two runs");
});

test("resuming, in -p or with send, does not count the earlier turns again", async () => {
    const start = (await usage()).spent;
    assert.equal((await sandbox.run(["-p", "-c", "Three"])).code, 0);
    near((await usage()).spent, start + unit, "-c");

    const id = await sandbox.start(["Four"]);
    await sandbox.run(["wait", id, "--timeout", "60"]);
    assert.equal((await sandbox.run(["send", id, "Five", "--wait"])).code, 0);
    assert.equal((await sandbox.run(["send", id, "Six", "--wait"])).code, 0);
    near((await usage()).bySource.agent, 3 * unit, "three turns of an agent");
});

test("a used up monthly budget refuses new runs until it is raised", async () => {
    const id = await sandbox.start(["Eight"]);
    await sandbox.run(["wait", id, "--timeout", "60"]);
    assert.equal((await sandbox.run(["config", "set", "monthly-budget", String(unit)])).code, 0);
    const calls = sandbox.api.requests.length;
    for (const args of [["-p", "Nine"], ["start", "Nine"], ["send", id, "Nine"]]) {
        const { code, stderr, stdout } = await sandbox.run(args);
        assert.equal(code, 1, args.join(" "));
        assert.match(stderr + stdout, /Monthly budget reached.*pclaude config set monthly-budget/);
    }
    assert.equal(sandbox.api.requests.length, calls, "nothing was sent to the API");

    assert.equal((await sandbox.run(["config", "set", "monthly-budget", "100"])).code, 0);
    assert.equal((await sandbox.run(["send", id, "Nine", "--wait"])).code, 0);
});

test("the warning about the budget is given again at each run, not piled up", async () => {
    const { spent } = await usage();
    assert.equal((await sandbox.run(["config", "set", "monthly-budget", String((spent + 2 * unit) / 0.92)])).code, 0);
    const id = await sandbox.start(["Ten"]);
    await sandbox.run(["wait", id, "--timeout", "60"]);
    const { stdout } = await sandbox.run(["send", id, "Eleven", "--wait"]);
    assert.equal(stdout.match(/% of the monthly budget is used/g)?.length, 1, stdout);
});

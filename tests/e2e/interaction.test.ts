import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { ApiRequest, Reply } from "../support/anthropic.js";
import { Sandbox } from "../support/sandbox.js";

let sandbox: Sandbox;
before(async () => void (sandbox = await Sandbox.create()));
after(() => sandbox.close());

const asking = (request: ApiRequest, text: string): boolean => request.lastUserText === text;

test("steer adds a message to the turn in progress, without queuing a turn", async () => {
    const gate = sandbox.api.gate();
    sandbox.api.on((request) => asking(request, "Draft the plan"), { text: "Plan drafted", hold: gate });
    sandbox.api.on((request) => asking(request, "Also cover testing"), { text: "Testing covered" });
    const id = await sandbox.start(["Draft the plan"]);
    await gate.reached;

    const sent = await sandbox.run(["send", id, "Also cover testing", "--steer"]);
    assert.equal(sent.code, 0, sent.stderr);
    assert.equal(sandbox.state(id).queued, 0);
    gate.release();

    const waited = await sandbox.run(["wait", id, "--timeout", "60"]);
    assert.equal(waited.code, 0, waited.stdout);
    assert.match(waited.stdout, /Plan drafted/);
    assert.match(waited.stdout, /Testing covered/);
    assert.equal(sandbox.state(id).turns, 1);
    const last = sandbox.api.requests.at(-1)!;
    assert.deepEqual(last.userTexts, ["Draft the plan", "Also cover testing"]);
});

test("interrupt stops the current turn and starts with the message", async () => {
    const gate = sandbox.api.gate();
    sandbox.api.on((request) => asking(request, "Count to a million"), { text: "One, two", hold: gate });
    sandbox.api.on((request) => asking(request, "Forget that, say hello"), { text: "Hello" });
    const before = sandbox.api.aborted;
    const id = await sandbox.start(["Count to a million"]);
    await gate.reached;

    const sent = await sandbox.run(["send", id, "Forget that, say hello", "--interrupt"]);
    assert.equal(sent.code, 0, sent.stderr);
    const waited = await sandbox.run(["wait", id, "--timeout", "60"]);
    assert.equal(waited.code, 0, waited.stdout);
    assert.match(waited.stdout, /Hello/);
    assert.ok(sandbox.api.aborted > before, "the request of the interrupted turn was cut");
    const ends = sandbox.events(id).filter((event) => event.type === "end").map((event) => event.status);
    assert.deepEqual(ends, ["stopped", "done"]);
    gate.release();
});

test("an interrupting message goes before the ones already queued, and they are sent together", async () => {
    const gate = sandbox.api.gate();
    sandbox.api.on((request) => asking(request, "Slow task"), { text: "Working", hold: gate });
    sandbox.api.on((request) => request.lastUserText.startsWith("Urgent"), (request) => ({ text: `Got: ${request.lastUserText}` }));
    const id = await sandbox.start(["Slow task"]);
    await gate.reached;
    assert.equal((await sandbox.run(["send", id, "Routine follow-up"])).code, 0);
    assert.equal((await sandbox.run(["send", id, "Urgent change", "--interrupt"])).code, 0);

    const waited = await sandbox.run(["wait", id, "--timeout", "60"]);
    assert.equal(waited.code, 0, waited.stdout);
    assert.match(waited.stdout, /Got: Urgent change\n\nRoutine follow-up/);
    gate.release();
});

test("stop ends the work: wait reports it with exit code 1, and send starts it again", async () => {
    const gate = sandbox.api.gate();
    sandbox.api.on((request) => asking(request, "Take your time"), { text: "Thinking", hold: gate });
    sandbox.api.on((request) => asking(request, "Are you there?"), { text: "Yes" });
    const id = await sandbox.start(["Take your time"]);
    await gate.reached;

    const stopped = await sandbox.run(["stop", id]);
    assert.equal(stopped.code, 0, stopped.stderr);
    assert.equal(sandbox.state(id).status, "stopped");
    const waited = await sandbox.run(["wait", id, "--timeout", "30"]);
    assert.equal(waited.code, 1);
    assert.match(waited.stdout, /stopped/);

    const again = await sandbox.run(["send", id, "Are you there?", "--wait"]);
    assert.equal(again.code, 0, again.stderr);
    assert.match(again.stdout, /Yes/);
    const none = await sandbox.run(["stop", id]);
    assert.equal(none.code, 1);
    assert.match(none.stderr, /not working/);
    gate.release();
});

function writeThenReport(file: string): (request: ApiRequest) => Reply {
    return (request) =>
        request.afterTool
            ? { text: `Result of the write: ${request.toolResults.at(-1)?.text}` }
            : { tools: [{ name: "Write", input: { file_path: file, content: "written by the agent\n" } }] };
}

test("a permission request stops the agent until it is answered: allow", async () => {
    const file = join(sandbox.work, "allowed.txt");
    sandbox.api.on((request) => request.userTexts.includes("Write the allowed file"), writeThenReport(file));
    const id = await sandbox.start(["--permission-mode", "default", "Write the allowed file"]);

    const waited = await sandbox.run(["wait", id, "--timeout", "60"]);
    assert.equal(waited.code, 3, waited.stdout);
    assert.match(waited.stdout, /waiting/);
    assert.match(waited.stdout, /Write/);
    assert.ok(waited.stdout.includes(`pclaude answer ${id} allow`));
    assert.equal(existsSync(file), false);
    assert.equal(sandbox.state(id).requests.length, 1);

    const answered = await sandbox.run(["answer", id, "allow"]);
    assert.equal(answered.code, 0, answered.stderr);
    const done = await sandbox.run(["wait", id, "--timeout", "60"]);
    assert.equal(done.code, 0, done.stdout);
    assert.equal(readFileSync(file, "utf8"), "written by the agent\n");
    assert.ok(sandbox.events(id).some((event) => event.type === "answer"));
});

test("a permission request answered deny reaches the model with the reason", async () => {
    const file = join(sandbox.work, "denied.txt");
    sandbox.api.on((request) => request.userTexts.includes("Write the denied file"), writeThenReport(file));
    const id = await sandbox.start(["--permission-mode", "default", "Write the denied file"]);
    assert.equal((await sandbox.run(["wait", id, "--timeout", "60"])).code, 3);

    const answered = await sandbox.run(["answer", id, "deny", "print", "it", "instead"]);
    assert.equal(answered.code, 0, answered.stderr);
    const done = await sandbox.run(["wait", id, "--timeout", "60"]);
    assert.equal(done.code, 0, done.stdout);
    assert.equal(existsSync(file), false);
    assert.match(done.stdout, /Denied: print it instead/);
});

test("allow --remember stops the same request from being asked again in the next turns", async () => {
    const first = join(sandbox.work, "remember-1.txt");
    const second = join(sandbox.work, "remember-2.txt");
    sandbox.api.on((request) => request.lastUserText === "Write the first file", writeThenReport(first));
    sandbox.api.on((request) => request.lastUserText === "Write the second file", writeThenReport(second));
    const id = await sandbox.start(["--permission-mode", "default", "Write the first file"]);
    assert.equal((await sandbox.run(["wait", id, "--timeout", "60"])).code, 3);
    assert.equal((await sandbox.run(["answer", id, "allow", "--remember"])).code, 0, "the request offered something to remember");
    assert.equal((await sandbox.run(["wait", id, "--timeout", "60"])).code, 0);
    assert.ok(sandbox.state(id).grants.length > 0);

    const next = await sandbox.run(["send", id, "Write the second file", "--wait"]);
    assert.equal(next.code, 0, next.stdout);
    assert.equal(readFileSync(second, "utf8"), "written by the agent\n");
    assert.equal(sandbox.events(id).filter((event) => event.type === "request").length, 1);
});

test("answering with nothing to answer, or something invalid, is an error that says what to do", async () => {
    sandbox.api.always({ text: "No request here" });
    const id = await sandbox.start(["Anything"]);
    await sandbox.run(["wait", id, "--timeout", "60"]);
    const late = await sandbox.run(["answer", id, "allow"]);
    assert.equal(late.code, 1);
    assert.match(late.stderr, /not working/);

    const file = join(sandbox.work, "invalid.txt");
    sandbox.api.on((request) => request.userTexts.includes("Write the invalid file"), writeThenReport(file));
    const pending = await sandbox.start(["--permission-mode", "default", "Write the invalid file"]);
    assert.equal((await sandbox.run(["wait", pending, "--timeout", "60"])).code, 3);
    const invalid = await sandbox.run(["answer", pending, "maybe"]);
    assert.equal(invalid.code, 1);
    assert.match(invalid.stderr, /allow or deny/);
    assert.equal((await sandbox.run(["answer", pending, "allow", "--request", "r9-9"])).code, 1);
    assert.equal(sandbox.state(pending).status, "waiting");
});

test("a question is answered with one argument per question", async () => {
    sandbox.api.on((request) => request.userTexts.includes("Pick the database"), (request) =>
        request.afterTool
            ? { text: `Chosen: ${request.toolResults.at(-1)?.text}` }
            : {
                  tools: [
                      {
                          name: "AskUserQuestion",
                          input: {
                              questions: [
                                  {
                                      question: "Which database should the service use?",
                                      header: "Database",
                                      multiSelect: false,
                                      options: [
                                          { label: "PostgreSQL", description: "Shared server" },
                                          { label: "SQLite", description: "A local file" },
                                      ],
                                  },
                              ],
                          },
                      },
                  ],
              },
    );
    const id = await sandbox.start(["Pick the database"]);
    const waited = await sandbox.run(["wait", id, "--timeout", "60"]);
    assert.equal(waited.code, 3, waited.stdout);
    assert.match(waited.stdout, /\? Which database should the service use\?/);
    assert.match(waited.stdout, /PostgreSQL/);
    assert.ok(waited.stdout.includes(`pclaude answer ${id} "<answer>"`));

    const wrong = await sandbox.run(["answer", id, "PostgreSQL", "extra"]);
    assert.equal(wrong.code, 1);
    assert.match(wrong.stderr, /one answer per question/);

    assert.equal((await sandbox.run(["answer", id, "SQLite"])).code, 0);
    const done = await sandbox.run(["wait", id, "--timeout", "60"]);
    assert.equal(done.code, 0, done.stdout);
    assert.match(done.stdout, /Which database should the service use\?.*SQLite/);
});

import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Sandbox } from "../support/sandbox.js";

let sandbox: Sandbox;
before(async () => void (sandbox = await Sandbox.create()));
after(() => sandbox.close());

test("-p with json output prints one JSON result and exits 0", async () => {
    sandbox.api.always((request) => ({ text: `You asked: ${request.lastUserText}` }));
    const result = await sandbox.run(["-p", "--output-format", "json", "what", "is", "this"]);
    assert.equal(result.code, 0, result.stderr);
    const lines = result.stdout.trim().split("\n");
    assert.equal(lines.length, 1);
    const parsed = JSON.parse(lines[0]!) as { type: string; subtype: string; is_error: boolean; result: string; session_id: string; total_cost_usd: number };
    assert.deepEqual([parsed.type, parsed.subtype, parsed.is_error], ["result", "success", false]);
    assert.equal(parsed.result, "You asked: what is this");
    assert.match(parsed.session_id, /^[0-9a-f-]{36}$/);
    assert.ok(parsed.total_cost_usd > 0);
    assert.equal(sandbox.api.keys.at(-1), sandbox.apiKey, "the SDK used the key of the environment");
});

test("-p with stream-json prints every message, tool calls included, and the model's tool really ran", async () => {
    sandbox.api.on((request) => request.userTexts.includes("Read the notes"), (request) =>
        request.afterTool ? { text: `The notes say: ${request.toolResults.at(-1)?.text.trim()}` } : { tools: [{ name: "Read", input: { file_path: `${sandbox.work}/notes.txt` } }] },
    );
    const result = await sandbox.run(["-p", "--output-format", "stream-json", "Read the notes"]);
    assert.equal(result.code, 0, result.stderr);
    const messages = result.stdout.trim().split("\n").map((line) => JSON.parse(line) as { type: string; result?: string; message?: { content: { type: string; name?: string }[] } });
    assert.ok(messages.some((message) => message.type === "system"));
    assert.ok(messages.some((message) => message.type === "assistant" && message.message?.content.some((block) => block.type === "tool_use" && block.name === "Read")));
    const final = messages.filter((message) => message.type === "result");
    assert.equal(final.length, 1);
    assert.match(final[0]?.result ?? "", /The notes say: .*file body/);
});

test("-p reads the prompt from stdin when there is none, and prints the answer as text", async () => {
    sandbox.api.always((request) => ({ text: `Read from stdin: ${request.lastUserText}` }));
    const result = await sandbox.run(["-p"], { input: "a prompt from a pipe\n" });
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /Read from stdin: a prompt from a pipe/);
});

test("without a terminal, no prompt and nothing on stdin is an error", async () => {
    const result = await sandbox.run([]);
    assert.equal(result.code, 2);
    assert.match(result.stderr, /Missing prompt \(argument or stdin\)/);
});

test("an error of the API makes -p exit 1 and say so in the JSON", async () => {
    sandbox.api.on((request) => request.lastUserText === "Fail please", { error: { status: 400, type: "invalid_request_error", message: "Not today" } });
    const result = await sandbox.run(["-p", "--output-format", "json", "Fail please"]);
    assert.equal(result.code, 1, result.stdout);
    const parsed = JSON.parse(result.stdout.trim().split("\n").at(-1)!) as { is_error: boolean; result: string };
    assert.equal(parsed.is_error, true);
    assert.match(parsed.result, /Not today/);
});

test("-p --max-turns stops a task that needs more turns, with exit code 1", async () => {
    sandbox.api.on((request) => request.lastUserText === "Loop forever", { tools: [{ name: "Read", input: { file_path: `${sandbox.work}/notes.txt` } }] });
    const result = await sandbox.run(["-p", "--output-format", "json", "--max-turns", "2", "Loop forever"]);
    assert.equal(result.code, 1, result.stdout);
    assert.equal((JSON.parse(result.stdout.trim()) as { subtype: string }).subtype, "error_max_turns");
});

test("the usual commands answer without any agent", async () => {
    const version = await sandbox.run(["--version"]);
    assert.equal(version.code, 0);
    assert.match(version.stdout, /^claude-platform-agent \d+\.\d+\.\d+/);
    assert.match((await sandbox.run(["--help"])).stdout, /pclaude/);
    assert.match((await sandbox.run(["start", "--help"])).stdout, /Background agents/);

    assert.equal((await sandbox.run(["config", "set", "max-agents", "5"])).code, 0);
    const shown = await sandbox.run(["config"]);
    assert.match(shown.stdout, /max-agents\s+5\s+pclaude/);
    assert.match(shown.stdout, /model\s+sonnet\s+default/);
    assert.match((await sandbox.run(["agents"])).stdout, /No agents yet/);
});

test("a wrong command line is a usage error: exit code 2, and what to type", async () => {
    const result = await sandbox.run(["--bogus"]);
    assert.equal(result.code, 2);
    assert.match(result.stderr, /Unknown option '--bogus'.*\n\(run pclaude --help for usage\)/);
    const missing = await sandbox.run(["wait"]);
    assert.equal(missing.code, 2);
    assert.match(missing.stderr, /Usage: pclaude wait/);
    const unknown = await sandbox.run(["wait", "zzzzz"]);
    assert.equal(unknown.code, 1);
    assert.match(unknown.stderr, /No agent "zzzzz"/);
    const damaged = await sandbox.run(["config", "set", "model", "nonsense"]);
    assert.equal(damaged.code, 1);
    assert.match(damaged.stderr, /Invalid model: nonsense/);
});

test("pclaude's own key is the one that pays, for a session and for an agent in the background", async () => {
    sandbox.api.always(() => ({ text: "ok" }));
    const file = join(sandbox.home, "api-key");
    writeFileSync(file, "sk-ant-test-own\n");
    try {
        for (const args of [["-p", "hello"], ["start", "--wait", "hello"]]) {
            const before = sandbox.api.keys.length;
            const result = await sandbox.run(args, { env: { ANTHROPIC_API_KEY: "sk-ant-test-shared" } });
            assert.equal(result.code, 0, result.stderr);
            assert.deepEqual([...new Set(sandbox.api.keys.slice(before))], ["sk-ant-test-own"], args[0]);
        }
    } finally {
        rmSync(file);
    }
});

import assert from "node:assert/strict";
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Sandbox } from "../support/sandbox.js";

let sandbox: Sandbox;
before(async () => void (sandbox = await Sandbox.create()));
after(() => sandbox.close());

let folder: string;
beforeEach(() => {
    folder = join(sandbox.work, "project");
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder);
});

/** The instruction markers the model saw in one -p run started in `folder`. */
async function seen(): Promise<{ shared: boolean; api: boolean }> {
    sandbox.api.always(() => ({ text: "ok" }));
    const result = await sandbox.run(["-p", "hello"], { cwd: folder });
    assert.equal(result.code, 0, result.stderr);
    const body = JSON.stringify(sandbox.api.requests.at(-1)?.body);
    return { shared: body.includes("SHARED-RULE-7731"), api: body.includes("API-RULE-4417") };
}

test("CLAUDE.md alone is read as usual", async () => {
    writeFileSync(join(folder, "CLAUDE.md"), "SHARED-RULE-7731\n");
    assert.deepEqual(await seen(), { shared: true, api: false });
});

test("CLAUDE-API.md alone is read", async () => {
    writeFileSync(join(folder, "CLAUDE-API.md"), "API-RULE-4417\n");
    assert.deepEqual(await seen(), { shared: false, api: true });
});

test("CLAUDE-API.md replaces the CLAUDE.md next to it", async () => {
    writeFileSync(join(folder, "CLAUDE.md"), "SHARED-RULE-7731\n");
    writeFileSync(join(folder, "CLAUDE-API.md"), "API-RULE-4417\nSee [the shared rules](CLAUDE.md) further down: not on the first line.\n");
    assert.deepEqual(await seen(), { shared: false, api: true });
});

test("a CLAUDE-API.md whose first line links to CLAUDE.md adds to it", async () => {
    writeFileSync(join(folder, "CLAUDE.md"), "SHARED-RULE-7731\n");
    writeFileSync(join(folder, "CLAUDE-API.md"), "\nAlso read [CLAUDE.md](./CLAUDE.md).\n\nAPI-RULE-4417\n");
    assert.deepEqual(await seen(), { shared: true, api: true });
});

test("the skill offered by the setup is one the model is told about", async () => {
    cpSync(fileURLToPath(new URL("../../skills", import.meta.url)), join(sandbox.root, "c", "skills"), { recursive: true });
    await seen();
    assert.match(JSON.stringify(sandbox.api.requests.at(-1)?.body), /pclaude: Runs separate Claude agents in the background/);
});

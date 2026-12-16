import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Sandbox } from "../support/sandbox.js";

let sandbox: Sandbox;
before(async () => {
    sandbox = await Sandbox.create();
    git("init", "-q");
    for (const [key, value] of [["user.name", "Test"], ["user.email", "test@example.com"], ["core.autocrlf", "false"]] as const) git("config", key, value);
    writeFileSync(join(sandbox.work, "a.txt"), "original\n");
    git("add", "-A");
    git("commit", "-qm", "initial");
});
after(() => sandbox.close());

const git = (...args: string[]): string => execFileSync("git", args, { cwd: sandbox.work, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }).trim();
const read = (file: string): string => readFileSync(join(sandbox.work, file), "utf8");

/** "Write a.txt=first b.txt=second": the agent reads the files that exist in its worktree, then writes them all. */
function writesFiles(): void {
    sandbox.api.on(
        (request) => request.userTexts[0]?.startsWith("Write ") ?? false,
        (request) => {
            const folder = join(sandbox.home, "worktrees");
            const id = readdirSync(folder).find((name) => JSON.stringify(request.body.system).includes(name));
            assert.ok(id, "the agent is told about its worktree");
            const writes = [...request.userTexts[0]!.matchAll(/(\S+)=(\S+)/g)].map(([, file, content]) => ({ path: join(folder, id, file!), content: `${content}\n` }));
            const done = request.toolResults.length;
            const reads = writes.filter((write) => existsSync(write.path));
            if (done === 0 && reads.length > 0) return { tools: reads.map((read) => ({ name: "Read", input: { file_path: read.path } })) };
            if (done <= reads.length) return { tools: writes.map((write) => ({ name: "Write", input: { file_path: write.path, content: write.content } })) };
            return { text: "Done" };
        },
    );
}

async function finished(args: string[]): Promise<{ id: string; report: string }> {
    const id = await sandbox.start(args);
    const { code, stdout } = await sandbox.run(["wait", id, "--timeout", "60"]);
    assert.equal(code, 0, stdout);
    return { id, report: stdout };
}

test("two agents edit the same file at the same time: one applies, the other conflicts and is merged on request", async () => {
    writesFiles();
    const [one, two] = await Promise.all([
        finished(["--worktree", "--permission-mode", "acceptEdits", "Write a.txt=first new.txt=added"]),
        finished(["--worktree", "--permission-mode", "acceptEdits", "Write a.txt=second"]),
    ]);
    assert.equal(read("a.txt"), "original\n");
    assert.match(one.report, new RegExp(`2 files changed.*pclaude apply ${one.id}`));
    const diff = await sandbox.run(["diff", one.id]);
    assert.match(diff.stdout, /-original\n\+first/);
    assert.match(diff.stdout, /new\.txt/);

    assert.equal((await sandbox.run(["apply", one.id])).code, 0);
    assert.equal(read("a.txt"), "first\n");
    assert.equal(read("new.txt"), "added\n");
    assert.equal(git("log", "--oneline").split("\n").length, 1);
    assert.match((await sandbox.run(["apply", one.id])).stdout, /Nothing new/);

    const refused = await sandbox.run(["apply", two.id]);
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /a\.txt/);
    assert.equal(read("a.txt"), "first\n");
    assert.equal((await sandbox.run(["apply", two.id, "--3way"])).code, 1);
    assert.match(read("a.txt"), /<<<<<<< here\nfirst\n=======\nsecond\n>>>>>>> agent/);
});

test("discard protects what was not applied, and send then says the worktree is gone", async () => {
    writesFiles();
    const { id } = await finished(["--worktree", "--permission-mode", "acceptEdits", "Write lost.txt=x"]);
    const refused = await sandbox.run(["discard", id]);
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /not applied/);
    assert.equal((await sandbox.run(["discard", id, "--force"])).code, 0);
    assert.equal(git("branch", "--list", `pclaude/${id}`), "");
    assert.equal(existsSync(join(sandbox.home, "worktrees", id)), false);
    const sent = await sandbox.run(["send", id, "Go on"]);
    assert.equal(sent.code, 1);
    assert.match(sent.stderr, /no longer exists/);
});

test("a pclaude agent writes in its worktree, not in the checkout", async () => {
    sandbox.api.on((request) => request.userTexts.some((text) => text.includes("Create made.txt")), (request) => {
        const folder = join(sandbox.home, "worktrees");
        const id = readdirSync(folder).find((name) => JSON.stringify(request.body.system).includes(name));
        assert.ok(id, "the agent is told about its worktree");
        return request.afterTool ? { text: "Done" } : { tools: [{ name: "Write", input: { file_path: join(folder, id, "made.txt"), content: "made\n" } }] };
    });
    const { id } = await finished(["--worktree", "--permission-mode", "acceptEdits", "Create made.txt"]);
    assert.equal(existsSync(join(sandbox.work, "made.txt")), false);
    assert.equal((await sandbox.run(["apply", id])).code, 0);
    assert.equal(read("made.txt"), "made\n");
});

test("a start that is refused leaves no agent, worktree or branch", async () => {
    const count = (folder: string): number => readdirSync(join(sandbox.home, folder)).length;
    const before = [count("agents"), count("worktrees"), git("branch", "--list")];
    const { code, stderr } = await sandbox.run(["start", "--worktree", "Task"], { env: { PCLAUDE_LEVEL: "5" } });
    assert.equal(code, 1);
    assert.match(stderr, /max-depth/);
    assert.deepEqual([count("agents"), count("worktrees"), git("branch", "--list")], before);
});

import { root } from "../support/env.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const globalConfig = join(root, "gitconfig");
writeFileSync(globalConfig, "[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n");
process.env.GIT_CONFIG_GLOBAL = globalConfig;
process.env.GIT_CONFIG_NOSYSTEM = "1";

const { pendingUpdate, updateInstall } = await import("../../src/core/update.js");

function git(cwd: string, ...args: string[]): string {
    return execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }).trim();
}

let count = 0;
/** A published repository and an install cloned from it, `behind` commits late. */
function install(behind: number): { origin: string; clone: string } {
    const name = `r${++count}`;
    const origin = join(root, `${name}-origin`);
    const clone = join(root, `${name}-install`);
    git(root, "init", "-q", origin);
    for (let n = 0; n <= behind; n++) {
        writeFileSync(join(origin, "version.txt"), `${n}\n`);
        git(origin, "add", "-A");
        git(origin, "commit", "-qm", `v${n}`);
    }
    git(root, "clone", "-q", origin, clone);
    if (behind > 0) git(clone, "reset", "-q", "--hard", `HEAD~${behind}`);
    return { origin, clone };
}

test("update fast-forwards the install to its upstream and rebuilds it", async () => {
    const { clone } = install(2);
    let built = "";
    const outcome = await updateInstall(clone, (dir) => void (built = dir));
    assert.deepEqual(outcome, { updated: true, commits: 2 });
    assert.equal(built, clone);
    assert.equal(readFileSync(join(clone, "version.txt"), "utf8"), "2\n");
});

test("an install that is up to date is left alone", async () => {
    const { clone } = install(0);
    const outcome = await updateInstall(clone, () => assert.fail("nothing to build"));
    assert.deepEqual(outcome, { updated: false });
});

test("local changes stop the update before anything moves", async () => {
    const { clone } = install(1);
    writeFileSync(join(clone, "version.txt"), "edited\n");
    await assert.rejects(updateInstall(clone, () => assert.fail("nothing to build")), /local changes/);
    assert.equal(readFileSync(join(clone, "version.txt"), "utf8"), "edited\n");
});

test("an install with commits of its own is not merged", async () => {
    const { clone } = install(1);
    writeFileSync(join(clone, "mine.txt"), "mine\n");
    git(clone, "add", "-A");
    git(clone, "commit", "-qm", "mine");
    await assert.rejects(updateInstall(clone, () => assert.fail("nothing to build")), /commits of its own/);
    assert.ok(existsSync(join(clone, "mine.txt")));
});

/** Squashes the published history into one new commit, as a force push does. */
function rewrite(origin: string): void {
    writeFileSync(join(origin, "version.txt"), "rewritten\n");
    git(origin, "checkout", "-q", "--orphan", "squashed");
    git(origin, "add", "-A");
    git(origin, "commit", "-qm", "squashed");
    git(origin, "branch", "-M", "main");
}

for (const [title, before] of [
    ["", async () => undefined],
    [", after the daily check", async (clone: string) => assert.equal(await pendingUpdate(clone), 1)],
    [", after a fetch by hand", async (clone: string) => git(clone, "fetch", "-q")],
] as const) {
    test(`a rewritten history is followed${title}, and the next updates work too`, async () => {
        const { origin, clone } = install(0);
        for (let round = 0; round < 2; round++) {
            rewrite(origin);
            writeFileSync(join(origin, "version.txt"), `rewritten ${round}\n`);
            git(origin, "commit", "-q", "--amend", "-am", `squashed ${round}`);
            if (round === 0) await before(clone);
            assert.deepEqual(await updateInstall(clone, () => undefined), { updated: true, commits: 1 });
            assert.equal(readFileSync(join(clone, "version.txt"), "utf8"), `rewritten ${round}\n`);
        }
        assert.equal(git(clone, "status", "--porcelain", "--branch"), "## main...origin/main");
    });
}

test("commits of its own are kept when the history was rewritten, and no update is announced", async () => {
    const { origin, clone } = install(0);
    writeFileSync(join(clone, "mine.txt"), "mine\n");
    git(clone, "add", "-A");
    git(clone, "commit", "-qm", "mine");
    rewrite(origin);
    assert.equal(await pendingUpdate(clone), 0);
    await assert.rejects(updateInstall(clone, () => assert.fail("nothing to build")), /commits of its own/);
    assert.ok(existsSync(join(clone, "mine.txt")));
});

test("a failed build puts the previous version back, and the update can be tried again", async () => {
    const { clone } = install(1);
    await assert.rejects(
        updateInstall(clone, () => {
            throw new Error("npm failed");
        }),
        /npm failed.*previous version was put back/,
    );
    assert.equal(readFileSync(join(clone, "version.txt"), "utf8"), "0\n");
    assert.deepEqual(await updateInstall(clone, () => undefined), { updated: true, commits: 1 });
});

test("an untracked file in the way is not overwritten", async () => {
    const { origin, clone } = install(0);
    writeFileSync(join(origin, "notes.txt"), "published\n");
    git(origin, "add", "-A");
    git(origin, "commit", "-qm", "notes");
    writeFileSync(join(clone, "notes.txt"), "private\n");
    await assert.rejects(updateInstall(clone, () => assert.fail("nothing to build")), /notes\.txt/);
    assert.equal(readFileSync(join(clone, "notes.txt"), "utf8"), "private\n");
});

test("a folder that is not a clone cannot be updated, and has no pending update", async () => {
    await assert.rejects(updateInstall(root), /not a git clone/);
    assert.equal(await pendingUpdate(root), 0);
});

test("the pending update is remembered for a day instead of fetching at each start", async () => {
    const { origin, clone } = install(1);
    assert.equal(await pendingUpdate(clone), 1);
    writeFileSync(join(origin, "version.txt"), "later\n");
    git(origin, "commit", "-qam", "later");
    assert.equal(await pendingUpdate(clone), 1, "the remote is not looked at again the same day");
});

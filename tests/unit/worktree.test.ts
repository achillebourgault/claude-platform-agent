import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, it } from "node:test";
import type { WorktreeInfo } from "../../src/agents/types.js";

const root = mkdtempSync(join(tmpdir(), "pclaude-wt-test-"));
const globalConfig = join(root, "gitconfig");
writeFileSync(globalConfig, "[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n");
process.env.PCLAUDE_HOME = join(root, "home");
process.env.GIT_CONFIG_GLOBAL = globalConfig;
process.env.GIT_CONFIG_NOSYSTEM = "1";

const wt = { ...(await import("../../src/agents/worktree/worktree.js")), ...(await import("../../src/agents/worktree/apply.js")) };

let counter = 0;
const nextId = (): string => `t${++counter}abc`.slice(0, 5);

function git(cwd: string, ...args: string[]): string {
    return execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function write(base: string, file: string, content: string | Buffer): void {
    const path = join(base, file);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, content);
}

const read = (base: string, file: string): string => readFileSync(join(base, file), "utf8");

function newRepo(files: Record<string, string> = { "a.txt": "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n" }, settings: string[][] = []): string {
    const repo = join(root, `repo${++counter}`);
    mkdirSync(repo);
    git(repo, "init", "-q");
    for (const [key, value] of settings) git(repo, "config", key!, value!);
    for (const [file, content] of Object.entries(files)) write(repo, file, content);
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "initial");
    return repo;
}

function start(repo: string, sub = ""): { id: string; info: WorktreeInfo; cwd: string } {
    const id = nextId();
    const { info, cwd } = wt.createWorktree(id, join(repo, sub));
    return { id, info, cwd };
}

before(() => mkdirSync(process.env.PCLAUDE_HOME!, { recursive: true }));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

describe("createWorktree", () => {
    it("creates the branch and the folder, from the current commit", () => {
        const repo = newRepo();
        const { id, info, cwd } = start(repo);
        assert.equal(info.branch, `pclaude/${id}`);
        assert.equal(info.base, git(repo, "rev-parse", "HEAD"));
        assert.equal(cwd, info.path);
        assert.equal(read(info.path, "a.txt").replace(/\r/g, ""), read(repo, "a.txt").replace(/\r/g, ""));
        assert.equal(git(repo, "rev-parse", info.branch), info.base);
    });

    it("keeps the subfolder of --cwd", () => {
        const repo = newRepo({ "pkg/lib/x.txt": "x\n", "top.txt": "t\n" });
        const { info, cwd } = start(repo, join("pkg", "lib"));
        assert.equal(cwd, join(info.path, "pkg", "lib"));
        assert.ok(existsSync(join(cwd, "x.txt")));
    });

    it("refuses a folder outside any repository, creating nothing", () => {
        const plain = join(root, "plain");
        mkdirSync(plain);
        assert.throws(() => wt.createWorktree("zzzzz", plain), /not inside a git repository/);
        assert.equal(existsSync(join(wt.WORKTREES_DIR, "zzzzz")), false);
    });

    it("refuses a repository without commit", () => {
        const empty = join(root, "empty");
        mkdirSync(empty);
        git(empty, "init", "-q");
        assert.throws(() => wt.createWorktree("yyyyy", empty), /no commit yet/);
        assert.equal(existsSync(join(wt.WORKTREES_DIR, "yyyyy")), false);
        assert.equal(git(empty, "branch", "--list"), "");
    });

    it("works from inside another agent's worktree", () => {
        const repo = newRepo();
        const parent = start(repo);
        const child = start(parent.info.path);
        assert.equal(child.info.repo, parent.info.path);
        write(child.info.path, "a.txt", "child\n");
        assert.equal(wt.applyChanges(child.id, child.info, false).kind, "applied");
        assert.equal(read(parent.info.path, "a.txt"), "child\n");
        assert.equal(wt.pendingFiles(parent.id, parent.info), 1);
        wt.removeWorktree(parent.id, parent.info);
        wt.removeWorktree(child.id, child.info);
        assert.equal(git(repo, "branch", "--list", "pclaude/*"), "");
    });
});

describe("uncommittedFiles", () => {
    it("counts changes and untracked files", () => {
        const repo = newRepo();
        assert.equal(wt.uncommittedFiles(repo), 0);
        write(repo, "a.txt", "changed\n");
        write(repo, "new.txt", "n\n");
        assert.equal(wt.uncommittedFiles(repo), 2);
    });
});

describe("what the agent changed", () => {
    it("sees commits, edits, new files, deletions and binaries, but not ignored files, and leaves the worktree alone", () => {
        const repo = newRepo({ "a.txt": "1\n2\n3\n", "gone.txt": "bye\n", "keep.txt": "k\n", ".gitignore": "node_modules/\n" });
        const { id, info } = start(repo);
        write(info.path, "a.txt", "1\n2\n3\n4\n");
        git(info.path, "commit", "-qam", "agent commit");
        write(info.path, "keep.txt", "k2\nk3\n");
        write(info.path, "new file é.txt", "x\n");
        write(info.path, "img.bin", Buffer.from([0, 1, 2, 3, 255]));
        write(info.path, "node_modules/dep/index.js", "ignored\n");
        rmSync(join(info.path, "gone.txt"));
        const before = git(info.path, "status", "--porcelain");
        const indexBefore = readFileSync(join(git(info.path, "rev-parse", "--absolute-git-dir"), "index"));
        const summary = wt.summarize(id, info);
        assert.equal(summary.files, 5);
        assert.equal(summary.added, 1 + 2 + 1);
        assert.equal(summary.removed, 1 + 1);
        assert.equal(summary.pending, true);
        assert.equal(git(info.path, "status", "--porcelain"), before);
        assert.ok(readFileSync(join(git(info.path, "rev-parse", "--absolute-git-dir"), "index")).equals(indexBefore));
        assert.equal(git(info.path, "diff", "--cached", "--name-only"), "");
    });

    it("reports no changes for an untouched worktree", () => {
        const repo = newRepo();
        const { id, info } = start(repo);
        assert.deepEqual(wt.summarize(id, info), { files: 0, added: 0, removed: 0, pending: false });
        assert.equal(wt.applyChanges(id, info, false).kind, "nothing");
        assert.match(wt.summaryLine(id, info), /no changes/);
    });
});

describe("applyChanges", () => {
    it("puts the changes in the checkout as uncommitted changes, without staging or committing", () => {
        const repo = newRepo({ "a.txt": "1\n2\n3\n", "gone.txt": "bye\n", "my dir/é.txt": "old\n" });
        const head = git(repo, "rev-parse", "HEAD");
        const { id, info } = start(repo);
        write(info.path, "a.txt", "1\n2\n3\n4\n");
        write(info.path, "my dir/é.txt", "new\n");
        write(info.path, "added/deep/x.txt", "x\n");
        rmSync(join(info.path, "gone.txt"));
        const result = wt.applyChanges(id, info, false);
        assert.deepEqual(result, { kind: "applied", files: 4, merged: [], conflicts: [] });
        assert.equal(read(repo, "a.txt").replace(/\r/g, ""), "1\n2\n3\n4\n");
        assert.equal(read(repo, "my dir/é.txt").replace(/\r/g, ""), "new\n");
        assert.ok(existsSync(join(repo, "added", "deep", "x.txt")));
        assert.ok(!existsSync(join(repo, "gone.txt")));
        assert.equal(git(repo, "rev-parse", "HEAD"), head);
        assert.equal(git(repo, "diff", "--cached", "--name-only"), "");
        assert.equal(git(repo, "branch", "--show-current"), "main");
        assert.equal(wt.summarize(id, info).pending, false);
    });

    it("brings only what is new when applied again", () => {
        const repo = newRepo({ "a.txt": "1\n2\n3\n" });
        const { id, info } = start(repo);
        write(info.path, "a.txt", "1\n2\n3\n4\n");
        write(info.path, "b.txt", "b\n");
        assert.equal(wt.applyChanges(id, info, false).kind, "applied");
        assert.equal(wt.applyChanges(id, info, false).kind, "nothing");
        write(info.path, "a.txt", "1\n2\n3\n4\n5\n");
        const second = wt.applyChanges(id, info, false);
        assert.deepEqual(second, { kind: "applied", files: 1, merged: [], conflicts: [] });
        assert.equal(read(repo, "a.txt").replace(/\r/g, ""), "1\n2\n3\n4\n5\n");
        assert.equal(wt.pendingFiles(id, info), 0);
    });

    it("refuses as a whole and lists the conflicting files, touching nothing", () => {
        const repo = newRepo({ "a.txt": "1\n2\n3\n", "b.txt": "b\n" });
        const { id, info } = start(repo);
        write(info.path, "a.txt", "1\nagent\n3\n");
        write(info.path, "b.txt", "b2\n");
        write(info.path, "c.txt", "c\n");
        write(repo, "a.txt", "1\nuser\n3\n");
        const result = wt.applyChanges(id, info, false);
        assert.deepEqual(result, { kind: "refused", conflicts: ["a.txt"] });
        assert.equal(read(repo, "a.txt").replace(/\r/g, ""), "1\nuser\n3\n");
        assert.equal(read(repo, "b.txt").replace(/\r/g, ""), "b\n");
        assert.ok(!existsSync(join(repo, "c.txt")));
        assert.equal(wt.pendingFiles(id, info), 3);
    });

    it("with --3way applies the rest and leaves conflict markers where needed", () => {
        const repo = newRepo({ "a.txt": "1\n2\n3\n", "b.txt": "b\n", "m.txt": "a\nb\nc\nd\ne\nf\ng\nh\ni\nj\n" });
        const { id, info } = start(repo);
        write(info.path, "a.txt", "1\nagent\n3\n");
        write(info.path, "b.txt", "b2\n");
        write(info.path, "m.txt", "a\nb\nc\nd\ne\nf\ng\nh\ni\nJ-agent\n");
        write(repo, "a.txt", "1\nuser\n3\n");
        write(repo, "m.txt", "A-user\nb\nc\nd\ne\nf\ng\nh\ni\nj\n");
        const result = wt.applyChanges(id, info, true);
        assert.equal(result.kind, "applied");
        assert.deepEqual(result.kind === "applied" && result.conflicts, ["a.txt"]);
        const text = read(repo, "a.txt").replace(/\r/g, "");
        assert.match(text, /<<<<<<< here\nuser\n=======\nagent\n>>>>>>> agent /);
        assert.equal(read(repo, "b.txt").replace(/\r/g, ""), "b2\n");
        assert.equal(read(repo, "m.txt").replace(/\r/g, ""), "A-user\nb\nc\nd\ne\nf\ng\nh\ni\nJ-agent\n");
        assert.equal(wt.pendingFiles(id, info), 0);
        assert.equal(git(repo, "diff", "--cached", "--name-only"), "");
    });

    it("sees an edit made right after the start that keeps the size of the file", () => {
        const repo = newRepo({ "a.txt": "one\n" }, [["core.trustctime", "false"]]);
        const { id, info } = start(repo);
        const file = join(info.path, "a.txt");
        const index = git(info.path, "rev-parse", "--git-path", "index").trim();
        const sameMoment = new Date(Math.floor(Date.now() / 1000) * 1000 - 5000);
        utimesSync(file, sameMoment, sameMoment);
        git(info.path, "update-index", "--refresh");
        utimesSync(resolve(info.path, index), sameMoment, sameMoment);
        writeFileSync(file, "two\n");
        utimesSync(file, sameMoment, sameMoment);
        assert.equal(wt.summarize(id, info).files, 1);
    });

    it("works with core.autocrlf true, without line-ending noise", () => {
        const repo = newRepo({ "w.txt": "l1\nl2\nl3\nl4\nl5\nl6\nl7\n" }, [["core.autocrlf", "true"]]);
        rmSync(join(repo, "w.txt"));
        git(repo, "checkout", "--", "w.txt");
        assert.ok(readFileSync(join(repo, "w.txt"), "utf8").includes("\r\n"));
        const { id, info } = start(repo);
        const text = readFileSync(join(info.path, "w.txt"), "utf8");
        assert.ok(text.includes("\r\n"));
        writeFileSync(join(info.path, "w.txt"), text.replace("l6", "L6"));
        write(info.path, "n.txt", "fresh\r\nfile\r\n");
        const summary = wt.summarize(id, info);
        assert.deepEqual([summary.files, summary.added, summary.removed], [2, 3, 1]);
        write(repo, "w.txt", readFileSync(join(repo, "w.txt"), "utf8").replace("l1", "L1"));
        assert.deepEqual(wt.applyChanges(id, info, false), { kind: "applied", files: 2, merged: [], conflicts: [] });
        const applied = readFileSync(join(repo, "w.txt"), "utf8");
        assert.match(applied, /L1\r\nl2/);
        assert.match(applied, /L6\r\nl7\r\n/);
        assert.equal(git(repo, "diff", "--numstat").split("\n")[0], "2\t2\tw.txt");
    });

    it("keeps executable bits", { skip: process.platform === "win32" }, () => {
        const repo = newRepo({ "run.sh": "echo hi\n" });
        const { id, info } = start(repo);
        chmodSync(join(info.path, "run.sh"), 0o755);
        write(info.path, "tool.sh", "echo tool\n");
        chmodSync(join(info.path, "tool.sh"), 0o755);
        assert.equal(wt.applyChanges(id, info, false).kind, "applied");
        assert.ok(statSync(join(repo, "run.sh")).mode & 0o100);
        assert.ok(statSync(join(repo, "tool.sh")).mode & 0o100);
    });

    it("carries binary files", () => {
        const repo = newRepo();
        const { id, info } = start(repo);
        const bytes = Buffer.from([0, 255, 1, 254, 2, 0, 10, 13]);
        write(info.path, "data.bin", bytes);
        assert.equal(wt.applyChanges(id, info, false).kind, "applied");
        assert.ok(readFileSync(join(repo, "data.bin")).equals(bytes));
    });

    it("copes with a submodule without crashing", () => {
        const inner = newRepo({ "i.txt": "i\n" });
        const repo = newRepo();
        git(repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", inner, "vendor/inner");
        git(repo, "commit", "-qm", "submodule");
        const { id, info } = start(repo);
        write(info.path, "a.txt", "changed\n");
        assert.equal(wt.summarize(id, info).files, 1);
        assert.equal(wt.applyChanges(id, info, false).kind, "applied");
    });

    it("handles a file that becomes a symbolic link, and names that start with a space", () => {
        const repo = newRepo({ "link": "plain\n", "other.txt": "o\n" });
        const { id, info } = start(repo);
        write(info.path, "target", "other.txt");
        const blob = git(info.path, "hash-object", "-w", "target");
        rmSync(join(info.path, "target"));
        git(info.path, "update-index", "--cacheinfo", `120000,${blob},link`);
        git(info.path, "commit", "-qm", "link");
        git(info.path, "checkout", "-q", "--", "link");
        write(info.path, " spaced.txt", "s\n");
        const result = wt.applyChanges(id, info, false);
        assert.deepEqual(result, { kind: "applied", files: 2, merged: [], conflicts: [] });
        assert.equal(read(repo, " spaced.txt").trim(), "s");
        assert.notEqual(read(repo, "link").trim(), "plain");
    });
});

describe("removal", () => {
    it("leaves the user's other worktrees registered, even when their folder is offline", () => {
        const repo = newRepo();
        const offline = join(root, "offline");
        git(repo, "worktree", "add", "-q", "--detach", offline);
        rmSync(offline, { recursive: true, force: true });
        const { id, info } = start(repo);
        wt.removeWorktree(id, info);
        const list = git(repo, "worktree", "list", "--porcelain");
        assert.match(list, /offline/);
        assert.doesNotMatch(list, new RegExp(id));
    });

    it("removes the worktree, its branch and its applied marker", () => {
        const repo = newRepo();
        const { id, info } = start(repo);
        write(info.path, "a.txt", "x\n");
        wt.applyChanges(id, info, false);
        wt.removeWorktree(id, info);
        assert.equal(existsSync(info.path), false);
        assert.equal(git(repo, "branch", "--list", info.branch), "");
        assert.equal(git(repo, "worktree", "list", "--porcelain").includes(info.path.replace(/\\/g, "/")), false);
        assert.equal(git(repo, "for-each-ref", "refs/pclaude"), "");
        wt.removeWorktree(id, info);
    });

    it("refuses a path that is not a pclaude worktree", () => {
        const repo = newRepo();
        assert.throws(() => wt.removeWorktree("abcde", { repo, base: "x", branch: "pclaude/abcde", path: repo }), /not a pclaude worktree/);
        assert.ok(existsSync(repo));
    });

    it("retireWorktree keeps unapplied changes and removes the rest", () => {
        const repo = newRepo();
        const { id, info } = start(repo);
        write(info.path, "a.txt", "x\n");
        assert.equal(wt.retireWorktree(id, info), false);
        assert.ok(existsSync(info.path));
        wt.applyChanges(id, info, false);
        assert.equal(wt.retireWorktree(id, info), true);
        assert.equal(existsSync(info.path), false);
        assert.equal(git(repo, "branch", "--list", info.branch), "");
    });

    it("sees the commits of a worktree whose folder is gone", () => {
        const repo = newRepo();
        const { id, info } = start(repo);
        write(info.path, "a.txt", "committed\n");
        git(info.path, "commit", "-qam", "work");
        rmSync(info.path, { recursive: true, force: true });
        assert.equal(wt.pendingFiles(id, info), 1);
        assert.equal(wt.retireWorktree(id, info), false);
        git(repo, "worktree", "prune");
        assert.equal(wt.pendingFiles(id, info), 1);
    });
});

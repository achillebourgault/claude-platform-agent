import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { PCLAUDE_HOME } from "../../core/config/settings.js";
import { errorText, plural } from "../../core/format.js";
import { ask, git, run, runList, runText } from "./git.js";
import type { WorktreeInfo } from "../types.js";

export const WORKTREES_DIR = join(PCLAUDE_HOME, "worktrees");

/** Points at what the user has already applied. */
export const appliedRef = (id: string): string => `refs/pclaude/applied/${id}`;

export function worktreeOf(spec: { id: string; worktree?: WorktreeInfo }): WorktreeInfo {
    if (!spec.worktree) throw new Error(`Agent ${spec.id} has no worktree: it was not started with --worktree.`);
    return spec.worktree;
}

export function worktreeExists(info: WorktreeInfo): boolean {
    return existsSync(info.path);
}

/** What the agent is told about its situation. */
export function worktreeNotice(info: WorktreeInfo): string {
    return `# Your worktree
You work in a separate git worktree of ${info.repo}, on branch ${info.branch}, created from commit ${info.base.slice(0, 7)}. It does not contain the uncommitted changes of the user's checkout, nor ignored files such as node_modules.
Your changes, committed or not, are collected automatically for the user to review and apply. Do not merge, push, or switch branches.`;
}

/** Number of changed or untracked files in a checkout. */
export function uncommittedFiles(repo: string): number {
    return runList(repo, ["status", "--porcelain", "-z", "--no-renames", "--untracked-files=normal"]).length;
}

/** Creates the worktree, or throws before anything exists. `cwd` is mapped to the same subfolder inside it. */
export function createWorktree(id: string, cwd: string): { info: WorktreeInfo; cwd: string } {
    const located = ask(cwd, ["rev-parse", "--show-toplevel", "--show-prefix"]);
    if (located === undefined) throw new Error(`${cwd} is not inside a git repository. Run git init and commit first, or start the agent without --worktree.`);
    const [top = "", prefix = ""] = located.split("\n").map((entry) => entry.trim());
    const base = ask(top, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
    if (!base) throw new Error(`The repository ${top} has no commit yet. Make one first, or start the agent without --worktree.`);
    const info: WorktreeInfo = { repo: resolve(top), base, branch: `pclaude/${id}`, path: join(WORKTREES_DIR, id) };
    mkdirSync(WORKTREES_DIR, { recursive: true, mode: 0o700 });
    const added = git(info.repo, ["worktree", "add", "--quiet", "-b", info.branch, info.path, info.base]);
    if (added.code !== 0) {
        removeWorktree(id, info);
        throw new Error(`git could not create the worktree: ${added.stderr}`);
    }
    const inside = join(info.path, prefix);
    mkdirSync(inside, { recursive: true });
    return { info, cwd: resolve(inside) };
}

/** The .git folder of the repository, where the branch and the worktree's registration live; undefined when it is gone. */
function gitFolder(info: WorktreeInfo): string | undefined {
    const from = [info.path, info.repo].find(existsSync);
    const folder = from && ask(from, ["rev-parse", "--git-common-dir"]);
    return folder && resolve(from, folder);
}

/** Idempotent. */
export function removeWorktree(id: string, info: WorktreeInfo): void {
    if (basename(info.path) !== id || basename(dirname(resolve(info.path))) !== basename(WORKTREES_DIR)) {
        throw new Error(`Refusing to remove ${info.path}: it is not a pclaude worktree.`);
    }
    const folder = gitFolder(info);
    try {
        rmSync(info.path, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
    } catch (error) {
        throw new Error(`Cannot remove ${info.path} (${errorText(error)}). A program may be using it: close it, then run the command again.`);
    }
    if (!folder) return;
    git(folder, ["worktree", "remove", "--force", info.path]); // not prune: it would also forget the user's own worktrees that are offline
    if (ask(folder, ["show-ref", "--verify", `refs/heads/${info.branch}`])) run(folder, ["branch", "-D", info.branch]);
    git(folder, ["update-ref", "-d", appliedRef(id)]);
}

/** The tree of everything in the worktree, without touching its index: a copy of the index is updated instead. */
function snapshot(path: string): string {
    const scratch = mkdtempSync(join(tmpdir(), "pclaude-index-"));
    const index = join(scratch, "index");
    try {
        const own = resolve(path, runText(path, ["rev-parse", "--git-path", "index"]));
        if (existsSync(own)) {
            copyFileSync(own, index);
            // git rereads the files modified since the index was written: with the date of the copy, it would miss recent edits that keep the size
            const written = Math.floor(statSync(own).mtimeMs / 1000);
            utimesSync(index, written, written);
        }
        run(path, ["add", "--all"], { index });
        return runText(path, ["write-tree"], { index });
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
}

/** The states of the agent's work, as git trees. */
interface Trees {
    /** Where git can be asked about them: the worktree, or the repository's .git folder once the worktree is gone. */
    home: string;
    origin: string;
    /** What the user already has: the last applied state, else the origin. */
    applied: string;
    /** Without the worktree's folder, only what the agent committed. */
    current: string;
}

function treesOf(id: string, info: WorktreeInfo): Trees | undefined {
    const home = existsSync(info.path) ? info.path : gitFolder(info);
    if (!home) return undefined;
    const treeOf = (revision: string): string | undefined => ask(home, ["rev-parse", "--verify", "--quiet", `${revision}^{tree}`]);
    const current = home === info.path ? snapshot(home) : treeOf(`refs/heads/${info.branch}`);
    if (!current) return undefined;
    const origin = treeOf(info.base);
    if (!origin) throw new Error(`The base commit ${info.base} of ${info.branch} is gone from the repository.`);
    return { home, origin, applied: treeOf(appliedRef(id)) ?? origin, current };
}

/** For the commands that make no sense once the worktree is discarded. */
export function liveTrees(id: string, info: WorktreeInfo): Trees {
    const trees = existsSync(info.path) ? treesOf(id, info) : undefined;
    if (!trees) throw new Error(`The worktree of agent ${id} no longer exists (discarded or removed).`);
    return trees;
}

interface ChangeSummary {
    files: number;
    added: number;
    removed: number;
    /** Changes the user has not applied yet. */
    pending: boolean;
}

/** Totals since the base commit, and whether anything is left to apply. */
export function summarize(id: string, info: WorktreeInfo): ChangeSummary {
    const trees = treesOf(id, info);
    const summary = { files: 0, added: 0, removed: 0, pending: trees !== undefined && trees.current !== trees.applied };
    for (const entry of trees ? runList(trees.home, ["diff", "--numstat", "-z", "--no-renames", trees.origin, trees.current]) : []) {
        const [plus, minus] = entry.split("\t");
        summary.files++;
        summary.added += Number(plus) || 0; // "-" for a binary file
        summary.removed += Number(minus) || 0;
    }
    return summary;
}

/** How many files the user has not applied yet. */
export function pendingFiles(id: string, info: WorktreeInfo): number {
    const trees = treesOf(id, info);
    return trees ? runList(trees.home, ["diff", "--name-only", "-z", "--no-renames", "--no-ext-diff", trees.applied, trees.current]).length : 0;
}

/** The one-line account that `wait` gives of a finished agent. */
export function summaryLine(id: string, info: WorktreeInfo): string {
    if (!existsSync(info.path)) return "worktree discarded";
    const { files, added, removed, pending } = summarize(id, info);
    if (files === 0) return "worktree: no changes";
    const count = `${plural(files, "file")} changed, +${added} -${removed}`;
    return pending ? `worktree: ${count}. See them: pclaude diff ${id}  Apply them: pclaude apply ${id}` : `worktree: ${count}, all applied`;
}

/** Runs git's own diff, so that the colors and the format are the user's. Returns its exit code. */
export function showDiff(id: string, info: WorktreeInfo, options: { stat: boolean; color: boolean }): number {
    const { origin, current } = liveTrees(id, info);
    if (origin === current) {
        process.stderr.write("No changes.\n");
        return 0;
    }
    const args = ["--no-pager", "diff", options.color ? "--color=always" : "--color=never", "--no-ext-diff", ...(options.stat ? ["--stat"] : [])];
    return git(info.path, [...args, origin, current], { stdio: "inherit" }).code;
}

/**
 * For the 30-day cleanup: removes the worktree unless it holds changes that were not applied.
 * Returns whether it is gone. Anything git cannot tell is kept.
 */
export function retireWorktree(id: string, info: WorktreeInfo): boolean {
    try {
        if (pendingFiles(id, info) > 0) return false;
        removeWorktree(id, info);
        return true;
    } catch {
        return false;
    }
}

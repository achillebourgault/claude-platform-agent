import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import spawn from "cross-spawn";
import { PCLAUDE_HOME } from "./config/settings.js";
import { errorText } from "./format.js";

/** The clone pclaude runs from (this file is src/core or dist/core). */
export const INSTALL_ROOT = resolve(fileURLToPath(new URL("../../", import.meta.url)));

const CHECK_FILE = join(PCLAUDE_HOME, "update.json");
const CHECK_EVERY_MS = 24 * 60 * 60 * 1000;
/** The daily check gives up quickly; an update the user asked for may take longer. */
const CHECK_TIMEOUT_MS = 15_000;
const UPDATE_TIMEOUT_MS = 5 * 60_000;

const run = promisify(execFile);

async function git(root: string, args: string[], timeout = CHECK_TIMEOUT_MS): Promise<string> {
    const { stdout } = await run("git", args, { cwd: root, timeout, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }, windowsHide: true });
    return stdout.trim();
}

const succeeds = (command: Promise<string>): Promise<boolean> => command.then(() => true, () => false);

const isClone = (root: string): boolean => existsSync(join(root, ".git"));

interface Remote {
    branch: string;
    /** The remote-tracking ref: what the remote had when this install was last updated. */
    tracking: string;
    /** The newest commit of the remote. */
    latest: string;
    /** How many commits it has that the install does not. */
    behind: number;
}

/** Downloads the newest commit, without moving the tracking ref: it tells which commits came from the remote. */
async function lookAtRemote(root: string, timeout?: number): Promise<Remote> {
    const branch = await git(root, ["symbolic-ref", "--short", "HEAD"]);
    const tracking = await git(root, ["rev-parse", "--symbolic-full-name", "@{upstream}"]);
    const remote = await git(root, ["config", `branch.${branch}.remote`]);
    const source = await git(root, ["config", `branch.${branch}.merge`]);
    await git(root, ["fetch", "--quiet", "--refmap=", remote, source], timeout);
    const latest = await git(root, ["rev-parse", "FETCH_HEAD"]);
    return { branch, tracking, latest, behind: Number(await git(root, ["rev-list", "--count", `HEAD..${latest}`])) };
}

/** True when every commit of the install came from the remote, even if the remote has rewritten its history since. */
async function isPublished(root: string, { tracking, latest }: Remote): Promise<boolean> {
    for (const ref of [latest, tracking]) if (await succeeds(git(root, ["merge-base", "--is-ancestor", "HEAD", ref]))) return true;
    // a "git fetch" by hand moved the tracking ref: its reflog still has the older values
    const forkPoint = await git(root, ["merge-base", "--fork-point", tracking, "HEAD"]).catch(() => "");
    return forkPoint !== "" && forkPoint === (await git(root, ["rev-parse", "HEAD"]));
}

interface CheckState {
    root: string;
    checkedAt: number;
    behind: number;
}

/** The last check of this install. */
function readState(root: string): CheckState | undefined {
    try {
        const state = JSON.parse(readFileSync(CHECK_FILE, "utf8")) as CheckState;
        return state.root === root ? state : undefined;
    } catch {
        return undefined;
    }
}

function saveState(root: string, behind: number): void {
    mkdirSync(dirname(CHECK_FILE), { recursive: true });
    writeFileSync(CHECK_FILE, JSON.stringify({ root, checkedAt: Date.now(), behind } satisfies CheckState));
}

/**
 * How many commits a newer pclaude has, looking at the remote at most once a day. 0 when it cannot tell (not a clone,
 * offline, no upstream branch) or when the install has commits of its own.
 */
export async function pendingUpdate(root = INSTALL_ROOT): Promise<number> {
    if (!isClone(root)) return 0;
    const state = readState(root);
    if (state && Date.now() - state.checkedAt < CHECK_EVERY_MS) return state.behind;
    try {
        const remote = await lookAtRemote(root);
        const behind = (await isPublished(root, remote)) ? remote.behind : 0;
        saveState(root, behind);
        return behind;
    } catch {
        return 0;
    }
}

/** Installs the dependencies and builds, as `npm run setup` does. */
export function buildInstall(root: string): void {
    for (const args of [["install", "--no-audit", "--no-fund"], ["run", "build"]]) {
        const result = spawn.sync("npm", args, { cwd: root, stdio: "inherit" });
        if (result.status !== 0) throw new Error(`"npm ${args.join(" ")}" failed in ${root}`);
    }
}

export type UpdateOutcome = { updated: false } | { updated: true; commits: number };

/**
 * Brings the clone to the latest commit of its upstream branch, then rebuilds it. A rewritten history is followed too:
 * only work that exists nowhere else stops the update. When the build fails, the previous version is put back.
 */
export async function updateInstall(root = INSTALL_ROOT, build = buildInstall): Promise<UpdateOutcome> {
    if (!isClone(root)) throw new Error(`${root} is not a git clone: update pclaude the way you installed it.`);
    const remote = await lookAtRemote(root, UPDATE_TIMEOUT_MS);
    if (remote.behind === 0) {
        saveState(root, 0);
        return { updated: false };
    }
    if (await git(root, ["status", "--porcelain", "--untracked-files=no"])) {
        throw new Error(`${root} has local changes: commit or stash them, then run pclaude update again.`);
    }
    if (!(await isPublished(root, remote))) {
        throw new Error(`${root} has commits of its own: merge the upstream branch yourself, then run npm run setup.`);
    }
    const previous = await git(root, ["rev-parse", "HEAD"]);
    // unlike "reset --hard", this refuses to overwrite an untracked file
    const moveTo = (commit: string): Promise<string> => git(root, ["checkout", "--quiet", "-B", remote.branch, commit]);
    await moveTo(remote.latest);
    try {
        build(root);
    } catch (error) {
        await moveTo(previous);
        throw new Error(`${errorText(error)}. The previous version was put back: run pclaude update to try again.`);
    }
    await git(root, ["update-ref", remote.tracking, remote.latest]);
    saveState(root, 0);
    return { updated: true, commits: remote.behind };
}

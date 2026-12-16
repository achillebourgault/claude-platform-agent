import { spawnSync, type SpawnSyncOptions } from "node:child_process";
import { existsSync } from "node:fs";

/** Variables that would send git to another repository when pclaude itself runs inside a hook. */
const INHERITED = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX"];

/** These make results independent of the user's configuration: long paths, raw file names, no line-ending refusals, no daemon. */
const SETTINGS = ["core.longpaths=true", "core.quotepath=false", "core.safecrlf=false", "core.fsmonitor=false"].flatMap((s) => ["-c", s]);

interface GitResult {
    code: number;
    stdout: Buffer;
    stderr: string;
}

interface GitOptions {
    input?: Buffer;
    /** An index to use in place of the checkout's own. */
    index?: string;
    /** "inherit" shows the output to the user instead of returning it. */
    stdio?: SpawnSyncOptions["stdio"];
}

/** Runs git and returns its outcome, whatever it is. */
export function git(cwd: string, args: string[], { input, index, stdio }: GitOptions = {}): GitResult {
    if (!existsSync(cwd)) throw new Error(`Folder not found: ${cwd}`);
    const env: NodeJS.ProcessEnv = { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" };
    for (const name of INHERITED) delete env[name];
    if (index) env.GIT_INDEX_FILE = index;
    const result = spawnSync("git", [...SETTINGS, "--literal-pathspecs", ...args], { cwd, env, input, stdio, windowsHide: true, maxBuffer: 1024 ** 3 });
    if (result.error) {
        const missing = (result.error as NodeJS.ErrnoException).code === "ENOENT";
        throw missing ? new Error("git is not installed, or not on the PATH. --worktree needs it.") : result.error;
    }
    return { code: result.status ?? 1, stdout: result.stdout, stderr: result.stderr?.toString("utf8").trim() ?? "" };
}

/** Runs git, which must succeed, and returns its output. */
export function run(cwd: string, args: string[], options?: GitOptions): Buffer {
    const { code, stdout, stderr } = git(cwd, args, options);
    if (code !== 0) throw new Error(`git ${args[0]} failed: ${stderr || `exit code ${code}`}`);
    return stdout;
}

export function runText(cwd: string, args: string[], options?: GitOptions): string {
    return run(cwd, args, options).toString("utf8").trim();
}

/** The entries of a -z listing: untrimmed, since a file name may start or end with a space. */
export function runList(cwd: string, args: string[]): string[] {
    return run(cwd, args).toString("utf8").split("\0").filter(Boolean);
}

/** The text a query prints, or undefined when git has no answer. */
export function ask(cwd: string, args: string[]): string | undefined {
    const { code, stdout } = git(cwd, args);
    return code === 0 ? stdout.toString("utf8").trim() : undefined;
}

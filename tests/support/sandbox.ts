import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FakeAnthropic } from "./anthropic.js";
import { until } from "./wait.js";

const ENTRY = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "dist", "index.js");
const COMMAND_TIMEOUT_MS = 90_000;

export interface Result {
    code: number | null;
    stdout: string;
    stderr: string;
}

export interface Running {
    child: ChildProcess;
    result: Promise<Result>;
}

export interface SandboxOptions {
    /** Variables for every command (PCLAUDE_LEVEL and the like). */
    env?: Record<string, string>;
}

interface AgentFiles {
    status: string;
    sessionId?: string;
    turns: number;
    queued: number;
    requests: { id: string; kind: string; tool: string; input: Record<string, unknown> }[];
    result: string;
    error?: string;
    deniedTools: string[];
    grants: unknown[];
}

/**
 * A place to run the built CLI without touching anything real: its own home and Claude Code folder, and a fake
 * Anthropic API with a fake key.
 */
export class Sandbox {
    readonly root = mkdtempSync(join(tmpdir(), "pc-"));
    readonly home = join(this.root, "h");
    readonly work = join(this.root, "w");
    readonly apiKey = `sk-ant-test-${Math.random().toString(36).slice(2)}`;
    private readonly running = new Set<Running>();

    private constructor(
        readonly api: FakeAnthropic,
        private readonly options: SandboxOptions,
    ) {
        for (const dir of [this.home, this.work, join(this.root, "u"), join(this.root, "c")]) mkdirSync(dir, { recursive: true });
        writeFileSync(join(this.work, "notes.txt"), "file body\n");
    }

    static async create(options: SandboxOptions = {}): Promise<Sandbox> {
        return new Sandbox(await FakeAnthropic.start(), options);
    }

    env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
        const env: NodeJS.ProcessEnv = {};
        for (const [name, value] of Object.entries(process.env)) {
            if (!/^(ANTHROPIC_|CLAUDE|PCLAUDE_|TEST_API)/i.test(name)) env[name] = value;
        }
        return {
            ...env,
            HOME: join(this.root, "u"),
            USERPROFILE: join(this.root, "u"),
            PCLAUDE_HOME: this.home,
            CLAUDE_CONFIG_DIR: join(this.root, "c"),
            ANTHROPIC_API_KEY: this.apiKey,
            ANTHROPIC_BASE_URL: this.api.url,
            TEST_API_KEY_VALUE: this.apiKey,
            CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
            ...this.options.env,
            ...extra,
        };
    }

    /** Starts `pclaude <args>` (the built CLI) in `cwd`; `input` goes to its stdin, which is not a terminal. */
    spawn(args: string[], { input, env, cwd = this.work }: { input?: string; env?: Record<string, string>; cwd?: string } = {}): Running {
        const child = spawn(process.execPath, [ENTRY, ...args], { cwd, env: this.env(env), stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
        const result = new Promise<Result>((resolveResult, reject) => {
            let stdout = "";
            let stderr = "";
            const timer = setTimeout(() => {
                child.kill();
                reject(new Error(`pclaude ${args.join(" ")} did not end in ${COMMAND_TIMEOUT_MS} ms.\nstdout: ${stdout}\nstderr: ${stderr}`));
            }, COMMAND_TIMEOUT_MS);
            child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
            child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
            child.on("error", reject);
            child.on("close", (code) => {
                clearTimeout(timer);
                resolveResult({ code, stdout, stderr });
            });
        });
        child.stdin.on("error", () => undefined);
        child.stdin.end(input ?? "");
        const running = { child, result };
        this.running.add(running);
        void result.then(
            () => this.running.delete(running),
            () => this.running.delete(running),
        );
        return running;
    }

    run(args: string[], options?: Parameters<Sandbox["spawn"]>[1]): Promise<Result> {
        return this.spawn(args, options).result;
    }

    /** `pclaude start`: the id of the new agent. */
    async start(args: string[], options?: { input?: string; env?: Record<string, string> }): Promise<string> {
        const { code, stdout, stderr } = await this.run(["start", ...args], options);
        if (code !== 0) throw new Error(`pclaude start ${args.join(" ")} failed (${code}): ${stderr}${stdout}`);
        return stdout.trim();
    }

    /** What the agent's process last wrote, read from disk. */
    state(id: string): AgentFiles {
        return JSON.parse(readFileSync(join(this.home, "agents", id, "state.json"), "utf8")) as AgentFiles;
    }

    events(id: string): { n: number; type: string; text?: string; status?: string; error?: string; request?: { id: string; kind: string; tool: string }; detail?: string; tool?: string }[] {
        const file = join(this.home, "agents", id, "log.jsonl");
        if (!existsSync(file)) return [];
        return readFileSync(file, "utf8")
            .split("\n")
            .filter(Boolean)
            .map((line) => JSON.parse(line) as ReturnType<Sandbox["events"]>[number]);
    }

    /** The process that runs the agent's turn, found by its command line; undefined while there is none. */
    runnerPid(id: string): number | undefined {
        const marker = `__runner ${id}`;
        if (process.platform === "win32") {
            const script = `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${marker}*' } | ForEach-Object { $_.ProcessId }`;
            const out = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8", windowsHide: true });
            return Number(out.trim().split(/\s+/)[0]) || undefined;
        }
        const out = execFileSync("ps", ["-eo", "pid=,args="], { encoding: "utf8" });
        const found = out.split("\n").find((row) => row.includes(marker));
        return found ? Number(found.trim().split(/\s+/)[0]) : undefined;
    }

    private activeAgents(): string[] {
        const agents = join(this.home, "agents");
        if (!existsSync(agents)) return [];
        return readdirSync(agents).filter((id) => {
            try {
                return ["working", "waiting"].includes(this.state(id).status);
            } catch {
                return false;
            }
        });
    }

    async close(): Promise<void> {
        for (const id of this.activeAgents()) await this.run(["stop", id]).catch(() => undefined);
        await until("agents to end", () => this.activeAgents().length === 0, 15_000).catch(() => undefined);
        for (const { child } of this.running) child.kill();
        await this.api.close();
        rmSync(this.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    }
}

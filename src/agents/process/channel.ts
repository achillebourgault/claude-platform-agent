import { rmSync } from "node:fs";
import { createConnection, createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { agentDir, readState } from "../store.js";
import { isActive, type AgentEvent, type AgentSpec, type AgentState } from "../types.js";

/** How a message reaches an agent that is working: after the turn, during it, or in place of it. */
export type Delivery = "queue" | "steer" | "interrupt";

export type AgentCommand =
    | { do: "watch" }
    | { do: "send"; text: string; delivery: Delivery }
    | { do: "answer"; requestId?: string; words: string[]; remember: boolean }
    | { do: "stop" };

/** closing: the process has finished its work and no longer takes messages. */
export type Reply = { ok: true } | { ok: false; error: string; closing?: boolean };
export type Update = { state: AgentState } | { event: AgentEvent };

/** The local socket (named pipe on Windows) on which the process of a working agent listens. */
function address(spec: AgentSpec): string {
    return process.platform === "win32" ? `\\\\.\\pipe\\pclaude-${spec.id}-${spec.token.slice(0, 8)}` : join(agentDir(spec.id), "socket");
}

function writeLine(socket: Socket, value: unknown): void {
    if (socket.writable) socket.write(JSON.stringify(value) + "\n");
}

/** Agent side: answers commands and sends the watchers every change. */
export class ChannelServer {
    private readonly watchers = new Set<Socket>();
    private readonly server: Server;

    constructor(
        private readonly spec: AgentSpec,
        private readonly current: () => AgentState,
        private readonly handle: (command: Exclude<AgentCommand, { do: "watch" }>) => Reply,
    ) {
        this.server = createServer((socket) => this.serve(socket));
    }

    /** False when another process already serves this agent. */
    async listen(): Promise<boolean> {
        if (await this.tryListen()) return true;
        if (process.platform === "win32") return false;
        const probe = await connect(this.spec);
        probe?.destroy();
        if (probe) return false;
        rmSync(address(this.spec), { force: true }); // left by a process that was killed
        return this.tryListen();
    }

    publish(update: Update): void {
        for (const socket of this.watchers) writeLine(socket, update);
    }

    async close(): Promise<void> {
        for (const socket of this.watchers) socket.end();
        await new Promise<void>((resolve) => this.server.close(() => resolve()));
    }

    private tryListen(): Promise<boolean> {
        return new Promise((resolve, reject) => {
            const failed = (error: NodeJS.ErrnoException): void => {
                if (error.code === "EADDRINUSE") resolve(false);
                else reject(error);
            };
            this.server.once("error", failed);
            this.server.listen(address(this.spec), () => {
                this.server.off("error", failed);
                resolve(true);
            });
        });
    }

    private serve(socket: Socket): void {
        socket.on("error", () => socket.destroy());
        socket.on("close", () => this.watchers.delete(socket));
        const lines = createInterface({ input: socket });
        lines.on("error", () => undefined); // readline repeats the socket's errors, which must not end the agent
        lines.once("line", (line) => {
            const parsed = parseCommand(line);
            if (parsed?.token !== this.spec.token) return void socket.destroy();
            const { token: _, ...command } = parsed;
            if (command.do === "watch") {
                this.watchers.add(socket);
                writeLine(socket, { state: this.current() });
            } else {
                socket.end(JSON.stringify(this.handle(command)) + "\n");
            }
        });
    }
}

/** One line from a client; anything that is not a command with a token is dropped, not allowed to throw in the agent process. */
function parseCommand(line: string): (AgentCommand & { token: string }) | undefined {
    try {
        const value: unknown = JSON.parse(line);
        return typeof value === "object" && value !== null && "token" in value ? (value as AgentCommand & { token: string }) : undefined;
    } catch {
        return undefined;
    }
}

function connect(spec: AgentSpec): Promise<Socket | undefined> {
    return new Promise((resolve) => {
        const socket = createConnection(address(spec));
        socket.once("connect", () => resolve(socket));
        socket.once("error", () => resolve(undefined));
    });
}

/** Sends a command to a working agent; undefined when it has no process. */
export async function request(spec: AgentSpec, command: AgentCommand): Promise<Reply | undefined> {
    for await (const reply of exchange<Reply>(spec, command)) return reply;
    return undefined;
}

/** The agent's state now, then each change until its process ends. Yields nothing when it has none. */
export function watch(spec: AgentSpec): AsyncGenerator<Update> {
    return exchange<Update>(spec, { do: "watch" });
}

async function* exchange<T>(spec: AgentSpec, command: AgentCommand): AsyncGenerator<T> {
    const socket = await connect(spec);
    if (!socket) return;
    socket.on("error", () => socket.destroy());
    try {
        const lines = createInterface({ input: socket });
        writeLine(socket, { ...command, token: spec.token });
        for await (const line of lines) yield JSON.parse(line) as T;
    } catch (error) {
        if (!socket.errored) throw error; // else the process ended with the connection open: nothing more to read
    } finally {
        socket.destroy();
    }
}

/** The state of an agent, from its process or from disk. An agent that died without a word is reported as failed. */
export async function currentState(spec: AgentSpec): Promise<AgentState> {
    if (isActive(readState(spec).status)) {
        for await (const update of watch(spec)) if ("state" in update) return update.state;
    }
    const state = readState(spec); // again: it may have ended since
    return isActive(state.status) ? { ...state, status: "failed", requests: [], error: "The agent's process is gone (killed, or the computer restarted)." } : state;
}

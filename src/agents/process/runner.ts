import { LEVEL_ENV } from "../../core/config/env.js";
import { errorText } from "../../core/format.js";
import { ChannelServer, type AgentCommand, type Reply } from "./channel.js";
import { appendEvent, findAgent, readEvents, readSpec, readState, writeState } from "../store.js";
import { startTurn } from "./turn.js";
import type { AgentEventBody, AgentSpec, AgentState, Turn, TurnOutcome } from "../types.js";

/** What the launcher and the new process tell each other, over the Node IPC channel. */
export type LaunchMessage = { prompt: string };
export type LaunchReply = "started" | "busy";

/**
 * The process of a working agent. It lives only while there is work: the conversation is stored by the SDK,
 * so the next message simply starts another process.
 */
class Runner {
    private state: AgentState;
    private queue: string[] = [];
    private turn: Turn | undefined;
    private closing = false;
    private events: number;
    private readonly channel: ChannelServer;

    constructor(private spec: AgentSpec) {
        this.state = { ...readState(spec), status: "working", requests: [], queued: 0, startedAt: Date.now(), endedAt: undefined, error: undefined };
        this.events = readEvents(spec.id).at(-1)?.n ?? 0;
        this.channel = new ChannelServer(
            spec,
            () => this.state,
            (command) => this.handle(command),
        );
    }

    listen(): Promise<boolean> {
        return this.channel.listen();
    }

    async run(prompt: string): Promise<void> {
        this.queue.push(prompt);
        let outcome: TurnOutcome | undefined;
        this.update({ result: "", warning: undefined });
        while (this.queue.length > 0) outcome = await this.runTurn(this.queue.splice(0).join("\n\n"));
        this.closing = true;
        this.update({ status: outcome?.status ?? "stopped", endedAt: Date.now() });
        await this.channel.close();
    }

    stop(): void {
        this.queue = [];
        this.turn?.stop();
    }

    private async runTurn(prompt: string): Promise<TurnOutcome> {
        const startedAt = Date.now();
        this.spec = readSpec(this.spec.id) ?? this.spec; // send -m and -e change it between turns
        this.emit({ type: "user", text: prompt });
        this.update({ status: "working", queued: 0, startedAt, error: undefined });
        let outcome: TurnOutcome;
        try {
            this.turn = startTurn({
                spec: this.spec,
                state: this.state,
                prompt,
                emit: (event) => this.emit(event),
                update: (change) => this.update(change),
            });
            outcome = await this.turn.done;
        } catch (error) {
            outcome = { status: "failed", result: "", error: errorText(error) };
        }
        this.turn = undefined;
        const { status, result, error, deniedTools = [], costUsd = this.state.costUsd, tokens = this.state.tokens } = outcome;
        this.emit({ type: "end", status, ...(error ? { error } : {}), seconds: Math.round((Date.now() - startedAt) / 1000) });
        this.update({ turns: this.state.turns + 1, requests: [], result: [this.state.result, result].filter(Boolean).join("\n\n"), error, deniedTools, costUsd, tokens });
        return outcome;
    }

    private handle(command: Exclude<AgentCommand, { do: "watch" }>): Reply {
        const { turn } = this;
        if (this.closing || !turn) return { ok: false, closing: true, error: "The agent has just finished." };
        switch (command.do) {
            case "stop":
                this.stop();
                return { ok: true };
            case "answer":
                try {
                    turn.answer(command.requestId, command.words, command.remember);
                } catch (error) {
                    return { ok: false, error: errorText(error) };
                }
                this.emit({ type: "answer", requestId: command.requestId ?? "", text: command.words.join(" ") });
                return { ok: true };
            case "send":
                return this.deliver(turn, command);
        }
    }

    private deliver(turn: Turn, { text, delivery }: Extract<AgentCommand, { do: "send" }>): Reply {
        if (delivery === "steer") {
            if (turn.steer(text)) {
                this.emit({ type: "user", text });
                return { ok: true };
            }
        }
        if (delivery === "interrupt") {
            this.queue.unshift(text);
            turn.stop();
        } else {
            this.queue.push(text);
        }
        this.update({ queued: this.queue.length });
        return { ok: true };
    }

    private emit(body: AgentEventBody): void {
        const event = { n: ++this.events, at: Date.now(), ...body };
        appendEvent(this.spec.id, event);
        this.channel.publish({ event });
    }

    private update(change: Partial<AgentState>): void {
        // the same object for the whole run: the turn in progress reads it
        Object.assign(this.state, change);
        writeState(this.spec.id, this.state);
        this.channel.publish({ state: this.state });
    }
}

/** `pclaude __runner <id>`: started by launcher.ts, detached from any terminal. */
export async function runAgentProcess(id: string): Promise<number> {
    const tellLauncher = process.send?.bind(process);
    if (!tellLauncher) throw new Error("This command is internal: use pclaude start.");
    const spec = findAgent(id);
    process.env[LEVEL_ENV] = String(spec.level - 1);
    const runner = new Runner(spec);
    const { prompt } = await new Promise<LaunchMessage>((resolve) => process.once("message", (message) => resolve(message as LaunchMessage)));
    const free = await runner.listen();
    const reply: LaunchReply = free ? "started" : "busy";
    await new Promise<void>((resolve) => tellLauncher(reply, undefined, undefined, () => resolve()));
    process.disconnect?.();
    if (!free) return 0;
    process.once("SIGTERM", () => runner.stop());
    await runner.run(prompt);
    return 0;
}

import { spawn } from "node:child_process";
import { closeSync, openSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { checkPolicy } from "../core/config/delegation.js";
import { API_KEY_HELP, apiKey } from "../core/config/api-key.js";
import { request, currentState, type AgentCommand, type Delivery } from "./process/channel.js";
import type { LaunchMessage, LaunchReply } from "./process/runner.js";
import { agentDir, createAgent, listSpecs, newIdentity, pruneAgents } from "./store.js";
import { isActive, type Agent, type AgentSpec } from "./types.js";
import { createWorktree, removeWorktree, worktreeExists, worktreeNotice } from "./worktree/worktree.js";

const DELIVERY_ATTEMPTS = 5;

function checkLaunchable(): void {
    if (!apiKey()) throw new Error(API_KEY_HELP);
}

/** Starts the process that runs the agent's next turn and waits until it can be reached. */
async function launch(spec: AgentSpec, prompt: string): Promise<LaunchReply> {
    checkLaunchable();
    const errorFile = join(agentDir(spec.id), "process.log");
    const errors = openSync(errorFile, "w");
    const child = spawn(process.execPath, [...process.execArgv, process.argv[1]!, "__runner", spec.id], {
        detached: true,
        windowsHide: true,
        stdio: ["ignore", "ignore", errors, "ipc"],
    });
    closeSync(errors);
    const reply = await new Promise<LaunchReply>((resolve, reject) => {
        child.once("message", (message) => resolve(message as LaunchReply));
        child.once("error", reject);
        child.once("exit", () => reject(new Error(`The agent's process did not start.\n${readFileSync(errorFile, "utf8").trim()}`)));
        const first: LaunchMessage = { prompt };
        child.send(first);
    });
    child.unref();
    return reply;
}

type StartOptions = Omit<AgentSpec, "id" | "token" | "level" | "createdAt" | "worktree"> & { worktree?: boolean };

export async function startAgent({ worktree, ...options }: StartOptions, prompt: string): Promise<AgentSpec> {
    const active = (await listAgents()).filter((agent) => isActive(agent.state.status));
    const level = checkPolicy(options, active.length);
    checkLaunchable();
    pruneAgents();
    const identity = newIdentity();
    const isolated = worktree ? createWorktree(identity.id, options.cwd) : undefined;
    const spec: AgentSpec = { ...identity, ...options, level, createdAt: Date.now() };
    if (isolated) {
        spec.cwd = isolated.cwd;
        spec.worktree = isolated.info;
        spec.appendSystemPrompt = [options.appendSystemPrompt, worktreeNotice(isolated.info)].filter(Boolean).join("\n\n");
    }
    try {
        createAgent(spec);
        await launch(spec, prompt);
    } catch (error) {
        if (isolated) {
            removeWorktree(spec.id, isolated.info);
            rmSync(agentDir(spec.id), { recursive: true, force: true });
        }
        throw error;
    }
    return spec;
}

/** False when the agent has no process, or one that has just finished; throws when it refuses the command. */
async function deliver(spec: AgentSpec, command: AgentCommand): Promise<boolean> {
    const reply = await request(spec, command);
    if (reply && !reply.ok && !reply.closing) throw new Error(reply.error);
    return reply?.ok ?? false;
}

/** Gives a message to the agent's process, or starts one when the agent is at rest. */
export async function sendToAgent(spec: AgentSpec, text: string, delivery: Delivery): Promise<void> {
    if (spec.worktree && !worktreeExists(spec.worktree)) {
        throw new Error(`The worktree of agent ${spec.id} no longer exists (discarded or removed): it cannot continue. Start a new agent.`);
    }
    for (let attempt = 0; attempt < DELIVERY_ATTEMPTS; attempt++) {
        if (await deliver(spec, { do: "send", text, delivery })) return;
        if ((await launch(spec, text)) === "started") return;
    }
    throw new Error(`Agent ${spec.id} could not be reached.`);
}

/** Sends a command that only makes sense while the agent works. */
export async function commandAgent(spec: AgentSpec, command: Exclude<AgentCommand, { do: "watch" | "send" }>): Promise<void> {
    if (!(await deliver(spec, command))) throw new Error(`Agent ${spec.id} is not working.`);
}

/** Every agent, latest first. */
export async function listAgents(): Promise<Agent[]> {
    return Promise.all(listSpecs().map(async (spec) => ({ spec, state: await currentState(spec) })));
}

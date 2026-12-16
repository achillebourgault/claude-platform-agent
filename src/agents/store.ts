import { randomBytes, randomInt } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PCLAUDE_HOME } from "../core/config/settings.js";
import { errorText } from "../core/format.js";
import { isActive, type AgentEvent, type AgentSpec, type AgentState } from "./types.js";
import { retireWorktree } from "./worktree/worktree.js";

const AGENTS_DIR = join(PCLAUDE_HOME, "agents");
const ID_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
const ID_LENGTH = 5;
const KEEP_DAYS = 30;
const RECHECK_MS = 24 * 3600 * 1000;
const ATTEMPTS = 50;
const RETRY_MS = 10;

export function agentDir(id: string): string {
    return join(AGENTS_DIR, id);
}

const specPath = (id: string): string => join(agentDir(id), "agent.json");
const statePath = (id: string): string => join(agentDir(id), "state.json");
const logPath = (id: string): string => join(agentDir(id), "log.jsonl");

export function newIdentity(): Pick<AgentSpec, "id" | "token"> {
    let id: string;
    do {
        id = Array.from({ length: ID_LENGTH }, () => ID_ALPHABET[randomInt(ID_ALPHABET.length)]).join("");
    } while (existsSync(agentDir(id)));
    return { id, token: randomBytes(16).toString("hex") };
}

export function createAgent(spec: AgentSpec): void {
    try {
        mkdirSync(agentDir(spec.id), { recursive: true, mode: 0o700 });
        replaceJson(specPath(spec.id), spec);
        writeState(spec.id, initialState(spec.createdAt));
    } catch (error) {
        throw new Error(`Cannot write to ${AGENTS_DIR} (${errorText(error)}). If this command runs in a sandbox, run it outside.`);
    }
}

export function initialState(startedAt: number): AgentState {
    return { status: "working", turns: 0, queued: 0, requests: [], result: "", deniedTools: [], grants: [], startedAt };
}

/** Windows refuses for a moment to open a file that is being replaced, or to replace one that is open. */
function retrying<T>(action: () => T): T {
    for (let attempt = 1; ; attempt++) {
        try {
            return action();
        } catch (error) {
            if (attempt === ATTEMPTS || !["EPERM", "EACCES", "EBUSY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RETRY_MS);
        }
    }
}

/** Undefined when there is no such file, or it is damaged. */
function readJson<T>(path: string): T | undefined {
    try {
        return JSON.parse(retrying(() => readFileSync(path, "utf8"))) as T;
    } catch {
        return undefined;
    }
}

/** The state on disk; while the agent's process runs, the process itself knows better (see channel.ts). */
export function readState(spec: AgentSpec): AgentState {
    return readJson<AgentState>(statePath(spec.id)) ?? initialState(spec.createdAt);
}

/** Replaces the file in one step: other processes read it at any time, and must never find it half written. */
function replaceJson(path: string, value: unknown): void {
    const next = `${path}.next`;
    writeFileSync(next, JSON.stringify(value, null, 2), { mode: 0o600 });
    retrying(() => renameSync(next, path));
}

export function writeState(id: string, state: AgentState): void {
    replaceJson(statePath(id), state);
}

/** Changes the settings of an agent; its process reads them again at the start of each turn. */
export function updateSpec(spec: AgentSpec, change: Partial<Pick<AgentSpec, "model" | "effort">>): AgentSpec {
    const updated = { ...spec, ...change };
    replaceJson(specPath(spec.id), updated);
    return updated;
}

export function readSpec(id: string): AgentSpec | undefined {
    return readJson<AgentSpec>(specPath(id));
}

export function readEvents(id: string): AgentEvent[] {
    if (!existsSync(logPath(id))) return [];
    return readFileSync(logPath(id), "utf8")
        .split("\n")
        .slice(0, -1) // what follows the last line break is empty, or a line still being written
        .flatMap((line) => {
            try {
                return [JSON.parse(line) as AgentEvent];
            } catch {
                return []; // a line damaged by a crash must not hide the rest of the thread
            }
        });
}

export function appendEvent(id: string, event: AgentEvent): void {
    appendFileSync(logPath(id), JSON.stringify(event) + "\n");
}

/** Every agent, latest first. */
export function listSpecs(): AgentSpec[] {
    if (!existsSync(AGENTS_DIR)) return [];
    return readdirSync(AGENTS_DIR)
        .flatMap((id) => readSpec(id) ?? [])
        .sort((a, b) => b.createdAt - a.createdAt);
}

/** An agent by id, or by name (the latest one that has it). */
export function findAgent(reference: string): AgentSpec {
    const specs = listSpecs();
    const spec = specs.find((s) => s.id === reference) ?? specs.find((s) => s.name === reference);
    if (!spec) throw new Error(`No agent "${reference}". "pclaude agents" lists them.`);
    return spec;
}

/** Whether a worktree kept for its unapplied changes is worth another look: git runs only once a day for it. */
function dueForRecheck(id: string): boolean {
    const marker = join(agentDir(id), "kept-worktree");
    const checked = statSync(marker, { throwIfNoEntry: false })?.mtimeMs;
    if (checked !== undefined && Date.now() - checked < RECHECK_MS) return false;
    writeFileSync(marker, "");
    return true;
}

/**
 * Forgets the agents that ended long ago. Their conversations stay in the SDK's storage.
 * A worktree with changes that were not applied is kept, and so is its agent.
 */
export function pruneAgents(): void {
    const limit = Date.now() - KEEP_DAYS * 24 * 3600 * 1000;
    for (const spec of listSpecs()) {
        const state = readState(spec);
        if (isActive(state.status) || (state.endedAt ?? spec.createdAt) >= limit) continue;
        if (spec.worktree && (!dueForRecheck(spec.id) || !retireWorktree(spec.id, spec.worktree))) continue;
        rmSync(agentDir(spec.id), { recursive: true, force: true });
    }
}

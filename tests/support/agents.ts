import type { AgentSpec, AgentState } from "../../src/agents/types.js";
import { createAgent, newIdentity, writeState } from "../../src/agents/store.js";
import { initialState } from "../../src/agents/store.js";

/** Writes an agent's folder the way `pclaude start` does, without running anything. */
export function makeAgent(overrides: Partial<AgentSpec> = {}, state: Partial<AgentState> = {}): AgentSpec {
    const createdAt = overrides.createdAt ?? Date.now();
    const spec: AgentSpec = {
        ...newIdentity(),
        name: "test agent",
        cwd: process.cwd(),
        permissionMode: "auto",
        allowedTools: [],
        disallowedTools: [],
        addDirs: [],
        level: 1,
        createdAt,
        ...overrides,
    };
    createAgent(spec);
    writeState(spec.id, { ...initialState(createdAt), ...state });
    return spec;
}

import "../support/env.js";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, test } from "node:test";
import { BYPASS_ENV, LEVEL_ENV } from "../../src/core/config/env.js";
import { CONFIG_PATH, PCLAUDE_HOME } from "../../src/core/config/settings.js";
import { checkPolicy, delegationPrompt } from "../../src/core/config/delegation.js";

function configure(settings: Record<string, unknown>): void {
    mkdirSync(PCLAUDE_HOME, { recursive: true });
    writeFileSync(CONFIG_PATH, JSON.stringify(settings));
}

const asLevel = (level: number | undefined): void => {
    if (level === undefined) delete process.env[LEVEL_ENV];
    else process.env[LEVEL_ENV] = String(level);
};

beforeEach(() => {
    delete process.env[LEVEL_ENV];
    delete process.env[BYPASS_ENV];
});
afterEach(() => {
    rmSync(CONFIG_PATH, { force: true });
});

const start = (permissionMode: "auto" | "bypassPermissions" = "auto") => ({ permissionMode });

describe("checkPolicy", () => {
    test("lets a person start an agent, at level 1, in any mode", () => {
        assert.equal(checkPolicy(start("bypassPermissions"), 0), 1);
        configure({ delegate: false, "max-depth": 1 });
        assert.equal(checkPolicy(start("bypassPermissions"), 0), 1);
    });

    test("counts the agents already working, for a person as for an agent", () => {
        configure({ "max-agents": 2 });
        assert.equal(checkPolicy(start(), 1), 1);
        assert.throws(() => checkPolicy(start(), 2), /2 agents are already working \(max-agents\).*pclaude config set max-agents/);
        asLevel(1);
        assert.throws(() => checkPolicy(start(), 3), /max-agents/);
    });

    test("gives an agent started from a session the next level, up to max-depth", () => {
        asLevel(1);
        assert.equal(checkPolicy(start(), 0), 2);
        asLevel(2);
        assert.throws(() => checkPolicy(start(), 0), /may not start more \(max-depth\)/);
        configure({ "max-depth": 2 });
        assert.equal(checkPolicy(start(), 0), 3);
        asLevel(3);
        assert.throws(() => checkPolicy(start(), 0), /max-depth/);
    });

    test("lets an agent start others only when delegate is on", () => {
        asLevel(1);
        configure({ delegate: false });
        assert.throws(() => checkPolicy(start(), 0), /does not let agents start other agents \(delegate\)/);
    });

    test("lets bypassPermissions through only from an agent that runs with it", () => {
        asLevel(1);
        assert.throws(() => checkPolicy(start("bypassPermissions"), 0), /Only an agent that runs with bypassPermissions/);
        process.env[BYPASS_ENV] = "0";
        assert.throws(() => checkPolicy(start("bypassPermissions"), 0), /bypassPermissions/);
        process.env[BYPASS_ENV] = "1";
        assert.equal(checkPolicy(start("bypassPermissions"), 0), 2);
    });
});

describe("delegationPrompt", () => {
    test("names the commands", () => {
        const prompt = delegationPrompt()!;
        assert.match(prompt, /pclaude start \[-m model\]/);
        for (const command of ["pclaude wait", "pclaude send", "pclaude logs", "pclaude stop"]) assert.ok(prompt.includes(command), command);
    });

    test("is absent when this session may not start agents", () => {
        assert.ok(delegationPrompt());
        asLevel(1);
        assert.equal(delegationPrompt(), undefined, "one level deeper than max-depth allows");
        asLevel(0);
        configure({ delegate: false });
        assert.equal(delegationPrompt(), undefined);
    });
});

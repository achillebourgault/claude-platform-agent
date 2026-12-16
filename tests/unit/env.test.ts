import { apiKey } from "../support/env.js";
import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { BYPASS_ENV, currentLevel, LEVEL_ENV, sdkEnv } from "../../src/core/config/env.js";

afterEach(() => {
    delete process.env[LEVEL_ENV];
});

describe("the environment given to a session", () => {
    test("drops what belongs to the Claude Code or Desktop session that launched pclaude, keeps the rest", () => {
        Object.assign(process.env, {
            CLAUDECODE: "1",
            CLAUDE_PID: "1234",
            CLAUDE_EFFORT: "high",
            CLAUDE_PREVIEW_PORT: "3000",
            CLAUDE_AGENT_SDK_VERSION: "0.1",
            CLAUDE_CODE_ENTRYPOINT: "cli",
            CLAUDE_CODE_SESSION_ID: "abc",
            CLAUDE_CODE_USER_EMAIL: "someone@example.com",
            CLAUDE_CODE_USE_BEDROCK: "1",
            CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
            SOMETHING_ELSE: "kept",
        });
        const env = sdkEnv("auto");
        for (const name of ["CLAUDECODE", "CLAUDE_PID", "CLAUDE_EFFORT", "CLAUDE_PREVIEW_PORT", "CLAUDE_AGENT_SDK_VERSION", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_USER_EMAIL"]) {
            assert.equal(env[name], undefined, name);
        }
        assert.equal(env.CLAUDE_CODE_USE_BEDROCK, "1", "a provider choice is the user's");
        assert.equal(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, "1");
        assert.equal(env.CLAUDE_CONFIG_DIR, process.env.CLAUDE_CONFIG_DIR);
        assert.equal(env.SOMETHING_ELSE, "kept");
        assert.equal(env.ANTHROPIC_API_KEY, apiKey);
    });

    test("records how deep the chain of agents is, and whether bypassPermissions is on", () => {
        assert.equal(currentLevel(), 0);
        assert.equal(sdkEnv("auto")[LEVEL_ENV], "1");
        assert.equal(sdkEnv("auto")[BYPASS_ENV], "0");
        assert.equal(sdkEnv("bypassPermissions")[BYPASS_ENV], "1");
        process.env[LEVEL_ENV] = "2";
        assert.equal(currentLevel(), 2);
        assert.equal(sdkEnv("plan")[LEVEL_ENV], "3");
        process.env[LEVEL_ENV] = "not a number";
        assert.equal(currentLevel(), 0);
    });
});

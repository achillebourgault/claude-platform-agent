import "../support/env.js";
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { parseAutoCompact, parseEffort, parseModel, parsePermissionMode, prettyModel } from "../../src/core/config/models.js";

describe("parseModel", () => {
    test("accepts an alias in any case, or a claude-... id", () => {
        for (const model of ["opus", "sonnet", "haiku", "fable", "claude-sonnet-5-5", "claude-opus-4-1-20250805", "claude-sonnet-4-5[1m]"]) assert.equal(parseModel(model), model);
        assert.equal(parseModel("Opus"), "opus");
        for (const model of ["gpt-5", "claude", "claude-", "claude-x y", ""]) assert.throws(() => parseModel(model), /Invalid model/, model);
    });
});

describe("a closed list", () => {
    test("gives the value as it is spelled, or an error that lists the choices", () => {
        assert.equal(parseEffort("XHIGH"), "xhigh");
        assert.equal(parsePermissionMode("bypasspermissions"), "bypassPermissions");
        assert.throws(() => parseEffort("ultra"), /Invalid effort: ultra \(low, medium, high, xhigh, max\)/);
    });
});

describe("prettyModel", () => {
    test("writes names the way people say them", () => {
        assert.equal(prettyModel("claude-sonnet-5-5"), "Sonnet 5.5");
        assert.equal(prettyModel("claude-opus-5"), "Opus 5");
        assert.equal(prettyModel("claude-opus-4-1-20250805"), "Opus 4.1");
        assert.equal(prettyModel("claude-3-5-haiku-20241022"), "Haiku 3.5");
        assert.equal(prettyModel("claude-sonnet-5-5[1m]"), "Sonnet 5.5");
        assert.equal(prettyModel("sonnet"), "Sonnet 5.5", "an alias is the version it stands for");
        assert.equal(prettyModel("custom"), "Custom");
    });
});

describe("parseAutoCompact", () => {
    test("reads auto, plain numbers, k and m", () => {
        assert.equal(parseAutoCompact("auto"), 0);
        assert.equal(parseAutoCompact("0"), 0);
        assert.equal(parseAutoCompact("300k"), 300_000);
        assert.equal(parseAutoCompact("250000"), 250_000);
        assert.equal(parseAutoCompact("1m"), 1_000_000);
        assert.equal(parseAutoCompact(" 0.5M "), 500_000);
        assert.equal(parseAutoCompact("100K"), 100_000);
    });

    test("refuses what is out of range or unreadable", () => {
        for (const value of ["99k", "1.1m", "lots", "-5", "", "300kb"]) assert.throws(() => parseAutoCompact(value), /auto-compact/, value);
    });
});

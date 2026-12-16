import { claudeDir, userHome } from "../support/env.js";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { displayAgentsHelp } from "../../src/core/cli/help.js";
import { installSkill, SKILL_PATHS, skillState } from "../../src/core/skill.js";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const text = readFileSync(join(repo, "skills", "pclaude", "SKILL.md"), "utf8").replaceAll("\r\n", "\n");

test("the skill goes to Claude Code's folder and to the one other agents share", () => {
    assert.deepEqual(SKILL_PATHS, [join(claudeDir, "skills", "pclaude"), join(userHome, ".agents", "skills", "pclaude")]);
});

for (const path of SKILL_PATHS) {
    const installed = join(path, "SKILL.md");

    test(`an edited or older skill is recognized, and a new version replaces it: ${path.includes(".agents") ? "shared" : "Claude Code"}`, () => {
        assert.equal(skillState(repo, path), "missing");
        installSkill(repo, path);
        assert.equal(skillState(repo, path), "current");
        writeFileSync(installed, text.replaceAll("\n", "\r\n"));
        assert.equal(skillState(repo, path), "current", "line endings do not matter");
        writeFileSync(installed, `${text}\nMy own rule.\n`);
        assert.equal(skillState(repo, path), "different");
        installSkill(repo, path);
        assert.equal(skillState(repo, path), "current");
    });
}

test("the skill has what agents need to load it, and only names commands and options that exist", (t) => {
    assert.match(text, /^---\nname: pclaude\ndescription: .{50,1024}\n---\n/);
    let help = "";
    t.mock.method(process.stdout, "write", (chunk: string) => ((help += chunk), true));
    displayAgentsHelp();
    t.mock.restoreAll();
    const commands = new Set([...text.matchAll(/pclaude (start|agents|wait|logs|send|answer|stop|attach|diff|apply|discard)\b/g)].map((match) => match[1]!));
    assert.ok(commands.size >= 9);
    for (const command of commands) assert.ok(help.includes(`pclaude ${command} `), command);
    for (const [flag] of text.matchAll(/--[a-z][a-z-]+/g)) assert.ok(flag === "--help" || help.includes(flag), flag);
});

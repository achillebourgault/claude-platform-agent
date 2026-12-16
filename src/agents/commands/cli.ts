import spawn from "cross-spawn";
import { applyChanges } from "../worktree/apply.js";
import { currentState, watch, type Delivery } from "../process/channel.js";
import { commandAgent, listAgents, sendToAgent, startAgent } from "../launcher.js";
import { runAgentProcess } from "../process/runner.js";
import { findAgent, readEvents, updateSpec } from "../store.js";
import { isActive, type Agent, type AgentEvent, type AgentSpec, type AgentState } from "../types.js";
import { eventLines, listLines, reportLines } from "./view.js";
import { pendingFiles, removeWorktree, showDiff, uncommittedFiles, worktreeOf } from "../worktree/worktree.js";
import { parseEffort, parseModel } from "../../core/config/models.js";
import { loadConfig } from "../../core/config/settings.js";
import { plural, truncate } from "../../core/format.js";
import { checkRoom, smallestLimit } from "../../core/spending/budget.js";
import { dim, errLine, line } from "../../core/ui/style.js";
import { flag, folder, isCount, numberFlag, parse, readShared, SHARED_FLAGS, textFrom, UsageError } from "../../core/cli/options.js";

/** Exit codes of wait (and start --wait), so that a script can tell the cases apart. */
const EXIT = { done: 0, failed: 1, waiting: 3, timeout: 4 };
/** Shell tools of agents usually cut a command after two minutes. */
const DEFAULT_TIMEOUT_S = 100;
const DEFAULT_LOG_SIZE = 30;
const DEFAULT_LIST_SIZE = 15;

/** The agent that the first argument names. */
function agentFrom([reference]: string[], usage: string): AgentSpec {
    if (!reference) throw new UsageError(`Usage: pclaude ${usage}`);
    return findAgent(reference);
}

function printJson(agents: Agent[]): void {
    line(JSON.stringify(agents.map(({ spec: { token: _, ...spec }, state }) => ({ ...spec, ...state })), null, 2));
}

async function start(args: string[]): Promise<number> {
    const { values, positionals } = parse(args, {
        ...SHARED_FLAGS,
        name: { type: "string", short: "n" },
        cwd: { type: "string", short: "C", default: process.cwd() },
        worktree: { type: "boolean" },
        wait: { type: "boolean", short: "w" },
        json: { type: "boolean" },
    });
    const config = loadConfig();
    const given = readShared(values);
    checkRoom();
    const prompt = await textFrom(positionals, "task");
    const spec = await startAgent(
        {
            ...given,
            name: values.name ?? truncate(prompt, 60),
            cwd: folder("--cwd", values.cwd),
            model: given.model ?? config.model,
            effort: given.effort ?? config.effort,
            permissionMode: given.permissionMode ?? config["permission-mode"],
            addDirs: given.addDirs.map((dir) => folder("--add-dir", dir)),
            maxBudgetUsd: smallestLimit(given.maxBudgetUsd, config["agent-budget"]),
            worktree: values.worktree,
        },
        prompt,
    );
    if (spec.worktree) {
        const left = uncommittedFiles(spec.worktree.repo);
        if (left > 0) process.stderr.write(`${plural(left, "uncommitted change")} in ${spec.worktree.repo} ${left === 1 ? "is" : "are"} not in the agent's worktree, which starts from the last commit.\n`);
    }
    if (values.wait) return waitFor([spec], { json: values.json });
    if (values.json) printJson([{ spec, state: await currentState(spec) }]);
    else line(spec.id);
    return 0;
}

/** Resolves with the agent's state once it matches. */
async function reaches(spec: AgentSpec, matches: (state: AgentState) => boolean): Promise<AgentState> {
    for await (const update of watch(spec)) {
        if ("state" in update && matches(update.state)) return update.state;
    }
    return currentState(spec);
}

/** Waits for all the agents (or any one), for `timeout` seconds unless it is 0, prints their results and returns the exit code. */
async function waitFor(specs: AgentSpec[], options: { any?: boolean; timeout?: number; json?: boolean }): Promise<number> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<void>((resolve) => {
        if (options.timeout) timer = setTimeout(resolve, options.timeout * 1000);
    });
    // an agent that needs an answer ends the wait: nothing moves until it gets one
    const enough = new Promise<void>((resolve) => {
        const all = specs.map(async (spec) => {
            const state = await reaches(spec, (s) => s.status !== "working");
            if (options.any || state.status === "waiting") resolve();
        });
        void Promise.all(all).then(() => resolve());
    });
    await Promise.race([enough, timeout]);
    clearTimeout(timer);

    const agents = await Promise.all(specs.map(async (spec) => ({ spec, state: await currentState(spec) })));
    if (options.json) printJson(agents);
    else line(agents.map((agent) => reportLines(agent).join("\n")).join("\n\n"));
    const has = (...statuses: string[]): boolean => agents.some((a) => statuses.includes(a.state.status));
    if (has("waiting")) return EXIT.waiting;
    if (options.any ? !agents.some((a) => !isActive(a.state.status)) : has("working")) return EXIT.timeout;
    return has("failed", "stopped") ? EXIT.failed : EXIT.done;
}

async function wait(args: string[]): Promise<number> {
    const { values, positionals } = parse(args, { any: { type: "boolean" }, timeout: { type: "string", short: "t" }, json: { type: "boolean" } });
    if (positionals.length === 0) throw new UsageError("Usage: pclaude wait <agent>... [--any] [--timeout <seconds>] [--json]");
    const timeout = numberFlag("--timeout", values.timeout, "seconds, or 0 for no limit", (n) => Number.isFinite(n) && n >= 0);
    return waitFor(positionals.map(findAgent), { ...values, timeout: timeout ?? (process.stdout.isTTY ? 0 : DEFAULT_TIMEOUT_S) });
}

async function send(args: string[]): Promise<number> {
    const { values, positionals } = parse(args, {
        steer: { type: "boolean" },
        interrupt: { type: "boolean" },
        wait: { type: "boolean", short: "w" },
        model: { type: "string", short: "m" },
        effort: { type: "string", short: "e" },
    });
    let spec = agentFrom(positionals, 'send <agent> "message" [-m model] [-e effort] [--steer | --interrupt] [--wait]');
    if (values.steer && values.interrupt) throw new UsageError("Choose --steer or --interrupt.");
    const model = flag(values.model, parseModel);
    const effort = flag(values.effort, parseEffort);
    if (model || effort) spec = updateSpec(spec, { ...(model ? { model } : {}), ...(effort ? { effort } : {}) });
    const delivery: Delivery = values.steer ? "steer" : values.interrupt ? "interrupt" : "queue";
    checkRoom();
    await sendToAgent(spec, await textFrom(positionals.slice(1), "message"), delivery);
    return values.wait ? waitFor([spec], {}) : 0;
}

async function answer(args: string[]): Promise<number> {
    const { values, positionals } = parse(args, { request: { type: "string" }, remember: { type: "boolean" } });
    const [reference, ...words] = positionals;
    if (!reference || words.length === 0) throw new UsageError('Usage: pclaude answer <agent> allow | deny ["reason"] | "<answer>"... [--request <id>] [--remember]');
    await commandAgent(findAgent(reference), { do: "answer", requestId: values.request, words, remember: values.remember ?? false });
    return 0;
}

async function stop(args: string[]): Promise<number> {
    const { positionals } = parse(args, {});
    if (positionals.length === 0) throw new UsageError("Usage: pclaude stop <agent>...");
    await Promise.all(
        positionals.map(findAgent).map(async (spec) => {
            await commandAgent(spec, { do: "stop" });
            await reaches(spec, (s) => !isActive(s.status));
        }),
    );
    return 0;
}

async function agents(args: string[]): Promise<number> {
    const { values } = parse(args, { all: { type: "boolean", short: "a" }, json: { type: "boolean" } });
    const list = await listAgents();
    const shown = values.all ? list : list.filter((agent, i) => i < DEFAULT_LIST_SIZE || isActive(agent.state.status));
    if (values.json) printJson(shown);
    else if (shown.length === 0) line(dim("No agents yet."));
    else for (const row of listLines(shown)) line(row);
    return 0;
}

async function diff(args: string[]): Promise<number> {
    const { values, positionals } = parse(args, { stat: { type: "boolean" } });
    const spec = agentFrom(positionals, "diff <agent> [--stat]");
    return showDiff(spec.id, worktreeOf(spec), { stat: values.stat ?? false, color: process.stdout.isTTY });
}

async function settled(spec: AgentSpec, action: string): Promise<void> {
    if (isActive((await currentState(spec)).status)) throw new Error(`Agent ${spec.id} is working. Wait for it ("pclaude wait ${spec.id}") or stop it, then ${action}.`);
}

async function apply(args: string[]): Promise<number> {
    const { values, positionals } = parse(args, { "3way": { type: "boolean" } });
    const spec = agentFrom(positionals, "apply <agent> [--3way]");
    const info = worktreeOf(spec);
    await settled(spec, "apply its changes");
    const result = applyChanges(spec.id, info, values["3way"] ?? false);
    if (result.kind === "nothing") {
        line("Nothing new to apply.");
        return 0;
    }
    if (result.kind === "refused") {
        errLine(`Nothing was changed: ${plural(result.conflicts.length, "file")} do not apply cleanly to ${info.repo}:`);
        for (const file of result.conflicts) errLine(`  ${file}`);
        errLine(`Apply them with conflict markers: pclaude apply ${spec.id} --3way`);
        return 1;
    }
    line(`Applied ${plural(result.files, "file")} from agent ${spec.id} to ${info.repo}, uncommitted.`);
    for (const file of result.merged) line(dim(`  merged with your changes: ${file}`));
    if (result.conflicts.length === 0) return 0;
    errLine("Conflicts to resolve (markers are in the files, or the file was left as it is here):");
    for (const file of result.conflicts) errLine(`  ${file}`);
    return 1;
}

async function discard(args: string[]): Promise<number> {
    const { values, positionals } = parse(args, { force: { type: "boolean", short: "f" } });
    const spec = agentFrom(positionals, "discard <agent> [--force]");
    const info = worktreeOf(spec);
    await settled(spec, "discard its worktree");
    const pending = values.force ? 0 : pendingFiles(spec.id, info);
    if (pending > 0) {
        throw new Error(`Agent ${spec.id} has changes in ${plural(pending, "file")} that were not applied. Apply them ("pclaude apply ${spec.id}"), or discard them with --force.`);
    }
    removeWorktree(spec.id, info);
    line(`Discarded the worktree and the branch ${info.branch} of agent ${spec.id}.`);
    return 0;
}

async function logs(args: string[]): Promise<number> {
    const { values, positionals } = parse(args, {
        follow: { type: "boolean", short: "f" },
        last: { type: "string", short: "n" },
        full: { type: "boolean" },
        json: { type: "boolean" },
    });
    const spec = agentFrom(positionals, "logs <agent> [-f] [-n <entries>] [--full] [--json]");
    const print = (event: AgentEvent): void => {
        if (values.json) line(JSON.stringify(event));
        else for (const row of eventLines(spec.id, event, values.full ?? false)) line(row);
    };
    const size = numberFlag("--last", values.last, "a positive integer", isCount) ?? DEFAULT_LOG_SIZE;
    if (!values.follow) {
        const events = readEvents(spec.id);
        if (events.length > size) line(dim(`… ${events.length - size} earlier entries (-n ${events.length} for all)`));
        events.slice(-size).forEach(print);
        return 0;
    }
    let last = 0;
    const catchUp = (from: number): void => {
        for (const event of readEvents(spec.id).slice(from)) {
            if (event.n <= last) continue;
            last = event.n;
            print(event);
        }
    };
    for await (const update of watch(spec)) {
        if (last === 0) catchUp(-size); // once connected, so that nothing falls between the file and the stream
        if ("event" in update && update.event.n > last) {
            last = update.event.n;
            print(update.event);
        }
    }
    catchUp(last === 0 ? -size : 0);
    return 0;
}

/** Opens the conversation in the interactive interface. */
async function attach(args: string[]): Promise<number> {
    const { positionals } = parse(args, {});
    const spec = agentFrom(positionals, "attach <agent>");
    const state = await currentState(spec);
    if (isActive(state.status)) throw new Error(`Agent ${spec.id} is working. Follow it with "pclaude logs -f ${spec.id}", or stop it first.`);
    if (!state.sessionId) throw new Error(`Agent ${spec.id} has no conversation yet.`);
    const child = spawn(process.execPath, [...process.execArgv, process.argv[1]!, "-r", state.sessionId], { cwd: spec.cwd, stdio: "inherit" });
    return new Promise((resolve, reject) => {
        child.on("error", reject);
        child.on("close", (code) => resolve(code ?? 1));
    });
}

/** The commands about background agents. */
export const AGENT_COMMANDS: Record<string, (args: string[]) => Promise<number>> = {
    start,
    wait,
    send,
    answer,
    stop,
    agents,
    logs,
    attach,
    diff,
    apply,
    discard,
    __runner: ([id = ""]) => runAgentProcess(id),
};

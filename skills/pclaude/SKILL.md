---
name: pclaude
description: Runs separate Claude agents in the background with the `pclaude` command, paid with the user's Claude Platform API credits instead of their plan's usage limits. Use when the user mentions pclaude or their API credits, or asks to hand work to another Claude agent that runs on its own, to follow one, continue its conversation, answer its permission requests or take its changes. Not for ordinary subtasks, which you or your own subagents handle.
---

# Working with pclaude agents

Each agent is a full Claude coding agent with its own conversation. It keeps working after your command returns. Every run spends the user's credits, so start only the agents the user asked for.

`pclaude` needs the network and the user's home folder. If your shell is sandboxed (Codex), run it outside the sandbox, with the user's approval.

## Start

```sh
pclaude start -n api-review "Review src/api for race conditions. Report file and line for each."
```

It prints an id; a name given with `-n` works in its place. The agent sees the folder and its `CLAUDE.md`, not your conversation: give it the goal, the files, the limits and what to report. It does not load `AGENTS.md` by itself: if the project has its rules there, tell it to read that file first. Pass a long task on stdin:

```sh
pclaude start -n migration <<'EOT'
...
EOT
```

- `-C <folder>` works in another folder. `-m` and `-e` set the model and the effort: leave them out to use the user's defaults.
- `--max-budget <usd>` caps the cost of each run.
- `--worktree` is for agents that edit while you or another agent edit the same repository. It starts from the last commit: uncommitted changes are not in it.
- Use `--permission-mode bypassPermissions` only when the user asked for it.

## Wait

```sh
pclaude wait api-review migration
```

It prints each result. Run it as a background command with `--timeout 0` if you can: you are told when it ends, and have nothing to poll. Otherwise it returns after 100 seconds at most; run it again on code 4. `--any` returns at the first result.

| Exit code | Meaning |
|---|---|
| 0 | all done |
| 1 | one failed or was stopped: see `pclaude logs <agent>` |
| 3 | one needs an answer: the output shows the request and the command that answers it |
| 4 | still working |

## Answer

```sh
pclaude answer <agent> allow
pclaude answer <agent> deny "use the staging database"
pclaude answer <agent> "PostgreSQL"
```

Allow what the task the user gave clearly covers. Ask the user about anything else, and about questions only they can settle.

## Follow and continue

```sh
pclaude logs <agent>                    # what it did so far, even while it works
pclaude send <agent> "Fix the second one."
pclaude stop <agent>
```

`send` continues the same conversation, which is cheaper and better informed than a new agent. While the agent works, the message waits for the end of the turn; `--steer` gives it now, `--interrupt` stops the turn first. `pclaude send <agent> "/compact what to keep"` shortens a long conversation.

## Take the changes of a --worktree agent

```sh
pclaude diff <agent>
pclaude apply <agent>                   # into the checkout, uncommitted
pclaude discard <agent>                 # removes the worktree and its branch
```

Read the diff before applying it. If `apply` reports conflicts, nothing was changed. Add `--force` to `discard` only if the user agrees to lose the changes.

## Report

An agent's answer is a report, not proof: check what matters before you pass it on. `pclaude agents` shows the cost of each agent, `pclaude usage` the spending of the month. `pclaude start --help` lists every option.

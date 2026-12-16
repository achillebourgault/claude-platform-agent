# Background agents

`pclaude start` runs a Claude agent on its own, in the background, on your Claude Platform credits. Anyone with a shell can use it: you, a script, a pclaude session, Claude Code, Codex. Nothing has to be installed or registered on their side.

```sh
id=$(pclaude start "Review src/api for race conditions. Report file and line for each.")
pclaude logs -f $id                           # follow it live
pclaude wait $id                              # get the result
pclaude send $id "Fix the second one."        # continue the same conversation
```

`start` takes the same options as `pclaude` (`-m`, `-e`, `--permission-mode`, `--add-dir`, `--allowed-tools`, `--max-budget`, `--auto-compact`, `--thinking`, `--mcp-config`...), plus `-C <folder>` to work elsewhere than the current folder, `-n <name>` to name it, `--worktree` and `--wait`. The task can come from stdin, which avoids quoting problems with long or multi-line tasks: `Get-Content task.md | pclaude start`.

## Waiting and answering

`pclaude wait` takes one or several ids and prints, for each, its state and its full answer, including the replies to messages sent while it worked. The exit code tells a script what happened:

| Code | Meaning |
|---|---|
| 0 | all done |
| 1 | at least one failed or was stopped |
| 3 | at least one needs an answer; the output shows the request and the command that answers it |
| 4 | still working when the time was up |

Outside a terminal it gives up after 100 seconds, because the shell tools of agents usually cut a command after two minutes. An agent that can run commands in the background should use `pclaude wait <id> --timeout 0` that way: it is notified when the work is done, and waiting costs no tokens.

```sh
pclaude answer $id allow                      # a permission or a plan; --remember to stop asking for the same thing
pclaude answer $id deny "use the staging database"
pclaude answer $id "PostgreSQL"               # a question: one argument per question, in order
```

## Continuing the conversation

`pclaude send` queues a message for the end of the current turn. `--steer` gives it to the agent during the turn, `--interrupt` stops the turn and starts with the message. `-m` and `-e` change the model and the effort from the next turn on.

A message can also be a command of the conversation, as in a session:

```sh
pclaude send $id "/compact keep the list of files changed" --wait   # compact now; the thread notes the sizes before and after
pclaude send $id "/context" --wait                                  # how full the context window is
pclaude send $id "/cost" --wait                                     # tokens and cost of the conversation
```

`pclaude agents --json` gives everything about each agent, including its `sessionId`. `pclaude -p -r <sessionId> "..."` answers in that same conversation without the agent, and `--fork-session` does it in a copy, leaving the agent's conversation as it was.

## Following an agent

`pclaude logs <id>` prints the last 30 entries in a short form, so that an agent can check on another one cheaply. It works while the agent is working: every message and tool call is there as soon as it is done. `--full` adds the tool outputs, `-n` changes the number of entries, `--json` gives the raw events and `-f` follows the work live. Inside a pclaude session, `/threads` opens the same view from a menu.

`pclaude attach <id>` opens the conversation in an interactive pclaude session once the agent is at rest. You can continue it there, then go back to `send`.

## Agents that edit in parallel

Two agents in the same folder can overwrite each other's work. `pclaude start --worktree` gives an agent its own git worktree, on a new branch `pclaude/<id>` that starts from your last commit. Your uncommitted changes are not in it (`start` says so when there are some), nor are ignored files such as `node_modules` or `.env`.

```sh
pclaude diff <id> [--stat]      # everything the agent changed, committed or not, even while it works
pclaude apply <id>              # put it in your checkout as uncommitted changes
pclaude discard <id>            # remove the worktree and its branch
```

`apply` is all or nothing: when a file conflicts with yours, nothing is touched and the files are listed. `--3way` applies the rest and leaves conflict markers in those files. After another `send`, `apply` brings only what is new. `discard` refuses to drop changes you have not applied, unless you add `--force`.

The 30-day cleanup removes the worktree and the branch too, except when they hold changes that were not applied.

## Agents that start agents

A pclaude session knows these commands: ask it to "start two agents on these modules" and it does. Your configuration decides how far it can go:

| Key | Default | Effect |
|---|---|---|
| `delegate` | `true` | whether agents may start agents at all |
| `max-depth` | `1` | levels of agents that may start agents; with 1, a session starts some and those cannot start more |
| `max-agents` | `8` | agents working at the same time, whoever started them |
| `agent-budget` | no limit | ceiling in USD for each run of an agent |
| `monthly-budget` | no limit | ceiling in USD for everything pclaude spends in a billing cycle, agents included |

```sh
pclaude config set max-agents 3
pclaude config set agent-budget 5
```

An agent cannot start another one with `bypassPermissions` unless it runs with it itself.

## From Claude Code, Codex or any other agent

`npm run setup` offers to add the [pclaude skill](../skills/pclaude/SKILL.md) to the folders where agents look for skills:

- `~/.claude/skills` for Claude Code (or the `skills` folder of `CLAUDE_CONFIG_DIR` when that variable is set);
- `~/.agents/skills`, shared by Codex, Copilot CLI, Gemini CLI, OpenCode and others.

An agent loads it when you mention pclaude or ask for an agent on your credits. For an agent that has no skills, or looks for them elsewhere, copy `skills/pclaude` to its folder, or add a line to your `AGENTS.md`:

> `pclaude start "task"` runs a Claude agent on my Claude Platform credits. See `pclaude start --help`.

The agent then uses the commands above like any other shell command. `pclaude start --help` gives it everything it needs.

Codex runs commands in a sandbox without network or access to your home folder, which pclaude needs (inside it, the command may not even be found). Tell it to run `pclaude` outside the sandbox, and approve it when asked.

## How it works

An agent has a process only while it works. It is detached from the terminal that started it, and other commands talk to it through a local socket protected by a token. When the turn is over the process exits, and the next message starts another one that resumes the conversation, so idle agents cost nothing and there is no daemon to manage.

Each agent has a folder in `~/.pclaude/agents/<id>` with its settings, its state and its thread. Those that ended more than 30 days ago are removed; the conversations themselves stay in `~/.claude/projects`, with your other sessions.

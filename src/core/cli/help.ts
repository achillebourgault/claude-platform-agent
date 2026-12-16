import { EFFORTS, MODEL_ALIASES, PERMISSION_MODES } from "../config/models.js";
import { CONFIG_KEYS } from "../config/settings.js";
import { bold, line } from "../ui/style.js";

export function displayHelp(): void {
    line(`
${bold("Claude Platform Agent")}: Claude agents on your machine, billed to your Claude Platform API key

${bold("Usage")}
  pclaude                         Open the interactive CLI in the current folder
  pclaude [options] "prompt"      Run the prompt, then stay open for more messages
  pclaude -p [options] "prompt"   Single prompt: print the result and exit
  pclaude -c | pclaude -r <id>    Resume the last conversation | a specific session
  pclaude sessions                List the sessions of the current folder
  pclaude usage [--json]          Spending of this billing cycle and the monthly budget
  pclaude update                  Get the latest version from git and rebuild
  pclaude config [show]           Show the configuration
  pclaude config set <key> <val>  Change a default (config unset <key> removes it)
                                  ${CONFIG_KEYS.join(", ")}

${bold("Background agents")} (details: pclaude start --help)
  pclaude start "task"                    Start an agent and print its id
  pclaude agents | logs <id> [-f]         List the agents | show or follow a thread
  pclaude wait <id>... | send <id> "msg"  Get the results | continue the conversation
  pclaude answer | stop | attach <id>     Answer a request | stop | open interactively
  pclaude diff | apply | discard <id>     Review | take | drop the changes of a --worktree agent

${bold("Options")}
  -m, --model <model>        ${MODEL_ALIASES.join(", ")} or a claude-... id
  -e, --effort <level>       ${EFFORTS.join(", ")}
  --permission-mode <mode>   ${PERMISSION_MODES.join(", ")}
  --thinking | --no-thinking Show a summary of the reasoning
  --add-dir <folder>         Extra folder the agent may access (repeatable)
  --allowed-tools <list>     Tools that never ask, e.g. "Bash(git log:*),Read"
  --disallowed-tools <list>  Tools the agent may not use
  --append-system-prompt <t> Extra instructions added to the system prompt
  --mcp-config <file>        JSON file with MCP servers
  --fork-session             With -r/-c: continue in a copy of the session
  --output-format <fmt>      With -p: text (default), json or stream-json
  --cache-ttl <auto|5m|1h>   Prompt cache lifetime (auto: 1h in a session, 5m with -p)
  --auto-compact <tokens>    Compact the conversation at this size: 100k to 1m, or auto
  --max-turns <n>            Limit the number of agent turns
  --max-budget <usd>         Maximum estimated spend in USD
  -p, --print  -i, --interactive  -c, --continue  -r, --resume <id>
  -h, --help   -v, --version

${bold("In a session")} (Enter queues a message; the agent can also ask you questions)
  Ctrl+S  send now (injected as soon as possible, without interrupting)
  Ctrl+X  interrupt the current work and send
  Esc / Ctrl+C  interrupt   ·   Ctrl+C ×2 or /exit  quit
  Ctrl+J  new line (pasting multi-line text works too)
  Alt+V   paste an image from the clipboard ("[Image #1]" in the message)
  Type / for the list of commands (/help describes them); !command runs a shell command;
  @path completes file names; Shift+Tab cycles the permission mode; PgUp/PgDn scroll.

${bold("Examples")}
  pclaude -m sonnet -e low "Analyze this project and fix the errors"
  pclaude -p -m haiku "Summarize README.md"
  pclaude -c
  pclaude start --worktree "Write the missing tests of src/api"
`);
}

export function displayAgentsHelp(): void {
    line(`
${bold("Background agents")}: each one works on its own, in a conversation you can follow and continue

  pclaude start [options] "task"      Start an agent and print its id (the task can also come from stdin)
  pclaude agents [-a] [--json]        List the agents: id, state, time, cost, name
  pclaude wait <agent>...             Wait for the results. Returns early when an agent needs an answer
  pclaude logs <agent> [-f] [--full]  Show the thread; -f follows it live, --full keeps tool outputs, -n <entries>
  pclaude send <agent> "message"      Continue the conversation; queued if the agent is working
  pclaude answer <agent> allow|deny   Answer a permission or a plan (deny "reason"), or a question ("<answer>")
  pclaude stop <agent>...             Stop the current work; send starts it again
  pclaude attach <agent>              Open the conversation in its interactive interface
  pclaude diff <agent> [--stat]       What a --worktree agent changed since it started, committed or not
  pclaude apply <agent> [--3way]      Put those changes in your checkout, uncommitted; all or nothing, --3way leaves conflict markers
  pclaude discard <agent> [--force]   Remove its worktree and branch (refused while changes are not applied)

${bold("start")}
  -m, --model   -e, --effort   --permission-mode   --add-dir   --append-system-prompt
  --allowed-tools   --disallowed-tools   --max-turns   --max-budget   --thinking   --cache-ttl   --auto-compact
  --mcp-config               Same meaning as for pclaude; what is not given comes from the configuration
  -C, --cwd <folder>         Where it works (default: the current folder)
  -n, --name <name>          A name usable in place of the id
  --worktree                 Work in a new git worktree (branch pclaude/<id>) of the repository of --cwd, so that agents
                             editing at the same time do not collide. Changes come back with diff and apply
  -w, --wait                 Wait and print the result instead of the id
${bold("wait")}
  --any                      Return as soon as one agent is done
  -t, --timeout <seconds>    0 for no limit. Default: none in a terminal, 100 otherwise
  Exit code: 0 done, 1 failed or stopped, 3 an answer is needed, 4 still working
${bold("send")}
  --steer                    Take the message into account during the current turn
  --interrupt                Stop the current turn and start with the message
  -m, --model   -e, --effort Change them from the next turn on
  A message can also be a command: "/compact [what to keep]", "/context" (how full the context is), "/cost"
`);
}

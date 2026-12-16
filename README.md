# Claude Platform Agent

**Spend the Claude Platform API credits included in your Claude plan on real coding work.**

Claude Max, Ultra and Team plans come with [monthly Claude Platform API credits](https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers): $100 on Max, $200 on Ultra, up to $500 pooled on Team. Claude Code does not use them, and they expire at the end of each billing cycle.

`pclaude` is a coding agent for your terminal that runs on those credits. It works like Claude Code: it reads and edits your files, runs commands, searches the web, uses your `CLAUDE.md`, skills and MCP servers, and asks before doing anything risky. A [`CLAUDE-API.md`](#configuration) gives it its own rules, apart from Claude Code. What you do with it does not count against your plan's usage limits.

It also works with API credits you bought, without any plan.

![pclaude runs the failing tests of a small project, finds the bug, asks permission to edit the file, fixes it and runs the tests again](docs/demo.gif)

[Install](#install) · [Use it](#use-it) · [Background agents](#background-agents) · [Spending](#spending) · [Configuration](#configuration) · [Troubleshooting](#troubleshooting)

## Install

You need Node.js 20 or newer.

1. **Claim your credits** (skip this if you bought credits yourself). On [claude.ai](https://claude.ai), go to **Settings > Billing** and link a Claude Platform organization. On Team, an owner does it under **Organization settings > Billing**.
2. **Create an API key in that same organization**, on the [Claude Platform](https://platform.claude.com/settings/keys). A key from another organization would not use the credits.
3. **Install pclaude:**

```sh
git clone https://github.com/achillebourgault/claude-platform-agent.git
cd claude-platform-agent
npm run setup
```

The setup installs and builds the project, adds the `pclaude` command, then asks for your API key. Open a new terminal afterwards.

To update, run `pclaude update`: it pulls the latest commit and rebuilds. A session tells you when there is one (checked once a day; `pclaude config set check-updates false` turns this off).

**Your key stays with pclaude**, in `~/.pclaude/api-key`. Claude Code and your other programs do not see it, so Claude Code stays on your plan. Without that file, pclaude uses the `ANTHROPIC_API_KEY` variable, which is handy on a CI machine. On your own computer, avoid this variable: Claude Code reads it too and may spend your credits. If it is set, `npm run setup` offers to move the key to pclaude.

## Use it

Run it in the folder you want to work on:

```sh
pclaude                                       # open a session
pclaude "Find why the tests fail and fix it"  # open a session with a first message
pclaude -p "Summarize README.md"              # answer once and exit, for scripts
pclaude -c                                    # continue the last conversation of this folder
pclaude -r <session-id>                       # resume a specific one (pclaude sessions lists them)
pclaude -m opus -e high "..."                 # choose the model and effort
```

A prompt can also come from stdin: `Get-Content task.md | pclaude -p`.

Conversations are shared with Claude Code: `pclaude -r` and Claude Code's `/resume` see the same sessions.

### In a session

| Key | Effect |
|---|---|
| Enter | send (queued if the agent is working; sent when its turn ends) |
| Ctrl+S | send now, without interrupting the agent |
| Ctrl+X | interrupt the agent, then send |
| Esc / Ctrl+C | interrupt (Ctrl+C twice or `/exit` to quit) |
| Ctrl+J | new line |
| Alt+V | paste an image from the clipboard |
| Shift+Tab | change the permission mode (default, acceptEdits, plan, auto) |
| PgUp / PgDn, mouse wheel | scroll |
| Mouse drag | select text and copy it |
| `@` / `/` | complete a file name / a command |
| `!command` | run a shell command; its output goes with your next message |

Type `/` to list the commands. The main ones: `/model`, `/resume`, `/rewind` (undo file edits and go back to an earlier message), `/fork`, `/compact`, `/context`, `/cost`, `/export`, `/threads` (background agents), `/config`. Your own commands and skills work as in Claude Code.

When you quit, the conversation is printed in the terminal with the command to resume it.

## Background agents

`pclaude start` runs an agent on its own while you keep working. Each one has a conversation you can follow and continue.

```sh
pclaude start "Write the missing tests of src/api"    # prints an id, e.g. k3x9f
pclaude agents                                        # what is running
pclaude logs -f k3x9f                                 # follow it live
pclaude wait k3x9f                                    # wait and print the result
pclaude send k3x9f "Also cover the error cases"       # continue the conversation
pclaude stop k3x9f
```

If an agent needs a permission or asks a question, `wait` shows it with the command to answer it (`pclaude answer k3x9f allow`).

**Several agents on the same project:** add `--worktree` so that each one works in its own git worktree, then take its changes when you are happy with them.

```sh
pclaude start --worktree "Migrate src/api to the new client"
pclaude diff k3x9f            # review what it changed
pclaude apply k3x9f           # bring the changes into your checkout, uncommitted
```

**From other agents:** these are ordinary shell commands, so any agent that can run commands can use them: Claude Code, Codex, a script, or pclaude itself.

`npm run setup` offers to add a [skill](skills/pclaude/SKILL.md) that teaches them these commands, in `~/.claude/skills` for Claude Code and in `~/.agents/skills` for Codex, Copilot CLI, Gemini CLI, OpenCode and the others that read it. Then ask, for example: "have pclaude review src/api". `pclaude update` keeps the skill up to date.

For an agent without skills, add this line to your `AGENTS.md`:

> `pclaude start "task"` runs a Claude agent on my Claude Platform credits. See `pclaude start --help`.

[docs/background-agents.md](docs/background-agents.md) has the details: exit codes, answering requests, worktrees, limits for agents that start agents.

## Spending

```sh
pclaude usage                           # what this billing cycle cost so far, by model and kind of run
pclaude config set billing-day 14       # the day your plan renews (and your credits with it)
pclaude config set monthly-budget 100   # stop at $100 per cycle
```

At 80% of the budget you are warned. Once it is reached, pclaude refuses new messages and new agents until the next cycle or until you raise it. `--max-budget <usd>` caps a single run.

The figures are estimates made by pclaude for what went through it. Your real balance is only on the [Billing page](https://platform.claude.com/spending/billing). When the credits run out, requests stop, unless the organization has purchased credits or auto-reload.

## Configuration

pclaude uses your Claude Code settings (`~/.claude/settings.json`) as defaults, and you can override them for pclaude only. It never changes Claude Code's settings.

```sh
pclaude config                  # every setting, its value and where it comes from
pclaude config set model opus
pclaude config unset model      # back to Claude Code's value or the default
```

| Key | Default | |
|---|---|---|
| `model` | `sonnet` | `haiku`, `sonnet`, `opus`, `fable` or a full model id |
| `effort` | `medium` | `low`, `medium`, `high`, `xhigh`, `max` |
| `permission-mode` | `auto` | `default`, `acceptEdits`, `plan`, `dontAsk`, `auto`, `bypassPermissions` |
| `thinking` | `false` | show a summary of the model's reasoning |
| `auto-compact` | `auto` | conversation size that triggers compaction, `100k` to `1m` |
| `cache-ttl` | `auto` | prompt cache lifetime: `5m`, `1h`, or `auto` (1h in a session, 5m otherwise) |
| `monthly-budget`, `billing-day` | none, `1` | see [Spending](#spending) |
| `delegate`, `max-depth`, `max-agents`, `agent-budget` | | limits for background agents, see [the details](docs/background-agents.md#agents-that-start-agents) |
| `check-updates` | `true` | say in a session when `pclaude update` has a newer version |

Project settings, `CLAUDE.md`, skills, hooks and `.mcp.json` are loaded as in Claude Code.

To give pclaude different rules from Claude Code, write a `CLAUDE-API.md` where you would put a `CLAUDE.md`. pclaude reads it in place of the `CLAUDE.md` of the same folder. To keep both, start `CLAUDE-API.md` with a link to it:

```markdown
Read [CLAUDE.md](CLAUDE.md) first. With pclaude, also:
```

`pclaude --help` lists the other command-line options (`--allowed-tools`, `--append-system-prompt`, `--mcp-config`, `--output-format`...).

pclaude keeps its own files in `~/.pclaude` (set `PCLAUDE_HOME` to move it). It writes nothing in your project, except `pclaude-<id>.md` when you run `/export`.

## Troubleshooting

- **"No usable API key"**: run `npm run setup` again in the project folder.
- **Claude Code uses your API credits instead of your plan** (`claude auth status` says `api_key`): `ANTHROPIC_API_KEY` is set for all your programs. Run `npm run setup`, accept to keep the key for pclaude only, then restart your terminals and editors.
- **The session starts with a warning that it is not authenticated with your API key**: another login was used and may not draw on your credits. Run `npm run setup` to check the key.
- **"Credit balance is too low"**: the key belongs to an organization without credits, or they are used up. Check the [Billing page](https://platform.claude.com/spending/billing) of the organization the key was created in.
- **The `auto` permission mode is refused for your account**: `pclaude config set permission-mode acceptEdits`.
- **`bypassPermissions`** runs everything without asking. Choose it at launch (`pclaude --permission-mode bypassPermissions`) or later with `/permissions`, which asks for a confirmation.

Used day to day on Windows. The test suite runs on Linux, macOS and Windows.

## Development

`npm run dev` runs the sources, `npm run build` builds `dist/`, `npm test` runs the unit and end-to-end tests against a local fake of the API (no account needed, nothing is spent). The [CI](.github/workflows/ci.yml) runs them on Linux, Windows and macOS. Dependency versions are pinned in `package.json`; there is no lockfile. The pre-commit hook raises the patch version at each commit.

## License

[ISC](LICENSE). An independent project, not made or endorsed by Anthropic.

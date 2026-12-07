# Claude

T3 Code drives your Claude Code installation, login, skills, and plugins.

## Set up Claude Code

Click **Set up** next to Claude Code on the Welcome page, or open Claude Code in **Settings → Providers**. T3 Code installs Claude Code with Anthropic's installer if it is missing, then starts Claude Code's own sign-in.

- Sign-in happens at claude.ai in your browser. T3 Code never asks for your Claude password.
- **Another device**: claude.ai shows a code after you sign in. Paste it into T3 Code.
- **Sign-in method**: Choose **Claude subscription** or **Anthropic Console**.
- You can still run `claude auth login` yourself, or choose **Do it in a terminal instead**. See [provider setup](./install.md#providers).

## Add another account

In **Settings → Providers**, add Claude and choose **Sign in with Claude Code**. Name the account and continue to sign-in: open the browser link, then paste the code from Claude into T3 Code. You can sign in from another device when the T3 Code environment runs remotely. To sign out, open that account's provider settings.

Each account has its own Claude configuration and conversation history. T3 Code does not copy global settings, skills, or plugins from your existing Claude installation; the account can still use project instructions and project skills.

To reuse an installed CLI account, choose **Use existing Claude Code**. Leave **CLAUDE_CONFIG_DIR path** empty for the CLI's default configuration. For a custom directory, sign in with `CLAUDE_CONFIG_DIR=/path/to/config claude auth login` and enter that directory in the provider settings. Keep `HOME` unchanged so Claude can find the system keychain. On mobile, tap **Add Claude account** in **Settings → Providers** and enter a name and the config folder; the login itself still happens on the environment's machine.

- Existing threads can only switch between Claude instances sharing the same config directory.
- For API keys, custom endpoints, and routers, choose **Use existing Claude Code** and put them in **Environment variables** (not **Launch arguments**). Independent subscription accounts use their own Claude login and ignore credential and endpoint overrides.
- Paths in `--settings` and `--append-system-prompt-file` expand `~` to the server's home directory; other relative paths resolve from the thread's workspace.

## Account pools

With two or more Claude accounts, you can offer them as one. In **Settings >
Account pools**, tick the Claude accounts to share and turn on **Pool these
accounts**. The model picker then shows a single Claude entry in place of the
ticked accounts. Each turn runs on an account that still has usage left. If an
account reaches its usage limit mid-turn, the turn continues on another account,
and the thread's model picker shows the account that ran it.

A thread stays on its account while that account is available. Moving a thread to
another Claude account continues from a summary of the conversation, because each
account keeps its own history.

Pooled accounts stay in **Settings**, where you can still select them and where
**Settings > Providers** shows which pool each belongs to and when a limited account
is available again. To bring an account back into the model picker, untick it or
turn the pool off. Threads stay on the account that last ran them.

## Compact long conversations

- **Auto-compact threshold**: Set **Auto-compact after** (`100000`–`1000000` tokens) in the Claude instance settings to trigger summarization earlier without changing the model's context window.
- **Manual compaction**: Send `/compact` in chat.
- **Idle compaction (>200k tokens)**: Configure **Settings → Providers → Advanced → Compact idle threads** (overridable per instance):
  - **When you return** (default): Shows a **Compact** chip next to Send once Claude's prompt cache expires (~1 hour on subscriptions, 5 min on API/Bedrock/Vertex). Click it to switch to **Keep** if you want full history.
  - **Before the cache expires (beta)**: Automatically sends `/compact` shortly before the cache expires while history is still cached (falls back to **When you return** if missed).
  - **Never**: Disables idle compaction prompts.

## Steering, usage limits, and tasks

- **Steering**: Steered messages wait until Claude finishes its active tool calls, then enter the same turn (or queue for the next turn if Claude exits or drops them).
- **Usage limits**: Mid-turn limit hits display the window and reset time; Claude holds the turn until reset, or you can stop and resume later.
- **Task lists**: Add `CLAUDE_CODE_ENABLE_TODO_TOOLS=1` in the instance's **Environment → Variables** to show Claude's task list progress in web and desktop threads.
- **Auto mode**: Uses Claude Code's native auto mode (disabled if `disableAutoMode` is set in Claude's managed, user, or project settings). See [Permission modes](./permission-modes.md).

## Skills and MCP sign-in

- **Skills**: Loaded from `<CLAUDE_CONFIG_DIR>/skills`, the project's `.claude/skills` (config dir wins on name collisions), and enabled Claude plugins (e.g. `plugin:review`). Invoke via `$`. Send `disable-model-invocation` skills one per message.
- **MCP OAuth**: When a Claude MCP server needs sign-in, click **Sign in** on the thread notice, approve in your browser, and paste the final redirect URL into T3 Code (**Finish sign-in**). Connectors added on `claude.ai` authenticate there instead.

## Claude in Chrome

To use the [Claude in Chrome extension](https://code.claude.com/docs/en/chrome) in T3 Code threads, add `--chrome` to **Launch arguments** in the Claude instance settings (applies to new sessions). Requires a direct Anthropic `/login` plan—not supported with API keys, `setup-token`, Bedrock/Vertex, or WSL.

## OpenRouter and local routers

Choose **Use existing Claude Code** and set a separate config directory (e.g. `~/.claude_openrouter`, after running `/logout` if it had a cached Anthropic login). Keep **Binary path** set to `claude` and set **Environment variables**:

| Variable               | Value                                    |
| ---------------------- | ---------------------------------------- |
| `ANTHROPIC_BASE_URL`   | `https://openrouter.ai/api`              |
| `ANTHROPIC_AUTH_TOKEN` | Your OpenRouter API key (mark Sensitive) |
| `ANTHROPIC_API_KEY`    | Explicitly empty                         |

Add unlisted OpenRouter models via **Add custom model** in the instance settings. See the [OpenRouter Claude Code guide](https://openrouter.ai/docs/cookbook/coding-agents/claude-code-integration) or [Claude Code Router](https://github.com/musistudio/claude-code-router) for local router setup.

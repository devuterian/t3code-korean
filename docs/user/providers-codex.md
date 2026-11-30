# Codex

Use a Codex CLI account or ChatGPT subscription sharing to code in T3 Code.

## Sign in with Codex CLI

In **Settings > Providers**, choose **Add provider**, then **Codex** and **Sign in
with Codex CLI**. Name the account and continue to sign-in. T3 Code stores this
account's login separately. The account shares your Codex skills, plugins, and
thread history.

If Codex is unavailable, install it from the account's setup panel before signing
in. T3 Code installs it on the selected environment's machine.

For a T3-managed installation, use **Refresh provider status** in **Settings >
Providers** to check for the latest stable Codex release, then choose **Update
Codex** when offered. On mobile, the update is offered under **Provider accounts**.
Updates install only when requested; a failed update keeps the previous runtime.

Choose **Device code** to sign in from any device. Enter the displayed code on the
OpenAI page and choose your account. Choose **Browser on server machine** to sign
in with a browser on the machine running the T3 Code environment.

Use **Open browser** if the sign-in page does not open. You can cancel and retry,
change accounts, or sign out in the provider's settings. Signing out stops this
account's running threads and keeps their history. On mobile, open **Provider
accounts** to sign in or out of an account you have configured.

## Connect with ChatGPT sharing

Connect during onboarding or in **Settings → Providers** (select your target environment first for remote machines). T3 Code manages the Codex runtime and signs you in via OpenAI.

- Manage shared usage and credits through **Manage usage** in T3 Code.
- **Remote sign-in**: If sign-in doesn't return automatically, paste the full `localhost` redirect URL into the sign-in panel.
- **Speed options**: Fast and Ultrafast speeds are not available through ChatGPT sharing—[use an existing Codex login](#use-an-existing-codex-login) instead.
- Disconnecting stops running threads while preserving history.

## Use an existing Codex login

Choose **Use existing Codex CLI** when adding the provider to use the CLI's current
login and settings. Run `codex login` on the environment's machine to sign in.
[Provider setup](./install.md#providers) covers installation and custom configuration.

If provider status checks time out on a slower machine, set `T3CODE_CODEX_PROBE_TIMEOUT_MS=60000` in the server environment and restart. See [Provider check timeouts](./install.md#provider-check-timeouts).

## Use Traex bridge

Run traex-bridge at `127.0.0.1:8317` on the selected environment's macOS or Linux
machine. Store its API key in `~/.traex-bridge/api-key` on that machine.
In **Settings > Providers**, choose **Add provider**, then **Traex**.
The preset uses Codex from that machine's PATH or a copy T3 Code has installed.
To use another executable, set its path in **Config**.

Traex stores its sessions and configuration in a separate Codex home.

## Use multiple accounts

Add another ChatGPT account in **Settings → Providers**, then select the account
from the thread's model picker. Compatible accounts can continue the same thread.
Connecting accounts through T3 Code leaves your CLI login unchanged.

To show your accounts as one entry in the model picker, pool them in **Settings >
Account pools**. Pooled ChatGPT accounts that share a Codex home resume the same
thread natively when a turn moves between them. An account with its own Codex home,
such as Traex, continues from a summary of the conversation instead.

For multiple CLI logins, configure a **shadow home** so work and personal accounts can continue the same threads:

```bash
mkdir -p ~/.codex_personal
CODEX_HOME=~/.codex_personal codex login
```

| Instance       | CODEX_HOME path | Shadow home path    |
| -------------- | --------------- | ------------------- |
| Codex Work     | `~/.codex`      | _(leave empty)_     |
| Codex Personal | `~/.codex`      | `~/.codex_personal` |

- Both instances must share the same **CODEX_HOME path**. Keep the shadow directory fresh—don't copy your full Codex home into it.
- The shadow account needs file-based credential storage (`auth.json`); see [OpenAI's credential storage guide](https://learn.chatgpt.com/docs/auth#credential-storage).
- Use a separate **CODEX_HOME path** (no shadow home) if you want completely isolated sessions.

To switch accounts mid-thread, pick another compatible Codex instance sharing the same **CODEX_HOME path** from the model picker.

## Features and options

- **Image generation**: Supported when your Codex version, model, and account allow it. If disabled in Codex config, add `-c features.image_generation=true` to the instance's **Launch arguments** (applies to new sessions).
- **Async questions**: Codex can ask a question while continuing to work; answer in the question panel (steers the active turn or starts a new one) or dismiss it without sending.
- **App access approvals**: Respond to external app access requests directly in chat (one-time, session, or permanent depending on the tool).
- **MCP OAuth sign-in**: Click **Sign in** on the thread notice, approve in your browser, and paste the final redirect URL into **Finish sign-in** (requires provider management permission).
- **Daybreak**: Models with cyber access programs show a **Cyber Access** option (`Standard` or `Daybreak`, initialized from `daybreak = true` in `config.toml`).
- **Usage limits**: Limit stops display the exhausted window, reset time, and (on workspace plans) whether credits or spend limits need adjustment.
- **Feedback to OpenAI**: Send `/feedback <description>` in an existing Codex thread to upload conversation and Codex logs to OpenAI.

## OpenAI Chrome extension

Using your signed-in Chrome profile via [OpenAI's Chrome extension](https://learn.chatgpt.com/docs/chrome-extension) requires a browser connection for the Codex thread. For remote environments, forward the remote page's port or use a reachable URL—T3 Code's built-in preview browser uses its own separate session.

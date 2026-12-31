# Pi Quota Guard

**Keep your place when Codex quota runs low.** See both usage windows in the Pi footer, save a local handoff and decide when to resume.

[简体中文说明](./README.zh-CN.md) · 在 Pi 内执行 `/qguard lang zh`，再执行 `/qguard on`。余额恢复后由你确认继续。

Example footer with simulated readings

```text
Left 5h 68% | Week 52%
Paused · Left 5h 8% | Week 46% · /qguard
```

This community extension is for Pi's interactive terminal and the **openai-codex** OAuth provider with both 5-hour and weekly windows. It uses an undocumented ChatGPT endpoint that may change. It is not affiliated with OpenAI or the Pi team. Check [official usage](https://chatgpt.com/settings/usage) before relying on a reading.

## Quick start

Use Node.js 22.19 or newer. Tested with Pi 1.12.0 and simulated provider responses. The extension has no runtime dependencies outside Node and its Pi host.

```sh
pi -e npm:pi-quota-guard
```

To install persistently, run `pi install npm:pi-quota-guard` in a shell, then restart Pi. For a local checkout use `pi -e ./index.js` in the package folder.

1. In Pi, check the provider with `/model`. Use the official `openai-codex` OAuth login.
2. Run `/qguard on` in a trusted working directory. Review the data notice. Each new session starts with the guard off.
3. Run `/qguard` for reset times and the handoff path. Try `/qguard pause`, then `/qguard resume` with an empty editor. Confirming puts a draft in the editor. Only Enter sends it.

## Commands

| Command | Effect |
| --- | --- |
| `/qguard lang auto` | Follow the local language. Use `/qguard lang en` or `/qguard lang zh` to override. |
| `/qguard on` | Enable checks and checkpoints for this session after confirmation. |
| `/qguard` | Show the last reading, reset times when available, and the checkpoint path. |
| `/qguard check` | Request a fresh reading subject to a 5-second minimum and backoff. |
| `/qguard pause` | Pause further work without killing external processes. |
| `/qguard resume` | Recheck both windows and request confirmation. Keep any existing editor draft. |
| `/qguard off` | Stop checks and blocking after confirmation. Retain the local files. |

To set a default for new sessions, set `PI_QGUARD_LANG` to `en` or `zh` before launching Pi. Auto mode otherwise uses LC_ALL, LC_MESSAGES, LANG, then Node's locale. Chinese locales use Simplified Chinese. Other locales use English. The language override is stored on the Pi session branch. Switching languages keeps the pause and the original text of past events and summaries.

## What happens near a limit

The lower of the two remaining percentages determines the action. The guard checks every five minutes and at input or turn boundaries, with at most one automatic check per minute during normal use.

| Remaining | Action |
| --- | --- |
| Above 30% | Monitor. |
| Above 20% through 30% | Warn. |
| Above 10% through 20% | Ask the model to save a handoff and finish the turn. |
| 10% or less, a blocked account, or an invalid reading | Pause further work until the user intervenes. |

When paused, an automatic refresh never resumes the model. Both windows must read above 10% to unlock. A session reopened with `pi --resume` needs the extension loaded. If the endpoint is unavailable, you can explicitly disable the guard with `/qguard off`.

Checks are periodic. A single request can exhaust the allowance between checks. The guard requests cancellation at turn boundaries and can block new tool calls. Other sessions, independent agents, requests already sent and running jobs remain outside its control. Avoid running multiple writers on the same session or combining this extension with automatic retry or resume plugins. Cache warming is suppressed for protected sessions.

## Local records and privacy

Pi supplies the current OAuth credential. The guard sends a read-only GET to `https://chatgpt.com/backend-api/wham/usage` with the access token and account ID. Redirects are disabled. The extension has no separate token store, telemetry or translation service. Quota checks do not request model inference. Checkpoint prompts, tool calls and resumed conversations can still consume normal model usage.

The extension writes `.pi/quota-guard/<session-id>/CHECKPOINT.md` and `state.json` in the working directory. Exclude `.pi/quota-guard/` from Git. The latest 16 events may contain tool names and write/edit paths. The optional model-authored summary can contain project information and may be stale or missing. Inspect it before sharing or sending it back to a model. Review existing outputs, logs and running jobs before repeating work. These files are not backups of project files or solver memory.

Unsupported configurations include the native `openai` login, API keys, custom base URLs, weekly-only plans, virtual routers, non-persistent sessions and headless modes. If the provider changes, return to a supported model or explicitly disable protection.

## Development

From the full source directory, run `npm run verify` for offline tests and an npm file-list check. To remove an npm installation, run `pi remove npm:pi-quota-guard`. Local records are retained.

[Pi extensions](https://docs.earendil.com/pi/latest/extensions) · [Pi packages](https://docs.earendil.com/pi/latest/packages) · [MIT license](./LICENSE)

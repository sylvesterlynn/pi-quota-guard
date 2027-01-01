# Pi Quota Guard

**Keep your place when Codex quota runs low.** See available usage windows in the Pi footer, save a local handoff and decide when to resume.

[简体中文说明](./README.zh-CN.md) · [npm package](https://www.npmjs.com/package/pi-quota-guard) · 在 Pi 内执行 `/qguard lang zh`，再执行 `/qguard on`。余额恢复后由你确认继续。

Example footer with simulated readings

```text
Plus | Left 5h 68% | Week 52%
Pro | Left Week 58%
Paused · Left 5h 8% | Week 46% · /qguard
```

This community extension is for Pi's interactive terminal and the **openai-codex** OAuth provider with either both windows or a recognized weekly-only plan. It uses an undocumented ChatGPT endpoint that may change. It is not affiliated with OpenAI or the Pi team. Check [official usage](https://chatgpt.com/settings/usage) before relying on a reading.

## Quick start

Use Node.js 22.19 or newer. Tested with Pi 1.12.0 and simulated provider responses. The extension has no runtime dependencies outside Node and its Pi host.

```sh
pi -e npm:pi-quota-guard
```

To install persistently, run `pi install npm:pi-quota-guard` in a shell, then restart Pi. For a GitHub installation use `pi install git:github.com/sylvesterlynn/pi-quota-guard`; for a local checkout use `pi -e ./index.js` in the package folder. Keep only one installation active.

1. In Pi, check the provider with `/model`. Use the official `openai-codex` OAuth login.
2. Run `/qguard on` in a trusted working directory. Review the data notice. Each new session starts with the guard off.
3. Run `/qguard` for reset times and the handoff path. Try `/qguard pause`, then `/qguard resume` with an empty editor. Confirming puts a draft in the editor. Only Enter sends it.

## Commands

| Command | Effect |
| --- | --- |
| `/qguard lang auto` | Follow the local language. Use `/qguard lang en` or `/qguard lang zh` to override. |
| `/qguard on` | Enable checks and checkpoints for this session after confirmation. |
| `/qguard` | Show the last reading, reset times when available, and the checkpoint path. |
| `/qguard stats` | Show hourly rates, weekly allowance per day and estimated depletion. |
| `/qguard limits` | Inspect or change per-window thresholds for the current session. |
| `/qguard check` | Request a fresh reading subject to a 5-second minimum and backoff. |
| `/qguard pause` | Pause further work without killing external processes. |
| `/qguard resume` | Recheck both windows and request confirmation. Keep any existing editor draft. |
| `/qguard off` | Stop checks and blocking after confirmation. Retain the local files. |

To set a default for new sessions, set `PI_QGUARD_LANG` to `en` or `zh` before launching Pi. Auto mode otherwise uses LC_ALL, LC_MESSAGES, LANG, then Node's locale. Chinese locales use Simplified Chinese. Other locales use English. The language override is stored on the Pi session branch. Switching languages keeps the pause and the original text of past events and summaries.

## Understanding /qguard stats

These are account-level changes across clients, including shared usage where applicable. A fall from 60% to 58% is two percentage points (pp). These estimates do not trigger a pause.

- **Hourly use** is the change per hour over the latest 15–60 minutes of continuous readings, independently for each window. Samples are reduced to one per minute. A gap over 15 minutes starts a new hourly series. The 60-minute boundary is interpolated when needed.
- **Weekly allowance per day** divides the observed change since the first valid reading in this weekly cycle by elapsed days, including idle time. It appears after six hours and is marked preliminary for the first 24 hours. Without a reliable reset, a gap longer than 15 minutes restarts the baseline.
- **Estimated weekly exhaustion** extrapolates the daily rate to zero in local time. If 60% remains and the last day cost 20 pp, the projected duration is three days. A reset sooner than that is reported instead. Insufficient data, no consumption or a missing reset suppresses the date. A refill, cycle change, material reset shift or clock rollback restarts the affected baseline.

## Plan detection and thresholds

Plus and Business Standard require both windows. A weekly window alone is accepted only for recognized Pro variants and explicitly identified Business Premium. Both valid windows are checked when present. An unknown or ambiguous plan missing a window triggers a temporary hold. Per-model limits and credits are outside the guard. Compare [OpenAI's shared limits](https://help.openai.com/en/articles/20001625-understanding-chatgpt-and-codex-shared-usage-limits).

| Remaining allowance | Warn | Request handoff | Pause |
| --- | ---: | ---: | ---: |
| Five hours | 30% | 20% | 10% |
| Weekly | 20% | 10% | 5% |

Remaining values are rounded down for decisions. Thresholds are inclusive. The strictest applicable action wins. A server denial takes precedence. Change session-specific thresholds in descending order with `/qguard limits 5h 30 20 10` or `/qguard limits week 20 10 5`. Use `/qguard limits reset` for defaults. The old 0.2.1 weekly settings can be restored with `/qguard limits week 30 20 10`. Editing the numbers never clears a hard pause.

While active, checks run every five minutes and at input or turn boundaries, with at most one automatic check per minute. At the first tick after 15 idle minutes, polling sleeps. Interactive input, `/qguard` or `/qguard check` requests a new reading.

A temporary hold clears on a safe reading without resubmitting text or restarting work. The last query failure category and time are retained for diagnosis. Low quota, user-initiated pauses, provider changes and explicit usage restrictions still require `/qguard resume`. Every applicable window must read above its own stop threshold to unlock. A session reopened with `pi --resume` needs the extension loaded. If the endpoint is unavailable, you can explicitly disable the guard with `/qguard off`.

Checks are periodic. A single request can exhaust the allowance between checks. The guard requests cancellation at turn boundaries and can block new tool calls. Other sessions, independent agents, requests already sent and running jobs remain outside its control. Avoid running multiple writers on the same session or combining this extension with automatic retry or resume plugins. Cache warming is suppressed for protected sessions.

## Local records and privacy

Local statistics under `~/.pi/agent/quota-guard-stats/` (or the corresponding PI_CODING_AGENT_DIR subdirectory) use a digest of account, available user identifier and plan as the filename. Only timestamps, baseline and recent percentages are stored. Sessions on the same machine share observations. Disk errors fall back to memory without disabling quota protection. To reset statistics, close all Pi instances and move this directory aside.


Pi supplies the current OAuth credential. The guard sends a read-only GET to `https://chatgpt.com/backend-api/wham/usage` with the access token and account ID. Redirects are disabled. The extension has no separate token store, telemetry or translation service. Quota checks do not request model inference. Checkpoint prompts, tool calls and resumed conversations can still consume normal model usage.

The extension writes `.pi/quota-guard/<session-id>/CHECKPOINT.md` and `state.json` in the working directory. Exclude `.pi/quota-guard/` from Git. The latest 16 events may contain tool names and write/edit paths. The optional model-authored summary can contain project information and may be stale or missing. Inspect it before sharing or sending it back to a model. Review existing outputs, logs and running jobs before repeating work. These files are not backups of project files or solver memory.

Unsupported configurations include the native `openai` login, API keys, custom base URLs, virtual routers, non-persistent sessions and headless modes. If the provider changes, return to a supported model or explicitly disable protection.

## Development

From the full source directory, run `npm run verify` for offline tests and an npm file-list check. To remove an npm installation, run `pi remove npm:pi-quota-guard`; for a GitHub installation use `pi remove git:github.com/sylvesterlynn/pi-quota-guard`. Local records are retained.

[Pi extensions](https://docs.earendil.com/pi/latest/extensions) · [Pi packages](https://docs.earendil.com/pi/latest/packages) · [MIT license](./LICENSE)

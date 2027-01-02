# Pi Quota Guard

**Keep your place when Codex quota runs low.** See available usage windows in the Pi footer, log progress locally and decide when to pause or resume.

[简体中文说明](./README.zh-CN.md) · [npm package](https://www.npmjs.com/package/pi-quota-guard) · [GitHub](https://github.com/sylvesterlynn/pi-quota-guard) · 在 Pi 内执行 `/qguard lang zh`，再执行 `/qguard on`。所有阈值只提醒，暂停和恢复由你决定。

Example footer with simulated readings

```text
Plus | Left 5h 68% | Week 52%
Pro | Left Week 58%
Left 5h 8% | Week 46% · Critical quota warning
```

This community extension is for Pi's interactive terminal and the **openai-codex** OAuth provider with either both windows or a recognized weekly-only plan. It uses an undocumented ChatGPT endpoint that may change. It is not affiliated with OpenAI or the Pi team. Check [official usage](https://chatgpt.com/settings/usage) before relying on a reading.

## Quick start

Use Node.js 22.19 or newer. Tested on Windows with Pi 1.12.0 and Node.js 24.13.0 using offline tests and simulated provider responses. The extension has no runtime dependencies outside Node and its Pi host.

```sh
pi -e npm:pi-quota-guard
```

To install persistently, run `pi install npm:pi-quota-guard` in a shell, then restart Pi. For a local checkout use `pi -e ./index.js` in the package folder.

1. In Pi, check the provider with `/model`. Use the official `openai-codex` OAuth login.
2. Run `/qguard on` in a trusted working directory. Review the data notice. Each new session starts with the guard off.
3. Run `/qguard` for reset times and the handoff path. Try `/qguard pause`, then `/qguard resume` with an empty editor. Confirming leaves the editor untouched and sends nothing.

## Verify the running version

Use `/qguard-version` even with monitoring off. It should report v0.4.0 and no registered `qg_checkpoint`. If an older tool appears, use the reported source path to locate its extension. Check `pi list`, `pi config`, `pi config --local`, personal and project extension directories and any `-e` arguments. Keep one copy active and restart Pi. Store backups outside extension directories.

0.4.0 registers no model tools, changes no active tools, and adds no instructions to the model prompt. The local event log is independent of user-requested files. The extension keeps previous summaries as historical records only. Existing conversation history can contain obsolete instructions to stop. Explicitly revoke those instructions and ask Pi to write and verify the intended output in the original session.

## Commands

| Command | Effect |
| --- | --- |
| `/qguard lang auto` | Follow the local language. Use `/qguard lang en` or `/qguard lang zh` to override. |
| `/qguard on` | Enable checks and checkpoints for this session after confirmation. |
| `/qguard` | Show the last reading, reset times when available, and the checkpoint path. |
| `/qguard-version` or `/qguard version` | Report the loaded version and any legacy checkpoint tool. |
| `/qguard stats` | Show hourly rates, weekly allowance per day and estimated depletion. |
| `/qguard limits` | Inspect or change per-window thresholds for the current session. |
| `/qguard check` | Request a fresh reading subject to a 5-second minimum and backoff. |
| `/qguard pause` | Pause further work without killing external processes. |
| `/qguard resume` | Confirm a manual resume even if readings are low or unavailable. Keep any existing editor draft. |
| `/qguard off` | Stop checks and blocking after confirmation. Retain the local files. |

To set a default for new sessions, set `PI_QGUARD_LANG` to `en` or `zh` before launching Pi. Auto mode otherwise uses LC_ALL, LC_MESSAGES, LANG, then Node's locale. Chinese locales use Simplified Chinese. Other locales use English. The language override is stored on the Pi session branch. Switching languages keeps the pause and the original text of past events and summaries.

## Understanding /qguard stats

These are account-level changes across clients, including shared usage where applicable. A fall from 60% to 58% is two percentage points (pp). These estimates do not trigger a pause.

- **Hourly use** is the change per hour over the latest 15–60 minutes of continuous readings, independently for each window. Samples are reduced to one per minute. A gap over 15 minutes starts a new hourly series. The 60-minute boundary is interpolated when needed.
- **Weekly allowance per day** divides the observed change since the first valid reading in this weekly cycle by elapsed days, including idle time. It appears after six hours and is marked preliminary for the first 24 hours. Without a reliable reset, a gap longer than 15 minutes restarts the baseline.
- **Estimated weekly exhaustion** extrapolates the daily rate to zero in local time. If 60% remains and the last day cost 20 pp, the projected duration is three days. A reset sooner than that is reported instead. Insufficient data, no consumption or a missing reset suppresses the date. A refill, cycle change, material reset shift or clock rollback restarts the affected baseline.

## Plan detection and thresholds

Plus and Business Standard require both windows. A weekly window alone is accepted only for recognized Pro variants and explicitly identified Business Premium. Both valid windows are checked when present. An unknown or ambiguous plan missing a window triggers a warning and shows quota as unavailable. Per-model limits and credits are outside the guard. Compare [OpenAI's shared limits](https://help.openai.com/en/articles/20001625-understanding-chatgpt-and-codex-shared-usage-limits).

| Remaining allowance | Warn | Suggest saving progress | Urgent alert |
| --- | ---: | ---: | ---: |
| Five hours | 30% | 20% | 10% |
| Weekly | 20% | 10% | 5% |

Remaining values are rounded down. Thresholds are inclusive. Notify on escalation to the highest applicable alert. A server denial receives its own warning. No reading, even zero, blocks work or tells the model to end a turn. Change session-specific thresholds in descending order with `/qguard limits 5h 30 20 10` or `/qguard limits week 20 10 5`. Use `/qguard limits reset` for defaults. The old 0.2.1 weekly settings can be restored with `/qguard limits week 30 20 10`. Editing the numbers never clears a manual pause.

While active, checks run every five minutes and at input or turn boundaries, with at most one automatic check per minute. At the first tick after 15 idle minutes, polling sleeps. Interactive input, `/qguard` or `/qguard check` requests a new reading.

Automatic checks run in the background. Timeouts, errors such as HTTP 429 on the usage endpoint, and missing or expired readings do not block input, tools or turns. The first failure warns once per outage. The footer shows that quota is unavailable. The extension retries with backoff and updates the footer on success. A slow or unavailable monitor may miss a low allowance. A model request can still be refused by the provider.

When upgrading from 0.3.2 or earlier, close Pi and back up the local extension directory before replacing its contents. Resume the original session. The extension preserves explicit manual pauses and clears previous automatic holds, including low quota and provider limits. It never replays input or restarts jobs.

**Only `/qguard pause` pauses work.** This command requests cancellation at turn boundaries and blocks further input and tool calls. Other sessions, running processes and requests already sent can continue. Cache warming is suppressed only while manually paused. Confirm `/qguard resume` to lift a manual pause even with low or unavailable readings. Check outputs and running processes before continuing.

If checkpoint storage fails, warnings stay visible and manual changes may persist only in memory. An unreadable session state disables monitoring for that load and leaves the original state file unchanged. Check the directory before reloading. The provider can still refuse requests.

## Local records and privacy

Local statistics under `~/.pi/agent/quota-guard-stats/` (or the corresponding PI_CODING_AGENT_DIR subdirectory) use a digest of account, available user identifier and plan as the filename. Only timestamps, baseline and recent percentages are stored. Sessions on the same machine share observations. Disk errors fall back to memory without disabling quota protection. To reset statistics, close all Pi instances and move this directory aside.


Pi supplies the current OAuth credential. The guard sends a read-only GET to `https://chatgpt.com/backend-api/wham/usage` with the access token and account ID. Redirects are disabled. The extension has no separate token store, telemetry or translation service. Quota checks do not request model inference. User requests, tool calls and resumed conversations can still consume normal model usage.

The extension writes `.pi/quota-guard/<session-id>/CHECKPOINT.md` and `state.json` in the working directory. Exclude `.pi/quota-guard/` from Git. The latest 16 events may contain tool names and write/edit paths. An older model-authored summary can contain project information and may be stale or missing. Inspect it before sharing or sending it back to a model. Review existing outputs, logs and running jobs before repeating work. These files are not backups of project files or solver memory.

Unsupported configurations include the native `openai` login, API keys, custom base URLs, virtual routers, non-persistent sessions and headless modes. If the provider changes, return to a supported model or explicitly disable protection.

## Development

From the full source directory, run `npm run verify` for offline tests and an npm file-list check. To remove an npm installation, run `pi remove npm:pi-quota-guard`. Local records are retained.

[Pi extensions](https://docs.earendil.com/pi/latest/extensions) · [Pi packages](https://docs.earendil.com/pi/latest/packages) · [GitHub](https://github.com/sylvesterlynn/pi-quota-guard) · [MIT license](./LICENSE)

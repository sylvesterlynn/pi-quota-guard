# Changelog

## [0.4.0]

- Remove the model-facing checkpoint tool, system prompt changes and changes to the active tool set. Keep local event logs and legacy summaries.
- A manual resume leaves the editor unchanged. All quota alerts remain advisory.
- Add `/qguard-version` and `/qguard version` to report legacy tools and their source when available.

## [0.3.2]

- All three thresholds now notify the user only. Low or zero quota, service errors and checkpoint failures never trigger a local pause. Removed the low-quota instruction to end the turn and the post-checkpoint tool block.
- Only `/qguard pause` initiates a pause. A confirmed manual resume works even if the quota is low or unknown. Suppress cache warming only during manual pauses.
- Clear legacy automatic holds on load. Preserve manual pauses and never replay blocked input.

## [0.3.1]

- Run automatic checks in the background. A stalled or unavailable usage endpoint no longer blocks input, tools or turns. Warn once per outage, show quota as unavailable and retry with backoff.
- Remove old query-only holds on load without replaying messages. Preserve confirmed low-quota and manual pauses. Distinguish model rate throttling from an explicit usage limit.
- Test timeout, migration, recovery, stale readings, queued messages and genuine pauses.

## [0.3.0]

- Accept weekly-only readings for identified Pro and Business Premium accounts. Keep incomplete Plus readings on a temporary hold.
- Add /qguard stats for hourly rates, daily weekly-allowance consumption and estimated weekly depletion. Store local, per-account sampling history.
- Add /qguard limits. Weekly warning, wrap and pause defaults are now 20%, 10% and 5%. The 5-hour defaults remain 30%, 20% and 10%.

## [0.2.1]

- Clear a temporary query hold after a valid reading above the cutoff in both windows, including 0.2.0 readFail and waiting states. Never resend a draft or restart interrupted work.
- Preserve manual pauses and confirmed usage restrictions. A low reading overrides a temporary hold.
- Suspend background polling after 15 idle minutes and verify the next interactive input.
- Keep a timestamp and sanitized category of the latest query error. Suppress idle query alerts.

## [0.2.0]

- Added English and Simplified Chinese status messages, prompts, checkpoint headings and recovery drafts.
- Added session-specific language selection and automatic locale detection.
- Added npm packaging checks, language tests and bilingual documentation.

## [0.1.0]

- Local prototype with two quota windows, milestone handoff, low-quota pause and manual recovery.

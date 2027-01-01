# Changelog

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

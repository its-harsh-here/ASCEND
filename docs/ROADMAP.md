# ASCEND Roadmap

Last updated: 2026-12-30. Every item links to a GitHub issue; the issue holds the details and the definition of done.

**Where things stand:**
- Ascend 1.0 is live: offline, guest-only.
- ASCEND 2.0 phases 0–3 are merged behind the `VITE_ENABLE_ACCOUNTS` flag, so the live site is unchanged: theme and accessibility, Google sign-in and usernames, account deletion, cloud sync, encrypted backups.
- Design records live in [ASCEND_2_DECISIONS.md](ASCEND_2_DECISIONS.md), and the phase checklist in [ASCEND_2_CHECKLIST.md](ASCEND_2_CHECKLIST.md).

## Now: bug fixes and upkeep

| Issue | Area | What |
|---|---|---|
| [#14](https://github.com/its-harsh-here/ASCEND/issues/14) | Backup | JSON backups skip quest completion events; restore leaves stale ones |
| [#13](https://github.com/its-harsh-here/ASCEND/issues/13) | Sync | Schedule database housekeeping (idempotency records, tombstones, rate-limit hits) |
| [#23](https://github.com/its-harsh-here/ASCEND/issues/23) | Sync | Clean up guest-import safety copies after the 30-day undo window |
| [#18](https://github.com/its-harsh-here/ASCEND/issues/18) | Sync | A new device can offer onboarding before the account's other device has synced |
| [#12](https://github.com/its-harsh-here/ASCEND/issues/12) | CI | Move GitHub Actions off the deprecated Node 20 runtime |
| [#22](https://github.com/its-harsh-here/ASCEND/issues/22) | Tooling | ✅ Done: Supabase CLI 2.122.1 → 3.6.0 |
| [#25](https://github.com/its-harsh-here/ASCEND/issues/25) | Ops | Weekly keep-alive so the free Supabase project never pauses |

## Next: before accounts go live

Accounts and sync stay off until all of these are done, in order:

1. [#16](https://github.com/its-harsh-here/ASCEND/issues/16) **(owner)**: Google OAuth client and Supabase Auth settings, then verify sign-in on the live site.
2. [#17](https://github.com/its-harsh-here/ASCEND/issues/17) **(owner)**: deploy secrets, apply migrations, set up the backup key.
3. [#15](https://github.com/its-harsh-here/ASCEND/issues/15): Google's required branding on the sign-in button.
4. [#21](https://github.com/its-harsh-here/ASCEND/issues/21): Content-Security-Policy.
5. Set `VITE_ENABLE_ACCOUNTS=true` and redeploy (OPERATIONS §4).

## Later: planned phases

| Issue | Phase | Summary |
|---|---|---|
| [#26](https://github.com/its-harsh-here/ASCEND/issues/26) | 4 — Public profiles | ✅ Done (behind the accounts flag): private-by-default profiles, showcase, privacy settings |
| [#27](https://github.com/its-harsh-here/ASCEND/issues/27) | 5 — Verified XP and leaderboards | ✅ Done (behind the accounts flag): verified XP, weekly/monthly/all-time boards, review flags |
| [#28](https://github.com/its-harsh-here/ASCEND/issues/28) | 6 — Friends and social | Requests, blocks, notifications, friends board |
| [#29](https://github.com/its-harsh-here/ASCEND/issues/29) | 7 — Guilds | Guilds with roles, challenges and anti-farming rules |
| [#30](https://github.com/its-harsh-here/ASCEND/issues/30) | 8 — AI/RAG readiness | Validated agent actions and an extensions guide |

## Improvements, any time

| Issue | What |
|---|---|
| [#19](https://github.com/its-harsh-here/ASCEND/issues/19) | Derive quest status from completion events (with Phase 5) |
| [#20](https://github.com/its-harsh-here/ASCEND/issues/20) | Restore a backup only on this device while signed in |
| [#24](https://github.com/its-harsh-here/ASCEND/issues/24) | Lighthouse accessibility on every screen, in CI |

## How work lands

- One pull request per change, merged after CI is green: unit tests, pgTAP, chaos sync test, end-to-end and accessibility.
- Pull requests close their issue with `Closes #n`.
- Owner-only steps are labelled `owner-action`.

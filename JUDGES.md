# Sprint Ready — Judges' Guide

How to install, test, and verify Sprint Ready in about 10 minutes.

## What it is

Sprint Ready helps teams prepare sprint planning in Jira. It is a Rovo agent plus a Jira project page and issue panel. It checks every backlog item for readiness, suggests story points from similar completed work (with the evidence shown), flags duplicates, stale items, and blockers, and proposes a sprint plan that fits the team's capacity (velocity).

- Category: Apps for Software Teams
- Bonus entered: Best Agents (`rovo:agent`)
- Forge app ID: `194e739a-7168-4156-b370-8065079c3551`
- Source: https://github.com/putra-123-beep/sprint-ready

## 1. Install (about 2 minutes)

1. Open the installation link:
   https://developer.atlassian.com/console/install/194e739a-7168-4156-b370-8065079c3551?signature=AYABeNb4JaHLs%2FA%2Fzv6YkCkk32UAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBymoM85Jz4Bu2M%2Fs%2BQBIBJgAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDIZGQcR4rNpMaG8pWgIBEIA72qRhMAO44LC1k47%2B3JWLhPM7BrHTErdYkmfCDKLRJBver1KzQyyLUthg79Q53X3SvBARWHgrwbQVFFUAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgGR2yszIYnOqibVivrPj319AAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMffPk8Z8rqE2wWdpBAgEQgDvjKqtZhB7Nuw939RwQQMYI41cIyPMaS2NOhKMM%2FsRZpGQa29JjHPak95TMVMcP1mBCvgMTTclSMVoyzgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAbZK2QiAUKMwlZ3lJTJztnAAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAxf%2FZ9W15YA8jkg2AMCARCAOwNdnYlYWAtRM5rE%2BaGdJ8FfwSVZQQxzjQH6PCcO%2BwZblZceX8zyGbVX%2BRY4oYX5hTHpvo5DieUE%2BnDiAgAAAAAMAAAQAAAAAAAAAAAAAAAAAPvyaN1vj9LNU2gurCcy7Ib%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADLGnahtXMg4pj7AsT%2FytAadfMj4p6d2rbYZnNJxgLeST38ePkZYW1Syju2iTauG8nMFKVyUkBKpPNoHuMAETVKO%2Bks%3D&product=jira
2. Choose your Jira site (you must be a site admin) and click Install.
3. Accept the scopes Forge shows (Jira work read/write plus the granular Jira Software scopes the Agile API requires: board, project, sprint, issue-estimation and issue-details). Write is only used when you press an Approve button — nothing is written automatically.

## 2. Create demo data (about 5 minutes)

In any Scrum project, create these 15 Story issues (descriptions need 2–3 acceptance criteria, except the one marked "no AC"):

Done issues (move to Done, set Story Points):
- "Add password reset via email" — 5 pts
- "Add login with Google" — 3 pts
- "Fix search results pagination" — 2 pts
- "Add export to CSV" — 5 pts
- "Improve dashboard loading time" — 8 pts
- "Add two-factor authentication" — 5 pts

Backlog issues (To Do, no points unless noted):
- "Add password reset via SMS"
- "Add login with GitHub"
- "Add export to PDF"
- "Add 2FA via authenticator app"
- "Rewrite search index builder" (no acceptance criteria, no points)
- "Fix dashboard charts on mobile" — 3 pts
- "Update user profile page" — 2 pts
- "Add SMS password reset" (deliberate duplicate of the SMS reset above)
- "Enable SSO login" (set "is blocked by" the GitHub login issue)

Tip: putting the six Done issues through a completed sprint also gives the app a velocity history (28 pts).

## 3. What you should see

Open the project, then the "Sprint Ready" page (More → Sprint Ready).

Backlog readiness tab — 9 backlog items: 2 ready, 4 almost ready, 1 need work, 2 not ready, 2 duplicate pairs, 0 stale. Examples:
- "Add password reset via SMS" → Almost ready 75/100, "Suggest 5 pts · medium confidence — Evidence: Add password reset via email (5 pts)".
- "Add login with GitHub" → 3 pts, evidence "Add login with Google".
- "Add export to PDF" → 5 pts, evidence "Add export to CSV".
- "Add 2FA via authenticator app" → 5 pts, evidence "Add two-factor authentication".
- "Rewrite search index builder" → "No similar completed work — estimate manually". The app never invents a number when there is no evidence.
- "Fix dashboard charts on mobile" and "Update user profile page" → Ready 100/100.

Sprint plan tab — leave capacity blank to use last velocity:
- "Planned: 5 pts of 28 capacity (velocity 28)" — the two Ready items (3 + 2 pts). Other items are deferred with a reason (unestimated, duplicate, blocked, low readiness).

Issue panel — open any issue and look at the "Sprint Ready" panel on the right: readiness score, the five checks, and the same estimate card with evidence.

Rovo agent — in Rovo Chat, switch to the "Sprint Ready" agent and ask, for example, "How ready is my backlog?" or "Suggest an estimate for the SMS password reset issue". It answers from the same deterministic engine.

## 4. The human gate (write actions)

Nothing is written to Jira until you approve it:
- "Approve 5 pts" on an estimate card sets the story points on that issue.
- "Approve: add issues to sprint" on the sprint plan adds the planned issues to the sprint.

## 5. Notes for judges

- Rovo: the agent needs Rovo enabled on the site. On a free site without Rovo, the project page and issue panel work fully — that is the main demo surface, and it is also how the app behaves on a site without Rovo.
- First-use consent: the first time you use the app, Jira may show "For Sprint Ready to display, you need to grant it access to Atlassian apps on your behalf." with an "Allow access" button. Click it — that is the standard Forge user consent for the app to act on your behalf. After that the page works normally.
- Resolution: the app counts an issue as completed from its Done status, even if Resolution is still "Unresolved" (common with simplified workflows). Cycle time uses the resolved date when present, otherwise the last-updated date (marked as approximate in the evidence).
- Performance: the page loads a 500-item backlog in roughly 14 seconds in our test; computation itself is ~0.35 s for 500 backlog + 500 done items.
- The app stores no personal data outside Jira: it reads Jira data transiently per request, keeps no database, and sends nothing to third parties. See PRIVACY.md.

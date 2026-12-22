# Sprint Ready

**A Rovo agent that gets your Jira backlog sprint-ready: readiness scores,
evidence-based story-point suggestions, duplicate/stale/blocker flags, and a
capacity-fit sprint plan — nothing written without your Approve.**

Built for Atlassian Codegeist 2026 (category: Apps for Software Teams;
bonus: Best Agents, `rovo:agent`).

- **Demo video (2m 45s):** https://www.youtube.com/watch?v=dY4FxuKbJ1c
- **Judges' guide** — install + demo data + expected results in about
  10 minutes: [JUDGES.md](JUDGES.md)
- **Privacy:** [PRIVACY.md](PRIVACY.md)

## What it does

Sprint planning meetings burn the first half hour on the same questions:
Which backlog items are actually ready? How many points is this? Haven't we
seen this ticket before? What's blocked? Sprint Ready answers them from the
context your team already created — your completed issues.

Sprint Ready is a Rovo agent plus a Jira project page and issue panel that
prepares a backlog for sprint planning:

- **Readiness check** — every backlog item scored 0–100 across five
  transparent checks (estimate present, acceptance criteria, description
  quality, blockers, staleness), with the failed checks named.
- **Evidence-based estimates** — story-point suggestions derived from the
  most similar completed issues, always showing the evidence: which issues,
  their points, cycle time, and similarity. If there is no similar completed
  work, it says so plainly and never invents a number.
- **Duplicate & stale flags** — near-duplicate pairs and items untouched for
  30/60/90 days across the whole backlog.
- **Dependency checks** — items blocked by other issues, including
  cross-project blockers.
- **Capacity-fit sprint plan** — proposes a sprint from the most-ready items
  up to team capacity (explicit, or velocity from completed sprints), with a
  reason for every deferred item.
- **Human gate** — the agent never changes Jira by itself. Setting an
  estimate or adding issues to a sprint only happens when a human presses
  Approve in the project page or issue panel.

Ask it in Rovo Chat ("How ready is my backlog?", "Suggest an estimate for
SR-7", "Propose a sprint plan"), or use the project page and issue panel —
which work fully even on sites without Rovo.

## How it works

- **Deterministic engine first** (`src/engine/`): pure JavaScript with no
  Forge dependency — tokenization + Jaccard similarity (0.6 text /
  0.2 components / 0.2 labels), median of up to 3 evidence issues with
  similarity ≥ 0.25, confidence high/medium/none. The LLM never produces the
  numbers; it explains numbers the engine computed from real project history.
- **Forge app**: a `rovo:agent` with four actions
  (`get-backlog-readiness`, `suggest-estimate`, `find-duplicates`,
  `propose-sprint`), a reusable `rovo:skill` estimation playbook,
  `jira:projectPage` and `jira:issuePanel` in UI Kit 2, and a
  resolver/service layer over the Jira REST v3 + Agile APIs.
- **Least-privilege scopes**: read/write Jira work plus the granular Jira
  Software scopes the Agile endpoints require; write is only exercised on
  Approve. No database, no third-party calls, no personal data stored
  outside Jira (see [PRIVACY.md](PRIVACY.md)).

## Tech stack

- Atlassian Forge (Rovo `rovo:agent` + `rovo:skill`)
- Jira Cloud (REST v3 + Agile APIs)
- UI Kit 2 (`@forge/react`)
- Node.js 24, JavaScript

## Install / try it

Follow [JUDGES.md](JUDGES.md): it contains the installation link, a
15-issue demo dataset you can create in about 5 minutes, and the exact
results you should see (readiness scores, estimate cards with evidence, and
a sprint plan against a 28-point velocity). You must be a site admin to
install. On first use, Jira may ask you to click "Allow access" — that is
the standard Forge user consent.

The Rovo agent needs Rovo enabled on the site; on a free site without Rovo,
the project page and issue panel work fully.

## Status

- Production deployed: **v2.0.0**; development: **v3.7.0**
- **159/159 automated tests** passing (`node:test`), covering the engine,
  handlers, backend wiring, and regression tests for every live bug found
  during end-to-end testing
- End-to-end verified on a real demo site and a free dev site, including the
  Approve write path

## License

[MIT](LICENSE)

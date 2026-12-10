'use strict';

// Readiness scoring per backlog item. 5 cek transparan, bobot total 100:
//   acceptance criteria 30 | estimasi 25 | tanpa blocker 20 |
//   bukan duplikat 15 | baru di-update (< 30 hari) 10.
// Setiap cek mengembalikan alasan, jadi skor selalu bisa dijelaskan.

const CHECKS = [
  {
    id: 'acceptance-criteria',
    label: 'Acceptance criteria defined',
    weight: 30,
    passed: (issue) => Boolean(issue.acceptanceCriteria && String(issue.acceptanceCriteria).trim()),
    failReason: () => 'No acceptance criteria',
  },
  {
    id: 'estimate',
    label: 'Story point estimate set',
    weight: 25,
    passed: (issue) => typeof issue.storyPoints === 'number' && issue.storyPoints > 0,
    failReason: () => 'No story point estimate',
  },
  {
    id: 'no-blocker',
    label: 'No unresolved blockers',
    weight: 20,
    passed: (_issue, ctx) => (ctx.blockedBy || []).length === 0,
    failReason: (_issue, ctx) => `Blocked by ${(ctx.blockedBy || []).map((b) => b.key).join(', ')}`,
  },
  {
    id: 'not-duplicate',
    label: 'Not a duplicate',
    weight: 15,
    passed: (_issue, ctx) => (ctx.duplicateOf || []).length === 0,
    failReason: (_issue, ctx) => `Possible duplicate of ${(ctx.duplicateOf || []).map((d) => `${d.key} (${d.similarity})`).join(', ')}`,
  },
  {
    id: 'fresh',
    label: 'Updated within the last 30 days',
    weight: 10,
    passed: (_issue, ctx) => typeof ctx.ageDays === 'number' && ctx.ageDays < 30,
    failReason: (_issue, ctx) => (typeof ctx.ageDays === 'number'
      ? `Last updated ${ctx.ageDays} days ago`
      : 'No updated date'),
  },
];

function bandFor(score) {
  if (score >= 90) return 'ready';
  if (score >= 70) return 'almost-ready';
  if (score >= 50) return 'needs-work';
  return 'not-ready';
}

// ctx: { ageDays, blockedBy: [{key}], duplicateOf: [{key, similarity}] }
function scoreReadiness(issue, ctx = {}) {
  const checks = CHECKS.map((c) => {
    const passed = c.passed(issue, ctx);
    return {
      id: c.id,
      label: c.label,
      weight: c.weight,
      passed,
      reason: passed ? 'OK' : c.failReason(issue, ctx),
    };
  });
  const score = checks.reduce((s, c) => s + (c.passed ? c.weight : 0), 0);
  return { score, band: bandFor(score), checks };
}

module.exports = { scoreReadiness, bandFor, CHECKS };

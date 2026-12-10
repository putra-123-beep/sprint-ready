'use strict';

// Deteksi stale: umur item dihitung dari `updated` ke tanggal acuan `now`
// (dilewatkan sebagai parameter supaya murni & bisa di-test deterministik).
// Band: fresh < 30 hari | aging 30–59 | stale 60–89 | critical >= 90.

const DAY_MS = 24 * 60 * 60 * 1000;

function ageDays(issue, now) {
  if (!issue.updated || !now) return null;
  const updated = new Date(issue.updated);
  const ref = new Date(now);
  if (Number.isNaN(updated.getTime()) || Number.isNaN(ref.getTime())) return null;
  return Math.floor((ref - updated) / DAY_MS);
}

function staleBand(age) {
  if (age === null || age === undefined) return 'unknown';
  if (age < 30) return 'fresh';
  if (age < 60) return 'aging';
  if (age < 90) return 'stale';
  return 'critical';
}

function classifyStale(issue, now) {
  const age = ageDays(issue, now);
  return { ageDays: age, band: staleBand(age) };
}

// Hanya yang benar-benar basi (stale + critical, >= 60 hari), urut tertua dulu.
function findStale(issues, now) {
  return (issues || [])
    .map((issue) => ({ key: issue.key, ...classifyStale(issue, now) }))
    .filter((x) => x.band === 'stale' || x.band === 'critical')
    .sort((a, b) => b.ageDays - a.ageDays);
}

module.exports = { ageDays, staleBand, classifyStale, findStale };

'use strict';

// Satu pintu masuk engine Sprint Ready. Semua fungsi murni:
// tanpa dependensi Forge/@forge/api, tanpa I/O, tanpa Date.now() —
// tanggal acuan `now` selalu dilewatkan sebagai parameter.

const { tokenize, tokenizeCached, jaccard, textSimilarity } = require('./text');
const { scoreReadiness, bandFor } = require('./readiness');
const { suggestEstimate, issueSimilarity, median, daysBetween } = require('./estimate');
const { findDuplicates } = require('./duplicates');
const { classifyStale, findStale, ageDays } = require('./stale');
const { checkDependencies } = require('./dependencies');
const { proposeSprint, velocityFromHistory } = require('./sprint');

// Nilai seluruh backlog sekaligus: readiness + estimasi (hanya untuk item
// yang belum punya story point) + stale + dependency + duplikat.
// Dari pasangan duplikat, hanya item yang MUNCUL BELAKANGAN yang ditandai
// (item pertama dianggap yang asli).
function assessBacklog(backlog, doneIssues, now, options = {}) {
  // Satu cache token buat seluruh pemanggilan (lihat tokenizeCached di
  // text.js): tanpa ini, loop estimasi menokenize teks yang sama sekali
  // per pasangan target×done (~2,5 detik untuk 500×500). Cache dibuat
  // di sini kalau pemanggil tidak memberikannya — tetap hidup hanya
  // selama pemanggilan ini, jadi tidak ada state global.
  const tokenCache = options.tokenCache || new Map();
  // Pasangan duplikat dihitung SEKALI. Pemanggil (service) boleh
  // memberikan pasangan yang sudah dihitung lewat options.pairs supaya
  // tidak dihitung dua kali — service membutuhkannya juga buat respons.
  const pairs = options.pairs || findDuplicates(backlog, { ...options, tokenCache });
  const duplicateOf = new Map();
  for (const p of pairs) {
    if (!duplicateOf.has(p.b)) duplicateOf.set(p.b, []);
    duplicateOf.get(p.b).push({ key: p.a, similarity: p.similarity });
  }
  const all = [...(backlog || []), ...(doneIssues || [])];
  return (backlog || []).map((issue) => {
    const dependencies = checkDependencies(issue, all);
    const stale = classifyStale(issue, now);
    const readiness = scoreReadiness(issue, {
      ageDays: stale.ageDays,
      blockedBy: dependencies.unresolvedBlockers,
      duplicateOf: duplicateOf.get(issue.key) || [],
    });
    const estimate = (typeof issue.storyPoints === 'number' && issue.storyPoints > 0)
      ? null
      : suggestEstimate(issue, doneIssues, { ...options, tokenCache });
    return {
      key: issue.key,
      issue,
      readiness,
      estimate,
      stale,
      dependencies,
      duplicateOf: duplicateOf.get(issue.key) || [],
    };
  });
}

module.exports = {
  tokenize,
  tokenizeCached,
  jaccard,
  textSimilarity,
  scoreReadiness,
  bandFor,
  suggestEstimate,
  issueSimilarity,
  median,
  daysBetween,
  findDuplicates,
  classifyStale,
  findStale,
  ageDays,
  checkDependencies,
  proposeSprint,
  velocityFromHistory,
  assessBacklog,
};

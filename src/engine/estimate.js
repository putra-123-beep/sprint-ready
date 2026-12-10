'use strict';

const { tokenizeCached, jaccard } = require('./text');

const DAY_MS = 24 * 60 * 60 * 1000;
const round2 = (n) => Math.round(n * 100) / 100;

function daysBetween(startIso, endIso) {
  const start = new Date(startIso);
  const end = new Date(endIso);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null;
  return Math.round((end - start) / DAY_MS);
}

function median(numbers) {
  if (!numbers.length) return null;
  const sorted = [...numbers].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Kemiripan issue target vs issue selesai: teks 60% + komponen 20% + label 20%.
// Bobot ini transparan dan bisa dijelaskan ke juri/user.
// tokenCache (opsional, dari assessBacklog): teks yang sama tidak
// di-tokenize ulang tiap pasangan — lihat tokenizeCached di text.js.
function issueSimilarity(target, done, weights = { text: 0.6, components: 0.2, labels: 0.2 }, tokenCache) {
  const text = jaccard(
    tokenizeCached(`${target.summary || ''} ${target.description || ''}`, tokenCache),
    tokenizeCached(`${done.summary || ''} ${done.description || ''}`, tokenCache),
  );
  const components = jaccard(target.components || [], done.components || []);
  const labels = jaccard(target.labels || [], done.labels || []);
  return {
    score: weights.text * text + weights.components * components + weights.labels * labels,
    text,
    components,
    labels,
  };
}

// Saran estimasi dari riwayat: ambil maksimal 3 issue selesai paling mirip
// (similarity >= minSimilarity), sarankan MEDIAN story point & cycle time-nya.
// Median dipilih supaya 1 issue ekstrem tidak menarik estimasi.
// Kalau tidak ada yang mirip: suggestedPoints null + confidence 'none' —
// jangan ngarang angka.
//
// "Selesai" ditentukan oleh status ('Done', dari statusCategory Jira) —
// BUKAN oleh Resolution/resolutiondate. Di banyak site, terutama
// team-managed dengan simplified workflow, issue Done sering tetap
// ber-Resolution "Unresolved" sehingga resolutiondate-nya null; menolak
// issue seperti itu berarti fitur ini mati di site tersebut (kejadian
// nyata di proyek demo SRD, 10 Des 2026: 6 issue Done ber-story point
// tidak dipakai sebagai bukti sampai Resolution diubah jadi "Done").
// Cycle time: resolved kalau ada; kalau tidak, updated sebagai proksi
// jujur waktu selesai (biasanya saat issue dipindah ke Done); terakhir
// created (cycle 0 hari). Bukti yang memakai proksi ditandai
// cycleApproximate: true supaya tidak dikira tanggal resolved beneran.
function completionEnd(issue) {
  return issue.resolved || issue.updated || issue.created || null;
}

function suggestEstimate(target, doneIssues, options = {}) {
  const { minSimilarity = 0.25, maxEvidence = 3 } = options;
  const candidates = (doneIssues || [])
    .filter((d) => d.status === 'Done'
      && typeof d.storyPoints === 'number' && d.storyPoints > 0
      && d.created && completionEnd(d))
    .map((d) => ({
      issue: d,
      ...issueSimilarity(target, d, undefined, options.tokenCache),
      cycleDays: daysBetween(d.created, completionEnd(d)),
      cycleApproximate: !d.resolved,
    }))
    .filter((c) => c.score >= minSimilarity && c.cycleDays !== null)
    .sort((a, b) => b.score - a.score)
    .slice(0, maxEvidence);

  if (candidates.length === 0) {
    return {
      suggestedPoints: null,
      suggestedCycleDays: null,
      confidence: 'none',
      evidence: [],
      reason: 'No similar completed issues found — estimate it manually, do not guess.',
    };
  }

  const points = candidates.map((c) => c.issue.storyPoints);
  const cycles = candidates.map((c) => c.cycleDays);
  const avgSim = candidates.reduce((s, c) => s + c.score, 0) / candidates.length;
  // high: minimal 2 bukti dan rata-rata kemiripan >= 0.45.
  // medium: ada bukti tapi terlalu sedikit / kemiripan rendah.
  const confidence = candidates.length >= 2 && avgSim >= 0.45 ? 'high' : 'medium';

  return {
    suggestedPoints: median(points),
    suggestedCycleDays: median(cycles),
    confidence,
    evidence: candidates.map((c) => ({
      key: c.issue.key,
      summary: c.issue.summary,
      storyPoints: c.issue.storyPoints,
      cycleDays: c.cycleDays,
      cycleApproximate: c.cycleApproximate,
      similarity: round2(c.score),
    })),
    pointsSpread: Math.max(...points) - Math.min(...points),
    reason: `${candidates.length} similar completed issue(s), average similarity ${round2(avgSim)}.`,
  };
}

module.exports = { daysBetween, median, issueSimilarity, suggestEstimate };

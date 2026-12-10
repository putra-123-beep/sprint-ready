'use strict';

const { median } = require('./estimate');

// Velocity = median story point sprint-sprint sebelumnya (median supaya 1
// sprint ekstrem tidak menarik kapasitas).
function velocityFromHistory(history) {
  const nums = (history || []).filter((n) => typeof n === 'number' && n > 0);
  return nums.length ? median(nums) : null;
}

// Usulan sprint: urutkan item hasil assessBacklog berdasarkan skor readiness
// (tertinggi dulu, urutan backlog dipertahankan kalau skor seri), lalu isi
// sampai kapasitas. Item dilewati (dengan alasan) kalau: diblokir,
// duplikat dari item lain, belum ada estimasi, atau akan melampaui kapasitas.
// Kapasitas: param `capacity` eksplisit, atau median `velocityHistory`.
function proposeSprint(assessed, options = {}) {
  const capacity = (typeof options.capacity === 'number')
    ? options.capacity
    : velocityFromHistory(options.velocityHistory);
  const velocityUsed = velocityFromHistory(options.velocityHistory);

  if (capacity === null || capacity === undefined) {
    return {
      planned: [],
      totalPoints: 0,
      capacity: null,
      velocityUsed,
      deferred: (assessed || []).map((a) => ({
        key: a.key,
        reason: 'No capacity data (no velocity history)',
      })),
    };
  }

  const sorted = [...(assessed || [])].sort((a, b) => b.readiness.score - a.readiness.score);
  const planned = [];
  const deferred = [];
  let total = 0;

  for (const item of sorted) {
    const unresolved = item.dependencies?.unresolvedBlockers || [];
    if (unresolved.length) {
      deferred.push({ key: item.key, reason: `Blocked by ${unresolved.map((b) => b.key).join(', ')}` });
      continue;
    }
    if ((item.duplicateOf || []).length) {
      deferred.push({ key: item.key, reason: `Possible duplicate of ${item.duplicateOf.map((d) => d.key).join(', ')}` });
      continue;
    }
    const points = item.issue.storyPoints;
    if (typeof points !== 'number' || points <= 0) {
      deferred.push({ key: item.key, reason: 'No story point estimate' });
      continue;
    }
    if (total + points > capacity) {
      deferred.push({ key: item.key, reason: `Would exceed capacity (${total + points} > ${capacity})` });
      continue;
    }
    planned.push({ key: item.key, storyPoints: points, readiness: item.readiness.score });
    total += points;
  }

  return { planned, totalPoints: total, capacity, velocityUsed, deferred };
}

module.exports = { proposeSprint, velocityFromHistory };

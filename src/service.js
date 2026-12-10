'use strict';

// Lapisan service Sprint Ready: menggabungkan klien Jira (src/jira.js) dengan
// engine deterministik (src/engine/*). Semua fungsi mengembalikan JSON polos
// yang siap ditampilkan ke Rovo agent maupun ke UI Kit — lengkap dengan bukti
// (issue patokan, skor, alasan), dan TIDAK PERNAH menulis ke Jira.
// Tulis ke Jira hanya ada di applyEstimate / addIssuesToSprint, yang dipanggil
// UI setelah user menekan tombol Approve.

const { assessBacklog, suggestEstimate, findDuplicates, findStale, proposeSprint } = require('./engine');
const jira = require('./jira');

function projectOfKey(issueKey) {
  return String(issueKey || '').split('-')[0];
}

// Bentuk ringkas satu item hasil assessBacklog buat dikirim ke UI/agent.
function summarizeAssessed(a) {
  return {
    key: a.key,
    summary: a.issue.summary,
    status: a.issue.status,
    storyPoints: a.issue.storyPoints,
    readiness: a.readiness,
    estimate: a.estimate,
    stale: a.stale,
    dependencies: a.dependencies,
    duplicateOf: a.duplicateOf,
  };
}

function requireProjectKey(projectKey) {
  if (typeof projectKey !== 'string' || !projectKey.trim()) {
    throw new Error('projectKey is required (e.g. "SR")');
  }
  return projectKey.trim().toUpperCase();
}

// 1) Nilai seluruh backlog: readiness per item + duplikat + stale.
async function getBacklogReadiness(request, { projectKey, now }) {
  const key = requireProjectKey(projectKey);
  const { backlog, done } = await jira.fetchBacklog(request, key);
  // Pasangan duplikat dihitung SEKALI di sini lalu dipakai dua kali:
  // sebagai input assessBacklog (tanda duplicateOf per item) dan sebagai
  // `duplicates` di respons. Sebelumnya assessBacklog menghitungnya
  // sendiri DAN service menghitungnya lagi — O(n²) dua kali untuk
  // 500 item (~50-80 ms yang terbuang per pemuatan tabel).
  const pairs = findDuplicates(backlog);
  const assessed = assessBacklog(backlog, done, now, { pairs });
  const counts = { ready: 0, 'almost-ready': 0, 'needs-work': 0, 'not-ready': 0 };
  for (const a of assessed) counts[a.readiness.band] = (counts[a.readiness.band] || 0) + 1;
  return {
    projectKey: key,
    now,
    total: assessed.length,
    counts,
    duplicates: pairs,
    stale: findStale(backlog, now),
    items: assessed.map(summarizeAssessed),
  };
}

// 2) Saran estimasi satu issue dari riwayat issue selesai yang mirip.
async function suggestEstimateFor(request, { issueKey, now }) {
  if (typeof issueKey !== 'string' || !issueKey.trim()) {
    throw new Error('issueKey is required (e.g. "SR-7")');
  }
  const key = issueKey.trim().toUpperCase();
  const { issue } = await jira.fetchIssueByKey(request, key);
  const { done } = await jira.fetchBacklog(request, projectOfKey(key));
  const estimate = issue.storyPoints
    ? null
    : suggestEstimate(issue, done);
  return {
    issueKey: key,
    summary: issue.summary,
    status: issue.status,
    currentPoints: issue.storyPoints,
    estimate,
  };
}

// 3) Duplikat + stale di seluruh backlog.
async function findDuplicatesIn(request, { projectKey, now }) {
  const key = requireProjectKey(projectKey);
  const { backlog } = await jira.fetchBacklog(request, key);
  return {
    projectKey: key,
    pairs: findDuplicates(backlog),
    stale: findStale(backlog, now),
    total: backlog.length,
  };
}

// 4) Usulan sprint: item siap (readiness tertinggi dulu) sampai kapasitas.
// Kapasitas: param eksplisit, atau velocity dari sprint tertutup terakhir,
// atau null (kalau tidak ada data kapasitas, semua item di-defer dengan alasan).
async function proposeSprintFor(request, { projectKey, capacity, now }) {
  const key = requireProjectKey(projectKey);
  const { backlog, done } = await jira.fetchBacklog(request, key);
  const assessed = assessBacklog(backlog, done, now);
  let usedCapacity = capacity;
  let velocityUsed = null;
  if (typeof usedCapacity !== 'number') {
    velocityUsed = await jira.fetchVelocity(request, key);
    usedCapacity = velocityUsed;
  }
  const plan = proposeSprint(assessed, { capacity: usedCapacity, velocityHistory: velocityUsed ? [velocityUsed] : [] });
  const byKey = new Map(assessed.map((a) => [a.key, a]));
  return {
    projectKey: key,
    capacity: plan.capacity,
    velocityUsed: plan.velocityUsed,
    totalPoints: plan.totalPoints,
    planned: plan.planned.map((p) => ({
      ...p,
      summary: byKey.get(p.key).issue.summary,
    })),
    deferred: plan.deferred,
  };
}

// 5) Readiness satu issue (dipakai issue panel): dinilai dalam konteks
// backlog proyeknya supaya cek duplikat & blocker akurat.
async function getIssueReadiness(request, { issueKey, now }) {
  if (typeof issueKey !== 'string' || !issueKey.trim()) {
    throw new Error('issueKey is required (e.g. "SR-7")');
  }
  const key = issueKey.trim().toUpperCase();
  const { backlog, done } = await jira.fetchBacklog(request, projectOfKey(key));
  const assessed = assessBacklog(backlog, done, now);
  const found = assessed.find((a) => a.key === key);
  if (found) return summarizeAssessed(found);
  // Issue tidak ada di backlog (mis. sudah Done / beda proyek): nilai sendiri.
  const { issue } = await jira.fetchIssueByKey(request, key);
  const [single] = assessBacklog([issue], done, now);
  return summarizeAssessed(single);
}

module.exports = {
  getBacklogReadiness,
  suggestEstimateFor,
  findDuplicatesIn,
  proposeSprintFor,
  getIssueReadiness,
  // Tulis — hanya dipanggil setelah Approve di UI:
  applyEstimate: jira.applyEstimate,
  addIssuesToSprint: jira.addIssuesToSprint,
};

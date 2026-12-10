'use strict';

// Resolver UI Kit (project page + issue panel). Dipanggil frontend lewat
// invoke() dari @forge/bridge.
//  - getProjectData / getIssueData: baca saja (readiness, estimasi, sprint).
//  - applyEstimate / addToSprint: TULIS — hanya dipanggil setelah user
//    menekan tombol Approve di UI. Tidak ada write otomatis di app ini.

// @forge/resolver v2 mengekspor constructor lewat `.default`:
// require('@forge/resolver') mengembalikan { makeResolver, default }.
// `new Resolver()` tanpa .default melempar "Resolver is not a constructor"
// saat modul ini dimuat — dan karena project page + issue panel memakai
// resolver ini, keduanya gagal total (bug E2E).
const Resolver = require('@forge/resolver').default;
const service = require('./service');
const { requestJira } = require('./forge-jira');

const nowIso = () => new Date().toISOString();
const resolver = new Resolver();

resolver.define('getProjectData', async ({ payload }) => {
  return service.getBacklogReadiness(requestJira, {
    projectKey: payload.projectKey,
    now: nowIso(),
  });
});

resolver.define('getSprintPlan', async ({ payload }) => {
  return service.proposeSprintFor(requestJira, {
    projectKey: payload.projectKey,
    capacity: typeof payload.capacity === 'number' ? payload.capacity : undefined,
    now: nowIso(),
  });
});

resolver.define('getIssueData', async ({ payload }) => {
  return service.getIssueReadiness(requestJira, {
    issueKey: payload.issueKey,
    now: nowIso(),
  });
});

// Human gate: set story point issue sesuai saran yang di-Approve user.
resolver.define('applyEstimate', async ({ payload }) => {
  return service.applyEstimate(requestJira, payload.issueKey, payload.points);
});

// Human gate: pindahkan issue-issue yang di-Approve ke sprint (future/aktif,
// atau buat sprint baru kalau belum ada).
resolver.define('addToSprint', async ({ payload }) => {
  return service.addIssuesToSprint(requestJira, payload.projectKey, payload.issueKeys);
});

module.exports = { handler: resolver.getDefinitions() };

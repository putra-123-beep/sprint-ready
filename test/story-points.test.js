'use strict';

// Regression test: discovery field story point harus tahan terhadap
// variasi nama/id field antar site.
// Bug E2E ronde 3 (10 Des 2026): panel issue PLAT-33255 bilang
// "No story point estimate" padahal kolom Details Jira issue itu
// menampilkan "Story Points 3". Penyebab yang dicurigai: nama field
// story point di site demo bukan 'Story point estimate' (yang dicari
// persis oleh discoverFields lama) melainkan varian lain, atau nilainya
// tidak terbaca sebagai angka. Perbaikannya: pencocokan berperingkat
// (nama standar -> 'Story Points' -> nama mengandung 'story point' ->
// clauseNames) + toleransi nilai string numerik.
//
// Test ini memakai payload Jira realistis per varian dan menegaskan
// storyPoints terbaca + readiness menghitung 25 poin estimasi.
// Jalankan: npm test   (node --test test/)

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const jira = require('../src/jira');
const service = require('../src/service');

const NOW = '2026-12-10T09:00:00.000Z';

// Satu issue Jira mentah (REST API v3) dengan field story point yang
// bisa diatur nama/id/nilainya per varian. Issue dibuat seperti
// PLAT-33255 di ronde 3: tanpa acceptance criteria, updated 650 hari
// lalu, tanpa blocker, bukan duplikat — jadi skornya 35 tanpa estimasi
// dan 60 dengan estimasi (20 blocker + 15 bukan-duplikat + 25 estimasi).
function jiraIssue(key, pointsField, points) {
  const fields = {
    summary: 'Notifications upgrade for platform links',
    description: {
      type: 'doc',
      version: 1,
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Upgrade notifications.' }] }],
    },
    status: { name: 'To Do', statusCategory: { key: 'new' } },
    components: [],
    labels: [],
    issuelinks: [],
    created: '2024-01-01T00:00:00.000Z',
    updated: '2025-01-01T00:00:00.000Z',
    resolutiondate: null,
  };
  if (pointsField) fields[pointsField] = points;
  return { key, fields };
}

function makeRequest(fieldList, issues) {
  return async (method, path, body) => {
    if (method === 'GET' && path === '/rest/api/3/field') return fieldList;
    if (method === 'POST' && path === '/rest/api/3/search/jql') {
      return { issues, isLast: true };
    }
    if (method === 'GET' && path.startsWith('/rest/api/3/issue/')) {
      const key = decodeURIComponent(path.split('/rest/api/3/issue/')[1].split('?')[0]);
      const found = issues.find((i) => i.key === key);
      if (!found) throw new Error(`issue ${key} not found`);
      return found;
    }
    throw new Error(`unexpected request ${method} ${path}`);
  };
}

describe('discoverFields: varian nama field story point', () => {
  it("field bernama 'Story Points' (customfield_10026) -> ketemu, nilai 3 terbaca", async () => {
    const fields = [
      { id: 'customfield_10026', name: 'Story Points', schema: { type: 'number' } },
      { id: 'summary', name: 'Summary', schema: { type: 'string' } },
    ];
    const req = makeRequest(fields, [jiraIssue('PLAT-33255', 'customfield_10026', 3)]);
    const ids = await jira.discoverFields(req);
    assert.equal(ids.storyPoints, 'customfield_10026');
    const { issue } = await jira.fetchIssueByKey(req, 'PLAT-33255');
    assert.equal(issue.storyPoints, 3);
  });

  it("field standar 'Story point estimate' tetap ketemu (tidak regresi)", async () => {
    const fields = [
      { id: 'customfield_10016', name: 'Story point estimate', schema: { type: 'number' } },
    ];
    const req = makeRequest(fields, [jiraIssue('PLAT-33255', 'customfield_10016', 5)]);
    const ids = await jira.discoverFields(req);
    assert.equal(ids.storyPoints, 'customfield_10016');
    const { issue } = await jira.fetchIssueByKey(req, 'PLAT-33255');
    assert.equal(issue.storyPoints, 5);
  });

  it("field tanpa schema + nama 'Story Points' -> ketemu (skema tidak wajib)", async () => {
    const fields = [{ id: 'customfield_10026', name: 'Story Points' }];
    const req = makeRequest(fields, [jiraIssue('PLAT-33255', 'customfield_10026', 2)]);
    const ids = await jira.discoverFields(req);
    assert.equal(ids.storyPoints, 'customfield_10026');
  });

  it("field bernama lain tapi clauseNames memuat 'Story Points' -> ketemu", async () => {
    const fields = [
      { id: 'customfield_10030', name: 'Estimate', clauseNames: ['Story Points'], schema: { type: 'number' } },
    ];
    const req = makeRequest(fields, [jiraIssue('PLAT-33255', 'customfield_10030', 8)]);
    const ids = await jira.discoverFields(req);
    assert.equal(ids.storyPoints, 'customfield_10030');
    const { issue } = await jira.fetchIssueByKey(req, 'PLAT-33255');
    assert.equal(issue.storyPoints, 8);
  });

  it("nama standar menang atas varian lain kalau dua-duanya ada", async () => {
    const fields = [
      { id: 'customfield_10026', name: 'Story Points', schema: { type: 'number' } },
      { id: 'customfield_10016', name: 'Story point estimate', schema: { type: 'number' } },
    ];
    const req = makeRequest(fields, []);
    const ids = await jira.discoverFields(req);
    assert.equal(ids.storyPoints, 'customfield_10016');
  });

  it('tidak ada field story point sama sekali -> null (perilaku lama dipertahankan)', async () => {
    const fields = [{ id: 'summary', name: 'Summary', schema: { type: 'string' } }];
    const req = makeRequest(fields, [jiraIssue('PLAT-33255', null, null)]);
    const ids = await jira.discoverFields(req);
    assert.equal(ids.storyPoints, null);
    const { issue } = await jira.fetchIssueByKey(req, 'PLAT-33255');
    assert.equal(issue.storyPoints, null);
  });
});

describe('normalizeIssue: nilai story point sebagai string numerik', () => {
  it('nilai "3" (string) -> 3', async () => {
    const fields = [
      { id: 'customfield_10026', name: 'Story Points', schema: { type: 'number' } },
    ];
    const req = makeRequest(fields, [jiraIssue('PLAT-33255', 'customfield_10026', '3')]);
    const { issue } = await jira.fetchIssueByKey(req, 'PLAT-33255');
    assert.equal(issue.storyPoints, 3);
  });

  it('nilai "" / "abc" -> null, bukan 0', async () => {
    const fields = [
      { id: 'customfield_10026', name: 'Story Points', schema: { type: 'number' } },
    ];
    for (const bad of ['', 'abc']) {
      const req = makeRequest(fields, [jiraIssue('PLAT-33255', 'customfield_10026', bad)]);
      const { issue } = await jira.fetchIssueByKey(req, 'PLAT-33255');
      assert.equal(issue.storyPoints, null);
    }
  });
});

describe('readiness end-to-end: PLAT-33255 dengan Story Points 3 -> 60', () => {
  it("issue 'Story Points' 3, tanpa AC, stale 650 hari -> skor 60, bukan 35", async () => {
    const fields = [
      { id: 'customfield_10026', name: 'Story Points', schema: { type: 'number' } },
    ];
    // updated 2025-01-01, now 2026-12-10 -> 708 hari (stale, -10).
    // Tanpa AC (-30), tanpa blocker (+20), bukan duplikat (+15),
    // estimasi 3 (+25) -> total 60, band needs-work.
    const req = makeRequest(fields, [jiraIssue('PLAT-33255', 'customfield_10026', 3)]);
    const r = await service.getIssueReadiness(req, { issueKey: 'PLAT-33255', now: NOW });
    assert.equal(r.key, 'PLAT-33255');
    assert.equal(r.storyPoints, 3);
    assert.equal(r.readiness.score, 60);
    assert.equal(r.readiness.band, 'needs-work');
    const estimateCheck = r.readiness.checks.find((c) => c.id === 'estimate');
    assert.equal(estimateCheck.passed, true);
  });

  it('kasus live ronde 3 (field tidak ketemu) -> skor tetap 35, bukan crash', async () => {
    const fields = [{ id: 'summary', name: 'Summary', schema: { type: 'string' } }];
    const req = makeRequest(fields, [jiraIssue('PLAT-33255', null, null)]);
    const r = await service.getIssueReadiness(req, { issueKey: 'PLAT-33255', now: NOW });
    assert.equal(r.readiness.score, 35);
    assert.equal(r.readiness.band, 'not-ready');
  });
});

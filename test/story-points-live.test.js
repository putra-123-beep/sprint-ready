'use strict';

// Regression test ronde 4: field story point di live site tidak terbaca
// padahal discovery menemukan field (tidak ada WARN di Forge logs) dan
// search meminta field itu.
//
// Akar penyebab (dibuktikan analisis kode + perilaku live, 10 Des 2026):
// `discoverFields` hanya mengembalikan SATU id terbaik, dan
// `normalizeIssue` hanya membaca id itu. Daftar field bersifat site-wide
// (25 proyek di demo site), jadi bisa ada DUA field mirip story point —
// mis. 'Story point estimate' (customfield_10016, rank 0) yang KOSONG di
// issue PLAT, dan 'Story Points' (customfield_10026) yang berisi 3.
// Kode lama meminta + membaca hanya 10016 -> storyPoints null di SEMUA
// 500 item -> panel PLAT-33255 tetap 35/100 (bukan 60) dan sprint plan
// kapasitas 20 men-defer semua item ("No story point estimate").
// Perilaku ini TIDAK ketahuan test lama karena fake-nya mengembalikan
// SEMUA field issue tanpa peduli `fields` yang diminta di search.
//
// Fake di file ini KETAT seperti API Jira asli (POST /rest/api/3/search/jql
// default fields=id; hanya field yang diminta yang dikembalikan):
// search memfilter `fields` tiap issue ke daftar `body.fields`, dan GET
// issue memfilter ke `?fields=`.
// Skenario utama file ini GAGAL di kode lama (skor 35) dan LOLOS sesudah
// perbaikan (skor 60): discovery mengembalikan SEMUA kandidat story point
// berperingkat, search meminta semuanya, normalizeIssue membaca nilai
// non-null pertama.
// Jalankan: npm test   (node --test test/)

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const jira = require('../src/jira');
const service = require('../src/service');

const NOW = '2026-12-10T09:00:00.000Z';

// Daftar field live (tiruan): DUA field mirip story point.
// 10016 'Story point estimate' (rank 0) KOSONG di issue;
// 10026 'Story Points' (rank 2) berisi nilai 3.
const LIVE_FIELDS = [
  { id: 'customfield_10016', name: 'Story point estimate', schema: { type: 'number' } },
  { id: 'customfield_10026', name: 'Story Points', schema: { type: 'number' } },
  { id: 'summary', name: 'Summary', schema: { type: 'string' } },
];

// Issue PLAT-33255 seperti di live: nilai 3 hanya di customfield_10026.
function liveIssue() {
  return {
    key: 'PLAT-33255',
    fields: {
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
      customfield_10026: 3,
    },
  };
}

// Fake KETAT: hanya field yang diminta yang dikembalikan.
// (Meniru POST /rest/api/3/search/jql + GET /rest/api/3/issue.)
function makeStrictRequest(fieldList, issues) {
  const calls = [];
  return {
    calls,
    request: async (method, path, body) => {
      calls.push({ method, path, body });
      if (method === 'GET' && path === '/rest/api/3/field') return fieldList;
      if (method === 'POST' && path === '/rest/api/3/search/jql') {
        const wanted = new Set(body.fields || []);
        const filtered = issues.map((raw) => {
          const kept = {};
          for (const k of Object.keys(raw.fields)) {
            if (wanted.has(k)) kept[k] = raw.fields[k];
          }
          return { key: raw.key, fields: kept };
        });
        return { issues: filtered, isLast: true };
      }
      if (method === 'GET' && path.startsWith('/rest/api/3/issue/')) {
        const [base, query = ''] = path.split('?');
        const key = decodeURIComponent(base.split('/rest/api/3/issue/')[1]);
        const found = issues.find((i) => i.key === key);
        if (!found) throw new Error(`issue ${key} not found`);
        const wanted = new Set(
          (query.match(/(?:^|&)fields=([^&]*)/) || [])[1]
            ? decodeURIComponent(query.match(/(?:^|&)fields=([^&]*)/)[1]).split(',')
            : [],
        );
        const kept = {};
        for (const k of Object.keys(found.fields)) {
          if (wanted.has(k)) kept[k] = found.fields[k];
        }
        return { key: found.key, fields: kept };
      }
      throw new Error(`unexpected request ${method} ${path}`);
    },
  };
}

describe('story point live: dua field mirip, yang terisi bukan rank 0', () => {
  it('search ketat: discovery meminta SEMUA kandidat, nilai 3 terbaca', async () => {
    const fake = makeStrictRequest(LIVE_FIELDS, [liveIssue()]);
    const ids = await jira.discoverFields(fake.request);
    // Kandidat terbaik tetap 10016, tapi daftar kandidat harus memuat
    // keduanya. (Catatan: sejak fix 10 Des 2026, applyEstimate TIDAK lagi
    // menulis ke kandidat terbaik secara buta — target tulis ditentukan
    // per issue lewat editmeta, lihat test/apply-estimate-write.test.js.)
    assert.equal(ids.storyPoints, 'customfield_10016');
    assert.deepEqual(ids.storyPointCandidates,
      ['customfield_10016', 'customfield_10026']);
    const { backlog } = await jira.fetchBacklog(fake.request, 'PLAT');
    const searchCall = fake.calls.find(
      (c) => c.method === 'POST' && c.path === '/rest/api/3/search/jql');
    assert.ok(searchCall.body.fields.includes('customfield_10016'));
    assert.ok(searchCall.body.fields.includes('customfield_10026'));
    assert.equal(backlog.length, 1);
    assert.equal(backlog[0].storyPoints, 3);
  });

  it('GET issue ketat: ?fields= memuat kedua kandidat, nilai 3 terbaca', async () => {
    const fake = makeStrictRequest(LIVE_FIELDS, [liveIssue()]);
    const { issue } = await jira.fetchIssueByKey(fake.request, 'PLAT-33255');
    const getCall = fake.calls.find(
      (c) => c.method === 'GET' && c.path.startsWith('/rest/api/3/issue/'));
    assert.ok(getCall.path.includes('customfield_10016'));
    assert.ok(getCall.path.includes('customfield_10026'));
    assert.equal(issue.storyPoints, 3);
  });

  it('service end-to-end ketat: PLAT-33255 skor 60, bukan 35', async () => {
    const fake = makeStrictRequest(LIVE_FIELDS, [liveIssue()]);
    const r = await service.getIssueReadiness(fake.request,
      { issueKey: 'PLAT-33255', now: NOW });
    assert.equal(r.key, 'PLAT-33255');
    assert.equal(r.storyPoints, 3);
    assert.equal(r.readiness.score, 60);
    assert.equal(r.readiness.band, 'needs-work');
    const estimateCheck = r.readiness.checks.find((c) => c.id === 'estimate');
    assert.equal(estimateCheck.passed, true);
  });

  it('sprint plan ketat: item ber-story-point kini bisa planned (kapasitas 20)', async () => {
    const fake = makeStrictRequest(LIVE_FIELDS, [liveIssue()]);
    const plan = await service.proposeSprintFor(fake.request,
      { projectKey: 'PLAT', capacity: 20, now: NOW });
    // Tanpa perbaikan: deferred semua ("No story point estimate").
    // Sesudah perbaikan: PLAT-33255 (3 poin, readiness 60) masuk planned.
    assert.equal(plan.planned.length, 1);
    assert.equal(plan.planned[0].key, 'PLAT-33255');
    assert.equal(plan.deferred.length, 0);
  });
});

describe('kandidat story point: kasus satu field tetap jalan (tidak regresi)', () => {
  it('hanya field standar -> kandidat berisi satu id, nilai terbaca', async () => {
    const fields = [
      { id: 'customfield_10016', name: 'Story point estimate', schema: { type: 'number' } },
    ];
    const issue = liveIssue();
    issue.fields.customfield_10016 = 5;
    delete issue.fields.customfield_10026;
    const fake = makeStrictRequest(fields, [issue]);
    const ids = await jira.discoverFields(fake.request);
    assert.deepEqual(ids.storyPointCandidates, ['customfield_10016']);
    const { backlog } = await jira.fetchBacklog(fake.request, 'PLAT');
    assert.equal(backlog[0].storyPoints, 5);
  });

  it('tidak ada kandidat -> storyPoints null, skor 35 (bukan crash)', async () => {
    const fields = [{ id: 'summary', name: 'Summary', schema: { type: 'string' } }];
    const issue = liveIssue();
    delete issue.fields.customfield_10026;
    const fake = makeStrictRequest(fields, [issue]);
    const ids = await jira.discoverFields(fake.request);
    assert.equal(ids.storyPoints, null);
    assert.deepEqual(ids.storyPointCandidates, []);
    const r = await service.getIssueReadiness(fake.request,
      { issueKey: 'PLAT-33255', now: NOW });
    assert.equal(r.storyPoints, null);
    assert.equal(r.readiness.score, 35);
  });
});

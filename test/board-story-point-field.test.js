'use strict';

// Regression test ronde 3 bug Approve 10 Des 2026 — resolver field otoritatif
// harus memakai field yang dipakai BOARD, bukan sekadar "ada di editmeta".
//
// Fakta live (verifikasi browser 13:14 WIB, SRD-7, Dev v3.9.0): panel tetap
// "Ready 100/100 / Estimate: 5 pts (already set)", TIDAK ADA tombol Approve,
// field Story Points asli tetap kosong, badge backlog "-". Fix ronde 2
// (42f0e47) memilih "kandidat berperingkat terbaik yang ADA di editmeta" —
// tapi hipotesis yang harus dibuktikan test ini: editmeta SRD-7 memuat
// KEDUA field ('Story point estimate' rank 0 DAN 'Story Points' rank 2),
// sehingga rank 0 menang lagi dan salinan nyasar 5 terbaca sebagai estimasi.
//
// Perbaikan (src/jira.js): field otoritatif ditentukan dari field yang
// dipakai BOARD —
//   1. konfigurasi board (Agile API: estimation.field.fieldId), kalau bisa
//      diambil dan field-nya salah satu kandidat story point;
//   2. kalau tidak, tipe proyek (GET /rest/api/3/project: simplified true
//      = team-managed -> 'Story point estimate'; false = company-managed
//      -> 'Story Points');
//   3. kalau tidak, kandidat berperingkat terbaik yang ada di editmeta
//      (perilaku ronde 2);
//   4. kalau tidak, kandidat berperingkat terbaik (perilaku lama).
// Baca dan tulis memakai field yang SAMA. Kalau field otoritatif tidak
// bisa diedit di issue ini, applyEstimate TIDAK menulis ke field lain
// (itu bug aslinya: sukses palsu) — melainkan mencoba endpoint estimasi
// Agile (PUT /rest/agile/1.0/issue/{key}/estimate), cara resmi mengatur
// estimasi board saat field-nya tidak ada di layar edit (kasus live
// SRD-7 ronde 4, lihat test/apply-estimate-agile.test.js). Kalau
// endpoint itu pun tidak tersedia, baru melempar error yang jelas.
// Jalankan: npm test   (node --test test/)

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const jira = require('../src/jira');
const service = require('../src/service');

const NOW = '2026-12-10T09:00:00.000Z';

// Daftar field live (tiruan demo site): dua field mirip story point.
const LIVE_FIELDS = [
  { id: 'customfield_10016', name: 'Story point estimate', schema: { type: 'number' } },
  { id: 'customfield_10026', name: 'Story Points', schema: { type: 'number' } },
  { id: 'customfield_10099', name: 'Acceptance Criteria', schema: { type: 'string' } },
  { id: 'summary', name: 'Summary', schema: { type: 'string' } },
];

const RANK_WRONG = 'customfield_10016'; // 'Story point estimate' (rank 0)
const RANK_BOARD = 'customfield_10026'; // 'Story Points' (rank 2, dibaca board SRD)

function srdIssues() {
  const adf = (text) => ({
    type: 'doc',
    version: 1,
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  });
  const base = (key, summary, desc, ac, status, created, updated, resolved) => ({
    key,
    fields: {
      summary,
      description: adf(desc),
      status: {
        name: status,
        statusCategory: { key: status === 'Done' ? 'done' : 'new' },
      },
      components: [],
      labels: [],
      issuelinks: [],
      created,
      updated,
      resolutiondate: resolved,
      customfield_10099: ac,
    },
  });
  const done = base('SRD-1', 'Add password reset via email',
    'Users can request a password reset link sent to their email and set a new password.',
    'Reset link expires after 1 hour; link works once.',
    'Done', '2026-11-02T09:00:00.000Z', '2026-11-09T15:00:00.000Z', '2026-11-09T15:00:00.000Z');
  done.fields[RANK_BOARD] = 5;
  const s7 = base('SRD-7', 'Add password reset via SMS',
    'Users can request a password reset code sent to their phone via SMS.',
    'Code is 6 digits and expires after 10 minutes.',
    'To Do', '2026-12-01T09:00:00.000Z', '2026-12-08T09:00:00.000Z', null);
  s7.fields[RANK_WRONG] = 5; // salinan nyasar dari tulis buggy siang tadi
  const s12 = base('SRD-12', 'Add light mode toggle in settings',
    'A switch in settings to turn on light mode across the app.',
    'Toggle persists per user.',
    'To Do', '2026-12-05T09:00:00.000Z', '2026-12-08T09:00:00.000Z', null);
  s12.fields[RANK_BOARD] = 3;
  const s13 = base('SRD-13', 'Add light mode switch in settings menu',
    'A switch in the settings menu to turn on light mode across the app.',
    null,
    'To Do', '2026-12-06T09:00:00.000Z', '2026-12-08T09:00:00.000Z', null);
  s13.fields[RANK_BOARD] = 2;
  return [done, s7, s12, s13];
}

// Fake KETAT: search + GET issue memfilter ke field yang diminta; editmeta
// mengembalikan field yang bisa diedit PER ISSUE; PUT persisten; ditambah
// endpoint proyek (simplified) + board Agile (configuration.estimation).
function makeBoardFake({
  fields = LIVE_FIELDS,
  issues = srdIssues(),
  // editableByKey: key issue -> daftar id field di editmeta-nya.
  // Default SRD-7: KEDUA field bisa diedit (hipotesis live ronde 3).
  editableByKey = null,
  // simplifiedByProject: key proyek -> boolean (false = company-managed).
  simplifiedByProject = { SRD: false, TM: true },
  // boardEstimationByBoard: id board -> id field estimasi ('time' = estimasi waktu).
  boardEstimationByBoard = { 179: RANK_BOARD, 180: RANK_WRONG },
  boardIdByProject = { SRD: 179, TM: 180 },
  // Kalau true, endpoint board/config melempar (Agile API tidak tersedia).
  boardApiFails = false,
  projectApiFails = false,
} = {}) {
  const calls = [];
  const store = new Map(issues.map((i) => [i.key, i]));
  const defaultEditable = ['summary', RANK_WRONG, RANK_BOARD];
  const request = async (method, path, body) => {
    calls.push({ method, path, body });
    if (method === 'GET' && path === '/rest/api/3/field') return fields;
    if (method === 'GET' && path.startsWith('/rest/api/3/project/')) {
      if (projectApiFails) throw new Error('project fetch failed (403)');
      const key = decodeURIComponent(path.split('/rest/api/3/project/')[1]);
      return { key, simplified: simplifiedByProject[key] === true };
    }
    if (method === 'GET' && path.startsWith('/rest/agile/1.0/board?')) {
      if (boardApiFails) throw new Error('agile board fetch failed (404)');
      const m = path.match(/projectKeyOrId=([^&]*)/);
      const key = m ? decodeURIComponent(m[1]) : '';
      const id = boardIdByProject[key];
      return id ? { values: [{ id, name: `${key} board` }] } : { values: [] };
    }
    if (method === 'GET' && /^\/rest\/agile\/1.0\/board\/\d+\/configuration/.test(path)) {
      if (boardApiFails) throw new Error('agile board config failed (404)');
      const id = Number(path.match(/\/board\/(\d+)\/configuration/)[1]);
      const est = boardEstimationByBoard[id];
      if (est === 'time') return { estimation: { type: 'time' } };
      if (!est) return {};
      return { estimation: { type: 'field', field: { fieldId: est, displayName: 'Story Points' } } };
    }
    if (method === 'GET' && path.includes('/editmeta')) {
      const key = decodeURIComponent(path.split('/rest/api/3/issue/')[1].split('/')[0]);
      const editable = editableByKey && editableByKey[key] !== undefined
        ? editableByKey[key] : defaultEditable;
      const out = {};
      for (const id of editable) out[id] = { required: false, schema: { type: 'number' } };
      return { fields: out };
    }
    if (method === 'POST' && path === '/rest/api/3/search/jql') {
      const wanted = new Set(body.fields || []);
      let list = [...store.values()];
      if (body.jql.includes('statusCategory != Done')) {
        list = list.filter((i) => i.fields.status.statusCategory.key !== 'done');
      }
      if (body.jql.includes('statusCategory = Done')) {
        list = list.filter((i) => i.fields.status.statusCategory.key === 'done');
      }
      if (body.jql.includes('project = SRD')) {
        list = list.filter((i) => i.key.startsWith('SRD-'));
      }
      if (body.jql.includes('project = TM')) {
        list = list.filter((i) => i.key.startsWith('TM-'));
      }
      const filtered = list.map((raw) => {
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
      const found = store.get(key);
      if (!found) throw new Error(`issue ${key} not found`);
      const m = query.match(/(?:^|&)fields=([^&]*)/);
      const wanted = m ? new Set(decodeURIComponent(m[1]).split(',')) : null;
      const kept = {};
      for (const k of Object.keys(found.fields)) {
        if (!wanted || wanted.has(k)) kept[k] = found.fields[k];
      }
      return { key: found.key, fields: kept };
    }
    if (method === 'PUT' && path.startsWith('/rest/api/3/issue/')) {
      const key = decodeURIComponent(path.split('/rest/api/3/issue/')[1].split('?')[0]);
      const found = store.get(key);
      if (found && body && body.fields) Object.assign(found.fields, body.fields);
      return null;
    }
    throw new Error(`unexpected request ${method} ${path}`);
  };
  return { request, calls, store };
}

const putCalls = (calls) => calls.filter((c) => c.method === 'PUT');

describe('field otoritatif = field yang dipakai board (bug live SRD-7, ronde 3)', () => {
  it('fetchBacklog SRD: editmeta berisi KEDUA field -> SRD-7 tetap null (baca 10026)', async () => {
    const fake = makeBoardFake();
    const { backlog, done } = await jira.fetchBacklog(fake.request, 'SRD');
    const s7 = backlog.find((i) => i.key === 'SRD-7');
    // Kode ronde 2 (editmeta rank terbaik): 5 -> GAGAL.
    assert.equal(s7.storyPoints, null);
    assert.equal(backlog.find((i) => i.key === 'SRD-12').storyPoints, 3);
    assert.equal(backlog.find((i) => i.key === 'SRD-13').storyPoints, 2);
    assert.equal(done.find((i) => i.key === 'SRD-1').storyPoints, 5);
  });

  it('fetchIssueByKey + readiness SRD-7: Almost ready 75/100, Approve tersedia', async () => {
    const fake = makeBoardFake();
    const { issue } = await jira.fetchIssueByKey(fake.request, 'SRD-7');
    assert.equal(issue.storyPoints, null);
    const r = await service.getIssueReadiness(fake.request, { issueKey: 'SRD-7', now: NOW });
    assert.equal(r.storyPoints, null);
    assert.equal(r.readiness.score, 75);
    assert.equal(r.readiness.band, 'almost-ready');
  });

  it('saran -> Approve 5 -> baca ulang: tulis 10026, stray 10016 dibersihkan', async () => {
    const fake = makeBoardFake();
    const sug = await service.suggestEstimateFor(fake.request, { issueKey: 'SRD-7', now: NOW });
    assert.equal(sug.estimate.suggestedPoints, 5);
    const applied = await service.applyEstimate(
      fake.request, 'SRD-7', sug.estimate.suggestedPoints);
    // Kode ronde 2: fieldId 10016 -> GAGAL.
    assert.equal(applied.fieldId, RANK_BOARD);
    assert.deepEqual(applied.cleared, [RANK_WRONG]);
    assert.equal(fake.store.get('SRD-7').fields[RANK_BOARD], 5);
    assert.equal(fake.store.get('SRD-7').fields[RANK_WRONG], null);
    const r = await service.getIssueReadiness(fake.request, { issueKey: 'SRD-7', now: NOW });
    assert.equal(r.storyPoints, 5);
    assert.equal(r.readiness.score, 100);
    assert.equal(r.estimate, null);
  });

  it('board config gagal -> fallback tipe proyek (company-managed -> 10026)', async () => {
    const fake = makeBoardFake({ boardApiFails: true });
    const { backlog } = await jira.fetchBacklog(fake.request, 'SRD');
    // Kode ronde 2 (editmeta rank terbaik): 5 -> GAGAL.
    assert.equal(backlog.find((i) => i.key === 'SRD-7').storyPoints, null);
  });

  it('board config time-based -> fallback tipe proyek (company-managed -> 10026)', async () => {
    const fake = makeBoardFake({ boardEstimationByBoard: { 179: 'time', 180: RANK_WRONG } });
    const { backlog } = await jira.fetchBacklog(fake.request, 'SRD');
    assert.equal(backlog.find((i) => i.key === 'SRD-7').storyPoints, null);
  });

  it('team-managed TM (simplified=true): baca 10016, abaikan stray 3 di 10026', async () => {
    const tmIssues = [{
      key: 'TM-7',
      fields: {
        summary: 'Add dark mode',
        description: {
          type: 'doc', version: 1,
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Dark mode toggle.' }] }],
        },
        status: { name: 'To Do', statusCategory: { key: 'new' } },
        components: [],
        labels: [],
        issuelinks: [],
        created: '2026-12-01T09:00:00.000Z',
        updated: '2026-12-08T09:00:00.000Z',
        resolutiondate: null,
        customfield_10099: 'Toggle works.',
        customfield_10016: 5,
        customfield_10026: 3, // salinan nyasar arah sebaliknya
      },
    }];
    const fake = makeBoardFake({ issues: tmIssues });
    const { issue } = await jira.fetchIssueByKey(fake.request, 'TM-7');
    assert.equal(issue.storyPoints, 5);
  });

  it('single-field site: hanya 10016 -> fallback editmeta, baca 5 (tidak rusak)', async () => {
    const fields = [
      { id: 'customfield_10016', name: 'Story point estimate', schema: { type: 'number' } },
    ];
    const issues = srdIssues();
    issues.find((i) => i.key === 'SRD-7').fields.customfield_10016 = 5;
    delete issues.find((i) => i.key === 'SRD-7').fields.customfield_10026;
    const fake = makeBoardFake({
      fields,
      issues,
      editableByKey: { 'SRD-7': ['summary', 'customfield_10016'] },
    });
    const { backlog } = await jira.fetchBacklog(fake.request, 'SRD');
    assert.equal(backlog.find((i) => i.key === 'SRD-7').storyPoints, 5);
  });

  it('applyEstimate: field otoritatif tidak editable + endpoint estimasi Agile'
    + ' tidak tersedia -> throw, TIDAK ada PUT /issue', async () => {
    // Fake ronde 3 tidak memodelkan endpoint estimasi Agile, jadi
    // percobaan tulis lewat endpoint itu melempar "unexpected request"
    // dan applyEstimate melempar error yang jelas. Yang TIDAK BOLEH
    // terjadi: PUT /rest/api/3/issue ke field lain (bug aslinya) atau
    // sukses palsu. Di live (endpoint tersedia), kasus ini BERHASIL
    // lewat endpoint estimasi — lihat test/apply-estimate-agile.test.js.
    const fake = makeBoardFake({
      editableByKey: { 'SRD-7': ['summary', RANK_WRONG] }, // 10026 tidak bisa diedit
    });
    await assert.rejects(
      service.applyEstimate(fake.request, 'SRD-7', 5),
      /cannot set|not editable/i,
    );
    // Kode ronde 2: menulis ke 10016 tanpa protes -> GAGAL (ada PUT /issue).
    assert.equal(
      putCalls(fake.calls).filter((c) => c.path.startsWith('/rest/api/3/issue/')).length,
      0,
    );
  });
});

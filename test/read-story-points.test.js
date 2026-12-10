'use strict';

// Regression test lanjutan bug Approve 10 Des 2026 — jalur BACA.
// Fix pertama (7d8ea03, test/apply-estimate-write.test.js) sudah membuat
// applyEstimate MENULIS ke field yang benar (editmeta), tapi verifikasi
// live 13:06 WIB GAGAL: panel SRD-7 hanya menampilkan
// "Estimate: 5 pts (already set)" dan TIDAK ADA tombol Approve —
// field Story Points asli tetap kosong, badge backlog tetap "-".
//
// Akar penyebab (dibuktikan perilaku live): jalur BACA masih memakai
// `storyPointsValue` — kandidat pertama yang berisi angka di daftar
// site-wide. Di SRD-7, 'Story point estimate' (customfield_10016,
// rank 0) masih berisi 5 dari tulis buggy lama, jadi panel mengira
// estimasi sudah terpasang, readiness 100/100, dan tidak ada jalan
// Approve ulang — padahal field 'Story Points' (customfield_10026,
// rank 2) yang dibaca board masih kosong.
//
// Perbaikan (src/jira.js): jalur baca memakai field yang SAMA dengan
// jalur tulis — kandidat berperingkat terbaik yang ADA di editmeta
// issue/proyek itu. Kalau field otoritatif itu kosong, storyPoints =
// null (tombol Approve tampil), MESKIPUN kandidat lain berisi angka
// (salinan nyasar yang dibersihkan saat Approve diklik). Kalau editmeta
// tidak bisa diambil (API error / fake lama), pembacaan jatuh kembali
// ke kandidat pertama yang berisi angka (perilaku lama) supaya halaman
// tidak gagal total karena satu panggilan editmeta.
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

// Issue SRD seperti di live (teks disalin dari fixture demo SR-1/SR-7/
// SR-12/SR-13): SRD-1 Done 5 pts (bukti estimasi), SRD-7 backlog dengan
// salinan nyasar 5 di field yang salah, SRD-12 3 pts, SRD-13 2 pts.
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

// Fake KETAT: search + GET issue memfilter ke field yang diminta;
// editmeta mengembalikan field yang bisa diedit PER ISSUE (default:
// hanya 'Story Points' rank 2 — field team-managed rank 0 tidak ada di
// layar edit issue company-managed SRD); PUT persisten.
function makeReadFake({
  fields = LIVE_FIELDS,
  issues = srdIssues(),
  // editableByKey: key issue -> daftar id field di editmeta-nya.
  editableByKey = null,
  // Kalau false, editmeta melempar (meniru API error / fake lama).
  editmetaWorks = true,
} = {}) {
  const calls = [];
  const store = new Map(issues.map((i) => [i.key, i]));
  const defaultEditable = ['summary', RANK_BOARD];
  const request = async (method, path, body) => {
    calls.push({ method, path, body });
    if (method === 'GET' && path === '/rest/api/3/field') return fields;
    if (method === 'GET' && path.includes('/editmeta')) {
      if (!editmetaWorks) throw new Error('editmeta failed (403)');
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

const editmetaCalls = (calls) => calls.filter(
  (c) => c.method === 'GET' && c.path.includes('/editmeta'),
);

describe('baca story point: field otoritatif dari editmeta (bug live SRD-7)', () => {
  it('fetchBacklog: SRD-7 salinan nyasar 5 diabaikan -> storyPoints null', async () => {
    const fake = makeReadFake();
    const { backlog, done } = await jira.fetchBacklog(fake.request, 'SRD');
    const s7 = backlog.find((i) => i.key === 'SRD-7');
    // Kode lama (baca kandidat pertama yang berisi angka): 5 -> GAGAL.
    assert.equal(s7.storyPoints, null);
    assert.deepEqual(s7.storyPointValues,
      { customfield_10016: 5, customfield_10026: null });
    // Issue lain tetap terbaca dari field yang benar.
    assert.equal(backlog.find((i) => i.key === 'SRD-12').storyPoints, 3);
    assert.equal(backlog.find((i) => i.key === 'SRD-13').storyPoints, 2);
    assert.equal(done.find((i) => i.key === 'SRD-1').storyPoints, 5);
    // Field proyek ditentukan dari SATU panggilan editmeta (issue pertama).
    assert.equal(editmetaCalls(fake.calls).length, 1);
  });

  it('fetchIssueByKey SRD-7: storyPoints null, bukan 5 nyasar', async () => {
    const fake = makeReadFake();
    const { issue } = await jira.fetchIssueByKey(fake.request, 'SRD-7');
    assert.equal(issue.storyPoints, null);
    assert.equal(editmetaCalls(fake.calls).length, 1);
  });

  it('service getIssueReadiness SRD-7: Almost ready 75/100, cek estimasi gagal', async () => {
    const fake = makeReadFake();
    const r = await service.getIssueReadiness(fake.request, { issueKey: 'SRD-7', now: NOW });
    assert.equal(r.storyPoints, null);
    assert.equal(r.readiness.score, 75);
    assert.equal(r.readiness.band, 'almost-ready');
    const estimateCheck = r.readiness.checks.find((c) => c.id === 'estimate');
    assert.equal(estimateCheck.passed, false);
  });

  it('service suggestEstimateFor SRD-7: saran 5 pts dari SRD-1 -> Approve tersedia', async () => {
    const fake = makeReadFake();
    const r = await service.suggestEstimateFor(fake.request, { issueKey: 'SRD-7', now: NOW });
    assert.equal(r.currentPoints, null);
    assert.notEqual(r.estimate, null);
    assert.equal(r.estimate.suggestedPoints, 5);
    assert.equal(r.estimate.evidence[0].key, 'SRD-1');
  });
});

describe('Approve ulang dari keadaan mismatch (stray 5 + field asli kosong)', () => {
  it('saran -> Approve 5 -> baca ulang: storyPoints 5, Ready 100, stray dibersihkan', async () => {
    const fake = makeReadFake();
    const sug = await service.suggestEstimateFor(fake.request, { issueKey: 'SRD-7', now: NOW });
    assert.equal(sug.estimate.suggestedPoints, 5);
    const applied = await service.applyEstimate(
      fake.request, 'SRD-7', sug.estimate.suggestedPoints);
    assert.equal(applied.fieldId, RANK_BOARD);
    assert.deepEqual(applied.cleared, [RANK_WRONG]);
    // Store mentah: field benar berisi 5, salinan nyasar dikosongkan.
    assert.equal(fake.store.get('SRD-7').fields[RANK_BOARD], 5);
    assert.equal(fake.store.get('SRD-7').fields[RANK_WRONG], null);
    // Baca ulang lewat jalur baca: kini benar-benar 5 dari field asli.
    const r = await service.getIssueReadiness(fake.request, { issueKey: 'SRD-7', now: NOW });
    assert.equal(r.storyPoints, 5);
    assert.equal(r.readiness.score, 100);
    assert.equal(r.readiness.band, 'ready');
    assert.equal(r.estimate, null); // sudah terpasang -> tidak ada saran lagi
  });
});

describe('fallback + kasus pinggir jalur baca otoritatif', () => {
  it('editmeta gagal -> fallback ke pembacaan lama (nilai pertama berisi angka)', async () => {
    const fake = makeReadFake({ editmetaWorks: false });
    const { backlog } = await jira.fetchBacklog(fake.request, 'SRD');
    // Degradasi yang disadari: tanpa editmeta, salinan nyasar terbaca
    // lagi (5) — halaman tetap jalan, bukan crash.
    assert.equal(backlog.find((i) => i.key === 'SRD-7').storyPoints, 5);
  });

  it('issue pertama tanpa field story point -> coba issue berikut (maks 3)', async () => {
    // Layar edit SRD-7 (mis. tipe issue berbeda) tidak memuat field
    // story point sama sekali; SRD-12 memuatnya. Resolusi proyek harus
    // mencoba issue berikut, bukan menyerah di percobaan pertama.
    const fake = makeReadFake({
      editableByKey: {
        'SRD-7': ['summary'],
        'SRD-12': ['summary', RANK_BOARD],
      },
    });
    const { backlog } = await jira.fetchBacklog(fake.request, 'SRD');
    assert.equal(editmetaCalls(fake.calls).length, 2);
    assert.equal(backlog.find((i) => i.key === 'SRD-7').storyPoints, null);
    assert.equal(backlog.find((i) => i.key === 'SRD-12').storyPoints, 3);
  });

  it('satu field saja (site lama): editmeta berisi field itu -> nilai terbaca', async () => {
    const fields = [
      { id: 'customfield_10016', name: 'Story point estimate', schema: { type: 'number' } },
    ];
    const issues = srdIssues();
    // Di site satu field, nilai 5 ada di satu-satunya field itu.
    issues.find((i) => i.key === 'SRD-7').fields.customfield_10016 = 5;
    delete issues.find((i) => i.key === 'SRD-7').fields.customfield_10026;
    const fake = makeReadFake({
      fields,
      issues,
      editableByKey: { 'SRD-7': ['summary', 'customfield_10016'] },
    });
    const { backlog } = await jira.fetchBacklog(fake.request, 'SRD');
    assert.equal(backlog.find((i) => i.key === 'SRD-7').storyPoints, 5);
  });

  it('resolveStoryPointField: tidak ada kandidat yang editable -> null', async () => {
    const fake = makeReadFake({ editableByKey: { 'SRD-7': ['summary'] } });
    const fieldIds = await jira.discoverFields(fake.request);
    const fieldId = await jira.resolveStoryPointField(fake.request, 'SRD-7', fieldIds);
    assert.equal(fieldId, null);
  });
});

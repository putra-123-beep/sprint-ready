'use strict';

// Regression test ronde 4 bug Approve 10 Des 2026 — field story point
// board TIDAK ADA di layar edit issue (editmeta), jadi PUT /issue tidak
// bisa dipakai; tulis harus lewat endpoint estimasi Agile.
//
// Fakta live (verifikasi browser 13:25 WIB, SRD-7, Dev v3.10.0): panel
// SUDAH benar (Almost ready 75/100 + tombol "Approve 5 pts" muncul),
// tapi klik Approve menampilkan error: "the story point field used by
// this project (customfield_10031) is not editable on this issue".
// Forge logs membuktikan resolver memilih 10031 lewat aturan
// "(project-type)" — aturan board config tidak pernah menghasilkan
// field (tidak satu pun baris "(board)" di logs).
//
// Bukti 10031 adalah field yang dipakai board: saran estimasi 5 pts
// untuk SRD-7 berasal dari SRD-1, dan setelah override baca memakai
// 10031, SRD-1 tetap terbaca 5 — jadi nilai 5 itu tersimpan di 10031.
// Di Jira Cloud, field Story Points proyek company-managed memang bisa
// diedit lewat board/backlog dan tampilan issue, tapi TIDAK muncul di
// editmeta (layar edit klasik) — karena itu PUT /issue tidak bisa
// dipakai untuknya. Cara resmi mengatur estimasi board adalah endpoint
// Agile PUT /rest/agile/1.0/issue/{key}/estimation {boardId, value}
// (ronde 5: path '/estimation' + boardId WAJIB; ronde 4 salah memakai
// '/estimate' tanpa boardId).
//
// Fake di file ini meniru live secara ketat:
// - field: 10016 'Story point estimate' (rank 0, salinan nyasar 5 di
//   SRD-7), 10031 'Story Points' (rank 2, field board, menyimpan nilai
//   SRD-1/12/13), 10026 'Story Points' (rank 2, NAMA SAMA seperti
//   10031 tapi ID beda — membuktikan pencocokan nama itu ambigu; di
//   daftar /field, 10031 didahulukan supaya aturan tipe-proyek memilih
//   10031 seperti di live);
// - editmeta SRD-7 hanya memuat 10016 (10031 TIDAK bisa diedit);
// - PUT /rest/api/3/issue KETAT: melempar kalau field yang ditulis
//   tidak ada di editmeta issue itu (meniru error Jira "not on the
//   appropriate screen");
// - endpoint estimasi Agile mengatur field estimasi board (10031).
//   KETAT seperti API asli (ronde 5 + 6, dari OpenAPI spec resmi
//   swagger.v3.json, operasi estimateIssueForBoard): path '/estimation';
//   boardId adalah QUERY PARAMETER (?boardId=179) — BUKAN field body
//   (ronde 5 salah menaruhnya di body; tanpa boardId di query Jira
//   menjawab 400); body HANYA {value} dan value berupa STRING ("5",
//   bukan number 5 — tanpa itu Jira menjawab 400 "value was in wrong
//   format"); respons 200 {fieldId, value}.
//
// Skenario utama file ini GAGAL di kode 98105da (throw "not editable",
// tanpa tulisan apa pun) dan LOLOS sesudah perbaikan.
// Skenario path/boardId GAGAL di kode cb3be66 (PUT ke '/estimate'
// tanpa boardId — fake tidak mengenali path itu -> "unexpected
// request") dan LOLOS sesudah ronde 5.
// Skenario boardId-query + value-string GAGAL di kode ee9b15f (boardId
// di body, value number — fake melempar "requires boardId query
// parameter" / "requires string value") dan LOLOS sesudah ronde 6.
// Jalankan: npm test   (node --test test/)

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const jira = require('../src/jira');
const service = require('../src/service');

const NOW = '2026-12-10T09:00:00.000Z';

// Daftar field live (tiruan demo site): 10031 didahulukan di antara dua
// field bernama 'Story Points' supaya aturan tipe-proyek memilihnya.
const LIVE_FIELDS = [
  { id: 'customfield_10016', name: 'Story point estimate', schema: { type: 'number' } },
  { id: 'customfield_10031', name: 'Story Points', schema: { type: 'number' } },
  { id: 'customfield_10026', name: 'Story Points', schema: { type: 'number' } },
  { id: 'customfield_10099', name: 'Acceptance Criteria', schema: { type: 'string' } },
  { id: 'summary', name: 'Summary', schema: { type: 'string' } },
];

const STRAY = 'customfield_10016'; // 'Story point estimate' (rank 0)
const BOARD = 'customfield_10031'; // 'Story Points' (rank 2, dibaca board SRD)
const NAMESAKE = 'customfield_10026'; // 'Story Points' lain (nama sama, ID beda)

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
  done.fields[BOARD] = 5;
  const s7 = base('SRD-7', 'Add password reset via SMS',
    'Users can request a password reset code sent to their phone via SMS.',
    'Code is 6 digits and expires after 10 minutes.',
    'To Do', '2026-12-01T09:00:00.000Z', '2026-12-08T09:00:00.000Z', null);
  s7.fields[STRAY] = 5; // salinan nyasar dari tulis buggy siang tadi
  s7.fields[BOARD] = null;
  s7.fields[NAMESAKE] = null;
  const s12 = base('SRD-12', 'Add light mode toggle in settings',
    'A switch in settings to turn on light mode across the app.',
    'Toggle persists per user.',
    'To Do', '2026-12-05T09:00:00.000Z', '2026-12-08T09:00:00.000Z', null);
  s12.fields[BOARD] = 3;
  const s13 = base('SRD-13', 'Add light mode switch in settings menu',
    'A switch in the settings menu to turn on light mode across the app.',
    null,
    'To Do', '2026-12-06T09:00:00.000Z', '2026-12-08T09:00:00.000Z', null);
  s13.fields[BOARD] = 2;
  return [done, s7, s12, s13];
}

// Fake KETAT seperti API Jira asli + endpoint estimasi Agile.
function makeAgileFake({
  fields = LIVE_FIELDS,
  issues = srdIssues(),
  // editableByKey: key issue -> daftar id field di editmeta-nya.
  // Default SRD-7: field board 10031 TIDAK bisa diedit (fakta live).
  editableByKey = null,
  // boardEstimation: id field estimasi board 179 ('time' = estimasi waktu).
  boardEstimation = BOARD,
  boardIdByProject = { SRD: 179 },
  // Kalau true, endpoint board/config Agile melempar (kasus live 13:25).
  boardApiFails = false,
  // Kalau true, HANYA GET board configuration yang melempar — daftar
  // board tetap jalan, jadi boardId masih bisa ditentukan (ronde 5:
  // ini skenario live yang sebenarnya; boardApiFails mematikan keduanya).
  boardConfigFails = false,
  // Kalau true, endpoint estimasi Agile melempar (Agile API tidak tersedia).
  estimateEndpointFails = false,
} = {}) {
  const calls = [];
  const store = new Map(issues.map((i) => [i.key, i]));
  const defaultEditable = ['summary', STRAY, BOARD];
  const editableFor = (key) => (editableByKey && editableByKey[key] !== undefined
    ? editableByKey[key] : defaultEditable);
  const request = async (method, path, body) => {
    calls.push({ method, path, body });
    if (method === 'GET' && path === '/rest/api/3/field') return fields;
    if (method === 'GET' && path.startsWith('/rest/api/3/project/')) {
      const key = decodeURIComponent(path.split('/rest/api/3/project/')[1]);
      return { key, simplified: false }; // SRD company-managed
    }
    if (method === 'GET' && path.startsWith('/rest/agile/1.0/board?')) {
      if (boardApiFails) throw new Error('agile board fetch failed (404)');
      const m = path.match(/projectKeyOrId=([^&]*)/);
      const key = m ? decodeURIComponent(m[1]) : '';
      const id = boardIdByProject[key];
      return id ? { values: [{ id, name: `${key} board` }] } : { values: [] };
    }
    if (method === 'GET' && /^\/rest\/agile\/1.0\/board\/\d+\/configuration/.test(path)) {
      if (boardApiFails || boardConfigFails) throw new Error('agile board config failed (404)');
      const id = Number(path.match(/\/board\/(\d+)\/configuration/)[1]);
      if (boardEstimation === 'time') return { estimation: { type: 'time' } };
      if (!boardEstimation) return {};
      return { estimation: { type: 'field', field: { fieldId: boardEstimation, displayName: 'Story Points' } } };
    }
    if (method === 'GET' && path.includes('/editmeta')) {
      const key = decodeURIComponent(path.split('/rest/api/3/issue/')[1].split('/')[0]);
      const out = {};
      for (const id of editableFor(key)) out[id] = { required: false, schema: { type: 'number' } };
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
      if (!found) throw new Error(`issue ${key} not found`);
      // KETAT: Jira menolak field yang tidak ada di layar edit issue ini.
      const editable = new Set(editableFor(key));
      for (const id of Object.keys((body && body.fields) || {})) {
        if (!editable.has(id)) {
          throw new Error(`Field '${id}' cannot be set.`
            + ' It is not on the appropriate screen, or unknown.');
        }
      }
      if (found && body && body.fields) Object.assign(found.fields, body.fields);
      return null;
    }
    if (method === 'PUT' && /^\/rest\/agile\/1.0\/issue\/[^/]+\/estimation(\?.*)?$/.test(path)) {
      if (estimateEndpointFails) throw new Error('agile estimate failed (404)');
      const key = decodeURIComponent(path.split('/rest/agile/1.0/issue/')[1].split('/')[0]);
      const found = store.get(key);
      if (!found) throw new Error(`issue ${key} not found`);
      // KETAT seperti Jira asli (OpenAPI spec estimateIssueForBoard,
      // ronde 6): boardId adalah QUERY PARAMETER — tanpanya Jira
      // menjawab 400 ("boardId was not provided").
      const boardIdMatch = path.match(/[?&]boardId=([^&]*)/);
      if (!boardIdMatch) {
        throw new Error('Agile estimate requires boardId query parameter');
      }
      // Body HANYA {value} dan value berupa STRING — number ditolak
      // Jira dengan 400 ("value was in wrong format").
      if (!body || typeof body.value !== 'string' || body.value.trim() === ''
        || !Number.isFinite(Number(body.value))) {
        throw new Error('Agile estimate requires string value');
      }
      // Endpoint estimasi Agile mengatur field estimasi yang dikonfigurasi
      // board (10031 di fake ini), apa pun layar editnya. Jira menyimpan
      // nilai sebagai number dan mengembalikan 200 {fieldId, value}.
      found.fields[boardEstimation] = Number(body.value);
      return { fieldId: boardEstimation, value: body.value };
    }
    throw new Error(`unexpected request ${method} ${path}`);
  };
  return { request, calls, store };
}

const putCalls = (calls) => calls.filter((c) => c.method === 'PUT');
const agileEstimateCalls = (calls) => calls.filter(
  (c) => c.method === 'PUT' && /\/estimation(\?|$)/.test(c.path));

describe('Approve saat field board tidak ada di editmeta (bug live SRD-7, ronde 4)', () => {
  it('baca SRD-7 null (75/100) meski salinan nyasar 5 ada di field rank 0', async () => {
    const fake = makeAgileFake({
      editableByKey: { 'SRD-7': ['summary', STRAY] },
    });
    const { issue } = await jira.fetchIssueByKey(fake.request, 'SRD-7');
    assert.equal(issue.storyPoints, null);
    const r = await service.getIssueReadiness(fake.request, { issueKey: 'SRD-7', now: NOW });
    assert.equal(r.storyPoints, null);
    assert.equal(r.readiness.score, 75);
    assert.equal(r.readiness.band, 'almost-ready');
  });

  it('saran 5 dari SRD-1 -> Approve tulis 10031 via endpoint estimasi Agile, stray dibersihkan', async () => {
    const fake = makeAgileFake({
      editableByKey: { 'SRD-7': ['summary', STRAY] },
    });
    const sug = await service.suggestEstimateFor(fake.request, { issueKey: 'SRD-7', now: NOW });
    assert.equal(sug.estimate.suggestedPoints, 5);
    const applied = await service.applyEstimate(
      fake.request, 'SRD-7', sug.estimate.suggestedPoints);
    // Kode 98105da: throw "not editable", tanpa tulisan apa pun -> GAGAL.
    assert.deepEqual(applied, {
      issueKey: 'SRD-7', points: 5, fieldId: BOARD, cleared: [STRAY],
    });
    // Tepat SATU panggilan estimasi Agile, ke field board — bukan PUT /issue.
    // Ronde 6 (OpenAPI spec estimateIssueForBoard): boardId di QUERY
    // (?boardId=179), body HANYA {value: '5'} STRING. Kode ee9b15f
    // mengirim boardId di body + value number 5 -> fake melempar
    // ("requires boardId query parameter" / "requires string value") -> GAGAL.
    assert.equal(agileEstimateCalls(fake.calls).length, 1);
    assert.equal(agileEstimateCalls(fake.calls)[0].path, '/rest/agile/1.0/issue/SRD-7/estimation?boardId=179');
    assert.deepEqual(agileEstimateCalls(fake.calls)[0].body, { value: '5' });
    // TIDAK ADA PUT /issue yang menyentuh 10031 atau 10026 (nama sama!).
    for (const put of putCalls(fake.calls).filter((c) => c.path.startsWith('/rest/api/3/issue/'))) {
      assert.ok(!('customfield_10031' in (put.body.fields || {})),
        'PUT /issue must never touch the board field');
      assert.ok(!('customfield_10026' in (put.body.fields || {})),
        'PUT /issue must never touch the namesake field');
    }
    assert.equal(fake.store.get('SRD-7').fields[BOARD], 5);
    assert.equal(fake.store.get('SRD-7').fields[STRAY], null);
    assert.equal(fake.store.get('SRD-7').fields[NAMESAKE], null);
    const r = await service.getIssueReadiness(fake.request, { issueKey: 'SRD-7', now: NOW });
    assert.equal(r.storyPoints, 5);
    assert.equal(r.readiness.score, 100);
    assert.equal(r.estimate, null);
  });

  it('board config gagal (kasus live) -> fallback tipe proyek -> tetap via Agile', async () => {
    const fake = makeAgileFake({
      editableByKey: { 'SRD-7': ['summary', STRAY] },
      // Ronde 5: yang gagal di live HANYA config — daftar board tetap
      // jalan, jadi boardId (179) masih bisa ditentukan untuk endpoint
      // estimasi. boardApiFails (keduanya mati) ada di tes berikutnya.
      boardConfigFails: true,
    });
    const applied = await service.applyEstimate(fake.request, 'SRD-7', 5);
    assert.deepEqual(applied, {
      issueKey: 'SRD-7', points: 5, fieldId: BOARD, cleared: [STRAY],
    });
    assert.equal(agileEstimateCalls(fake.calls).length, 1);
    assert.deepEqual(agileEstimateCalls(fake.calls)[0].body, { value: '5' });
    assert.equal(fake.store.get('SRD-7').fields[BOARD], 5);
  });

  it('daftar board JUGA gagal -> boardId tidak bisa ditentukan -> error jelas, tanpa sukses palsu', async () => {
    const fake = makeAgileFake({
      editableByKey: { 'SRD-7': ['summary', STRAY] },
      boardApiFails: true, // daftar board + config sama-sama mati
    });
    await assert.rejects(
      service.applyEstimate(fake.request, 'SRD-7', 5),
      /not editable|no Agile board/i,
    );
    // Tidak ada yang tertulis: board tetap kosong, salinan nyasar utuh.
    assert.equal(fake.store.get('SRD-7').fields[BOARD], null);
    assert.equal(fake.store.get('SRD-7').fields[STRAY], 5);
    // TIDAK ADA panggilan estimasi Agile (tanpa boardId tidak boleh coba).
    assert.equal(agileEstimateCalls(fake.calls).length, 0);
  });

  it('setIssueEstimation tanpa boardId -> throw SEBELUM request apa pun', async () => {
    const neverCalled = async () => { throw new Error('request must not be called'); };
    // Kode cb3be66 (tanpa param boardId) akan memanggil request dan
    // melempar 'request must not be called' -> regex /boardId/ GAGAL.
    await assert.rejects(
      jira.setIssueEstimation(neverCalled, 'SRD-7', 5, null),
      /boardId is required/i,
    );
    await assert.rejects(
      jira.setIssueEstimation(neverCalled, 'SRD-7', 5, undefined),
      /boardId is required/i,
    );
  });

  it('field board ADA di editmeta -> jalur PUT biasa, TANPA panggilan Agile', async () => {
    const fake = makeAgileFake({
      // Default fake: semua kandidat bisa diedit di SRD-7.
      editableByKey: { 'SRD-7': ['summary', STRAY, BOARD, NAMESAKE] },
    });
    const applied = await service.applyEstimate(fake.request, 'SRD-7', 5);
    assert.deepEqual(applied, {
      issueKey: 'SRD-7', points: 5, fieldId: BOARD, cleared: [STRAY],
    });
    assert.equal(agileEstimateCalls(fake.calls).length, 0);
    const put = putCalls(fake.calls).find((c) => c.path === '/rest/api/3/issue/SRD-7');
    assert.deepEqual(put.body, { fields: { [BOARD]: 5 } });
    assert.equal(fake.store.get('SRD-7').fields[BOARD], 5);
  });

  it('endpoint estimasi Agile gagal -> error jelas, TIDAK ada sukses palsu', async () => {
    const fake = makeAgileFake({
      editableByKey: { 'SRD-7': ['summary', STRAY] },
      estimateEndpointFails: true,
    });
    await assert.rejects(
      service.applyEstimate(fake.request, 'SRD-7', 5),
      /not editable|estimation update failed/i,
    );
    // Tidak ada yang tertulis: board tetap kosong, salinan nyasar utuh.
    assert.equal(fake.store.get('SRD-7').fields[BOARD], null);
    assert.equal(fake.store.get('SRD-7').fields[STRAY], 5);
    // Tidak ada PUT /issue ke field board (PUT itu pasti ditolak layar edit).
    for (const put of putCalls(fake.calls).filter((c) => c.path.startsWith('/rest/api/3/issue/'))) {
      assert.ok(!('customfield_10031' in (put.body.fields || {})));
    }
  });
});

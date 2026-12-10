'use strict';

// Regression test bug Approve 10 Des 2026 (terverifikasi live 12:50 WIB):
// klik "Approve 5 pts" di SRD-7 menulis estimasi ke field yang SALAH.
// PUT sukses, History mencatat "Story point estimate — None → 5", panel
// membaca nilai itu ("already set", Ready 100/100), tapi field Story
// Points asli di issue + badge backlog tetap kosong.
//
// Akar penyebab (dibuktikan dari kode + perilaku live): daftar field
// site-wide punya DUA field mirip story point — 'Story point estimate'
// (customfield_10016, rank 0, field proyek team-managed, KOSONG di issue
// company-managed SRD) dan 'Story Points' (customfield_10026, rank 2,
// field yang dibaca board SRD). applyEstimate lama menulis ke kandidat
// berperingkat terbaik (rank 0) secara buta — tanpa memeriksa apakah
// field itu bisa diedit / dipakai di issue ini.
//
// Perbaikan (src/jira.js): target tulis ditentukan per issue lewat
// editmeta (GET /rest/api/3/issue/{key}/editmeta) — kandidat berperingkat
// terbaik yang ADA di editmeta issue itu. Tulis lalu DIVERIFIKASI dengan
// baca ulang issue (field target harus berisi angka yang sama, kalau
// tidak -> error, bukan sukses palsu). Salinan nyasar di kandidat lain
// yang nilainya SAMA dengan yang di-Approve dibersihkan (PUT null);
// nilai yang BERBEDA dibiarkan.
// Jalankan: npm test   (node --test test/)

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const jira = require('../src/jira');
const service = require('../src/service');

// Daftar field live (tiruan demo site): dua field mirip story point.
const LIVE_FIELDS = [
  { id: 'customfield_10016', name: 'Story point estimate', schema: { type: 'number' } },
  { id: 'customfield_10026', name: 'Story Points', schema: { type: 'number' } },
  { id: 'summary', name: 'Summary', schema: { type: 'string' } },
];

// Fake ketat buat jalur tulis: PUT persisten (kecuali persistPut=false),
// GET issue memfilter ke ?fields=, editmeta mengembalikan field yang bisa
// diedit di issue, POST sprint mencatat anggota sprint.
function makeWriteFake({
  fields = LIVE_FIELDS,
  // Field yang bisa diedit di SRD-7 (issue company-managed): hanya
  // 'Story Points' (10026) — field team-managed rank 0 tidak ada di sini.
  editable = ['summary', 'customfield_10026'],
  // Nilai awal field SRD-7.
  issueValues = {},
  persistPut = true,
  persistSprintPost = true,
} = {}) {
  const calls = [];
  const store = { ...issueValues };
  const sprintMembers = new Map();
  const request = async (method, path, body) => {
    calls.push({ method, path, body });
    if (method === 'GET' && path === '/rest/api/3/field') return fields;
    if (method === 'GET' && path.endsWith('/editmeta')) {
      const out = {};
      for (const id of editable) out[id] = { required: false, schema: { type: 'number' } };
      return { fields: out };
    }
    if (method === 'GET' && path.startsWith('/rest/api/3/issue/')) {
      const [, query = ''] = path.split('?');
      const m = query.match(/(?:^|&)fields=([^&]*)/);
      const wanted = m ? new Set(decodeURIComponent(m[1]).split(',')) : null;
      const kept = {};
      for (const k of Object.keys(store)) {
        if (!wanted || wanted.has(k)) kept[k] = store[k];
      }
      return { key: 'SRD-7', fields: kept };
    }
    if (method === 'PUT' && path.startsWith('/rest/api/3/issue/')) {
      if (persistPut && body && body.fields) Object.assign(store, body.fields);
      return null;
    }
    if (method === 'GET' && path.startsWith('/rest/agile/1.0/board?')) {
      return { values: [{ id: 1, name: 'SRD board' }] };
    }
    if (method === 'GET' && path.includes('/sprint?state=active,future')) {
      return { values: [{ id: 20, name: 'Sprint 3', state: 'future' }] };
    }
    if (method === 'POST' && path.includes('/sprint/20/issue')) {
      if (persistSprintPost && body && Array.isArray(body.issues)) {
        const cur = sprintMembers.get('20') || [];
        for (const k of body.issues) if (!cur.includes(k)) cur.push(k);
        sprintMembers.set('20', cur);
      }
      return null;
    }
    if (method === 'GET' && path.includes('/sprint/20/issue')) {
      return { issues: (sprintMembers.get('20') || []).map((k) => ({ key: k })) };
    }
    throw new Error(`unexpected request ${method} ${path}`);
  };
  return { request, calls, store };
}

const putsTo = (calls, fieldId) => calls.filter(
  (c) => c.method === 'PUT' && c.body && c.body.fields
    && Object.prototype.hasOwnProperty.call(c.body.fields, fieldId),
);

describe('applyEstimate: tulis ke field yang dibaca board (bug live SRD-7)', () => {
  it('dua field mirip: PUT ke "Story Points" (10026, editable), BUKAN rank 0', async () => {
    const fake = makeWriteFake();
    const r = await service.applyEstimate(fake.request, 'SRD-7', 5);
    assert.deepEqual(r, {
      issueKey: 'SRD-7', points: 5, fieldId: 'customfield_10026', cleared: [],
    });
    // PUT pertama (dan satu-satunya PUT tulis) ke 10026 dengan 5...
    const write = putsTo(fake.calls, 'customfield_10026');
    assert.equal(write.length, 1);
    assert.deepEqual(write[0].body, { fields: { customfield_10026: 5 } });
    // ...dan TIDAK ADA PUT sama sekali ke field rank 0 (bug lama).
    assert.equal(putsTo(fake.calls, 'customfield_10016').length, 0);
    // Target dipilih lewat editmeta issue ini (bukan tebakan nama).
    assert.ok(fake.calls.some(
      (c) => c.method === 'GET' && c.path === '/rest/api/3/issue/SRD-7/editmeta',
    ));
    // Nilai terverifikasi terbaca di field yang benar.
    assert.equal(fake.store.customfield_10026, 5);
    assert.equal(fake.store.customfield_10016, undefined);
  });

  it('keadaan live SRD-7: salinan nyasar 5 di rank 0 dibersihkan (PUT null)', async () => {
    // SRD-7 saat ini: field rank 0 berisi 5 dari tulis buggy lama,
    // field benar masih kosong. Approve ulang 5 harus menulis ke field
    // benar DAN mengosongkan salinan nyasar itu.
    const fake = makeWriteFake({ issueValues: { customfield_10016: 5 } });
    const r = await service.applyEstimate(fake.request, 'SRD-7', 5);
    assert.deepEqual(r.cleared, ['customfield_10016']);
    assert.equal(r.fieldId, 'customfield_10026');
    const clear = putsTo(fake.calls, 'customfield_10016');
    assert.equal(clear.length, 1);
    assert.deepEqual(clear[0].body, { fields: { customfield_10016: null } });
    assert.equal(fake.store.customfield_10026, 5);
    assert.equal(fake.store.customfield_10016, null);
  });

  it('nilai berbeda di field lain DIBIARKAN (bukan salinan nyasar)', async () => {
    const fake = makeWriteFake({ issueValues: { customfield_10016: 8 } });
    const r = await service.applyEstimate(fake.request, 'SRD-7', 5);
    assert.deepEqual(r.cleared, []);
    assert.equal(putsTo(fake.calls, 'customfield_10016').length, 0);
    assert.equal(fake.store.customfield_10016, 8);
    assert.equal(fake.store.customfield_10026, 5);
  });

  it('tidak ada kandidat yang editable di issue -> error jelas, tanpa PUT', async () => {
    const fake = makeWriteFake({ editable: ['summary'] });
    await assert.rejects(
      service.applyEstimate(fake.request, 'SRD-7', 5),
      /No story point field is editable on SRD-7/,
    );
    assert.equal(fake.calls.filter((c) => c.method === 'PUT').length, 0);
  });

  it('tulis tidak terverifikasi (PUT hilang) -> error, bukan sukses palsu', async () => {
    // PUT tidak persisten: baca ulang tetap kosong -> harus melempar.
    const fake = makeWriteFake({ persistPut: false });
    await assert.rejects(
      service.applyEstimate(fake.request, 'SRD-7', 5),
      /could not be verified/,
    );
  });

  it('satu field saja (site lama): tetap tulis ke satu-satunya kandidat', async () => {
    const fields = [
      { id: 'customfield_10016', name: 'Story point estimate', schema: { type: 'number' } },
    ];
    const fake = makeWriteFake({ fields, editable: ['summary', 'customfield_10016'] });
    const r = await service.applyEstimate(fake.request, 'SRD-7', 5);
    assert.equal(r.fieldId, 'customfield_10016');
    assert.equal(putsTo(fake.calls, 'customfield_10016').length, 1);
  });
});

describe('addIssuesToSprint: verifikasi issue benar-benar masuk sprint', () => {
  it('sprint future 20: POST lalu GET mengonfirmasi kedua issue ada', async () => {
    const fake = makeWriteFake();
    const r = await service.addIssuesToSprint(fake.request, 'SRD', ['SRD-12', 'SRD-13']);
    assert.equal(r.sprintId, 20);
    assert.equal(r.sprintName, 'Sprint 3');
    assert.deepEqual(r.moved, ['SRD-12', 'SRD-13']);
    assert.equal(r.verified, true);
    assert.ok(fake.calls.some(
      (c) => c.method === 'GET' && c.path.includes('/sprint/20/issue'),
    ));
  });

  it('POST hilang (issue tidak masuk sprint) -> error menyebut key yang hilang', async () => {
    const fake = makeWriteFake({ persistSprintPost: false });
    await assert.rejects(
      service.addIssuesToSprint(fake.request, 'SRD', ['SRD-12', 'SRD-13']),
      /not found in sprint "Sprint 3" after moving: SRD-12, SRD-13/,
    );
  });
});

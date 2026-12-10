'use strict';

// Klien Jira REST API v3 + Agile API buat Sprint Ready.
// Semua fungsi menerima `request(method, path, body)` sebagai parameter
// (dependency injection) supaya bisa di-test tanpa Atlassian: di produksi
// `request` adalah adapter ke api.asUser().requestJira (lihat forge-jira.js),
// di test berupa fake yang mengembalikan JSON Jira.
// `request` mengembalikan JSON ter-parse (atau null untuk 204) dan melempar
// Error kalau status HTTP tidak 2xx.

const MAX_ISSUES = 500;
const PAGE_SIZE = 100;
// Riwayat selesai yang diambil buat bukti estimasi: cukup 100 issue Done
// terbaru (ORDER BY resolved DESC, updated DESC — updated sebagai tiebreak
// supaya Done tanpa resolutiondate (Resolution "Unresolved", umum di
// simplified workflow) tetap terurut dari yang terbaru, bukan tenggelam
// di bawah issue yang punya resolutiondate). Estimasi hanya butuh maksimal
// paling mirip per item, dan bukti paling relevan hampir selalu ada di
// pekerjaan terbaru proyek yang sama — mengambil 500 Done berarti 5
// halaman request + 5x kandidat kemiripan yang harus dihitung, tanpa
// menambah bukti yang menang. Kalau satu-satunya issue mirip ternyata
// lebih tua dari 100 Done terbaru, estimasi jatuh ke 'estimate manually'
// (gagal aman — tidak mengarang angka). Backlog tetap sampai 500.
const MAX_DONE_ISSUES = 100;

// ---- ADF (Atlassian Document Format) -> teks biasa -----------------------
// Deskripsi issue Jira disimpan sebagai dokumen ADF, bukan string polos.
// Fungsi ini berjalan rekursif mengumpulkan semua node `text`.

function adfToText(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (node.type === 'text') return node.text || '';
  if (Array.isArray(node.content)) {
    // Pemisah baris ditentukan dari JENIS ANAK: blok (paragraph, heading,
    // listItem, ...) diakhiri baris baru; node inline (text) digabung rapat.
    const blockTypes = new Set(['paragraph', 'heading', 'listItem', 'tableCell',
      'blockquote', 'bulletList', 'orderedList', 'tableRow', 'table']);
    return node.content.map((child) => {
      const text = adfToText(child);
      return blockTypes.has(child.type) ? `${text}\n` : text;
    }).join('');
  }
  return '';
}

// ---- Discovery field ------------------------------------------------------
// ID field story point & acceptance criteria berbeda-beda per site, jadi
// dicari dulu lewat /rest/api/3/field berdasarkan nama field-nya.

// ---- Discovery field ------------------------------------------------------
// ID field story point & acceptance criteria berbeda-beda per site, jadi
// dicari dulu lewat /rest/api/3/field berdasarkan nama field-nya.
//
// Nama field story point TIDAK konsisten antar site: standar Jira Cloud
// adalah 'Story point estimate', tapi ada site yang field-nya bernama
// 'Story Points' / 'Story Point', dan clauseNames field standar pun
// memuat 'Story Points'. Karena itu pencocokan dilakukan berperingkat —
// nama standar persis dulu, lalu nama 'Story Points', lalu nama apa pun
// yang mengandung 'story point', lalu clauseNames — supaya field yang
// paling mungkin benar yang terpilih kalau ada beberapa kandidat.
// Skema angka diutamakan tapi tidak wajib: ada site yang field-nya
// berskema lain / tanpa skema, dan menolaknya berarti seluruh estimasi
// hilang (bug E2E ronde 3: panel bilang "No story point estimate"
// padahal Jira menampilkan Story Points 3 di issue itu).
function storyPointsRank(f) {
  const name = String(f.name || '').toLowerCase();
  const clauses = (f.clauseNames || []).map((c) => String(c).toLowerCase());
  const numeric = !f.schema || f.schema.type === 'number'
    || /float|number/i.test(String((f.schema && f.schema.custom) || ''));
  if (name === 'story point estimate') return numeric ? 0 : 1;
  if (name === 'story points' || name === 'story point') return numeric ? 2 : 3;
  if (/story\s*points?/.test(name)) return numeric ? 4 : 5;
  if (clauses.some((c) => /story\s*points?/.test(c))) return numeric ? 6 : 7;
  return -1;
}

async function discoverFields(request) {
  const fields = await request('GET', '/rest/api/3/field');
  const list = fields || [];
  // SEMUA kandidat story point, diurutkan dari peringkat terbaik —
  // BUKAN hanya satu id terbaik. Daftar field bersifat site-wide (demo
  // site punya 25 proyek), jadi bisa ada dua field mirip story point dan
  // yang terisi di issue belum tentu peringkat terbaik: di live site,
  // 'Story point estimate' (rank 0) ternyata KOSONG di issue PLAT,
  // sementara 'Story Points' (rank 2) yang berisi nilai 3. Kode lama
  // hanya meminta + membaca id terbaik -> storyPoints null di semua 500
  // item -> panel PLAT-33255 tetap 35/100 dan sprint plan men-defer
  // semua item (bug E2E ronde 4). Karena itu search meminta SEMUA
  // kandidat dan normalizeIssue membaca nilai non-null pertama (lihat
  // storyPointsValue di bawah). `storyPoints` (id terbaik) tetap ada buat
  // kompatibilitas — tapi BUKAN lagi target tulis applyEstimate. Menulis ke id terbaik ternyata SALAH
  // di site dengan dua field mirip: di demo site, 'Story point estimate'
  // (rank 0) adalah field proyek team-managed yang KOSONG di issue
  // company-managed SRD, sementara board SRD membaca 'Story Points'
  // (rank 2). applyEstimate lama menulis ke rank 0 — PUT sukses, History
  // mencatat "Story point estimate — None → 5", panel membaca nilai itu
  // ("already set", Ready 100/100), tapi field Story Points asli di
  // issue + badge backlog tetap kosong (bug terverifikasi live 10 Des
  // 2026, 12:50 WIB). Target tulis kini ditentukan per issue lewat
  // editmeta (lihat fetchIssueEditMeta + applyEstimate di bawah).
  const ranked = [];
  const names = {};
  for (const f of list) {
    const rank = storyPointsRank(f);
    if (rank >= 0) {
      ranked.push({ rank, id: f.id });
      names[f.id] = String(f.name || '').toLowerCase();
    }
  }
  ranked.sort((a, b) => a.rank - b.rank);
  const candidates = ranked.map((r) => r.id);
  const storyPoints = candidates[0] || null;
  if (!storyPoints) {
    // Diagnostik: kalau field tidak ketemu, catat di Forge logs supaya
    // ronde debug berikutnya tidak menebak-nebak nama field di site ini.
    // Hanya nama field yang mengandung 'point'/'estimate' yang dicatat
    // (bukan seluruh daftar) supaya log tetap ringkas.
    const hints = list.map((f) => f.name).filter((n) => /point|estimate/i.test(n || ''));
    console.warn(
      `Sprint Ready: story point field not found among ${list.length} fields`
      + (hints.length ? ` (fields mentioning point/estimate: ${hints.slice(0, 10).join(', ')})` : ''),
    );
  }
  const acceptanceCriteria = list
    .find((f) => /acceptance criteria/i.test(f.name || ''));
  // Field Sprint (buat velocity fallback lewat JQL, lihat fetchVelocity):
  // nama persis 'Sprint', atau schema.custom GreenHopper. ID-nya
  // site-specific (mis. customfield_10020) jadi harus di-discovery,
  // bukan di-hardcode. Tidak ketemu -> null (fallback velocity tidak
  // jalan, tapi app tetap jalan tanpa velocity).
  const sprintFieldObj = list.find((f) => String(f.name || '').toLowerCase() === 'sprint')
    || list.find((f) => /sprint/i.test(String((f.schema && f.schema.custom) || '')));
  return {
    storyPoints,
    storyPointCandidates: candidates,
    // Nama kandidat (huruf kecil) — dipakai resolver otoritatif untuk
    // mencocokkan field berdasarkan tipe proyek (lihat
    // resolveAuthoritativeStoryPointField): company-managed membaca
    // 'Story Points', team-managed membaca 'Story point estimate'.
    storyPointCandidateNames: names,
    acceptanceCriteria: acceptanceCriteria ? acceptanceCriteria.id : null,
    sprintField: sprintFieldObj ? sprintFieldObj.id : null,
  };
}

// Daftar id kandidat story point (berperingkat) dari hasil discovery.
// Menerima juga bentuk lama { storyPoints } tanpa storyPointCandidates
// (dipakai test lama / pemanggil lain) supaya tidak crash.
function storyPointCandidateIds(fieldIds) {
  if (Array.isArray(fieldIds.storyPointCandidates)) return fieldIds.storyPointCandidates;
  return fieldIds.storyPoints ? [fieldIds.storyPoints] : [];
}

// Daftar field yang diminta di setiap pencarian issue.
function issueFields(fieldIds) {
  const fields = ['summary', 'description', 'status', 'components', 'labels',
    'issuelinks', 'created', 'updated', 'resolutiondate'];
  for (const id of storyPointCandidateIds(fieldIds)) {
    if (!fields.includes(id)) fields.push(id);
  }
  if (fieldIds.acceptanceCriteria) fields.push(fieldIds.acceptanceCriteria);
  if (fieldIds.sprintField && !fields.includes(fieldIds.sprintField)) {
    fields.push(fieldIds.sprintField);
  }
  return fields;
}

// ---- Normalisasi ----------------------------------------------------------
// Ubah JSON Jira mentah menjadi bentuk yang dimengerti engine (lihat
// src/engine/*): key, summary, description (teks), status ('Done' atau nama
// status), storyPoints (number|null), acceptanceCriteria (string|null),
// components[], labels[], links [{type:'blocked by'|'blocks', key}],
// created, updated, resolved.

function normalizeLinks(issuelinks) {
  const links = [];
  for (const link of issuelinks || []) {
    const typeName = (link.type && link.type.name) || '';
    if (typeName === 'Blocks') {
      // "A blocks B": di issue A tersimpan sebagai outwardIssue = B;
      // di issue B tersimpan sebagai inwardIssue = A.
      if (link.outwardIssue) links.push({ type: 'blocks', key: link.outwardIssue.key });
      if (link.inwardIssue) links.push({ type: 'blocked by', key: link.inwardIssue.key });
    } else if (/blocked by/i.test(typeName)) {
      // Tipe "is blocked by": outwardIssue adalah yang memblokir.
      if (link.outwardIssue) links.push({ type: 'blocked by', key: link.outwardIssue.key });
      if (link.inwardIssue) links.push({ type: 'blocks', key: link.inwardIssue.key });
    }
    // Tipe link lain (relates to, clones, ...) diabaikan — bukan blocker.
  }
  return links;
}

// Acceptance criteria: dari custom field kalau ada; kalau tidak, cari bagian
// "Acceptance criteria:" di dalam teks deskripsi; kalau tidak ada juga -> null.
function extractAcceptanceCriteria(fields, fieldIds) {
  if (fieldIds.acceptanceCriteria) {
    const raw = fields[fieldIds.acceptanceCriteria];
    if (typeof raw === 'string' && raw.trim()) return raw.trim();
    if (raw && typeof raw === 'object') {
      const text = adfToText(raw).trim();
      if (text) return text;
    }
  }
  const desc = adfToText(fields.description);
  const m = desc.match(/acceptance criteria\s*:?\s*\n?([\s\S]{1,500})/i);
  if (m) {
    // Ambil sampai baris kosong ganda / akhir teks.
    const section = m[1].split(/\n\s*\n/)[0].trim();
    if (section) return section;
  }
  return null;
}

// Nilai story point dari satu nilai mentah: angka langsung, atau string
// numerik ("3") — ada site/respons yang mengembalikannya sebagai string.
// String kosong atau bukan angka tetap null (jangan menebak 0).
function toStoryPoints(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return null;
}

// Baca nilai story point dari kandidat pertama yang berisi angka.
// (Lihat discoverFields: kandidat diurutkan dari peringkat terbaik,
// dan yang terisi di issue belum tentu peringkat terbaik.)
function storyPointsValue(fields, fieldIds) {
  for (const id of storyPointCandidateIds(fieldIds)) {
    const v = toStoryPoints(fields[id]);
    if (v !== null) return v;
  }
  return null;
}

// Nilai story point PER KANDIDAT (id field -> angka|null) — dipakai
// jalur baca otoritatif (lihat resolveStoryPointField + applyStoryPointField
// di bawah): setelah field proyek diketahui dari editmeta, nilai yang
// dipakai adalah nilai di field ITU saja, bukan kandidat pertama yang
// berisi angka. Tanpa peta ini, normalizeIssue sudah membuang informasi
// field mana yang berisi nilai, sehingga pembacaan ulang per field
// tidak mungkin lagi.
function storyPointCandidateValues(fields, fieldIds) {
  const out = {};
  for (const id of storyPointCandidateIds(fieldIds)) {
    out[id] = toStoryPoints(fields[id]);
  }
  return out;
}

// Nilai field Sprint dari satu issue: di REST API v3 berupa objek
// {id, state ('closed'/'active'/'future'), name, startDate, endDate,
// completeDate, boardId}; ada respons yang mengembalikannya sebagai
// array (ambil elemen terakhir = sprint terkini). Bukan objek / tanpa
// id dan nama -> null.
function parseSprintField(raw) {
  const obj = Array.isArray(raw) ? raw[raw.length - 1] : raw;
  if (!obj || typeof obj !== 'object') return null;
  if (obj.id === undefined && !obj.name) return null;
  return {
    id: obj.id ?? null,
    name: obj.name || null,
    state: obj.state ? String(obj.state).toLowerCase() : null,
    completeDate: obj.completeDate || null,
    endDate: obj.endDate || null,
  };
}

function normalizeIssue(raw, fieldIds) {
  const fields = raw.fields || {};
  const statusCategory = fields.status && fields.status.statusCategory
    ? fields.status.statusCategory.key : null;
  return {
    key: raw.key,
    summary: fields.summary || '',
    description: adfToText(fields.description).trim(),
    status: statusCategory === 'done' ? 'Done' : (fields.status ? fields.status.name : 'To Do'),
    storyPoints: storyPointsValue(fields, fieldIds),
    // Nilai per kandidat field (lihat storyPointCandidateValues): nilai
    // default `storyPoints` di atas adalah kandidat pertama yang berisi
    // angka (warisan ronde 4 — benar kalau hanya satu field mirip, tapi
    // bisa membaca field yang SALAH kalau ada dua field mirip dan yang
    // berperingkat terbaik berisi salinan nyasar). Pemanggil yang sudah
    // tahu field otoritatif proyek/issue (resolveStoryPointField) HARUS
    // memanggil applyStoryPointField untuk menimpa `storyPoints` dengan
    // nilai dari field itu — lihat fetchBacklog / fetchIssueByKey.
    storyPointValues: storyPointCandidateValues(fields, fieldIds),
    acceptanceCriteria: extractAcceptanceCriteria(fields, fieldIds),
    components: (fields.components || []).map((c) => c.name),
    labels: fields.labels || [],
    links: normalizeLinks(fields.issuelinks),
    created: fields.created || null,
    updated: fields.updated || null,
    resolved: fields.resolutiondate || null,
    sprint: fieldIds.sprintField ? parseSprintField(fields[fieldIds.sprintField]) : null,
  };
}

// ---- Pencarian issue ------------------------------------------------------

async function fetchIssuesByJql(request, jql, fieldIds, maxItems = MAX_ISSUES) {
  const all = [];
  let nextPageToken;
  do {
    const body = {
      jql,
      fields: issueFields(fieldIds),
      maxResults: PAGE_SIZE,
    };
    if (nextPageToken) body.nextPageToken = nextPageToken;
    const page = await request('POST', '/rest/api/3/search/jql', body);
    for (const raw of page.issues || []) all.push(normalizeIssue(raw, fieldIds));
    nextPageToken = page.isLast ? null : page.nextPageToken;
  } while (nextPageToken && all.length < maxItems);
  return all;
}

// Backlog = semua issue proyek yang belum Done (urut rank, maks 500),
// done = issue Done (maks 100, terbaru dulu) buat bukti estimasi
// dari riwayat (lihat MAX_DONE_ISSUES di atas).
async function fetchBacklog(request, projectKey) {
  const fieldIds = await discoverFields(request);
  const [backlog, done] = await Promise.all([
    fetchIssuesByJql(request,
      `project = ${projectKey} AND statusCategory != Done ORDER BY rank ASC`, fieldIds),
    fetchIssuesByJql(request,
      `project = ${projectKey} AND statusCategory = Done ORDER BY resolved DESC, updated DESC`, fieldIds,
      MAX_DONE_ISSUES),
  ]);
  // Baca dari field yang SAMA dengan yang ditulis applyEstimate: field
  // otoritatif proyek ini — field yang dipakai board (lihat
  // resolveAuthoritativeStoryPointField). Tanpa langkah ini, SRD-7 terbaca
  // storyPoints = 5 dari salinan nyasar di field rank 0 dan panel mengira
  // estimasi sudah terpasang. Kalau field tidak bisa ditentukan, biarkan
  // pembacaan lama (kandidat pertama yang berisi angka).
  const fieldId = await resolveAuthoritativeStoryPointField(
    request, projectKey,
    fieldIds,
    (backlog.length ? backlog : done).map((i) => i.key));
  if (fieldId) {
    for (const issue of backlog) applyStoryPointField(issue, fieldId);
    for (const issue of done) applyStoryPointField(issue, fieldId);
  }
  return { backlog, done, fieldIds };
}

async function fetchIssueByKey(request, issueKey) {
  const fieldIds = await discoverFields(request);
  const raw = await request('GET',
    `/rest/api/3/issue/${encodeURIComponent(issueKey)}`
    + `?fields=${issueFields(fieldIds).join(',')}`);
  const issue = normalizeIssue(raw, fieldIds);
  // Sama seperti fetchBacklog: baca dari field otoritatif issue ini,
  // bukan kandidat pertama yang berisi angka.
  const fieldId = await resolveAuthoritativeStoryPointField(
    request, projectKeyOfIssueKey(issueKey), fieldIds, [issueKey]);
  if (fieldId) applyStoryPointField(issue, fieldId);
  return { issue, fieldIds };
}

// ---- Velocity dari sprint yang sudah selesai ------------------------------
// Median story point yang diselesaikan per sprint tertutup terakhir.
// Dua jalur, supaya satu kegagalan API tidak mematikan velocity:
//
// Jalur 1 — Agile API: board proyek -> sprint state=closed -> jumlahkan
// story point issue Done per sprint. Ini jalur yang didokumentasikan
// Atlassian, tapi belum pernah terbukti jalan live di app ini (endpoint
// board/sprint Agile belum pernah sukses dipanggil) dan di proyek
// team-managed perilakunya bisa berbeda.
// Jalur 2 — JQL fallback: baca field Sprint di issue Done
// (`project = X AND statusCategory = Done AND sprint IS NOT EMPTY`),
// kelompokkan per sprint tertutup, jumlahkan poinnya. JQL search terbukti
// jalan di semua proyek. Dipakai kalau jalur 1 mengembalikan null /
// melempar error.
//
// Semua kegagalan (tidak ada board, tidak ada sprint, API tidak tersedia)
// mengembalikan null — pemanggil harus menangani "kapasitas tidak diketahui"
// tanpa melempar error ke user. Tiap cabang gagal mencatat SATU baris
// console.warn (alasan tiap jalur) supaya Forge logs menunjukkan penyebab
// sebenarnya, bukan sekadar "No velocity history".

// Median dari daftar angka (dipakai kedua jalur velocity di bawah).
function medianOf(numbers) {
  if (!numbers.length) return null;
  const sorted = [...numbers].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

async function fetchVelocityAgile(request, projectKey, fieldIds) {
  const boards = await request('GET',
    `/rest/agile/1.0/board?projectKeyOrId=${encodeURIComponent(projectKey)}&maxResults=5`);
  const board = (boards.values || [])[0];
  if (!board) return { velocity: null, reason: 'no board for project' };
  const sprints = await request('GET',
    `/rest/agile/1.0/board/${board.id}/sprint?state=closed&maxResults=5`);
  const closed = (sprints.values || []).slice(-3);
  if (!closed.length) return { velocity: null, reason: 'no closed sprints on board' };
  const totals = [];
  for (const sprint of closed) {
    const spFields = storyPointCandidateIds(fieldIds)
      .map((id) => encodeURIComponent(id)).join(',');
    const page = await request('GET',
      `/rest/agile/1.0/sprint/${sprint.id}/issue`
      + `?fields=status${spFields ? `,${spFields}` : ''}&maxResults=100`);
    let sum = 0;
    for (const raw of page.issues || []) {
      const done = raw.fields.status
        && raw.fields.status.statusCategory
        && raw.fields.status.statusCategory.key === 'done';
      const pts = storyPointsValue(raw.fields, fieldIds);
      if (done && typeof pts === 'number') sum += pts;
    }
    if (sum > 0) totals.push(sum);
  }
  if (!totals.length) return { velocity: null, reason: 'closed sprints have no completed points' };
  return { velocity: medianOf(totals), reason: null };
}

async function fetchVelocityJql(request, projectKey, fieldIds) {
  if (!fieldIds.sprintField) return { velocity: null, reason: 'sprint field not found on site' };
  const done = await fetchIssuesByJql(request,
    `project = ${projectKey} AND statusCategory = Done AND sprint IS NOT EMPTY ORDER BY resolved DESC, updated DESC`,
    fieldIds, MAX_DONE_ISSUES);
  const bySprint = new Map();
  for (const issue of done) {
    const s = issue.sprint;
    if (!s || s.state !== 'closed') continue;
    if (typeof issue.storyPoints !== 'number') continue;
    const key = s.id ?? s.name;
    const entry = bySprint.get(key) || { total: 0, completeDate: '' };
    entry.total += issue.storyPoints;
    const cd = s.completeDate || s.endDate || '';
    if (cd && cd > entry.completeDate) entry.completeDate = cd;
    bySprint.set(key, entry);
  }
  const totals = [...bySprint.values()]
    .filter((e) => e.total > 0)
    .sort((a, b) => String(b.completeDate).localeCompare(String(a.completeDate)))
    .slice(0, 3)
    .map((e) => e.total);
  if (!totals.length) return { velocity: null, reason: 'no Done issues in closed sprints' };
  return { velocity: medianOf(totals), reason: null };
}

async function fetchVelocity(request, projectKey) {
  try {
    const fieldIds = await discoverFields(request);
    if (!fieldIds.storyPoints) {
      console.warn(`Sprint Ready: no velocity for ${projectKey}: story point field not found`);
      return null;
    }
    let agile = { velocity: null, reason: 'not attempted' };
    try {
      agile = await fetchVelocityAgile(request, projectKey, fieldIds);
    } catch (e) {
      agile = { velocity: null, reason: `agile API error: ${e.message}` };
    }
    if (typeof agile.velocity === 'number') return agile.velocity;
    let jql = { velocity: null, reason: 'not attempted' };
    try {
      jql = await fetchVelocityJql(request, projectKey, fieldIds);
    } catch (e) {
      jql = { velocity: null, reason: `JQL fallback error: ${e.message}` };
    }
    if (typeof jql.velocity === 'number') return jql.velocity;
    console.warn(`Sprint Ready: no velocity for ${projectKey}`
      + ` (agile: ${agile.reason}; jql: ${jql.reason})`);
    return null;
  } catch (_e) {
    return null;
  }
}

// ---- Tulis (HANYA dipanggil setelah persetujuan user di UI) ----------------
// Field story point yang BOLEH ditulis di issue ini — dari editmeta
// (GET /rest/api/3/issue/{key}/editmeta). Editmeta berisi field yang ada
// di layar edit issue ini, jadi field itulah yang dipakai proyek/board
// issue tersebut — BUKAN sekadar field pertama yang namanya cocok di
// daftar site-wide. Inilah pembeda yang memperbaiki bug 10 Des 2026:
// daftar site-wide punya dua field mirip ('Story point estimate' rank 0
// dan 'Story Points' rank 2), tapi editmeta issue company-managed SRD
// hanya memuat 'Story Points' — field team-managed rank 0 tidak ada di
// sana, jadi PUT ke rank 0 menyimpan nilai ke field yang tidak dibaca
// board (sukses palsu). Mengembalikan Set berisi id field yang bisa
// diedit di issue ini (kunci objek `fields` di respons editmeta).
async function fetchIssueEditMeta(request, issueKey) {
  const meta = await request('GET',
    `/rest/api/3/issue/${encodeURIComponent(issueKey)}/editmeta`);
  const fields = (meta && meta.fields) || {};
  return new Set(Object.keys(fields));
}

// ---- Jalur BACA otoritatif: field story point yang SAMA dengan tulis -----
// Bug lanjutan 10 Des 2026 (verifikasi live fix v3.8.0 GAGAL 13:06 WIB):
// applyEstimate sudah menulis ke field yang benar (editmeta), tapi jalur
// BACA masih memakai `storyPointsValue` — kandidat pertama yang berisi
// angka di daftar site-wide. Di SRD-7, kandidat berperingkat terbaik
// ('Story point estimate', rank 0) masih berisi 5 dari tulis buggy lama,
// jadi panel membaca storyPoints = 5, mengira estimasi "already set",
// dan TIDAK menampilkan tombol Approve — padahal field Story Points asli
// yang dibaca board masih kosong. Tidak ada jalan Approve ulang, jadi
// path tulis yang sudah diperbaiki tidak pernah jalan untuk SRD-7.
//
// Perbaikan: jalur baca memakai field yang SAMA dengan jalur tulis —
// kandidat berperingkat terbaik yang ADA di editmeta issue/proyek itu.
// Kalau field otoritatif itu kosong, storyPoints = null (estimasi belum
// terpasang, tombol Approve tampil), MESKIPUN kandidat lain berisi angka
// (itu salinan nyasar yang akan dibersihkan saat Approve diklik).
//
// Batasan yang disadari: satu proyek diasumsikan memakai SATU field
// story point untuk semua issue-nya (benar untuk company-managed, dan
// untuk team-managed yang field-nya 'Story point estimate'). Kalau
// proyek mencampur tipe issue dengan layar edit berbeda, field diambil
// dari beberapa issue pertama sampai ketemu (resolveProjectStoryPointField
// mencoba sampai 3 issue) — masih satu field per proyek.

// Kandidat berperingkat terbaik yang ada di himpunan field yang bisa
// diedit di issue ini — aturan yang SAMA dengan target tulis
// applyEstimate. Mengembalikan id field, atau null kalau tidak ada
// kandidat yang bisa diedit di issue ini.
function pickEditableStoryPointField(candidates, editable) {
  return candidates.find((id) => editable.has(id)) || null;
}

// Field story point otoritatif untuk SATU issue (atau null kalau tidak
// bisa ditentukan). Best-effort dengan sengaja: kalau editmeta gagal
// (API error / izin / fake lama yang tidak memodelkannya), kembalikan
// null dan pemanggil memakai pembacaan lama (kandidat pertama yang
// berisi angka) — lebih baik menampilkan nilai yang mungkin dari field
// lain daripada menggagalkan seluruh pemuatan halaman karena satu
// panggilan editmeta. Kegagalan dicatat warn supaya terlihat di logs.
async function resolveStoryPointField(request, issueKey, fieldIds) {
  try {
    const editable = await fetchIssueEditMeta(request, issueKey);
    return pickEditableStoryPointField(storyPointCandidateIds(fieldIds), editable);
  } catch (e) {
    console.warn(`Sprint Ready: could not resolve story point field for ${issueKey}`
      + ` via editmeta (${e.message}) — falling back to first available value`);
    return null;
  }
}

// Field story point otoritatif untuk satu PROYEK: coba editmeta beberapa
// issue pertama (maks 3) sampai satu menghasilkan field — tipe issue
// berbeda bisa punya layar edit berbeda (mis. Epic tanpa field story
// point), jadi satu issue pertama belum tentu mewakili proyek. Kalau
// tidak ada yang menghasilkan field -> null (pemanggil memakai
// pembacaan lama).
async function resolveProjectStoryPointField(request, issues, fieldIds, maxAttempts = 3) {
  for (const issue of (issues || []).slice(0, maxAttempts)) {
    const fieldId = await resolveStoryPointField(request, issue.key, fieldIds);
    if (fieldId) return fieldId;
  }
  return null;
}

// ---- Field otoritatif: field story point yang dipakai BOARD -------------
// Bug ronde 3 (10 Des 2026, verifikasi live fix v3.9.0 GAGAL 13:14 WIB):
// panel SRD-7 tetap "Ready 100/100 / Estimate: 5 pts (already set)" tanpa
// tombol Approve, padahal field Story Points asli tetap kosong. Fix ronde 2
// (42f0e47) memilih "kandidat berperingkat terbaik yang ADA di editmeta" —
// tapi editmeta SRD-7 ternyata memuat KEDUA field ('Story point estimate'
// rank 0 DAN 'Story Points' rank 2), sehingga rank 0 menang lagi dan
// salinan nyasar 5 terbaca sebagai estimasi. (Tidak bisa dipastikan dari
// Forge logs — tidak ada warn editmeta-gagal — jadi aturan baru ini dibuat
// benar APAPUN isi editmeta: field board tidak lagi ditebak dari editmeta.)
//
// Aturan penentuan field otoritatif (baca DAN tulis memakai field yang
// SAMA), berurutan sampai ketemu:
//   1. Konfigurasi board (Agile API): estimation.field.fieldId, kalau bisa
//      diambil dan field-nya salah satu kandidat story point. Ini sumber
//      paling otoritatif — field yang benar-benar dibaca board.
//   2. Tipe proyek (GET /rest/api/3/project: simplified true =
//      team-managed -> 'Story point estimate'; false = company-managed ->
//      'Story Points'). Konvensi Jira ini menentukan field estimasi board
//      di semua proyek standar.
//   3. Editmeta (perilaku ronde 2): kandidat berperingkat terbaik yang
//      bisa diedit di issue proyek ini.
//   4. Tidak ketemu -> null; pemanggil memakai pembacaan lama (kandidat
//      pertama yang berisi angka).
// Setiap aturan yang gagal (API error / tidak ada yang cocok) jatuh ke
// aturan berikutnya — satu panggilan API yang gagal tidak boleh
// menggagalkan seluruh pemuatan halaman. Field yang terpilih dicatat SATU
// baris console.info supaya verifikasi live berikutnya bisa dibuktikan
// dari Forge logs (field apa, dari aturan mana).

function projectKeyOfIssueKey(issueKey) {
  return String(issueKey || '').split('-')[0];
}

// Info proyek: hanya flag `simplified` yang dipakai. Melempar kalau API
// gagal — pemanggil (resolveAuthoritativeStoryPointField) menangkapnya.
async function fetchProjectInfo(request, projectKey) {
  const project = await request('GET',
    `/rest/api/3/project/${encodeURIComponent(projectKey)}`);
  return { simplified: project ? project.simplified === true : false };
}

// Field estimasi dari konfigurasi board (Agile API), atau null kalau tidak
// bisa ditentukan: tidak ada board, estimasi berbasis waktu (bukan field),
// field-nya bukan kandidat story point, atau API gagal. Setiap kegagalan
// dicatat SATU baris info dengan alasannya — aturan ini diam-diam
// mengembalikan null di ronde 3 dan tidak ada yang tahu kenapa, jadi
// penyebabnya harus terlihat di Forge logs (lihat verifikasi live 13:25
// WIB: tidak satu pun baris "(board)" muncul, semua resolve jatuh ke
// "(project-type)").
async function resolveBoardEstimationField(request, projectKey, fieldIds) {
  try {
    const boards = await request('GET',
      `/rest/agile/1.0/board?projectKeyOrId=${encodeURIComponent(projectKey)}&maxResults=5`);
    const board = (boards.values || [])[0];
    if (!board) {
      console.info(`Sprint Ready: no Agile board found for ${projectKey} — board rule skipped`);
      return null;
    }
    const config = await request('GET', `/rest/agile/1.0/board/${board.id}/configuration`);
    const estimation = config && config.estimation;
    if (!estimation || estimation.type !== 'field') {
      console.info(`Sprint Ready: board ${board.id} estimation is not field-based`
        + ` (${estimation ? estimation.type : 'none'}) — board rule skipped`);
      return null;
    }
    const fieldId = estimation.field && estimation.field.fieldId;
    if (!fieldId) {
      console.info(`Sprint Ready: board ${board.id} estimation has no fieldId — board rule skipped`);
      return null;
    }
    if (!storyPointCandidateIds(fieldIds).includes(fieldId)) {
      console.info(`Sprint Ready: board ${board.id} estimation field ${fieldId}`
        + ' is not a story point candidate — board rule skipped');
      return null;
    }
    return fieldId;
  } catch (e) {
    console.info(`Sprint Ready: Agile board config lookup failed for ${projectKey}`
      + ` (${e.message}) — board rule skipped`);
    return null;
  }
}

// Field story point otoritatif untuk satu proyek. issueKeys dipakai hanya
// untuk fallback editmeta (aturan 3): kunci issue yang editmeta-nya boleh
// dicoba (maks 3, seperti resolveProjectStoryPointField).
async function resolveAuthoritativeStoryPointField(request, projectKey, fieldIds, issueKeys = []) {
  const key = String(projectKey || '').trim().toUpperCase();
  const boardField = await resolveBoardEstimationField(request, key, fieldIds);
  if (boardField) {
    console.info(`Sprint Ready: story point field for ${key}: ${boardField} (board)`);
    return boardField;
  }
  try {
    const project = await fetchProjectInfo(request, key);
    const preferred = project.simplified ? 'story point estimate' : 'story points';
    const names = fieldIds.storyPointCandidateNames || {};
    const match = storyPointCandidateIds(fieldIds)
      .find((id) => (names[id] || '') === preferred);
    if (match) {
      console.info(`Sprint Ready: story point field for ${key}: ${match} (project-type)`);
      return match;
    }
  } catch (_e) {
    // Lanjut ke fallback editmeta.
  }
  for (const issueKey of (issueKeys || []).slice(0, 3)) {
    const fieldId = await resolveStoryPointField(request, issueKey, fieldIds);
    if (fieldId) {
      console.info(`Sprint Ready: story point field for ${key}: ${fieldId} (editmeta)`);
      return fieldId;
    }
  }
  console.warn(`Sprint Ready: could not resolve story point field for ${key}`
    + ' — falling back to first available value');
  return null;
}

// Timpa `issue.storyPoints` dengan nilai dari field otoritatif saja.
// Issue yang field-nya kosong -> storyPoints null, sekalipun kandidat
// lain berisi angka (salinan nyasar — bukan estimasi yang diakui board).
function applyStoryPointField(issue, fieldId) {
  if (!fieldId || !issue || !issue.storyPointValues) return issue;
  const v = issue.storyPointValues[fieldId];
  issue.storyPoints = typeof v === 'number' ? v : null;
  return issue;
}

// GET mentah satu issue (JSON Jira apa adanya, tanpa normalisasi) —
// dipakai applyEstimate buat VERIFIKASI tulis: yang dicek adalah nilai
// di field target persis, bukan nilai hasil storyPointsValue (yang
// membaca kandidat pertama yang berisi angka — termasuk field yang salah).
async function fetchIssueRaw(request, issueKey, fieldIds) {
  return request('GET',
    `/rest/api/3/issue/${encodeURIComponent(issueKey)}`
    + `?fields=${issueFields(fieldIds).join(',')}`);
}

// Board Agile pertama sebuah proyek (id-nya saja) — dipakai
// applyEstimate untuk memanggil endpoint estimasi, yang MEWAJIBKAN
// boardId. Board yang dipakai adalah boards[0] dari daftar yang sama
// seperti yang dibaca resolveBoardEstimationField, jadi ini board yang
// sama yang menentukan field estimasi. Mengembalikan null kalau tidak
// ada board (pemanggil harus gagal dengan error jelas, bukan menebak).
async function fetchFirstBoardId(request, projectKey) {
  const boards = await request('GET',
    `/rest/agile/1.0/board?projectKeyOrId=${encodeURIComponent(projectKey)}&maxResults=5`);
  const board = (boards && boards.values || [])[0];
  return board && board.id != null ? board.id : null;
}

// Set estimasi board sebuah issue lewat Agile API
// (PUT /rest/agile/1.0/issue/{key}/estimation, body {boardId, value}).
//
// Ini cara RESMI mengatur estimasi yang dibaca board — dan satu-satunya
// jalan saat field story point board tidak ada di layar edit issue
// (lihat applyEstimate): di Jira Cloud, field Story Points proyek
// company-managed bisa diedit lewat board/backlog dan tampilan issue,
// tapi TIDAK muncul di editmeta (layar edit klasik) — sehingga PUT
// /rest/api/3/issue tidak bisa dipakai untuknya. Endpoint ini menulis
// nilai ke field estimasi yang dikonfigurasi board, apa pun layar
// editnya. Respons 204 (tanpa isi) berarti sukses; pemanggil HARUS
// memverifikasi dengan membaca ulang issue (lihat
// verifyEstimateWriteAndCleanup) karena endpoint ini tidak mengembalikan
// nilai yang ditulis. Melempar kalau endpoint gagal (mis. Agile API
// tidak tersedia) — pemanggil yang memutuskan apa yang terjadi sesudahnya.
//
// DUA KOREKSI ronde 5 (10 Des 2026) terhadap implementasi ronde 4:
//  1. PATH: yang benar '/estimation', BUKAN '/estimate'. Ronde 4 memakai
//     '/estimate' — path itu TIDAK ADA di Jira Software Cloud REST API
//     (bukti: spec resmi — operasi "Estimate issue for board" adalah
//     PUT /rest/agile/1.0/issue/{issueIdOrKey}/estimation; GET-nya
//     /estimation?boardId= juga). Selama ini kesalahannya tertutup
//     401 dari scope (auth dicek sebelum routing), jadi setelah scope
//     diperbaiki pun path lama akan 404.
//  2. boardId WAJIB — tapi sebagai QUERY PARAMETER (?boardId=), BUKAN
//     field body (koreksi ronde 6 dari OpenAPI spec resmi:
//     boardId "in: query"; "boardId param is required. This param
//     determines which field will be updated on a issue" — docs resmi).
//     Tanpa boardId di query, Jira menjawab 400. `value` berupa STRING
//     untuk story points ("5", bukan number 5 — spec: type string,
//     contoh "8.0"; number ditolak 400 "value was in wrong format").
// Scope yang dibutuhkan: write:issue:jira-software ("Rank and estimate
// issues") DAN read:issue-details:jira — OpenAPI spec mencantumkan
// security ["write:issue:jira-software", "read:issue-details:jira"]
// untuk endpoint ini; tanpa scope kedua Forge runtime menolak
// mengeluarkan token (401 "Authentication Required", Forge logs
// 13:50 WIB) — lihat manifest.yml.
async function setIssueEstimation(request, issueKey, points, boardId) {
  if (boardId == null) {
    throw new Error(`Agile estimate for ${issueKey}: boardId is required`
      + ' — the estimation endpoint needs a board to know which field to update');
  }
  // Kontrak PERSIS dari OpenAPI spec resmi (estimateIssueForBoard):
  // boardId di query, body HANYA {value} string. Respons 200
  // {fieldId, value} memberitahu field mana yang di-update — dicatat
  // di log sebagai bukti tambahan (selain verifikasi baca ulang di
  // verifyEstimateWriteAndCleanup).
  const res = await request('PUT',
    `/rest/agile/1.0/issue/${encodeURIComponent(issueKey)}/estimation`
    + `?boardId=${encodeURIComponent(String(boardId))}`,
    { value: String(points) });
  if (res && res.fieldId) {
    console.info(`Sprint Ready: Agile estimate endpoint updated field ${res.fieldId}`
      + ` on ${issueKey} (value ${res.value})`);
  }
  return res;
}

// Verifikasi tulis estimasi + bersihkan salinan nyasar — dipakai KEDUA
// jalur tulis applyEstimate (PUT /issue dan endpoint estimasi Agile).
// Membaca ulang issue dan memastikan field target berisi angka yang sama;
// kalau tidak -> error (jangan laporkan sukses palsu seperti bug lama,
// yang PUT-nya sukses tapi board tetap kosong). Sesudah terverifikasi,
// kandidat LAIN yang berisi nilai yang SAMA dengan yang baru di-Approve
// dikosongkan (PUT null) — hampir pasti sisa tulis buggy lama ke field
// yang salah (kasus SRD-7: field rank 0 berisi 5 padahal board membaca
// field lain). Hanya nilai yang SAMA yang dibersihkan — nilai yang
// BERBEDA dibiarkan (bisa jadi data asli dari konteks lain) dan dicatat
// warn. Gagal membersihkan tidak menggagalkan operasi: tulis utamanya
// sudah terverifikasi, jadi hanya warn di log. Mengembalikan daftar
// field salinan yang dibersihkan.
async function verifyEstimateWriteAndCleanup(request, key, fieldIds, candidates, target, points) {
  const after = await fetchIssueRaw(request, key, fieldIds);
  const written = toStoryPoints((after.fields || {})[target]);
  if (written !== points) {
    throw new Error(
      `Estimate write could not be verified on ${key}: field ${target} reads`
      + ` ${written === null ? 'empty' : written} after writing ${points}`,
    );
  }
  const cleared = [];
  for (const other of candidates) {
    if (other === target) continue;
    if (toStoryPoints((after.fields || {})[other]) === points) {
      try {
        await request('PUT', `/rest/api/3/issue/${encodeURIComponent(key)}`, {
          fields: { [other]: null },
        });
        cleared.push(other);
      } catch (e) {
        console.warn(`Sprint Ready: could not clear stray story point value`
          + ` on ${key} field ${other}: ${e.message}`);
      }
    } else if (toStoryPoints((after.fields || {})[other]) !== null) {
      console.warn(`Sprint Ready: ${key} has a different story point value`
        + ` on field ${other} — left untouched`);
    }
  }
  return cleared;
}

// Set story point issue. Field story point harus ditemukan dulu di site ini;
// kalau tidak ada, lempar error yang jelas, jangan tulis ke field sembarangan.
//
// Langkahnya (sengaja berurutan, bukan satu PUT buta):
//  1. Discovery: semua kandidat story point site-wide (berperingkat).
//  2. Field otoritatif proyek ini (lihat
//     resolveAuthoritativeStoryPointField): field yang dipakai board —
//     dari konfigurasi board, tipe proyek, atau editmeta.
//  3. Tulis — DUA jalur, dipilih dari apakah field otoritatif ada di
//     layar edit issue ini (editmeta):
//     a. Ada -> PUT /rest/api/3/issue seperti biasa (jalan di semua site
//        yang field-nya ada di layar edit).
//     b. Tidak ada -> endpoint estimasi Agile (setIssueEstimation).
//        Ini BUKAN menulis ke field lain (bug aslinya): endpoint ini
//        menulis nilai estimasi board itu sendiri. Perilaku ini NORMAL
//        di Jira Cloud untuk field Story Points proyek company-managed —
//        field-nya bisa diedit lewat board/backlog dan tampilan issue,
//        tapi tidak muncul di editmeta, jadi PUT /issue tidak bisa
//        dipakai. Endpoint ini MEWAJIBKAN boardId di body (ronde 5),
//        jadi board proyek dicari dulu; kalau tidak ada board, gagal
//        dengan error jelas (bukan sukses palsu). Kalau endpoint ini
//        gagal, lempar error yang jelas.
//  4. VERIFIKASI (kedua jalur): baca ulang issue, pastikan field target
//     berisi angka yang sama. Kalau tidak -> error (jangan laporkan
//     sukses palsu seperti bug lama, yang PUT-nya sukses tapi board
//     tetap kosong).
//  5. Bersihkan salinan nyasar (lihat verifyEstimateWriteAndCleanup).
//
// Kalau field otoritatif tidak bisa ditentukan sama sekali, jatuh ke
// kandidat berperingkat terbaik yang ada di editmeta (perilaku ronde 2)
// — kalau itu pun tidak ada -> error jelas.
//
// Pesan error di sini sengaja PENDEK: UI memotong pesan panjang
// (verifikasi live 13:25 WIB: pesan terpotong di "check t..."), jadi
// detail lengkap (field apa, jalur apa) dicatat di console.info/warn
// supaya terlihat di Forge logs.
async function applyEstimate(request, issueKey, points) {
  if (typeof issueKey !== 'string' || !issueKey.trim()) {
    throw new Error('issueKey is required');
  }
  if (typeof points !== 'number' || !Number.isFinite(points) || points <= 0 || points > 100) {
    throw new Error('points must be a number between 1 and 100');
  }
  const key = issueKey.trim().toUpperCase();
  const fieldIds = await discoverFields(request);
  const candidates = storyPointCandidateIds(fieldIds);
  if (!candidates.length) {
    throw new Error('Story point field not found on this site — cannot set an estimate');
  }
  const editable = await fetchIssueEditMeta(request, key);
  const authoritative = await resolveAuthoritativeStoryPointField(
    request, projectKeyOfIssueKey(key), fieldIds, [key]);
  let target = null;
  if (authoritative) {
    if (editable.has(authoritative)) {
      target = authoritative;
    } else {
      // Field board tidak ada di layar edit issue ini — tulis lewat
      // endpoint estimasi Agile (lihat setIssueEstimation), lalu
      // verifikasi. Bukan menulis ke field lain: endpoint ini mengatur
      // estimasi board itu sendiri. boardId WAJIB di body endpoint
      // (ronde 5): ambil board pertama proyek ini — board yang sama
      // yang dipakai aturan (board) saat resolve field.
      console.info(`Sprint Ready: ${key} estimate field ${authoritative}`
        + ' not on edit screen — writing via Agile estimate endpoint');
      let boardId = null;
      try {
        boardId = await fetchFirstBoardId(request, projectKeyOfIssueKey(key));
      } catch (e) {
        console.warn(`Sprint Ready: Agile board lookup failed for ${key}`
          + ` (${e.message}) — cannot determine boardId for estimation`);
      }
      if (boardId == null) {
        throw new Error(
          `Cannot set an estimate on ${key}: field ${authoritative}`
          + ' is not editable and no Agile board was found for its project',
        );
      }
      try {
        await setIssueEstimation(request, key, points, boardId);
      } catch (e) {
        console.warn(`Sprint Ready: Agile estimate endpoint failed for ${key}`
          + ` (field ${authoritative}, board ${boardId}): ${e.message}`);
        throw new Error(
          `Cannot set an estimate on ${key}: field ${authoritative}`
          + ' is not editable and the board estimation update failed',
        );
      }
      const cleared = await verifyEstimateWriteAndCleanup(
        request, key, fieldIds, candidates, authoritative, points);
      console.info(`Sprint Ready: estimate ${points} applied on ${key}`
        + ` via Agile estimate endpoint (field ${authoritative}, board ${boardId})`);
      return { issueKey: key, points, fieldId: authoritative, cleared };
    }
  } else {
    target = pickEditableStoryPointField(candidates, editable);
  }
  if (!target) {
    throw new Error(`No story point field is editable on ${key}`);
  }
  await request('PUT', `/rest/api/3/issue/${encodeURIComponent(key)}`, {
    fields: { [target]: points },
  });
  const cleared = await verifyEstimateWriteAndCleanup(
    request, key, fieldIds, candidates, target, points);
  console.info(`Sprint Ready: estimate ${points} applied on ${key}`
    + ` via issue PUT (field ${target})`);
  return { issueKey: key, points, fieldId: target, cleared };
}

// Pindahkan issue ke sprint: pakai sprint future pertama (sprint yang sedang
// direncanakan), kalau tidak ada pakai sprint aktif, kalau tidak ada sama
// sekali buat sprint baru bernama "Sprint Ready <tanggal>".
// Sama seperti applyEstimate, sukses POST saja tidak cukup: setelah
// memindahkan, isi sprint dibaca ulang dan SEMUA issue yang dipindah
// harus ada di sana — kalau ada yang hilang, lempar error yang menyebut
// key-nya (jangan laporkan sukses palsu). Paginasi dibaca sampai 2 halaman
// (200 issue) supaya sprint yang sudah berisi >100 issue tidak membuat
// verifikasi gagal palsu.
async function addIssuesToSprint(request, projectKey, issueKeys) {
  if (!Array.isArray(issueKeys) || issueKeys.length === 0) {
    throw new Error('issueKeys must be a non-empty array');
  }
  const boards = await request('GET',
    `/rest/agile/1.0/board?projectKeyOrId=${encodeURIComponent(projectKey)}&maxResults=5`);
  const board = (boards.values || [])[0];
  if (!board) throw new Error(`No board found for project ${projectKey}`);
  const sprints = await request('GET',
    `/rest/agile/1.0/board/${board.id}/sprint?state=active,future&maxResults=10`);
  const list = sprints.values || [];
  let sprint = list.find((s) => s.state === 'future') || list.find((s) => s.state === 'active');
  if (!sprint) {
    const today = new Date().toISOString().slice(0, 10);
    sprint = await request('POST', '/rest/agile/1.0/sprint', {
      name: `Sprint Ready ${today}`,
      originBoardId: board.id,
    });
  }
  await request('POST', `/rest/agile/1.0/sprint/${sprint.id}/issue`, { issues: issueKeys });
  const wanted = new Set(issueKeys.map((k) => String(k).trim().toUpperCase()));
  const found = new Set();
  let startAt = 0;
  for (let page = 0; page < 2 && found.size < wanted.size; page += 1) {
    const pageData = await request('GET',
      `/rest/agile/1.0/sprint/${sprint.id}/issue?maxResults=100&startAt=${startAt}`);
    const items = (pageData && pageData.issues) || [];
    for (const item of items) {
      if (item && item.key) found.add(String(item.key).toUpperCase());
    }
    if (items.length < 100) break;
    startAt += 100;
  }
  const missing = [...wanted].filter((k) => !found.has(k));
  if (missing.length) {
    throw new Error(
      `Issues not found in sprint "${sprint.name}" after moving: ${missing.join(', ')}`
      + ' — sprint move not verified',
    );
  }
  return {
    sprintId: sprint.id,
    sprintName: sprint.name,
    sprintState: sprint.state || 'future',
    moved: issueKeys,
    verified: true,
  };
}

module.exports = {
  adfToText,
  discoverFields,
  fetchIssueEditMeta,
  fetchIssueRaw,
  fetchProjectInfo,
  resolveBoardEstimationField,
  resolveAuthoritativeStoryPointField,
  projectKeyOfIssueKey,
  resolveStoryPointField,
  resolveProjectStoryPointField,
  applyStoryPointField,
  normalizeIssue,
  normalizeLinks,
  extractAcceptanceCriteria,
  parseSprintField,
  fetchIssuesByJql,
  fetchBacklog,
  fetchIssueByKey,
  fetchVelocity,
  fetchFirstBoardId,
  setIssueEstimation,
  applyEstimate,
  addIssuesToSprint,
};

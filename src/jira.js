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

async function discoverFields(request) {
  const fields = await request('GET', '/rest/api/3/field');
  const byName = (name) => (fields || []).find((f) => f.name === name);
  const storyPoints = byName('Story point estimate')
    || (fields || []).find((f) => /story point/i.test(f.name || '')
      && f.schema && f.schema.type === 'number');
  const acceptanceCriteria = (fields || [])
    .find((f) => /acceptance criteria/i.test(f.name || ''));
  return {
    storyPoints: storyPoints ? storyPoints.id : null,
    acceptanceCriteria: acceptanceCriteria ? acceptanceCriteria.id : null,
  };
}

// Daftar field yang diminta di setiap pencarian issue.
function issueFields(fieldIds) {
  const fields = ['summary', 'description', 'status', 'components', 'labels',
    'issuelinks', 'created', 'updated', 'resolutiondate'];
  if (fieldIds.storyPoints) fields.push(fieldIds.storyPoints);
  if (fieldIds.acceptanceCriteria) fields.push(fieldIds.acceptanceCriteria);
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

function normalizeIssue(raw, fieldIds) {
  const fields = raw.fields || {};
  const statusCategory = fields.status && fields.status.statusCategory
    ? fields.status.statusCategory.key : null;
  const spRaw = fieldIds.storyPoints ? fields[fieldIds.storyPoints] : undefined;
  return {
    key: raw.key,
    summary: fields.summary || '',
    description: adfToText(fields.description).trim(),
    status: statusCategory === 'done' ? 'Done' : (fields.status ? fields.status.name : 'To Do'),
    storyPoints: typeof spRaw === 'number' ? spRaw : null,
    acceptanceCriteria: extractAcceptanceCriteria(fields, fieldIds),
    components: (fields.components || []).map((c) => c.name),
    labels: fields.labels || [],
    links: normalizeLinks(fields.issuelinks),
    created: fields.created || null,
    updated: fields.updated || null,
    resolved: fields.resolutiondate || null,
  };
}

// ---- Pencarian issue ------------------------------------------------------

async function fetchIssuesByJql(request, jql, fieldIds) {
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
  } while (nextPageToken && all.length < MAX_ISSUES);
  return all;
}

// Backlog = semua issue proyek yang belum Done (urut rank), done = issue Done
// (maks 100, terbaru dulu) buat bukti estimasi dari riwayat.
async function fetchBacklog(request, projectKey) {
  const fieldIds = await discoverFields(request);
  const [backlog, done] = await Promise.all([
    fetchIssuesByJql(request,
      `project = ${projectKey} AND statusCategory != Done ORDER BY rank ASC`, fieldIds),
    fetchIssuesByJql(request,
      `project = ${projectKey} AND statusCategory = Done ORDER BY resolved DESC`, fieldIds),
  ]);
  return { backlog, done, fieldIds };
}

async function fetchIssueByKey(request, issueKey) {
  const fieldIds = await discoverFields(request);
  const raw = await request('GET',
    `/rest/api/3/issue/${encodeURIComponent(issueKey)}`
    + `?fields=${issueFields(fieldIds).join(',')}`);
  return { issue: normalizeIssue(raw, fieldIds), fieldIds };
}

// ---- Velocity dari sprint yang sudah selesai (Agile API) -------------------
// Median story point yang diselesaikan per sprint tertutup terakhir.
// Semua kegagalan (tidak ada board, tidak ada sprint, API tidak tersedia)
// mengembalikan null — pemanggil harus menangani "kapasitas tidak diketahui"
// tanpa melempar error ke user.

async function fetchVelocity(request, projectKey) {
  try {
    const fieldIds = await discoverFields(request);
    if (!fieldIds.storyPoints) return null;
    const boards = await request('GET',
      `/rest/agile/1.0/board?projectKeyOrId=${encodeURIComponent(projectKey)}&maxResults=5`);
    const board = (boards.values || [])[0];
    if (!board) return null;
    const sprints = await request('GET',
      `/rest/agile/1.0/board/${board.id}/sprint?state=closed&maxResults=5`);
    const closed = (sprints.values || []).slice(-3);
    const totals = [];
    for (const sprint of closed) {
      const page = await request('GET',
        `/rest/agile/1.0/sprint/${sprint.id}/issue`
        + `?fields=status,${encodeURIComponent(fieldIds.storyPoints)}&maxResults=100`);
      let sum = 0;
      for (const raw of page.issues || []) {
        const done = raw.fields.status
          && raw.fields.status.statusCategory
          && raw.fields.status.statusCategory.key === 'done';
        const pts = raw.fields[fieldIds.storyPoints];
        if (done && typeof pts === 'number') sum += pts;
      }
      if (sum > 0) totals.push(sum);
    }
    if (!totals.length) return null;
    totals.sort((a, b) => a - b);
    const mid = Math.floor(totals.length / 2);
    return totals.length % 2 === 1
      ? totals[mid]
      : (totals[mid - 1] + totals[mid]) / 2;
  } catch (_e) {
    return null;
  }
}

// ---- Tulis (HANYA dipanggil setelah persetujuan user di UI) ----------------
// Set story point issue. Field story point harus ditemukan dulu di site ini;
// kalau tidak ada, lempar error yang jelas, jangan tulis ke field sembarangan.

async function applyEstimate(request, issueKey, points) {
  if (typeof issueKey !== 'string' || !issueKey.trim()) {
    throw new Error('issueKey is required');
  }
  if (typeof points !== 'number' || !Number.isFinite(points) || points <= 0 || points > 100) {
    throw new Error('points must be a number between 1 and 100');
  }
  const fieldIds = await discoverFields(request);
  if (!fieldIds.storyPoints) {
    throw new Error('Story point field not found on this site — cannot set an estimate');
  }
  await request('PUT', `/rest/api/3/issue/${encodeURIComponent(issueKey)}`, {
    fields: { [fieldIds.storyPoints]: points },
  });
  return { issueKey, points, fieldId: fieldIds.storyPoints };
}

// Pindahkan issue ke sprint: pakai sprint future pertama (sprint yang sedang
// direncanakan), kalau tidak ada pakai sprint aktif, kalau tidak ada sama
// sekali buat sprint baru bernama "Sprint Ready <tanggal>".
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
  return {
    sprintId: sprint.id,
    sprintName: sprint.name,
    sprintState: sprint.state || 'future',
    moved: issueKeys,
  };
}

module.exports = {
  adfToText,
  discoverFields,
  normalizeIssue,
  normalizeLinks,
  extractAcceptanceCriteria,
  fetchIssuesByJql,
  fetchBacklog,
  fetchIssueByKey,
  fetchVelocity,
  applyEstimate,
  addIssuesToSprint,
};

'use strict';

// Handler Rovo actions — lapisan tipis di atas src/service.js.
// Setiap action menerima `payload` (inputs dari agent) dan mengembalikan
// JSON buat agent. Semua action bersifat baca saja: tidak ada satu pun yang
// menulis ke Jira. Perubahan (set estimasi, masuk sprint) hanya lewat tombol
// Approve di UI (lihat src/resolvers.js).
//
// PENTING — kenapa action Rovo TIDAK mengembalikan hasil penuh service:
// di uji E2E ronde 3 (10 Des 2026), project page + issue panel berhasil
// memuat 500 item backlog, tapi action Rovo `getBacklogReadiness` GAGAL
// dengan error 500 — padahal datanya sama. Penyebabnya: ukuran response.
// Hasil penuh service untuk 500 item + 8.667 pasangan duplikat + 500 stale
// berukuran ~2 MB JSON (diukur dengan data sintetis 500 item: 10 MB dengan
// 48.150 pasangan). Response sebesar itu tidak lolos batas platform Rovo,
// sementara jalur UI Kit (resolver) menerimanya tanpa masalah. Estimasi
// satu issue — yang payload-nya kecil — berhasil lewat Rovo di ronde yang
// sama, jadi yang rusak adalah ukuran, bukan jalur Rovo-nya.
//
// Karena itu ketiga action yang bisa mengembalikan daftar panjang
// (backlog readiness, duplicates, propose sprint) di sini diringkas dulu:
// hitungan lengkap + N item teratas yang paling relevan buat agent.
// UI (src/resolvers.js) TIDAK berubah: project page tetap menerima data
// penuh 500 item dari service. `suggestEstimate` tidak diringkas —
// hasilnya memang sudah kecil (satu issue + maksimal 3 bukti).

const service = require('./service');
const { requestJira } = require('./forge-jira');

const nowIso = () => new Date().toISOString();

// Batas ringkasan Rovo. Dipilih supaya response selalu jauh di bawah batas
// platform (diuji < 64 KB bahkan untuk backlog 500 item yang sangat
// repetitif): 10 item paling tidak-ready, 10 pasangan duplikat teratas,
// 10 item stale tertua, 10 deferred teratas, 25 planned teratas.
const TOP_ITEMS = 10;
const TOP_PAIRS = 10;
const TOP_STALE = 10;
const TOP_DEFERRED = 10;
const TOP_PLANNED = 25;

// Satu item hasil assessBacklog, dipangkas ke yang perlu dibaca agent:
// skor + alasan gagal + ringkasan estimasi + flags. Deskripsi lengkap,
// riwayat cek, dan daftar bukti estimasi tidak ikut — agent tidak
// membutuhkannya untuk menjawab "seberapa siap backlog ini?".
function summarizeItem(a) {
  // Bentuk `a` adalah hasil summarizeAssessed() di service.js: summary
  // ada di `a.summary` (bukan `a.issue.summary` — itu bentuk mentah
  // assessBacklog sebelum diringkas service).
  return {
    key: a.key,
    summary: a.summary,
    readiness: a.readiness.score,
    band: a.readiness.band,
    missing: a.readiness.checks.filter((c) => !c.passed).map((c) => c.reason),
    estimate: a.estimate && a.estimate.suggestedPoints !== null
      ? {
        points: a.estimate.suggestedPoints,
        confidence: a.estimate.confidence,
        evidence: a.estimate.evidence.map((e) => e.key),
      }
      : null,
    stale: a.stale,
    duplicateOf: a.duplicateOf,
  };
}

// Nilai readiness seluruh backlog proyek — RINGKASAN buat Rovo.
// Item diurutkan dari yang PALING tidak-ready dulu, jadi agent langsung
// melihat masalah terbesar. Hitungan (total, counts, duplicateCount,
// staleCount) tetap lengkap — yang dipangkas hanya daftarnya.
async function getBacklogReadiness(payload) {
  const full = await service.getBacklogReadiness(requestJira, {
    projectKey: payload.projectKey,
    now: nowIso(),
  });
  const leastReady = [...full.items]
    .sort((a, b) => a.readiness.score - b.readiness.score)
    .slice(0, TOP_ITEMS)
    .map(summarizeItem);
  return {
    projectKey: full.projectKey,
    now: full.now,
    total: full.total,
    counts: full.counts,
    leastReady,
    duplicateCount: full.duplicates.length,
    topDuplicates: full.duplicates.slice(0, TOP_PAIRS),
    staleCount: full.stale.length,
    topStale: full.stale.slice(0, TOP_STALE),
  };
}

// Saran story point satu issue dari riwayat issue selesai yang mirip.
// Hasilnya sudah kecil — dikembalikan apa adanya, tanpa ringkasan.
async function suggestEstimate(payload) {
  return service.suggestEstimateFor(requestJira, {
    issueKey: payload.issueKey,
    now: nowIso(),
  });
}

// Duplikat + stale di seluruh backlog proyek — RINGKASAN buat Rovo.
// Pasangan duplikat sudah diurutkan service dari similarity tertinggi,
// stale dari yang tertua — jadi slice(0, N) mengambil yang terpenting.
async function findDuplicates(payload) {
  const full = await service.findDuplicatesIn(requestJira, {
    projectKey: payload.projectKey,
    now: nowIso(),
  });
  return {
    projectKey: full.projectKey,
    total: full.total,
    duplicateCount: full.pairs.length,
    pairs: full.pairs.slice(0, TOP_PAIRS),
    staleCount: full.stale.length,
    stale: full.stale.slice(0, TOP_STALE),
  };
}

// Usulan sprint dari backlog teratas sesuai kapasitas tim — RINGKASAN.
// `planned` dibatasi 25 item (kapasitas normal hanya menghasilkan
// segelintir item), `deferred` dibatasi 10 + hitungan lengkapnya, karena
// deferred bisa berisi seluruh backlog (500 item) kalau kapasitas kosong.
// capacity opsional: kalau tidak diisi, dipakai velocity sprint sebelumnya.
async function proposeSprint(payload) {
  const full = await service.proposeSprintFor(requestJira, {
    projectKey: payload.projectKey,
    capacity: typeof payload.capacity === 'number' ? payload.capacity : undefined,
    now: nowIso(),
  });
  return {
    projectKey: full.projectKey,
    capacity: full.capacity,
    velocityUsed: full.velocityUsed,
    totalPoints: full.totalPoints,
    planned: full.planned.slice(0, TOP_PLANNED),
    plannedCount: full.planned.length,
    deferred: full.deferred.slice(0, TOP_DEFERRED),
    deferredCount: full.deferred.length,
  };
}

module.exports = { getBacklogReadiness, suggestEstimate, findDuplicates, proposeSprint };

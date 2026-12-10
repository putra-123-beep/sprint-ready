'use strict';

// Handler Rovo actions — lapisan tipis di atas src/service.js.
// Setiap action menerima `payload` (inputs dari agent) dan mengembalikan
// JSON buat agent. Semua action bersifat baca saja: tidak ada satu pun yang
// menulis ke Jira. Perubahan (set estimasi, masuk sprint) hanya lewat tombol
// Approve di UI (lihat src/resolvers.js).

const service = require('./service');
const { requestJira } = require('./forge-jira');

const nowIso = () => new Date().toISOString();

// Nilai readiness seluruh backlog proyek.
async function getBacklogReadiness(payload) {
  return service.getBacklogReadiness(requestJira, {
    projectKey: payload.projectKey,
    now: nowIso(),
  });
}

// Saran story point satu issue dari riwayat issue selesai yang mirip.
async function suggestEstimate(payload) {
  return service.suggestEstimateFor(requestJira, {
    issueKey: payload.issueKey,
    now: nowIso(),
  });
}

// Duplikat + stale di seluruh backlog proyek.
async function findDuplicates(payload) {
  return service.findDuplicatesIn(requestJira, {
    projectKey: payload.projectKey,
    now: nowIso(),
  });
}

// Usulan sprint dari backlog teratas sesuai kapasitas tim.
// capacity opsional: kalau tidak diisi, dipakai velocity sprint sebelumnya.
async function proposeSprint(payload) {
  return service.proposeSprintFor(requestJira, {
    projectKey: payload.projectKey,
    capacity: typeof payload.capacity === 'number' ? payload.capacity : undefined,
    now: nowIso(),
  });
}

module.exports = { getBacklogReadiness, suggestEstimate, findDuplicates, proposeSprint };

'use strict';

// Cek dependency/blocker. Format link yang dikenali di issue:
//   links: [{ type: 'blocked by' | 'blocks', key: 'SR-8' }]
// Blocker yang statusnya bukan 'Done' (termasuk key yang tidak ditemukan di
// daftar issue — mis. lintas proyek) dihitung belum terselesaikan.

function projectOf(key) {
  return String(key || '').split('-')[0];
}

function checkDependencies(issue, allIssues) {
  const byKey = new Map((allIssues || []).map((i) => [i.key, i]));
  const describe = (link) => {
    const target = byKey.get(link.key);
    return {
      key: link.key,
      exists: Boolean(target),
      status: target ? target.status : null,
      crossProject: projectOf(link.key) !== projectOf(issue.key),
    };
  };
  const blockedBy = (issue.links || []).filter((l) => l.type === 'blocked by').map(describe);
  const blocks = (issue.links || []).filter((l) => l.type === 'blocks').map(describe);
  const unresolvedBlockers = blockedBy.filter((b) => b.status !== 'Done');
  return {
    blockedBy,
    blocks,
    isBlocked: unresolvedBlockers.length > 0,
    unresolvedBlockers,
    crossProject: blockedBy.some((b) => b.crossProject),
  };
}

module.exports = { checkDependencies, projectOf };

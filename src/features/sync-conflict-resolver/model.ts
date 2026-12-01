/* ══ sync-conflict-resolver/model.ts — offline-first CRDT bookmark & note sync resolver ══ */

export interface HybridLogicalClock {
  physicalMs: number;
  logical: number;
  nodeId: string;
}

export interface BookmarkCrdtRecord {
  issueId: string;
  deleted: boolean;
  clock: HybridLogicalClock;
  tags: Record<string, HybridLogicalClock>; // LWW-per-tag or add-wins via clock
  note: string;
  noteClock: HybridLogicalClock;
  noteBaseHash?: string;
}

export interface SyncConflictAudit {
  issueId: string;
  kind: "concurrent_note_edit" | "delete_vs_update";
  winnerClock: HybridLogicalClock;
  loserClock: HybridLogicalClock;
  resolution: string;
}

export interface CrdtMergeResult {
  merged: Record<string, BookmarkCrdtRecord>;
  conflicts: SyncConflictAudit[];
}

export function compareHlc(a: HybridLogicalClock, b: HybridLogicalClock): number {
  if (a.physicalMs !== b.physicalMs) return a.physicalMs - b.physicalMs;
  if (a.logical !== b.logical) return a.logical - b.logical;
  return a.nodeId.localeCompare(b.nodeId);
}

export function tickHlc(prev: HybridLogicalClock, nowMs: number, nodeId: string): HybridLogicalClock {
  if (nowMs > prev.physicalMs) {
    return { physicalMs: nowMs, logical: 0, nodeId };
  }
  return { physicalMs: prev.physicalMs, logical: prev.logical + 1, nodeId };
}

function maxClock(a: HybridLogicalClock, b: HybridLogicalClock): HybridLogicalClock {
  return compareHlc(a, b) >= 0 ? a : b;
}

/**
 * Deterministic, commutative, associative, and idempotent CRDT merge for offline bookmarks & notes.
 */
export function mergeBookmarkReplicas(
  replicaA: Record<string, BookmarkCrdtRecord>,
  replicaB: Record<string, BookmarkCrdtRecord>,
): CrdtMergeResult {
  const allIds = [...new Set([...Object.keys(replicaA), ...Object.keys(replicaB)])].sort();
  const merged: Record<string, BookmarkCrdtRecord> = {};
  const conflicts: SyncConflictAudit[] = [];

  for (const id of allIds) {
    const a = replicaA[id];
    const b = replicaB[id];

    if (!a) {
      merged[id] = cloneRecord(b);
      continue;
    }
    if (!b) {
      merged[id] = cloneRecord(a);
      continue;
    }

    // Presence (delete vs active) resolved by HLC LWW
    const cmpPresence = compareHlc(a.clock, b.clock);
    const presenceWinner = cmpPresence >= 0 ? a : b;
    const presenceLoser = cmpPresence >= 0 ? b : a;

    if (a.deleted !== b.deleted) {
      conflicts.push({
        issueId: id,
        kind: "delete_vs_update",
        winnerClock: presenceWinner.clock,
        loserClock: presenceLoser.clock,
        resolution: presenceWinner.deleted ? "tombstone_won" : "restore_won",
      });
    }

    // Tag-level LWW/union merge (commutative & associative)
    const allTags = [...new Set([...Object.keys(a.tags), ...Object.keys(b.tags)])].sort();
    const mergedTags: Record<string, HybridLogicalClock> = {};
    for (const t of allTags) {
      if (a.tags[t] && b.tags[t]) {
        mergedTags[t] = maxClock(a.tags[t], b.tags[t]);
      } else {
        mergedTags[t] = a.tags[t] ?? b.tags[t];
      }
    }

    // Note merge: HLC LWW with conflict audit when two distinct notes diverged within concurrent window
    const cmpNote = compareHlc(a.noteClock, b.noteClock);
    const noteWinner = cmpNote >= 0 ? a : b;
    const noteLoser = cmpNote >= 0 ? b : a;

    if (a.note !== b.note && Math.abs(a.noteClock.physicalMs - b.noteClock.physicalMs) <= 5000) {
      conflicts.push({
        issueId: id,
        kind: "concurrent_note_edit",
        winnerClock: noteWinner.noteClock,
        loserClock: noteLoser.noteClock,
        resolution: `lww_selected_${noteWinner.noteClock.nodeId}`,
      });
    }

    merged[id] = {
      issueId: id,
      deleted: presenceWinner.deleted,
      clock: maxClock(a.clock, b.clock),
      tags: mergedTags,
      note: noteWinner.note,
      noteClock: maxClock(a.noteClock, b.noteClock),
    };
  }

  return { merged, conflicts };
}

function cloneRecord(r: BookmarkCrdtRecord): BookmarkCrdtRecord {
  return {
    ...r,
    clock: { ...r.clock },
    noteClock: { ...r.noteClock },
    tags: { ...r.tags },
  };
}

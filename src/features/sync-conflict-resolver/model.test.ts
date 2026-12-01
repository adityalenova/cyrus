import { describe, it, expect } from "vitest";
import { compareHlc, mergeBookmarkReplicas, tickHlc, type BookmarkCrdtRecord } from "./model";

describe("sync-conflict-resolver/model", () => {
  const makeRec = (
    nodeId: string,
    ms: number,
    deleted: boolean,
    note: string,
    tags: string[],
  ): BookmarkCrdtRecord => {
    const clock = { physicalMs: ms, logical: 0, nodeId };
    const tagMap: Record<string, typeof clock> = {};
    for (const t of tags) tagMap[t] = clock;
    return {
      issueId: "iss-100",
      deleted,
      clock,
      tags: tagMap,
      note,
      noteClock: clock,
    };
  };

  it("orders HLC clocks deterministically and advances logical counters on skew", () => {
    const c1 = { physicalMs: 1000, logical: 0, nodeId: "tab-a" };
    const c2 = tickHlc(c1, 900, "tab-a");
    expect(c2).toEqual({ physicalMs: 1000, logical: 1, nodeId: "tab-a" });
    expect(compareHlc(c2, c1)).toBeGreaterThan(0);
  });

  it("satisfies commutativity, associativity, and idempotence", () => {
    const rA = { "iss-100": makeRec("tab-a", 1000, false, "Note A", ["ts"]) };
    const rB = { "iss-100": makeRec("tab-b", 1200, false, "Note B", ["oss"]) };
    const rC = { "iss-100": makeRec("tab-c", 1100, true, "Note C", ["ci"]) };

    const ab = mergeBookmarkReplicas(rA, rB).merged;
    const ba = mergeBookmarkReplicas(rB, rA).merged;
    expect(ab).toEqual(ba);

    const ab_c = mergeBookmarkReplicas(ab, rC).merged;
    const bc = mergeBookmarkReplicas(rB, rC).merged;
    const a_bc = mergeBookmarkReplicas(rA, bc).merged;
    expect(ab_c).toEqual(a_bc);

    const aa = mergeBookmarkReplicas(rA, rA).merged;
    expect(aa).toEqual(rA);
  });

  it("emits conflict audit entries for delete-vs-update and concurrent note edits", () => {
    const rA = { "iss-100": makeRec("tab-a", 1000, false, "Draft A", ["ts"]) };
    const rB = { "iss-100": makeRec("tab-b", 1500, true, "Draft B", ["oss"]) };
    const res = mergeBookmarkReplicas(rA, rB);
    expect(res.merged["iss-100"].deleted).toBe(true);
    expect(res.conflicts.map((c) => c.kind).sort()).toEqual(["concurrent_note_edit", "delete_vs_update"]);
  });
});

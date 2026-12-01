import { describe, it, expect } from "vitest";
import {
  canonicalContentHash,
  migrateNdjsonCatalog,
  resolveMigrationPath,
  type SchemaMigrationStep,
} from "./model";

describe("catalog-schema-migrator/model", () => {
  it("produces identical canonical hashes regardless of key order", () => {
    const h1 = canonicalContentHash({ b: 2, a: { y: 1, x: 0 } });
    const h2 = canonicalContentHash({ a: { x: 0, y: 1 }, b: 2 });
    expect(h1).toBe(h2);
  });

  it("migrates multi-hop v1 -> v3 records while accumulating diagnostics without aborting", () => {
    const ndjson = [
      JSON.stringify({ schemaVersion: 1, id: "r1", stars: "42", difficulty: "hard", tags: ["TS", "ts"] }),
      "{malformed json",
      JSON.stringify({ id: "missing-version" }),
      JSON.stringify({ schemaVersion: 2, id: "r2", tags: ["Rust"] }),
    ].join("\n");

    const res = migrateNdjsonCatalog(ndjson, 3);
    expect(res.totalLines).toBe(4);
    expect(res.succeededCount).toBe(2);
    expect(res.failedCount).toBe(2);
    expect(res.migrated[0].record).toEqual({
      schemaVersion: 3,
      id: "r1",
      stars: 42,
      level: "hard",
      tags: ["ts"],
      archived: false,
    });
    expect(res.diagnostics.some((d) => d.code === "COERCION")).toBe(true);
    expect(res.diagnostics.some((d) => d.code === "DEPRECATED_FIELD")).toBe(true);
    expect(res.diagnostics.some((d) => d.code === "PARSE_ERROR" && d.line === 2)).toBe(true);
  });

  it("rejects cyclic migration graphs", () => {
    const cyclic: SchemaMigrationStep[] = [
      { fromVersion: 1, toVersion: 2, migrate: (r) => r },
      { fromVersion: 2, toVersion: 1, migrate: (r) => r },
    ];
    expect(() => resolveMigrationPath(cyclic, 1, 3)).toThrow(/Cyclic migration/);
  });
});

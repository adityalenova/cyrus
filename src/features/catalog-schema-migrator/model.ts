/* ══ catalog-schema-migrator/model.ts — streaming NDJSON validator & deterministic schema migrator ══ */

export interface MigrationDiagnostic {
  line: number;
  fieldPath: string;
  code: "PARSE_ERROR" | "MISSING_VERSION" | "UNKNOWN_PATH" | "COERCION" | "DEPRECATED_FIELD" | "VALIDATION_ERROR";
  severity: "warning" | "error";
  message: string;
}

export interface SchemaMigrationStep {
  fromVersion: number;
  toVersion: number;
  migrate: (record: Record<string, unknown>, line: number, diags: MigrationDiagnostic[]) => Record<string, unknown>;
}

export interface MigratedRecord {
  line: number;
  sourceVersion: number;
  targetVersion: number;
  record: Record<string, unknown>;
  inputHash: string;
  outputHash: string;
}

export interface NdjsonMigrationResult {
  totalLines: number;
  succeededCount: number;
  failedCount: number;
  migrated: MigratedRecord[];
  diagnostics: MigrationDiagnostic[];
}

/**
 * Deterministic canonical JSON stringifier (sorted object keys recursively).
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
}

/**
 * Deterministic 64-bit FNV-1a hex digest over canonical JSON.
 */
export function canonicalContentHash(value: unknown): string {
  const str = canonicalJson(value);
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch ^ (i & 0xff);
    h2 = Math.imul(h2, 0x01000193);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

/**
 * Finds deterministic shortest migration path between versions and rejects cycles.
 */
export function resolveMigrationPath(
  steps: SchemaMigrationStep[],
  fromVersion: number,
  targetVersion: number,
): SchemaMigrationStep[] {
  if (fromVersion === targetVersion) return [];

  // Detect cycles via DFS
  const adj = new Map<number, SchemaMigrationStep[]>();
  for (const s of steps) {
    if (!adj.has(s.fromVersion)) adj.set(s.fromVersion, []);
    adj.get(s.fromVersion)!.push(s);
  }
  for (const list of adj.values()) {
    list.sort((a, b) => a.toVersion - b.toVersion);
  }

  const state = new Map<number, "visiting" | "done">();
  function checkCycle(v: number): void {
    state.set(v, "visiting");
    for (const edge of adj.get(v) ?? []) {
      const st = state.get(edge.toVersion);
      if (st === "visiting") {
        throw new Error(`Cyclic migration detected involving version ${edge.toVersion}`);
      }
      if (!st) checkCycle(edge.toVersion);
    }
    state.set(v, "done");
  }
  for (const v of adj.keys()) {
    if (!state.has(v)) checkCycle(v);
  }

  // BFS shortest path
  const queue: Array<{ version: number; path: SchemaMigrationStep[] }> = [
    { version: fromVersion, path: [] },
  ];
  const visited = new Set<number>([fromVersion]);

  while (queue.length > 0) {
    const curr = queue.shift()!;
    for (const step of adj.get(curr.version) ?? []) {
      if (step.toVersion === targetVersion) {
        return [...curr.path, step];
      }
      if (!visited.has(step.toVersion)) {
        visited.add(step.toVersion);
        queue.push({ version: step.toVersion, path: [...curr.path, step] });
      }
    }
  }

  throw new Error(`No migration path from v${fromVersion} to v${targetVersion}`);
}

export const DEFAULT_CATALOG_MIGRATIONS: SchemaMigrationStep[] = [
  {
    fromVersion: 1,
    toVersion: 2,
    migrate: (rec, line, diags) => {
      const next: Record<string, unknown> = { ...rec, schemaVersion: 2 };
      if (typeof next.stars === "string") {
        const parsed = Number(next.stars);
        if (Number.isFinite(parsed)) {
          next.stars = Math.max(0, Math.round(parsed));
          diags.push({
            line,
            fieldPath: "stars",
            code: "COERCION",
            severity: "warning",
            message: "Coerced string stars to integer",
          });
        }
      }
      if ("difficulty" in next) {
        next.level = next.difficulty;
        delete next.difficulty;
        diags.push({
          line,
          fieldPath: "difficulty",
          code: "DEPRECATED_FIELD",
          severity: "warning",
          message: "Renamed deprecated field 'difficulty' to 'level'",
        });
      }
      return next;
    },
  },
  {
    fromVersion: 2,
    toVersion: 3,
    migrate: (rec) => {
      const tags = Array.isArray(rec.tags)
        ? [...new Set(rec.tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean))]
        : [];
      return {
        ...rec,
        schemaVersion: 3,
        tags,
        archived: typeof rec.archived === "boolean" ? rec.archived : false,
      };
    },
  },
];

export function migrateNdjsonCatalog(
  ndjson: string,
  targetVersion: number = 3,
  steps: SchemaMigrationStep[] = DEFAULT_CATALOG_MIGRATIONS,
): NdjsonMigrationResult {
  const lines = ndjson.split(/\r?\n/);
  const migrated: MigratedRecord[] = [];
  const diagnostics: MigrationDiagnostic[] = [];
  let totalLines = 0;
  let failedCount = 0;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].trim();
    if (!raw) continue;
    const lineNum = i + 1;
    totalLines += 1;

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      failedCount += 1;
      diagnostics.push({
        line: lineNum,
        fieldPath: "$",
        code: "PARSE_ERROR",
        severity: "error",
        message: "Malformed JSON line",
      });
      continue;
    }

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      failedCount += 1;
      diagnostics.push({
        line: lineNum,
        fieldPath: "$",
        code: "VALIDATION_ERROR",
        severity: "error",
        message: "Record must be a JSON object",
      });
      continue;
    }

    const record = parsed as Record<string, unknown>;
    const srcVersion = typeof record.schemaVersion === "number" ? record.schemaVersion : NaN;
    if (!Number.isInteger(srcVersion) || srcVersion < 1) {
      failedCount += 1;
      diagnostics.push({
        line: lineNum,
        fieldPath: "schemaVersion",
        code: "MISSING_VERSION",
        severity: "error",
        message: "Missing or invalid integer schemaVersion",
      });
      continue;
    }

    let path: SchemaMigrationStep[];
    try {
      path = resolveMigrationPath(steps, srcVersion, targetVersion);
    } catch (err) {
      failedCount += 1;
      diagnostics.push({
        line: lineNum,
        fieldPath: "schemaVersion",
        code: "UNKNOWN_PATH",
        severity: "error",
        message: err instanceof Error ? err.message : "Migration path error",
      });
      continue;
    }

    const inputHash = canonicalContentHash(record);
    let current: Record<string, unknown> = { ...record };
    for (const step of path) {
      current = step.migrate(current, lineNum, diagnostics);
    }
    const outputHash = canonicalContentHash(current);

    migrated.push({
      line: lineNum,
      sourceVersion: srcVersion,
      targetVersion,
      record: current,
      inputHash,
      outputHash,
    });
  }

  return {
    totalLines,
    succeededCount: migrated.length,
    failedCount,
    migrated,
    diagnostics,
  };
}

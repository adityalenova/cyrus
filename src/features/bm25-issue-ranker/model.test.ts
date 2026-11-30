import { describe, it, expect } from "vitest";
import { buildBm25fIndex, rankIssuesBm25f, type RankableIssue } from "./model";

describe("bm25-issue-ranker/model", () => {
  const issues: RankableIssue[] = [
    {
      id: "iss-1",
      title: "Fix TypeScript parser crash on empty AST",
      labels: ["bug", "compiler"],
      body: "Occurs when parsing empty files.",
      languages: ["TypeScript"],
      updatedAt: 100,
    },
    {
      id: "iss-2",
      title: "Update documentation for Kubernetes deployment",
      labels: ["documentation", "good first issue"],
      body: "Mention TypeScript client SDK in passing.",
      languages: ["YAML"],
      updatedAt: 200,
    },
    {
      id: "iss-3",
      title: "Add Postgres connection pool metrics",
      labels: ["observability"],
      body: "Expose active/idle pool stats for pg driver.",
      languages: ["Rust"],
      updatedAt: 300,
    },
  ];

  it("ranks title + language matches higher than body-only matches", () => {
    const index = buildBm25fIndex(issues);
    const ranked = rankIssuesBm25f(index, "typescript");
    expect(ranked).toHaveLength(2);
    expect(ranked[0].issueId).toBe("iss-1");
    expect(ranked[0].fieldScores.title).toBeGreaterThan(0);
    expect(ranked[0].fieldScores.languages).toBeGreaterThan(0);
  });

  it("expands synonyms such as ts -> typescript and k8s -> kubernetes", () => {
    const index = buildBm25fIndex(issues);
    const rankedTs = rankIssuesBm25f(index, "ts");
    expect(rankedTs[0].issueId).toBe("iss-1");

    const rankedK8s = rankIssuesBm25f(index, "k8s");
    expect(rankedK8s).toHaveLength(1);
    expect(rankedK8s[0].issueId).toBe("iss-2");
  });

  it("excludes documents matching negative query terms", () => {
    const index = buildBm25fIndex(issues);
    const ranked = rankIssuesBm25f(index, "typescript -documentation");
    expect(ranked.map((r) => r.issueId)).toEqual(["iss-1"]);
  });

  it("handles empty queries and empty indexes deterministically", () => {
    const emptyIdx = buildBm25fIndex([]);
    expect(rankIssuesBm25f(emptyIdx, "typescript")).toEqual([]);
    const index = buildBm25fIndex(issues);
    expect(rankIssuesBm25f(index, "   ")).toEqual([]);
  });
});

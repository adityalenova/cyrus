/* ══ bm25-issue-ranker/model.ts — deterministic BM25F + TF-IDF hybrid issue ranker ══ */

export type IssueField = "title" | "labels" | "body" | "languages";

export interface RankableIssue {
  id: string;
  title: string;
  labels: string[];
  body: string;
  languages: string[];
  updatedAt?: number;
}

export interface Bm25fConfig {
  k1?: number; // default 1.2
  fieldWeights?: Partial<Record<IssueField, number>>;
  fieldB?: Partial<Record<IssueField, number>>; // length normalization per field
  synonyms?: Record<string, string[]>;
}

export interface RankedIssueResult {
  issueId: string;
  score: number;
  fieldScores: Record<IssueField, number>;
  matchedTerms: string[];
}

export interface Bm25fIndex {
  docs: Map<string, RankableIssue>;
  docFieldFreqs: Map<string, Record<IssueField, Map<string, number>>>;
  docFieldLens: Map<string, Record<IssueField, number>>;
  avgFieldLens: Record<IssueField, number>;
  docFreq: Map<string, number>;
  totalDocs: number;
}

const DEFAULT_WEIGHTS: Record<IssueField, number> = {
  title: 3.0,
  labels: 2.2,
  languages: 2.5,
  body: 1.0,
};

const DEFAULT_B: Record<IssueField, number> = {
  title: 0.5,
  labels: 0.3,
  languages: 0.2,
  body: 0.75,
};

const DEFAULT_SYNONYMS: Record<string, string[]> = {
  ts: ["typescript"],
  typescript: ["ts"],
  js: ["javascript"],
  javascript: ["js"],
  py: ["python"],
  python: ["py"],
  k8s: ["kubernetes"],
  kubernetes: ["k8s"],
  pg: ["postgres", "postgresql"],
  postgres: ["pg", "postgresql"],
};

const FIELDS: IssueField[] = ["title", "labels", "body", "languages"];

export function tokenizeText(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9_+#.-]+/i)
    .map((t) => t.replace(/^[.-]+|[.-]+$/g, ""))
    .filter((t) => t.length > 0);
}

export function buildBm25fIndex(issues: RankableIssue[]): Bm25fIndex {
  const docs = new Map<string, RankableIssue>();
  const docFieldFreqs = new Map<string, Record<IssueField, Map<string, number>>>();
  const docFieldLens = new Map<string, Record<IssueField, number>>();
  const sumLens: Record<IssueField, number> = { title: 0, labels: 0, body: 0, languages: 0 };
  const docFreq = new Map<string, number>();

  for (const issue of issues) {
    docs.set(issue.id, issue);
    const fieldMaps: Record<IssueField, Map<string, number>> = {
      title: new Map(),
      labels: new Map(),
      body: new Map(),
      languages: new Map(),
    };
    const fieldLens: Record<IssueField, number> = { title: 0, labels: 0, body: 0, languages: 0 };
    const seenTermsInDoc = new Set<string>();

    const fieldInputs: Record<IssueField, string> = {
      title: issue.title,
      labels: issue.labels.join(" "),
      body: issue.body,
      languages: issue.languages.join(" "),
    };

    for (const f of FIELDS) {
      const tokens = tokenizeText(fieldInputs[f]);
      fieldLens[f] = tokens.length;
      sumLens[f] += tokens.length;
      for (const tok of tokens) {
        fieldMaps[f].set(tok, (fieldMaps[f].get(tok) ?? 0) + 1);
        seenTermsInDoc.add(tok);
      }
    }

    for (const term of seenTermsInDoc) {
      docFreq.set(term, (docFreq.get(term) ?? 0) + 1);
    }
    docFieldFreqs.set(issue.id, fieldMaps);
    docFieldLens.set(issue.id, fieldLens);
  }

  const totalDocs = issues.length;
  const avgFieldLens: Record<IssueField, number> = {
    title: totalDocs ? sumLens.title / totalDocs : 0,
    labels: totalDocs ? sumLens.labels / totalDocs : 0,
    body: totalDocs ? sumLens.body / totalDocs : 0,
    languages: totalDocs ? sumLens.languages / totalDocs : 0,
  };

  return { docs, docFieldFreqs, docFieldLens, avgFieldLens, docFreq, totalDocs };
}

export function parseQueryTerms(
  query: string,
  synonyms: Record<string, string[]> = DEFAULT_SYNONYMS,
): { positiveGroups: string[][]; negativeTerms: Set<string> } {
  const rawTokens = query.trim().split(/\s+/).filter(Boolean);
  const positiveGroups: string[][] = [];
  const negativeTerms = new Set<string>();

  for (const raw of rawTokens) {
    if (raw.startsWith("-") && raw.length > 1) {
      for (const neg of tokenizeText(raw.slice(1))) {
        negativeTerms.add(neg);
      }
      continue;
    }
    for (const tok of tokenizeText(raw)) {
      const alts = synonyms[tok] ?? [];
      positiveGroups.push([...new Set([tok, ...alts])]);
    }
  }

  return { positiveGroups, negativeTerms };
}

export function rankIssuesBm25f(
  index: Bm25fIndex,
  query: string,
  config: Bm25fConfig = {},
  limit: number = 50,
): RankedIssueResult[] {
  if (index.totalDocs === 0) return [];
  const k1 = Math.max(0.1, config.k1 ?? 1.2);
  const weights: Record<IssueField, number> = { ...DEFAULT_WEIGHTS, ...config.fieldWeights };
  const bMap: Record<IssueField, number> = { ...DEFAULT_B, ...config.fieldB };
  const synonyms = config.synonyms ?? DEFAULT_SYNONYMS;

  const { positiveGroups, negativeTerms } = parseQueryTerms(query, synonyms);
  if (positiveGroups.length === 0) return [];

  const results: RankedIssueResult[] = [];

  for (const issueId of index.docs.keys()) {
    const fieldFreqs = index.docFieldFreqs.get(issueId)!;
    const fieldLens = index.docFieldLens.get(issueId)!;

    // Exclude documents containing negative terms in any field
    let excluded = false;
    for (const neg of negativeTerms) {
      for (const f of FIELDS) {
        if ((fieldFreqs[f].get(neg) ?? 0) > 0) {
          excluded = true;
          break;
        }
      }
      if (excluded) break;
    }
    if (excluded) continue;

    const fieldScores: Record<IssueField, number> = { title: 0, labels: 0, body: 0, languages: 0 };
    const matchedTerms = new Set<string>();

    for (const group of positiveGroups) {
      // Pick best matching variant in the synonym group per document
      let bestGroupTerm = group[0];
      let bestDf = index.docFreq.get(bestGroupTerm) ?? 0;
      for (const variant of group) {
        const df = index.docFreq.get(variant) ?? 0;
        if (df > bestDf) {
          bestDf = df;
          bestGroupTerm = variant;
        }
      }
      if (bestDf === 0) continue;

      const idf = Math.log(1 + (index.totalDocs - bestDf + 0.5) / (bestDf + 0.5));

      // Compute weighted pseudo-tf across fields (BM25F style)
      let weightedTf = 0;
      const perFieldContrib: Record<IssueField, number> = { title: 0, labels: 0, body: 0, languages: 0 };

      for (const f of FIELDS) {
        let tf = 0;
        for (const variant of group) {
          const count = fieldFreqs[f].get(variant) ?? 0;
          if (count > 0) {
            tf += count;
            matchedTerms.add(variant);
          }
        }
        if (tf === 0) continue;

        const avgLen = index.avgFieldLens[f] || 1;
        const norm = 1 - bMap[f] + bMap[f] * (fieldLens[f] / avgLen);
        const contrib = (weights[f] * tf) / Math.max(0.01, norm);
        weightedTf += contrib;
        perFieldContrib[f] = contrib;
      }

      if (weightedTf > 0) {
        const termScore = idf * (weightedTf / (k1 + weightedTf));
        for (const f of FIELDS) {
          if (perFieldContrib[f] > 0) {
            fieldScores[f] += termScore * (perFieldContrib[f] / weightedTf);
          }
        }
      }
    }

    const totalScore = Number(
      (fieldScores.title + fieldScores.labels + fieldScores.body + fieldScores.languages).toFixed(6),
    );
    if (totalScore > 0) {
      results.push({
        issueId,
        score: totalScore,
        fieldScores: {
          title: Number(fieldScores.title.toFixed(6)),
          labels: Number(fieldScores.labels.toFixed(6)),
          body: Number(fieldScores.body.toFixed(6)),
          languages: Number(fieldScores.languages.toFixed(6)),
        },
        matchedTerms: [...matchedTerms].sort(),
      });
    }
  }

  results.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const ua = index.docs.get(a.issueId)?.updatedAt ?? 0;
    const ub = index.docs.get(b.issueId)?.updatedAt ?? 0;
    if (ub !== ua) return ub - ua;
    return a.issueId.localeCompare(b.issueId);
  });

  return results.slice(0, Math.max(0, limit));
}

# bm25-issue-ranker

Deterministic BM25F + TF-IDF hybrid issue-to-skill relevance ranker with per-field boosting, synonym expansion, and negative term exclusions.

## Exports

- `tokenizeText`
- `buildBm25fIndex`
- `parseQueryTerms`
- `rankIssuesBm25f`

## Testing

```bash
npx vitest run src/features/bm25-issue-ranker/model.test.ts
```

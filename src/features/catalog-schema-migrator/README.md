# catalog-schema-migrator

Streaming NDJSON/JSONL catalog validator and deterministic multi-hop schema migrator with canonical content hashing.

## Exports

- `canonicalJson`
- `canonicalContentHash`
- `resolveMigrationPath`
- `DEFAULT_CATALOG_MIGRATIONS`
- `migrateNdjsonCatalog`

## Testing

```bash
npx vitest run src/features/catalog-schema-migrator/model.test.ts
```

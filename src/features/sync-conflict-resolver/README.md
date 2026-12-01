# sync-conflict-resolver

Offline-first CRDT bookmark and note sync conflict resolver using Hybrid Logical Clocks (HLC).

## Exports

- `compareHlc`
- `tickHlc`
- `mergeBookmarkReplicas`

## Testing

```bash
npx vitest run src/features/sync-conflict-resolver/model.test.ts
```

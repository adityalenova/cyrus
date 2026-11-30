# issue-bounty-escrow

Tracks funded, locked, released, and refunded bounty escrow states for open-source issues.

## Exports

- `createIssueBountyEscrowEntry`
- `filterActive`
- `sortByScore`
- `archiveEntry`
- `summarizeIssueBountyEscrow`
- `searchIssueBountyEscrow`

## Testing

```bash
npx vitest run src/features/issue-bounty-escrow/model.test.ts
```

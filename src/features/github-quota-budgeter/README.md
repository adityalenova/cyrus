# github-quota-budgeter

Deterministic GitHub API primary/secondary quota budgeter with priority queuing, starvation aging, and seeded backoff.

## Exports

- `effectivePriorityScore`
- `computeDeterministicBackoffMs`
- `scheduleQuotaDispatch`

## Testing

```bash
npx vitest run src/features/github-quota-budgeter/model.test.ts
```

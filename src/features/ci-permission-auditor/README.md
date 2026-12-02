# ci-permission-auditor

Static GitHub Actions workflow auditor for least-privilege permissions, SHA pinning, and script-injection detection.

## Exports

- `isPinnedActionRef`
- `auditWorkflowPermissions`

## Testing

```bash
npx vitest run src/features/ci-permission-auditor/model.test.ts
```

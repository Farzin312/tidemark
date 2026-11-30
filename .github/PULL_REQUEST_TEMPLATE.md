## Summary

<!-- Describe what this PR changes and why. -->

## Linked Issue

<!-- Closes #... -->

## Schema & Migrations

- [ ] No database schema changes, OR forward migration(s) added under `packages/db/migrations/` with an upgrade & recovery path noted.

## Waypost & Verification Checklist

- [ ] `waypost graph --check-boundaries` passes (`violations=0`, `cycles=0`)
- [ ] `waypost verify --all` passes (`0` failures across typecheck, lint, unit tests, DB integration, AI evals, and Next.js build + secret scan)
- [ ] Only synthetic test data and fixtures are included (no real personal health records or secrets)

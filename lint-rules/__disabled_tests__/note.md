## Eslint plugin tests

These are disabled as Oxlint’s RuleTester doesn’t work well with Hermes.

Tests in `lint-rules/__tests__` run under Node’s own test runner instead of
Jest, with `pnpm test:lint-rules`, which `pnpm lint` runs first.

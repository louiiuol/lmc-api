# HTTP integration tests (Vitest)

Tests exercise the actual NestJS API, MySQL and Mailpit containers on the isolated GitHub Actions runner. No production credentials, test HTTP mocks or production deployments. A guard checks the CI database, database sync, production flag and mail transport before each suite. The API URL and Mailpit URL are fixed to loopback.

- `auth.spec.ts`: anonymous access, activation and login, role protection, password reset.
- `library.spec.ts`: administrator creates/edits a lesson and an authenticated user reads/downloads a PDF.
- `support/`: HTTP client, test account fixtures, Mailpit client, generated PDF fixture and CI environment guard.

`npm run test:integration` is executed by the GitHub Actions Docker workflow. It intentionally refuses execution outside the disposable CI stack. Existing Jest unit-test configuration is unchanged; Vitest is scoped to these integration tests. Suites run serially against the same temporary database, each with its own users.

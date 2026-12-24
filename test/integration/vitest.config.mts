import { defineConfig } from 'vitest/config';

export default defineConfig({
	test: {
		include: ['test/integration/**/*.spec.ts'],
		environment: 'node',
		// All suites share the same disposable MySQL/Mailpit instance.
		fileParallelism: false,
		testTimeout: 90_000,
		hookTimeout: 90_000,
		setupFiles: ['test/integration/support/ci-guard.ts'],
	},
});

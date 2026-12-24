import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

export function compose(args: string[], input?: string): string {
	const directory = process.env.RUNNER_TEMP;
	if (
		process.env.GITHUB_ACTIONS !== 'true' ||
		process.env.DATABASE_NAME !== 'lmc_ci' ||
		!directory
	) {
		throw new Error(
			'Integration tests require the disposable GitHub Actions lmc_ci stack.'
		);
	}
	return execFileSync(
		'docker',
		[
			'compose',
			'-p',
			'lmc-ci',
			'-f',
			'compose.prod.yaml',
			'-f',
			join(directory, 'lmc-ci.yaml'),
			...args,
		],
		{ encoding: 'utf8', input }
	);
}

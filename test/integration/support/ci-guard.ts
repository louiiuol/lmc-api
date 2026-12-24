import { beforeAll, expect } from 'vitest';
import { compose } from './compose';

beforeAll(() => {
	// Never allow these fixtures to target a developer's real DB or production.
	const target = JSON.parse(
		compose([
			'exec',
			'-T',
			'api',
			'node',
			'-e',
			'console.log(JSON.stringify({db:process.env.DATABASE_NAME,sync:process.env.DATABASE_SYNC,prod:process.env.PRODUCTION,mail:process.env.SMTP_HOST,provider:process.env.MAIL_PROVIDER}))',
		])
	);
	expect(target).toEqual({
		db: 'lmc_ci',
		sync: 'true',
		prod: 'false',
		mail: 'mailpit',
		provider: 'smtp',
	});
});

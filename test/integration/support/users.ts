import { expect } from 'vitest';
import { data, request } from './api';
import { waitForMailLink } from './mailpit';
import { compose } from './compose';

export const PASSWORD = 'TestPassword42!';

export interface UserProfile {
	uuid: string;
	email: string;
	role: 'USER' | 'ADMIN';
	subscribed: boolean;
	isActive: boolean;
	firstName: string | null;
}

interface AuthTokens {
	accessToken: string;
	refreshToken: string;
}

export async function signup(
	email: string,
	extra: Record<string, unknown> = {}
) {
	await request('/auth/register', {
		method: 'POST',
		status: 201,
		body: { email, password: PASSWORD, newsletter: false, ...extra },
	});
}

export async function activate(email: string) {
	const url = await waitForMailLink(
		email,
		'Bienvenue sur la méthode claire !',
		'/activate'
	);
	expect(url.origin).toBe('http://127.0.0.1:3333');
	expect(url.pathname).toMatch(/^\/api\/auth\/users\/[\w-]+\/activate$/);
	const response = await fetch(url, {
		redirect: 'manual',
		signal: AbortSignal.timeout(10_000),
	});
	expect(response.status).toBe(302);
}

export async function login(
	email: string,
	password = PASSWORD
): Promise<string> {
	const tokens = await data<AuthTokens>('/auth/login', {
		method: 'POST',
		body: { email, password },
	});
	expect(tokens.accessToken).toBeTypeOf('string');
	expect(tokens.refreshToken).toBeTypeOf('string');
	return tokens.accessToken;
}

export async function registerAndLogin(email: string): Promise<string> {
	await signup(email);
	await activate(email);
	return login(email);
}

export async function createAdmin(): Promise<string> {
	const email = 'ci-library-admin@example.test';
	await signup(email);
	await activate(email);
	// Restricted to one synthetic account in the disposable CI database.
	const changed = compose(
		[
			'exec',
			'-T',
			'mysql',
			'sh',
			'-ec',
			'test "$MYSQL_DATABASE" = lmc_ci; MYSQL_PWD="$MYSQL_PASSWORD" mysql -u "$MYSQL_USER" "$MYSQL_DATABASE" -N -B',
		],
		"UPDATE users SET role='ADMIN' WHERE email='ci-library-admin@example.test'; SELECT ROW_COUNT();\n"
	);
	expect(changed.trim()).toBe('1');
	const token = await login(email);
	expect((await data<UserProfile>('/me', { token })).role).toBe('ADMIN');
	return token;
}

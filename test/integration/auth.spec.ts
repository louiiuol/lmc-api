import { describe, expect, it } from 'vitest';
import { data, request } from './support/api';
import {
	activate,
	login,
	PASSWORD,
	registerAndLogin,
	signup,
	type UserProfile,
} from './support/users';
import { waitForMailLink } from './support/mailpit';

describe('Authentication and authorization', () => {
	it('rejects anonymous requests to private resources', async () => {
		for (const path of [
			'/me',
			'/admin/export-emails',
			'/courses/1/files/script',
			'/courses/1/files/script/download',
		]) {
			await request(path, { status: 401 });
		}
	});

	it('requires account activation and prevents privilege escalation', async () => {
		const email = 'ci-auth-user@example.test';
		await signup(email, { role: 'ADMIN', isActive: true, subscribed: true });
		await request('/auth/login', {
			method: 'POST',
			status: 403,
			body: { email, password: PASSWORD },
		});

		await activate(email);
		await request('/auth/login', {
			method: 'POST',
			status: 401,
			body: { email, password: 'IncorrectPassword42!' },
		});

		const token = await login(email);
		const profile = await data<UserProfile>('/me', { token });
		expect(profile).toMatchObject({
			email,
			role: 'USER',
			subscribed: false,
			isActive: true,
		});
		expect(profile).not.toHaveProperty('password');
		expect(profile).not.toHaveProperty('refreshToken');

		await request('/me', {
			method: 'PATCH',
			token,
			body: { firstName: 'CI', role: 'ADMIN', subscribed: true },
		});
		expect(await data<UserProfile>('/me', { token })).toMatchObject({
			firstName: 'CI',
			role: 'USER',
			subscribed: false,
		});

		await request('/admin/export-emails', { token, status: 403 });
		await request('/admin/courses/reorder', {
			method: 'PUT',
			token,
			body: { newOrder: [] },
			status: 403,
		});
		await request('/admin/courses', {
			method: 'POST',
			token,
			body: { color: '#123456' },
			status: 403,
		});
	});

	it('resets the password only once with a valid emailed token', async () => {
		const email = 'ci-reset@example.test';
		const newPassword = 'NewTestPassword43!';
		await registerAndLogin(email);
		await request('/forgot-password', { method: 'POST', body: { email } });

		const link = await waitForMailLink(
			email,
			'Réinitialisez votre mot de passe',
			'reset-password'
		);
		expect(link.origin).toBe('http://localhost:4201');
		const uuid = link.searchParams.get('user');
		const token = link.searchParams.get('token');
		expect(uuid).toMatch(/^[\w-]+$/);
		if (!token) throw new Error('Reset link must contain a token');

		const route = '/users/' + uuid + '/reset-password';
		const parts = token.split('.');
		expect(parts).toHaveLength(3);
		parts[2] = (parts[2][0] === 'A' ? 'B' : 'A') + parts[2].slice(1);
		await request(route, {
			method: 'PUT',
			status: 403,
			body: { token: parts.join('.'), password: newPassword },
		});

		await request(route, {
			method: 'PUT',
			body: { token, password: newPassword },
		});
		await request('/auth/login', {
			method: 'POST',
			status: 401,
			body: { email, password: PASSWORD },
		});
		await login(email, newPassword);

		await request(route, {
			method: 'PUT',
			status: 403,
			body: { token, password: PASSWORD },
		});
	});
});

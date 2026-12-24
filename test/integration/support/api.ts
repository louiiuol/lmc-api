import { expect } from 'vitest';

export const API_URL = 'http://127.0.0.1:3333/api';

type RequestOptions = {
	method?: 'GET' | 'POST' | 'PUT' | 'PATCH';
	token?: string;
	body?: unknown;
	form?: FormData;
	status?: number;
};

export async function request(
	path: string,
	{ method = 'GET', token, body, form, status = 200 }: RequestOptions = {}
): Promise<Response> {
	const headers = new Headers();
	if (token) headers.set('Authorization', 'Bearer ' + token);
	if (body !== undefined) headers.set('Content-Type', 'application/json');
	const response = await fetch(API_URL + path, {
		method,
		headers,
		body: form ?? (body === undefined ? undefined : JSON.stringify(body)),
		redirect: 'manual',
		signal: AbortSignal.timeout(10_000),
	});
	expect(response.status, method + ' ' + path).toBe(status);
	return response;
}

export async function data<T>(
	path: string,
	options?: RequestOptions
): Promise<T> {
	const response = await request(path, options);
	return (await response.json()).data as T;
}

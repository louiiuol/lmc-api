import { expect } from 'vitest';
import { setTimeout as delay } from 'node:timers/promises';

const MAILPIT_URL = 'http://127.0.0.1:8025';

interface MailMessage {
	ID: string;
	Subject: string;
	To?: { Address: string }[];
}

function decodeEntities(value: string) {
	const entities: Record<string, string> = {
		'&amp;': '&',
		'&quot;': '"',
		'&apos;': "'",
		'&#39;': "'",
		'&#x27;': "'",
		'&#x3d;': '=',
		'&#61;': '=',
	};
	return value.replace(
		/&(?:amp|quot|apos|#39|#x27|#x3D|#61);/gi,
		entity => entities[entity.toLowerCase()] ?? entity
	);
}

export async function waitForMailLink(
	email: string,
	subject: string,
	route: string
): Promise<URL> {
	for (let attempt = 0; attempt < 30; attempt++) {
		const response = await fetch(MAILPIT_URL + '/api/v1/messages', {
			signal: AbortSignal.timeout(5000),
		});
		expect(response.ok, 'Mailpit message list').toBe(true);
		const { messages }: { messages?: MailMessage[] } = await response.json();
		const message = messages?.find(
			m => m.Subject === subject && m.To?.some(to => to.Address === email)
		);
		if (message) {
			const detail = await fetch(
				MAILPIT_URL + '/api/v1/message/' + encodeURIComponent(message.ID),
				{ signal: AbortSignal.timeout(5000) }
			);
			expect(detail.ok, 'Mailpit message details').toBe(true);
			const { HTML }: { HTML: string } = await detail.json();
			const links = [...HTML.matchAll(/href=["']([^"']+)["']/gi)].map(match =>
				decodeEntities(match[1])
			);
			const link = links.find(
				url => url.includes(route) && url.includes('token=')
			);
			if (!link)
				throw new Error('Expected tokenized link in the captured email.');
			return new URL(link);
		}
		await delay(500);
	}
	throw new Error('Expected email did not arrive in Mailpit: ' + subject);
}

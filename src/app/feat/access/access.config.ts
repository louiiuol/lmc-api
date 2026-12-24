import { environment } from 'src/app/environment';

export const FREEMIUM_ENABLED = environment.FREEMIUM_MODE === 'test';
export const FREE_LESSONS = Number(environment.FREEMIUM_FREE_LESSONS || '3');
export const PRICE_CENTS = Number(environment.FREEMIUM_PRICE_CENTS || '5000');
export const ACCESS_MONTHS = Number(environment.FREEMIUM_ACCESS_MONTHS || '12');

// This branch deliberately cannot enable payments or change access in production.
if (FREEMIUM_ENABLED) {
	if (
		environment.PRODUCTION !== 'false' ||
		!/^sk_test_/.test(environment.STRIPE_SECRET_KEY || '') ||
		!/^whsec_/.test(environment.STRIPE_WEBHOOK_SECRET || '') ||
		!Number.isSafeInteger(FREE_LESSONS) || FREE_LESSONS < 0 ||
		!Number.isSafeInteger(PRICE_CENTS) || PRICE_CENTS < 50 || PRICE_CENTS > 99999999 ||
		!Number.isSafeInteger(ACCESS_MONTHS) || ACCESS_MONTHS < 1 || ACCESS_MONTHS > 36
	) {
		throw new Error('Invalid freemium test configuration (test mode only)');
	}
}

export function addAccessMonths(date: Date, months: number): Date {
	// Calendar months in UTC, clamped to the last day of the destination month.
	const result = new Date(date);
	const day = result.getUTCDate();
	result.setUTCDate(1);
	result.setUTCMonth(result.getUTCMonth() + months);
	const lastDay = new Date(Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)).getUTCDate();
	result.setUTCDate(Math.min(day, lastDay));
	return result;
}

import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { User, UserRole } from '@feat/users/types';
import { DataSource, IsNull, MoreThan, Not, Repository } from 'typeorm';
import Stripe = require('stripe');
import { environment } from 'src/app/environment';
import { ACCESS_MONTHS, addAccessMonths, FREE_LESSONS, FREEMIUM_ENABLED, PRICE_CENTS } from './access.config';
import { AccessPurchase } from './purchase.entity';

@Injectable()
export class AccessService {
	private readonly stripe = FREEMIUM_ENABLED
		? new Stripe(environment.STRIPE_SECRET_KEY, { timeout: 10000, maxNetworkRetries: 1 })
		: null;

	constructor(
		private readonly dataSource: DataSource,
		@InjectRepository(User) private readonly users: Repository<User>,
		@InjectRepository(AccessPurchase) private readonly purchases: Repository<AccessPurchase>
	) {}

	private async currentUser(uuid: string, repository = this.users, lock = false) {
		const user = await repository.findOne({
			where: { uuid },
			...(lock ? { lock: { mode: 'pessimistic_write' as const } } : {}),
		});
		if (!user?.isActive || user.closed) {
			throw new ForbiddenException('Compte inactif');
		}
		return user;
	}

	private async latestPurchase(uuid: string, repository = this.purchases) {
		return repository.findOne({
			where: { userUuid: uuid, validUntil: Not(IsNull()) },
			order: { validUntil: 'DESC' },
		});
	}

	async status(uuid: string) {
		const user = await this.currentUser(uuid);
		const purchase = FREEMIUM_ENABLED ? await this.latestPurchase(uuid) : null;
		const expiresAt = purchase?.validUntil ?? null;
		return {
			enabled: FREEMIUM_ENABLED,
			testMode: FREEMIUM_ENABLED,
			freeLessons: FREE_LESSONS,
			priceCents: PRICE_CENTS,
			accessMonths: ACCESS_MONTHS,
			currency: 'eur',
			fullAccess: !FREEMIUM_ENABLED || user.role === UserRole.ADMIN || user.subscribed ||
				(!!expiresAt && expiresAt.getTime() > Date.now()),
			expiresAt,
		};
	}

	// All content routes call this before reading files or creating a ZIP.
	async assertLessonAccess(uuid: string, zeroBasedOrder: number) {
		if (!Number.isSafeInteger(zeroBasedOrder) || zeroBasedOrder < 0) {
			throw new BadRequestException('Index de leçon invalide');
		}
		if (!FREEMIUM_ENABLED) return;
		const rights = await this.status(uuid);
		if (zeroBasedOrder >= rights.freeLessons && !rights.fullAccess) {
			throw new ForbiddenException('Cette leçon nécessite un pass annuel');
		}
	}

	async createCheckout(uuid: string) {
		if (!this.stripe) throw new NotFoundException('Paiement non disponible');
		const stripe = this.stripe;
		// Serialize checkout creation and fulfillment per account. Reuse an open
		// session instead of making a second payment link on repeated clicks.
		return this.dataSource.transaction(async manager => {
			const user = await this.currentUser(uuid, manager.getRepository(User), true);
			const purchases = manager.getRepository(AccessPurchase);
			const latest = await this.latestPurchase(uuid, purchases);
			if (user.role === UserRole.ADMIN || user.subscribed ||
				(latest?.validUntil && latest.validUntil.getTime() > Date.now())) {
				throw new ForbiddenException('Votre accès complet est déjà actif');
			}
			const pending = await purchases.findOne({
				where: {
					userUuid: uuid,
					paidAt: IsNull(),
					checkoutExpiresAt: MoreThan(new Date()),
				},
				order: { checkoutExpiresAt: 'DESC' },
			});
			if (pending?.checkoutUrl) return { url: pending.checkoutUrl };

			// WEB_UI_URL is server configuration, never supplied by the caller.
			const callback = new URL(environment.WEB_UI_URL);
			const hashRouting = !!callback.hash;
			const returnUrl = (result: string) => {
				const url = new URL(callback);
				if (hashRouting) {
					url.hash = '/app/dashboard?payment=' + result;
				} else {
					url.pathname = url.pathname.replace(/\/?$/, '/') + 'app/dashboard';
					url.searchParams.set('payment', result);
				}
				return url.toString();
			};

			const checkout = await stripe.checkout.sessions.create({
				mode: 'payment',
				allowed_payment_method_types: ['card'],
				client_reference_id: uuid,
				customer_email: user.email,
				metadata: { lmc_user_uuid: uuid, lmc_access: 'test' },
				line_items: [{
					price_data: {
						currency: 'eur',
						unit_amount: PRICE_CENTS,
						product_data: { name: `La Méthode Claire · Pass ${ACCESS_MONTHS} mois (TEST)` },
					},
					quantity: 1,
				}],
				success_url: returnUrl('success'),
				cancel_url: returnUrl('cancelled'),
			});
			if (checkout.livemode || !checkout.url || checkout.mode !== 'payment') {
				throw new BadRequestException('Session Stripe de test invalide');
			}
			await purchases.insert({
				sessionId: checkout.id,
				userUuid: uuid,
				amountCents: PRICE_CENTS,
				accessMonths: ACCESS_MONTHS,
				currency: 'eur',
				checkoutUrl: checkout.url,
				checkoutExpiresAt: new Date(checkout.expires_at * 1000),
				paidAt: null,
				validUntil: null,
				paymentIntentId: null,
			});
			return { url: checkout.url };
		});
	}

	async handleWebhook(rawBody: Buffer, signature: string) {
		if (!this.stripe) throw new NotFoundException('Paiement non disponible');
		if (!rawBody || !signature) throw new BadRequestException('Signature Stripe manquante');
		let event: Stripe.Event;
		try {
			event = this.stripe.webhooks.constructEvent(rawBody, signature, environment.STRIPE_WEBHOOK_SECRET);
		} catch {
			throw new BadRequestException('Signature Stripe invalide');
		}
		if (event.livemode) throw new BadRequestException('Événement Stripe live interdit');
		if (event.type !== 'checkout.session.completed' &&
			event.type !== 'checkout.session.async_payment_succeeded') return { received: true };

		const session = event.data.object;
		if (session.livemode || session.mode !== 'payment' || session.payment_status !== 'paid') {
			return { received: true };
		}
		// A signed event can only fulfill a session created by this application.
		const existing = await this.purchases.findOneBy({ sessionId: session.id });
		if (!existing) return { received: true };
		await this.dataSource.transaction(async manager => {
			const users = manager.getRepository(User);
			const purchases = manager.getRepository(AccessPurchase);
			// Lock order is always user then purchase, including checkout creation.
			const user = await users.findOne({
				where: { uuid: existing.userUuid },
				lock: { mode: 'pessimistic_write' },
			});
			if (!user) throw new BadRequestException('Compte du paiement introuvable');
			const purchase = await purchases.findOne({
				where: { sessionId: session.id },
				lock: { mode: 'pessimistic_write' },
			});
			if (!purchase || purchase.paidAt) return;
			if (
				session.client_reference_id !== purchase.userUuid ||
				session.metadata?.lmc_user_uuid !== purchase.userUuid ||
				session.metadata?.lmc_access !== 'test' ||
				session.amount_total !== purchase.amountCents ||
				session.currency !== purchase.currency ||
				typeof session.payment_intent !== 'string'
			) {
				throw new BadRequestException('Paiement Stripe incohérent');
			}
			const paidAt = new Date(event.created * 1000);
			const latest = await this.latestPurchase(purchase.userUuid, purchases);
			const from = latest?.validUntil && latest.validUntil > paidAt ? latest.validUntil : paidAt;
			purchase.paymentIntentId = session.payment_intent;
			purchase.paidAt = paidAt;
			purchase.validUntil = addAccessMonths(from, purchase.accessMonths);
			purchase.checkoutUrl = null;
			await purchases.save(purchase);
		});
		return { received: true };
	}
}

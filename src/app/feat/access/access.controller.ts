import { Headers, Header, Req, RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import { CurrentUser } from '@shared/decorators/current-user.decorator';
import { Controller, Get, Post } from '@shared/decorators/rest';
import { UserAuth } from '@feat/users/types';
import { AccessService } from './access.service';

@Controller({ path: 'access', name: 'Accès à la méthode (test)' })
export class AccessController {
	constructor(private readonly access: AccessService) {}

	@Get({ description: 'Droits de lecture et offre actuelle', restriction: 'user' })
	@Header('Cache-Control', 'private, no-store')
	status(@CurrentUser() user: UserAuth) {
		return this.access.status(user.uuid);
	}

	@Post({ path: 'checkout', description: 'Créer une session Stripe de test', restriction: 'user', code: 200 })
	@Header('Cache-Control', 'private, no-store')
	checkout(@CurrentUser() user: UserAuth) {
		return this.access.createCheckout(user.uuid);
	}

	@Post({ path: 'webhook', description: 'Webhook Stripe signé', code: 200 })
	webhook(@Req() req: RawBodyRequest<Request>, @Headers('stripe-signature') signature: string) {
		return this.access.handleWebhook(req.rawBody, signature);
	}
}

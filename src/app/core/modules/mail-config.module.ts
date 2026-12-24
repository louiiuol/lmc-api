import { MailerModule } from '@nestjs-modules/mailer';
import { HandlebarsAdapter } from '@nestjs-modules/mailer/dist/adapters/handlebars.adapter';
import { Module } from '@nestjs/common';
import { join } from 'path';
import { environment } from 'src/app/environment';
import { createBrevoTransport } from './brevo.transport';

@Module({
	imports: [
		MailerModule.forRoot({
			transport: environment.MAIL_PROVIDER === 'brevo'
				? createBrevoTransport(
						environment.BREVO_API_KEY,
						environment.MAIL_FROM,
						environment.MAIL_REPLY_TO
					)
				: {
						host: environment.SMTP_HOST,
						port: Number(environment.SMTP_PORT),
						auth: {
							user: environment.SMTP_EMAIL,
							pass: environment.SMTP_PASS,
						},
					},
			defaults: {
				from: environment.MAIL_FROM || environment.SMTP_EMAIL,
			},
			template: {
				dir: join(__dirname, '../../../templates'),
				adapter: new HandlebarsAdapter(
					{},
					{
						inlineCssOptions: {
							loadRemoteStylesheets: environment.PRODUCTION !== 'false',
						},
					}
				),
				options: {
					strict: true,
				},
			},
		}),
	],
	exports: [MailerModule],
})
export class MailConfigModule {}

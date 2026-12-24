import type { Transport } from 'nodemailer';

export function createBrevoTransport(
  apiKey: string,
  sender: string,
  replyTo: string
): Transport {
  if (!apiKey || !sender || !replyTo) {
    throw new Error('Brevo configuration incomplete');
  }

  return {
    name: 'brevo-http',
    version: '1.0',
    send(mail, callback) {
      const send = async () => {
        const { to, subject, html } = mail.data;
        if (typeof to !== 'string' || typeof html !== 'string' || !subject) {
          throw new Error('Invalid email payload');
        }

        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 15000);
        try {
          const response = await fetch('https://api.brevo.com/v3/smtp/email', {
            method: 'POST',
            headers: {
              'api-key': apiKey,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              sender: { name: 'La Méthode Claire', email: sender },
              replyTo: { email: replyTo },
              to: [{ email: to }],
              subject,
              htmlContent: html,
            }),
            signal: controller.signal,
          });
          if (!response.ok) {
            throw new Error(`Brevo HTTP ${response.status}`);
          }
          return await response.json();
        } finally {
          clearTimeout(timeout);
        }
      };
      send().then(
        info => callback(null, info),
        error => callback(error, undefined)
      );
    },
  };
}
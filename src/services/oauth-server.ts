import express from 'express';
import { Telegraf } from 'telegraf';
import { config } from '../config/index.js';
import { handleOAuthCallback } from './auth.service.js';

/**
 * Start the OAuth callback HTTP server.
 * Google redirects here after the user authorizes, with ?code=...&state=<telegramUserId>.
 * We exchange the code for tokens, persist them, and optionally DM the user confirmation.
 */
export function startOAuthServer(bot: Telegraf): void {
  const app = express();

  app.get('/', (_req, res) => {
    res.type('text/plain').send('TG-Calendar OAuth server is running.');
  });

  app.get('/oauth/callback', async (req, res) => {
    const code = req.query.code as string | undefined;
    const state = req.query.state as string | undefined;
    const errorParam = req.query.error as string | undefined;

    if (errorParam) {
      res.status(400).send(renderErrorPage(`Авторизація скасована: ${errorParam}`));
      return;
    }

    if (!code || !state) {
      res.status(400).send(renderErrorPage('Відсутній code або state у запиті.'));
      return;
    }

    const result = await handleOAuthCallback(code, state);

    if (!result.success || !result.record) {
      res.status(500).send(renderErrorPage(result.error || 'Не вдалося обміняти код на токен.'));
      return;
    }

    // Notify the user in Telegram that they're now connected
    const telegramUserId = result.record.telegramUserId;
    const emailLine = result.record.email ? `\n\n📧 Google акаунт: ${result.record.email}` : '';
    try {
      await bot.telegram.sendMessage(
        telegramUserId,
        `✅ Google акаунт підключено!${emailLine}\n\nТепер можеш створювати події та завдання. Спробуй: "завтра о 10 зустріч з клієнтом" або "додай завдання купити молоко".`
      );
    } catch (error) {
      console.warn('Failed to notify user in Telegram:', error);
    }

    res.send(renderSuccessPage(result.record.email));
  });

  app.listen(config.google.oauthServerPort, () => {
    console.log(`🔐 OAuth callback server on port ${config.google.oauthServerPort}`);
    console.log(`   Redirect URI: ${config.google.redirectUri}`);
  });
}

function renderSuccessPage(email?: string): string {
  return `<!DOCTYPE html>
<html lang="uk"><head><meta charset="utf-8"><title>Успіх — TG Calendar</title>
<style>
body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:#0f172a;color:#e2e8f0;min-height:100vh;display:flex;align-items:center;justify-content:center;margin:0}
.card{background:#1e293b;padding:40px;border-radius:16px;max-width:420px;text-align:center;box-shadow:0 20px 60px rgba(0,0,0,.4)}
h1{margin:0 0 12px;font-size:24px}
.email{color:#94a3b8;font-size:14px;margin-top:12px}
.ok{color:#22c55e;font-size:48px;margin-bottom:16px}
p{line-height:1.6;color:#cbd5e1}
</style></head><body>
<div class="card">
<div class="ok">✅</div>
<h1>Готово!</h1>
<p>Акаунт успішно підключено до TG-Calendar бота.</p>
${email ? `<div class="email">${email}</div>` : ''}
<p style="margin-top:24px;font-size:14px">Повертайся в Telegram — можеш закрити цю вкладку.</p>
</div></body></html>`;
}

function renderErrorPage(message: string): string {
  return `<!DOCTYPE html>
<html lang="uk"><head><meta charset="utf-8"><title>Помилка — TG Calendar</title>
<style>
body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:#0f172a;color:#e2e8f0;min-height:100vh;display:flex;align-items:center;justify-content:center;margin:0}
.card{background:#1e293b;padding:40px;border-radius:16px;max-width:420px;text-align:center;box-shadow:0 20px 60px rgba(0,0,0,.4)}
h1{margin:0 0 12px;font-size:24px;color:#ef4444}
p{line-height:1.6;color:#cbd5e1}
.err{color:#ef4444;font-size:48px;margin-bottom:16px}
</style></head><body>
<div class="card">
<div class="err">❌</div>
<h1>Помилка авторизації</h1>
<p>${escapeHtml(message)}</p>
<p style="font-size:14px;margin-top:24px">Повернись у Telegram і спробуй /start ще раз.</p>
</div></body></html>`;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!));
}

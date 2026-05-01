/**
 * Standalone token generator.
 * Run: node scripts/get-tokens.mjs
 * Opens browser → you authorize → tokens saved to data/tokens.json automatically.
 */
import { OAuth2Client } from 'google-auth-library';
import http from 'http';
import { exec } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Load .env manually
const envPath = path.resolve(__dirname, '../.env');
const envContent = fs.readFileSync(envPath, 'utf8');
for (const line of envContent.split('\n')) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) continue;
  const [key, ...rest] = trimmed.split('=');
  if (key && rest.length > 0) process.env[key.trim()] = rest.join('=').trim();
}

const CLIENT_ID     = process.env.GOOGLE_CLIENT_ID;
const CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET;
const REDIRECT_URI  = 'http://localhost:3002/oauth/callback';
const TOKEN_FILE    = path.resolve(__dirname, '../data/tokens.json');
const TELEGRAM_USER_ID = 472299850;

const SCOPES = [
  'https://www.googleapis.com/auth/calendar',
  'https://www.googleapis.com/auth/tasks',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile',
];

if (!CLIENT_ID || !CLIENT_SECRET) {
  console.error('❌ GOOGLE_CLIENT_ID або GOOGLE_CLIENT_SECRET не знайдено в .env');
  process.exit(1);
}

const client = new OAuth2Client(CLIENT_ID, CLIENT_SECRET, REDIRECT_URI);

const authUrl = client.generateAuthUrl({
  access_type: 'offline',
  prompt: 'consent',
  scope: SCOPES,
});

console.log('\n🚀 TG-Calendar — отримання токенів\n');
console.log('Client ID:', CLIENT_ID.slice(0, 20) + '...');
console.log('\n⏳ Відкриваю браузер...');
console.log('\n📋 URL (якщо браузер не відкрився, скопіюй вручну):');
console.log(authUrl + '\n');

// Open browser on macOS
exec(`open "${authUrl}"`, (err) => {
  if (err) console.log('⚠️  Не вдалось відкрити браузер автоматично — відкрий URL вручну');
});

// Local server to catch callback
const server = http.createServer(async (req, res) => {
  if (!req.url?.startsWith('/oauth/callback')) {
    res.end('Waiting...');
    return;
  }

  const urlObj = new URL(req.url, 'http://localhost:3000');
  const code  = urlObj.searchParams.get('code');
  const error = urlObj.searchParams.get('error');

  if (error) {
    const html = `<h2>❌ Google повернув помилку: <code>${error}</code></h2>
<p>Перевір налаштування OAuth consent screen в Google Cloud Console.</p>`;
    res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
    console.error('\n❌ Google error:', error);
    server.close();
    return;
  }

  if (!code) {
    res.end('No code');
    server.close();
    return;
  }

  try {
    console.log('✅ Код отримано, обмінюю на токени...');
    const { tokens } = await client.getToken(code);

    const dir = path.dirname(TOKEN_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

    const record = [
      {
        telegramUserId: TELEGRAM_USER_ID,
        email: 'den.repryntsev@gmail.com',
        name: 'Denys',
        tokens,
        authorizedAt: new Date().toISOString(),
      },
    ];

    fs.writeFileSync(TOKEN_FILE, JSON.stringify(record, null, 2), { mode: 0o600 });

    const html = `<html><head><meta charset="utf-8"></head><body>
<h2>✅ Авторизація успішна!</h2>
<p>Токени збережено. Можна закрити цю вкладку і запустити бота.</p>
</body></html>`;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);

    console.log('\n✅ Токени збережено в', TOKEN_FILE);
    if (tokens.refresh_token) {
      console.log('🔑 Refresh token:', tokens.refresh_token.slice(0, 30) + '...');
    } else {
      console.log('⚠️  Refresh token відсутній — можливо вже був виданий раніше');
      console.log('   Якщо бот не працює, зайди в myaccount.google.com/permissions,');
      console.log('   відкличи доступ TG-Calendar і запусти скрипт знову.');
    }
    console.log('\n🚀 Тепер запускай: npm run dev\n');

    server.close();
  } catch (err) {
    console.error('\n❌ Помилка обміну токенів:', err.message);
    const html = `<h2>❌ Помилка: ${err.message}</h2>`;
    res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
    server.close();
  }
});

server.listen(3002, () => {
  console.log('👂 Слухаю на http://localhost:3002/oauth/callback ...\n');
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error('❌ Порт 3002 вже зайнятий — перевір чи є інший процес на цьому порті');
  } else {
    console.error('Server error:', err);
  }
  process.exit(1);
});

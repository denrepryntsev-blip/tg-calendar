# 🗓 TG-Calendar — AI Calendar Assistant

Telegram-бот, який керує твоїм **Google Calendar** і **Google Tasks** голосом або текстом українською мовою. Використовує OpenAI Whisper для розпізнавання мови та GPT-4o для розуміння природної мови.

> 📺 Детальне відео з налаштуванням: [посилання на YouTube]

---

## ✨ Можливості

| Функція | Опис |
|---------|------|
| 🎤 Голосові повідомлення | Надсилай войс — бот розпізнає і виконає |
| 📅 Створення подій | "Зустріч завтра о 10" → подія в Calendar |
| ✅ Google Tasks | "Нагадай купити хліб" → задача в Tasks |
| 🔍 Перегляд подій | За датою, пошуком або майбутні |
| 🕐 Вільний час | "Коли я вільний завтра?" → список слотів |
| ✏️ Редагування | Зміна назви, часу, опису прямо з Telegram |
| 🔁 Повторювані події | Щотижня, щомісяця, щодня |
| 🏷 Автотеги | #Meeting, #Deadline, #SaaS і т.д. |
| 👥 Мультиюзер | Кожен підключає свій Google акаунт через OAuth |

---

## 🛠 Tech Stack

- **Runtime:** Node.js 18+, TypeScript
- **Bot:** Telegraf
- **AI:** OpenAI Whisper (STT) + GPT-4o (розуміння тексту)
- **Google:** Calendar API v3 + Tasks API v1 (OAuth 2.0)
- **Audio:** FFmpeg

---

## 📁 Структура проєкту

```
src/
├── index.ts                    # Entry point
├── config/index.ts             # Конфіг та валідація env
├── types/index.ts              # TypeScript типи
├── services/
│   ├── ai.service.ts           # Whisper + GPT-4o
│   ├── auth.service.ts         # OAuth 2.0 токени
│   ├── calendar.service.ts     # Google Calendar CRUD
│   ├── tasks.service.ts        # Google Tasks CRUD
│   ├── oauth-server.ts         # Express OAuth callback
│   └── voice.service.ts        # Обробка аудіо
└── bot/
    └── handlers.ts             # Всі Telegram handlers

scripts/
└── get-tokens.mjs              # Утиліта для генерації OAuth токенів
```

---

## 🚀 Налаштування (покроково)

### Крок 1 — Клонування та залежності

```bash
git clone https://github.com/YOUR_USERNAME/tg-calendar.git
cd tg-calendar
npm install
```

### Крок 2 — FFmpeg

FFmpeg потрібен для конвертації голосових повідомлень з OGG/OPUS у MP3.

```bash
# macOS
brew install ffmpeg

# Ubuntu/Debian
sudo apt install ffmpeg

# Windows — завантаж з ffmpeg.org та додай до PATH
```

Перевірка:
```bash
ffmpeg -version
```

---

### Крок 3 — Telegram Bot

1. Відкрий [@BotFather](https://t.me/BotFather)
2. Виконай `/newbot` → дай ім'я → отримай токен
3. Збережи токен — він піде в `TELEGRAM_BOT_TOKEN`

---

### Крок 4 — OpenAI API

1. Зайди на [platform.openai.com](https://platform.openai.com/api-keys)
2. **Create new secret key**
3. Потрібен доступ до `whisper-1` та `gpt-4o`

---

### Крок 5 — Google Cloud (найскладніший крок)

#### 5.1 Створи проєкт

1. Відкрий [console.cloud.google.com](https://console.cloud.google.com)
2. Вгорі: **Select a project → New Project**
3. Назви як завгодно, натисни **Create**

#### 5.2 Увімкни API

**APIs & Services → Library** → знайди і увімкни:
- ✅ **Google Calendar API**
- ✅ **Google Tasks API**

#### 5.3 OAuth Consent Screen

**APIs & Services → OAuth consent screen** (або **Google Auth Platform → Branding**):

1. **User Type:** External → Create
2. **App name:** будь-яке (наприклад `TG-Calendar Bot`)
3. **User support email:** твій email
4. **Developer contact:** твій email
5. Натисни **Save and Continue** на всіх кроках

Потім:
- **Audience** → Publishing status: залиш **Testing**
- **Audience** → Test users → **Add users** → додай свій Gmail

Потім:
- **Data Access** → **Add or remove scopes** → додай:
  ```
  https://www.googleapis.com/auth/calendar
  https://www.googleapis.com/auth/tasks
  https://www.googleapis.com/auth/userinfo.email
  https://www.googleapis.com/auth/userinfo.profile
  ```

#### 5.4 Створи OAuth Client

**Clients → Create client** (або Credentials → Create Credentials → OAuth client ID):

- **Application type:** Web application
- **Name:** TG-Calendar Bot
- **Authorized redirect URIs:** додай обидва:
  ```
  http://localhost:3002/oauth/callback
  http://localhost:3000/oauth/callback
  ```
- Натисни **Save**

Отримаєш **Client ID** та **Client Secret** — зберігай їх.

> ⚠️ Зміни в redirect URIs застосовуються до 5 хвилин.

---

### Крок 6 — Конфігурація `.env`

```bash
cp .env.example .env
```

Заповни `.env`:

```env
# Telegram
TELEGRAM_BOT_TOKEN=8081858353:AAH...

# OpenAI
OPENAI_API_KEY=sk-proj-...
OPENAI_WHISPER_MODEL=whisper-1
OPENAI_GPT_MODEL=gpt-4o

# Google OAuth (з кроку 5.4)
GOOGLE_CLIENT_ID=987353726814-xxxx.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=GOCSPX-xxxx
GOOGLE_REDIRECT_URI=http://localhost:3000/oauth/callback
OAUTH_SERVER_PORT=3000

# Зберігання токенів
TOKEN_STORE_PATH=./data/tokens.json

# Налаштування
TIMEZONE=Europe/Kyiv
DEFAULT_EVENT_DURATION_MINUTES=60

# Дозволені Telegram user ID (залиш порожнім = всі)
# Знайти свій ID: @userinfobot в Telegram
ALLOWED_USER_IDS=123456789
```

> 💡 Свій Telegram User ID можна дізнатись у бота [@userinfobot](https://t.me/userinfobot)

---

### Крок 7 — Авторизація Google

Замість ручного OAuth flow є зручний скрипт. Він відкриє браузер, ти авторизуєшся, токени збережуться автоматично.

> ⚠️ Перед запуском переконайся що порт 3002 вільний

```bash
node scripts/get-tokens.mjs
```

Що відбудеться:
1. Відкриється браузер з Google авторизацією
2. Якщо побачиш **"Додаток не перевірено"** → натисни **"Додаткові параметри"** → **"Перейти до TG-Calendar Bot (небезпечно)"** — це нормально для особистого використання
3. Дозволь доступ до Calendar та Tasks
4. В терміналі: `✅ Токени збережено`

Токени зберігаються в `data/tokens.json` і автоматично оновлюються.

> ⚠️ Якщо порт 3002 зайнятий — спочатку зупини інші процеси, або поміняй порт в скрипті та додай його в Cloud Console.

---

### Крок 8 — Запуск

```bash
# Development (hot reload)
npm run dev

# Production
npm run build
npm start
```

Напиши `/start` боту в Telegram — він підтвердить авторизацію і покаже меню.

---

### Крок 9 — Постійна робота у фоні (PM2) 🔄

> ⚠️ Якщо запускати бот через `npm run dev` або `npm start` у терміналі — він зупиниться коли термінал закриється. Щоб бот працював **завжди**, використовуй PM2.

**PM2** — менеджер процесів для Node.js. Він тримає бот запущеним у фоні, автоматично перезапускає при падінні і стартує після перезавантаження комп'ютера.

#### Встановлення та запуск

```bash
# 1. Встанови PM2 глобально
npm install -g pm2

# 2. Збери проєкт
npm run build

# 3. Запусти бот через PM2
pm2 start dist/index.js --name "tg-calendar"

# 4. Збережи список процесів
pm2 save

# 5. Налаштуй автозапуск при старті системи
pm2 startup
```

> 💡 Після команди `pm2 startup` скопіюй та виконай команду яку вона видасть (починається з `sudo env PATH=...`)

#### Корисні команди

| Команда | Дія |
|---------|-----|
| `pm2 status` | Переглянути статус бота |
| `pm2 logs tg-calendar` | Переглянути логи |
| `pm2 restart tg-calendar` | Перезапустити бот |
| `pm2 stop tg-calendar` | Зупинити бот |

#### Оновлення коду

```bash
git pull
npm run build
pm2 restart tg-calendar
```

---

## 📱 Використання

### Команди

| Команда | Дія |
|---------|-----|
| `/start` | Початок роботи / статус авторизації |
| `/help` | Довідка |
| `/status` | Підключений акаунт, налаштування |
| `/events` | Майбутні події (з редагуванням) |
| `/tasks` | Список активних завдань |
| `/date 2026-05-01` | Події на конкретну дату |
| `/search зустріч` | Пошук подій |
| `/free` | Вільні слоти сьогодні/завтра |
| `/logout` | Відключити Google акаунт |
| `/cancel` | Скасувати редагування |

### Приклади повідомлень

```
# Події
"Завтра о 10 зустріч з клієнтом"
"Наступного понеділка презентація SaaS о 15:00"
"Щотижня в середу о 9 стендап"
"Дедлайн по блогу в п'ятницю"

# Задачі
"Нагадай купити хліб"
"Задача: зателефонувати лікарю до п'ятниці"

# Запити
"Що в мене завтра?"
"Знайди всі мітинги цього тижня"
"Коли я вільний сьогодні?"
```

---

## 🏷 Автотеги

GPT-4o автоматично додає теги до подій на основі ключових слів у повідомленні.

| Ключові слова | Тег |
|--------------|-----|
| meeting, зустріч, мітинг, колл, дзвінок | `#Meeting` |
| deadline, дедлайн, термін, здати | `#Deadline` |
| навчання, курс, вебінар, workshop | `#Learning` |
| спорт, тренування, gym, йога, біг | `#Sport` |
| лікар, лікарня, клініка, doctor | `#Health` |
| подорож, відпустка, поїздка, travel | `#Travel` |
| день народження, birthday, річниця | `#Birthday` |
| особисте, сім'я, family, personal | `#Personal` |

> 💡 Теги легко налаштовуються під свій workflow — редагуй `DEFAULT_TAGS` у `src/types/index.ts`

---

## 👥 Мультиюзер (для друзів)

Бот підтримує кількох користувачів — кожен підключає **свій** Google акаунт.

**Для Testing mode** (до 100 користувачів без верифікації):
1. Google Auth Platform → **Audience** → **Test users** → додай їхні Gmail
2. Друг пише `/start` → отримує посилання авторизації → логіниться своїм Google
3. Бот керує його особистим Calendar/Tasks

**Для публічного доступу** (без обмежень):
- Потрібен деплой на сервер (не localhost) + верифікація додатку в Google
- Дивись розділ [Deploy](#-deploy)

---

## 🌐 Deploy

Для запуску на сервері (щоб бот працював 24/7 і друзі могли авторизуватись):

### Railway (найпростіше)

```bash
npm install -g @railway/cli
railway login
railway init
railway up
```

Встанови змінні оточення в Railway dashboard та змінити redirect URI:
```env
GOOGLE_REDIRECT_URI=https://your-app.railway.app/oauth/callback
```

Додай `https://your-app.railway.app/oauth/callback` до Authorized redirect URIs в Google Cloud.

### Docker

```dockerfile
FROM node:18-alpine
RUN apk add --no-cache ffmpeg
WORKDIR /app
COPY package*.json ./
RUN npm ci --only=production
COPY dist/ ./dist/
CMD ["node", "dist/index.js"]
```

```bash
npm run build
docker build -t tg-calendar .
docker run -d --env-file .env tg-calendar
```

---

## 🔒 Безпека

- `.env`, `credentials.json`, `data/tokens.json` — в `.gitignore`, **ніколи не комітай**
- `ALLOWED_USER_IDS` — обмеж доступ конкретними Telegram ID (якщо бот публічний)
- Токени зберігаються локально в `data/tokens.json` з правами `600` (тільки власник)
- OAuth refresh tokens автоматично оновлюються

---

## ❓ Troubleshooting

**`access_denied` при авторизації**
→ Переконайся що твій Gmail є в Test users (Google Auth Platform → Audience)
→ Або перейди в "In production" і натисни "Додаткові параметри → Небезпечно"

**`redirect_uri_mismatch`**
→ URI в `.env` та в Google Cloud Console мають збігатись символ в символ
→ Зміни застосовуються до 5 хвилин після Save

**`invalid_client`**
→ Перевір Client ID у Google Auth Platform → Clients → скопіюй точний ID

**FFmpeg не знайдено**
→ `brew install ffmpeg` (macOS) або `apt install ffmpeg` (Linux)
→ Бот працюватиме без конвертації, але якість розпізнавання може погіршитись

**Бот не відповідає на голос**
→ Перевір `OPENAI_API_KEY` та баланс на OpenAI

---

## 📄 Ліцензія

MIT — роби що хочеш, але зірочку постав 😊

# ⚡ Швидке виправлення: Google Calendar API не увімкнено

## Проблема

Помилка в терміналі:
```
Google Calendar API has not been used in project 744350160066 before or it is disabled.
```

## Рішення (2 хвилини)

### Крок 1: Увімкни Google Calendar API

1. Відкрий посилання (автоматично відкриє твій проект):
   **https://console.developers.google.com/apis/api/calendar-json.googleapis.com/overview?project=744350160066**

   Або вручну:
   - Зайди в [Google Cloud Console](https://console.cloud.google.com)
   - Виберіть проект з ID: `744350160066`
   - ☰ → **APIs & Services** → **Library**
   - Пошук: **"Google Calendar API"**
   - Натисни **ENABLE** (Увімкнути)

2. **Зачекай 1-2 хвилини** - API потребує часу для активації

### Крок 2: Перезапусти бота

```bash
# Зупини бота (Ctrl+C) і запусти знову
npm run dev
```

### Крок 3: Спробуй знову

Надішли голосове повідомлення в Telegram боту.

## ✅ Перевірка

Якщо все працює, ти побачиш:
- ✅ Транскрипцію тексту
- ✅ Підтвердження створення події
- ✅ Посилання на Google Calendar

## ❌ Якщо все ще не працює

1. Перевір, що API дійсно увімкнено:
   - Зайди в **APIs & Services** → **Enabled APIs**
   - Має бути **Google Calendar API** в списку

2. Перевір, що Service Account має доступ до календаря:
   - Відкрий [Google Calendar](https://calendar.google.com)
   - Settings → Share with specific people
   - Переконайся, що email Service Account додано з правами "Make changes to events"

3. Перевір логи в терміналі - там має бути детальна інформація про помилку

# 🔧 Виправлення: Події не з'являються в календарі

## Проблема

Події успішно створюються (є `eventId`), але не відображаються у твоєму Google Calendar.

## Причина

Коли використовується Service Account, події створюються в календарі Service Account, а не в твоєму календарі. Щоб вони з'являлися у твоєму календарі, потрібно:

1. **Поділитися календарем** з Service Account
2. **Використовувати правильний Calendar ID** (твій email, а не "primary")

## Рішення

### Крок 1: Знайди email Service Account

Відкрий JSON файл, який використовуєш для `GOOGLE_SERVICE_ACCOUNT_JSON`, і знайди поле `client_email`:

```json
{
  "client_email": "tg-calendar@my-solutions-486517.iam.gserviceaccount.com",
  ...
}
```

Або якщо використовуєш env змінні - це `GOOGLE_SERVICE_ACCOUNT_EMAIL`.

### Крок 2: Поділись календарем з Service Account

1. Відкрий [Google Calendar](https://calendar.google.com)
2. Натисни ⚙️ **Settings** (Налаштування) зліва
3. У меню зліва вибери **Settings for my calendars**
4. Виберіть календар, в який хочеш додавати події (зазвичай це твій основний календар)
5. Прокрути вниз до секції **Share with specific people**
6. Натисни **Add people** (Додати людей)
7. Введи email Service Account (той самий `client_email`)
8. Встанови права: **Make changes to events** (Можливість змінювати події)
9. Натисни **Send** (Надіслати)

### Крок 3: Онови GOOGLE_CALENDAR_ID

Відкрий `.env` і зміни:

```env
# Замість "primary" використай свій email
GOOGLE_CALENDAR_ID=your_email@gmail.com
```

Або якщо хочеш використовувати конкретний календар:

1. Відкрий Google Calendar → Settings
2. Виберіть календар
3. Прокрути до **Integrate calendar**
4. Скопіюй **Calendar ID**
5. Встав у `.env`:

```env
GOOGLE_CALENDAR_ID=your_calendar_id@group.calendar.google.com
```

### Крок 4: Перезапусти бота

```bash
# Зупини бота (Ctrl+C) і запусти знову
npm run dev
```

### Крок 5: Перевір

1. Створи тестову подію через бота
2. Перевір логи - має бути:
   ```
   Creating event in calendar: your_email@gmail.com
   Event created successfully: { eventId: '...', ... }
   ```
3. Відкрий Google Calendar - подія має з'явитися!

## Альтернативне рішення: Використати OAuth2

Якщо Service Account не працює, можна використати OAuth2 (потрібна додаткова налаштування). Але Service Account з правильно налаштованим доступом працює краще для ботів.

## Перевірка доступу

Якщо після всіх кроків події все ще не з'являються:

1. Перевір, що Service Account має права "Make changes to events" (не тільки "See all event details")
2. Перевір, що Calendar ID правильний (твій email або конкретний Calendar ID)
3. Перевір логи - там має бути детальна інформація про створення події

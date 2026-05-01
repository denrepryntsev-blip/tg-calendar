# 📅 Налаштування Google Calendar

## Як знайти GOOGLE_CALENDAR_ID

### ⚠️ Важливо для Service Account!

Коли використовуєш Service Account, **НЕ використовуй "primary"** - це створить події в календарі Service Account, а не у твоєму!

### Варіант 1: Використати ваш email (РЕКОМЕНДОВАНО для Service Account)

```env
GOOGLE_CALENDAR_ID=your_email@gmail.com
```

Це твій основний календар. **Обов'язково поділись цим календарем з Service Account** (див. крок 5 нижче)!

### Варіант 2: Знайти конкретний Calendar ID

Якщо хочеш використовувати конкретний календар (не основний):

### Варіант 3: Знайти конкретний Calendar ID

1. Відкрийте [Google Calendar](https://calendar.google.com)
2. Натисніть на ⚙️ **Settings** (Налаштування) зліва
3. У меню зліва виберіть **Settings for my calendars**
4. Виберіть календар, який хочете використовувати
5. Прокрутіть вниз до секції **Integrate calendar**
6. Знайдіть **Calendar ID** - це те, що вам потрібно!

Приклад Calendar ID:
- `your_email@gmail.com` (основний календар)
- `abc123@group.calendar.google.com` (спільний календар)

## Налаштування Service Account

### Варіант 1: JSON файл (РЕКОМЕНДОВАНО! ✅)

Це найпростіший та найнадійніший спосіб!

1. **Увімкніть Google Calendar API (ОБОВ'ЯЗКОВО! ⚠️):**
   - Зайдіть в [Google Cloud Console](https://console.cloud.google.com)
   - Створіть проект або виберіть існуючий проект
   - У верхньому меню натисніть **☰ (три лінії)** → **APIs & Services** → **Library**
   - У пошуку введіть **"Google Calendar API"**
   - Натисніть на **Google Calendar API**
   - Натисніть кнопку **ENABLE** (Увімкнути)
   - ⚠️ **ВАЖЛИВО:** Зачекай 1-2 хвилини після увімкнення, щоб API активувався

2. **Створіть Service Account:**
   - У верхньому меню натисніть **☰** → **IAM & Admin** → **Service Accounts**
   - Натисніть **+ CREATE SERVICE ACCOUNT** (або **Створити обліковий запис служби**)
   - Дайте ім'я (наприклад: "calendar-bot")
   - Натисніть **CREATE AND CONTINUE** (Створити та продовжити)
   - Пропустіть надання ролей (не потрібно) - натисніть **CONTINUE**
   - Натисніть **DONE** (Готово)

3. **Створіть ключ:**
   - Знайдіть створений Service Account
   - Натисніть на нього
   - Перейдіть в вкладку **Keys** (Ключі)
   - Натисніть **ADD KEY** → **Create new key** (Створити новий ключ)
   - Виберіть **JSON**
   - Натисніть **CREATE** (Створити)
   - Завантажиться файл (наприклад: `project-12345-abc.json`)

4. **Налаштуйте .env:**
   - Перемістіть завантажений JSON файл в папку проекту (або будь-яку іншу)
   - Додай в `.env`:
   ```env
   GOOGLE_SERVICE_ACCOUNT_JSON=./project-12345-abc.json
   GOOGLE_CALENDAR_ID=primary
   ```
   
   **Готово!** Більше нічого не потрібно! 🎉

### Варіант 2: Окремі змінні (якщо не хочеш використовувати JSON файл)

1. **Увімкніть Google Calendar API** (як у Варіанті 1, крок 1)

2. **Створіть Service Account** (як у Варіанті 1, крок 2)

3. **Створіть ключ** (як у Варіанті 1, крок 3)

4. **Отримайте дані з JSON:**
   Відкрийте завантажений JSON файл:
   ```json
   {
     "type": "service_account",
     "project_id": "your-project",
     "private_key_id": "...",
     "private_key": "-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n",
     "client_email": "your-sa@project.iam.gserviceaccount.com",
     ...
   }
   ```

   Додай в `.env`:
   ```env
   GOOGLE_SERVICE_ACCOUNT_EMAIL=your-sa@project.iam.gserviceaccount.com
   GOOGLE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n"
   GOOGLE_CALENDAR_ID=primary
   ```
   
   ⚠️ **Важливо:** Приватний ключ має бути в лапках і з `\n` для нових рядків!

### 5. Поділіться календарем з Service Account (КРИТИЧНО ВАЖЛИВО! ⚠️)

**БЕЗ ЦЬОГО КРОКУ ПОДІЇ НЕ З'АВИСЯТЬСЯ У ТВОЄМУ КАЛЕНДАРІ!**

Це найважливіший крок! Service Account має мати доступ до твого календаря.

1. **Знайди email Service Account:**
   - Якщо використовуєш JSON файл - відкрий його і знайди `client_email`
   - Якщо використовуєш env змінні - це `GOOGLE_SERVICE_ACCOUNT_EMAIL`
   - Приклад: `tg-calendar@my-solutions-486517.iam.gserviceaccount.com`

2. **Поділись календарем:**
   - Відкрий [Google Calendar](https://calendar.google.com)
   - Натисни ⚙️ **Settings** (Налаштування) зліва
   - У меню зліва вибери **Settings for my calendars**
   - Виберіть календар, який вказано в `GOOGLE_CALENDAR_ID` (зазвичай це твій основний календар)
   - Прокрути до секції **Share with specific people** (Поділитися з конкретними людьми)
   - Натисни **Add people** (Додати людей)
   - Введи email Service Account (той самий `client_email`)
   - Встанови права: **Make changes to events** (Можливість змінювати події)
   - Натисни **Send** (Надіслати)

3. **Перевір:**
   - Після додавання Service Account має з'явитися в списку з правами "Make changes to events"
   - Якщо не бачиш - перевір, що email правильний

**Якщо пропустиш цей крок, події будуть створюватися в календарі Service Account, а не у твоєму!** ❌

Готово! 🎉

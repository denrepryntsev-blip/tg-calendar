# TG-Calendar — AI Calendar Assistant

Telegram бот для управління Google Calendar через голосові та текстові повідомлення.

## Stack
- **Runtime:** Node.js 18+, TypeScript
- **Bot:** Telegraf
- **AI:** OpenAI Whisper (STT) + GPT-4o (intent/parsing)
- **Calendar:** Google Calendar API v3 (Service Account)
- **Audio:** FFmpeg

## Структура проєкту

```
src/
├── index.ts                  — entry point
├── config/index.ts           — env config + validation
├── types/index.ts            — всі TypeScript типи
├── services/
│   ├── ai.service.ts         — Whisper transcription, GPT-4o parsing, intent understanding
│   ├── calendar.service.ts   — Google Calendar CRUD
│   └── voice.service.ts      — download + convert voice files
└── bot/
    └── handlers.ts           — всі Telegram handlers, edit sessions, clarification flow
```

## Ключова логіка

**Потік обробки повідомлення:**
1. `handlers.ts` отримує текст або голос
2. Голос → `voice.service` → `transcribeVoice()` → текст
3. Текст → `understandUserRequest()` → intent + params + confidence
4. Якщо confidence < 0.75 → задає уточнювальне питання (`pendingClarification`)
5. За intent виконує: create / query_date / query_search / list_upcoming
6. Для create → `parseEventFromText()` → `createCalendarEvent()`

**Стани в пам'яті (in-memory):**
- `editSessions: Map<userId, {eventId, field}>` — активне редагування поля
- `pendingClarification: Map<userId, PendingClarificationState>` — очікування уточнення

**Команди бота:** `/start`, `/help`, `/status`, `/events`, `/date`, `/search`, `/cancel`

**Постійне меню:** кнопки "📅 Події", "❓ Допомога", "📊 Статус"

## Команда агентів

Кожен агент має окремий файл ролі в `.claude/agents/`.

| Роль | Файл | Призначення |
|------|------|-------------|
| **Team Lead** | (головний Claude) | Координація, планування, синтез результатів |
| **Developer** | `.claude/agents/developer.md` | Реалізація фічей у TypeScript |
| **Tester** | `.claude/agents/tester.md` | Пошук багів, edge cases, перевірка логіки |
| **Critic** | `.claude/agents/critic.md` | UX, зручність, порівняння з кращими практиками |

### Як використовувати команду

**Для нової фічі:**
1. Team Lead аналізує запит і складає план
2. Паралельно запускаємо Developer (реалізація) + Critic (UX оцінка) 
3. Developer здає код → Tester перевіряє
4. Team Lead синтезує → доповідає користувачу

**Для аудиту/рев'ю:**
- Запускаємо Tester і Critic паралельно по всьому проєкту
- Team Lead зводить звіт з пріоритетами

## Середовище

- Timezone: `Europe/Kyiv` (за замовчуванням)
- Default event duration: 60 хв
- Google Calendar: Service Account (не OAuth)
- Temp files: `./temp/` (автоматично очищуються)

## Важливі обмеження

- `editSessions` та `pendingClarification` — in-memory, втрачаються при рестарті
- Google Calendar API лімітує `singleEvents: true` при пошуку (правильно)
- Callback data в Telegram обмежена 64 байтами — event IDs кодуємо через `encodeURIComponent`
- Whisper підтримує до 25 MB аудіо; великі файли треба обрізати

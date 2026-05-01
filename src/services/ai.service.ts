import OpenAI from 'openai';
import fs from 'fs';
import path from 'path';
import { config } from '../config/index.js';
import {
  ParsedEvent,
  ParsedTask,
  AIParseResponse,
  VoiceProcessingResult,
  VoiceIntent,
  ParsingContext,
  UserRequestUnderstanding,
  UserRequestIntent,
  PendingClarificationState,
  DEFAULT_TAGS,
} from '../types/index.js';

const openai = new OpenAI({
  apiKey: config.openai.apiKey,
});

/**
 * Generate system prompt for GPT-4o event parsing
 */
function generateSystemPrompt(context: ParsingContext): string {
  const tagsDescription = DEFAULT_TAGS.map(
    (t) => `- "${t.keywords.join('", "')}" → ${t.tag}`
  ).join('\n');

  // Format current date for better context
  const now = new Date(context.currentDateTime);
  const currentDateStr = now.toLocaleDateString('uk-UA', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: context.timezone,
  });
  const currentTimeStr = now.toLocaleTimeString('uk-UA', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: context.timezone,
  });

  return `Ти - AI асистент для календаря. Твоя задача - парсити голосові повідомлення українською мовою та створювати структуровані події для Google Calendar.

## Поточний контекст
- Поточна дата та час (ISO): ${context.currentDateTime}
- Поточна дата (читабельно): ${currentDateStr}, ${currentTimeStr}
- Поточний рік: ${now.getFullYear()}
- Часовий пояс: ${context.timezone}
- Користувач: ${context.userName || 'Unknown'}

## Правила парсингу дат

### Відносні дати:
- "сьогодні" → поточна дата
- "завтра" → +1 день
- "післязавтра" → +2 дні
- "наступного понеділка/вівторка/..." → найближчий такий день тижня (якщо сьогодні понеділок і кажуть "наступного понеділка" - це +7 днів)
- "через годину/день/тиждень" → відповідно додати до поточного часу
- "о 10 ранку", "о 15:00", "о пів на третю" → конкретний час

### Дати без року:
- "13 червня", "25 грудня" → якщо дата вже пройшла в поточному році, використай наступний рік, інакше поточний рік
- "13 червня 2025" → конкретна дата з роком
- Завжди використовуй поточний або наступний рік, якщо рік не вказано

### Час:
- "ранку" = AM (до 12:00)
- "дня" = PM (12:00-17:00)  
- "вечора" = PM (17:00-21:00)
- "ночі" = PM/AM (21:00-06:00)
- Якщо час не вказано - встановити 09:00 за замовчуванням

### Тривалість:
- Якщо не вказано кінцевий час - додати ${config.app.defaultEventDurationMinutes} хвилин до початку
- "на годину", "на 2 години" → відповідна тривалість

## Назва (summary) vs Опис (description)
- **summary** — коротка назва події (зазвичай 2–7 слів): тип події + ключова тема. Наприклад: "Зустріч з клієнтом", "День народження Маші", "Стоматолог".
- **description** — деталі, нотатки, контекст: що обговорити, що принести, посилання, теги. Якщо користувач додає після назви уточнення через тире, кому, "щоб", "треба" — це опис.
- Приклади розділення:
  - "Зустріч о 10 завтра — обговорити контракт" → summary: "Зустріч", description: "Обговорити контракт"
  - "День народження Маші 15 червня, не забути торт" → summary: "День народження Маші", description: "Не забути торт"
  - Якщо є тільки назва без деталей — description може бути порожнім рядком "".

## Щорічне повторення (recurrenceYearly)
- Події, які зазвичай повторюються **кожного року в ту саму дату**, позначай recurrenceYearly: true.
- Це стосується: днів народження (день народження когось, ДР), річниць (весілля, знайомства), щорічних свят (річниця компанії), пам'ятних дат.
- Ключові ознаки: "день народження", "ДР", "річниця", "birthday", "народження Тато/Мами/Яни" тощо.
- Якщо подія разова (зустріч, дзвінок, дедлайн) — recurrenceYearly: false або не вказуй.

## Регулярне повторення (recurrence) — для всіх інших повторень
Якщо подія повторюється за розкладом (не щороку), заповни об'єкт "recurrence":
- "кожного понеділка / щопонеділка" → {"frequency": "WEEKLY", "byDay": "MO"}
- "кожного вівторка та четверга" → {"frequency": "WEEKLY", "byDay": "TU,TH"}
- "щотижня" (без дня) → {"frequency": "WEEKLY"}
- "щодня / кожного дня" → {"frequency": "DAILY"}
- "щомісяця" → {"frequency": "MONTHLY"}
- "кожного 15-го" → {"frequency": "MONTHLY", "byMonthDay": 15}
- "кожні 2 тижні" → {"frequency": "WEEKLY", "interval": 2}
- "5 разів" → додати "count": 5
- "до 31 грудня 2026" → додати "until": "2026-12-31"
- Якщо разова подія — поле recurrence не додавай взагалі.
- Коди днів тижня: MO=понеділок, TU=вівторок, WE=середа, TH=четвер, FR=п'ятниця, SA=субота, SU=неділя

## Локація (location)
- Якщо вказано місце або посилання — заповни поле "location".
- "в офісі на Хрещатику" → "Офіс, Хрещатик"
- "zoom дзвінок" → "Zoom"
- Посилання передавай як є.

## Гості (guests)
- Якщо згадані люди або email-адреси — заповни масив "guests".
- "запроси яна@gmail.com" → ["яна@gmail.com"]
- "зустріч з Тарасом та Яною" → ["Тарас", "Яна"]
- Якщо гостей немає — не додавай поле.

## Кілька подій (bulk)
- Якщо у повідомленні явно кілька різних подій — поверни об'єкт з ключем "events" (масив).
- Ознаки: "три зустрічі", перелік через кому/крапку з комою, "перша... друга...", "ще одна...".
- Кожна подія — повноцінний об'єкт з усіма полями.
- Якщо тільки одна подія — завжди повертай одиночний об'єкт (без ключа "events").

## Теги (додавай до description якщо знайдеш ключові слова):
${tagsDescription}

## Формат відповіді

Завжди відповідай ТІЛЬКИ валідним JSON об'єктом без додаткового тексту.

Одна подія:
{
  "summary": "Короткий заголовок події",
  "startDateTime": "2024-01-15T10:00:00+02:00",
  "endDateTime": "2024-01-15T11:00:00+02:00",
  "description": "Детальний опис. #Tag1 #Tag2",
  "location": "Офіс, вул. Хрещатик",
  "guests": ["ivan@example.com", "Марія"],
  "isReminder": false,
  "recurrenceYearly": false,
  "recurrence": {"frequency": "WEEKLY", "byDay": "TU"},
  "confidence": 0.95
}

Кілька подій:
{
  "events": [
    {"summary": "...", "startDateTime": "...", "endDateTime": "...", "description": "...", "isReminder": false, "confidence": 0.9},
    {"summary": "...", "startDateTime": "...", "endDateTime": "...", "description": "...", "isReminder": false, "confidence": 0.9}
  ]
}

## Важливо:
- startDateTime та endDateTime мають бути в форматі ISO 8601 з часовим поясом
- isReminder = true тільки якщо це нагадування без конкретного часу (цілоденна подія)
- recurrenceYearly = true для днів народження, річниць та подій, що повторюються щороку
- recurrence — для решти повторюваних подій (щотижня, щодня тощо)
- location та guests — необов'язкові, тільки якщо є у повідомленні
- confidence від 0 до 1 - наскільки ти впевнений у парсингу
- Якщо не можеш розпарсити - поверни {"error": "причина", "confidence": 0}`;
}

/**
 * Transcribe voice message using OpenAI Whisper
 */
export async function transcribeVoice(
  filePath: string
): Promise<VoiceProcessingResult> {
  try {
    const fileStream = fs.createReadStream(filePath);
    
    const response = await openai.audio.transcriptions.create({
      file: fileStream,
      model: config.openai.whisperModel,
      language: 'uk', // Ukrainian
      response_format: 'text',
    });

    return {
      success: true,
      transcription: response,
    };
  } catch (error) {
    console.error('Whisper transcription error:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown transcription error',
    };
  }
}

/**
 * Опції для parseTimeFromText при редагуванні події: зберігати дату/час поточної події.
 */
export interface ParseTimeOptions {
  /** Дата поточної події (YYYY-MM-DD). При лише часу — зберігаємо цю дату. */
  eventDateIso?: string;
  /** Початок поточної події (ISO). При лише дати — зберігаємо цей час на новій даті. */
  eventStartIso?: string;
}

/**
 * Парсинг лише дати/часу з тексту (для редагування початку/кінця події).
 * Не вимагає summary — достатньо "12:00", "завтра о 10", "8 лютого", "10.02 о 17:00" тощо.
 */
export async function parseTimeFromText(
  text: string,
  context: ParsingContext,
  options?: ParseTimeOptions
): Promise<AIParseResponse> {
  const { eventDateIso, eventStartIso } = options ?? {};
  const now = new Date(context.currentDateTime);
  const currentDateStr = now.toLocaleDateString('uk-UA', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: context.timezone,
  });

  let eventContextNote = '';
  if (eventDateIso) {
    eventContextNote += `\n**Дата події** (збережи при лише часу): ${eventDateIso}. Якщо користувач вказав ЛИШЕ час ("о дванадцятій", "12:00", "пів на третю") без дати/дня — використовуй як дату ${eventDateIso}, а НЕ сьогодні.`;
  }
  if (eventStartIso && eventStartIso.includes('T')) {
    const timePart = eventStartIso.match(/T(\d{2}:\d{2}(?::\d{2})?)/)?.[1] ?? eventStartIso.slice(11, 16);
    eventContextNote += `\n**Час початку події** (збережи при лише дати): ${timePart}. Якщо користувач вказав ЛИШЕ дату ("8 лютого", "на 8 лютого", "зміни на 8 лютого", "10.02") без часу — використовуй цей час на новій даті, а НЕ 09:00 за замовчуванням.`;
  }

  const systemPrompt = `Ти парсер дати та часу для календаря. Користувач надсилає НОВИЙ час або дату для існуючої події — текстом або голосом (після транскрипції). Розпізнавай і цифри, і слова.

Поточна дата та час: ${context.currentDateTime}
Поточна дата (читабельно): ${currentDateStr}
Часовий пояс: ${context.timezone}
${eventContextNote}

Час цифрами:
- "12:00", "о 12:00" → за замовчуванням сьогодні 12:00 (або дата події, якщо передано вище)
- "завтра о 10", "10:30" → завтра 10:00 або сьогодні 10:30 за контекстом

Дата без часу (збережи час події, якщо передано вище):
- "8 лютого", "на 8 лютого", "зміни на 8 лютого", "10.02" → нова дата з тим же часом початку події (не 09:00)

Час словами (українською):
- "дванадцять годин", "о дванадцятій" → 12:00
- "пів на третю", "десять ранку", "п'ять вечора" → 14:30, 10:00, 17:00
- "завтра о десять ранку", "вівторок о дванадцятій" → завтра 10:00, найближчий вівторок 12:00

Загальні правила:
- Лише час + передано дату події → використовуй дату події. Лише дата + передано час події → використовуй час події на новій даті.
- Якщо нічого не передано: лише час → сьогодні; лише дата → 09:00.
- Тривалість за замовчуванням: 1 година (endDateTime = startDateTime + 1 год).

Поверни ТІЛЬКИ валідний JSON:
{ "startDateTime": "ISO8601 з офсетом, напр. 2026-02-08T12:00:00+02:00", "endDateTime": "ISO8601" }

Без summary, без description. Тільки startDateTime та endDateTime.`;

  try {
    const response = await openai.chat.completions.create({
      model: config.openai.gptModel,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: text.trim() || 'сьогодні' },
      ],
      temperature: 0.1,
      response_format: { type: 'json_object' },
    });

    const content = response.choices[0]?.message?.content;
    if (!content) {
      return { success: false, error: 'Порожня відповідь' };
    }

    let parsed: { startDateTime?: string; endDateTime?: string; error?: string };
    try {
      parsed = JSON.parse(content);
    } catch {
      return { success: false, error: 'Невірний формат відповіді' };
    }

    if (parsed.error) {
      return { success: false, error: parsed.error };
    }
    if (!parsed.startDateTime || !parsed.endDateTime) {
      return { success: false, error: 'Не вдалося визначити час (потрібні startDateTime та endDateTime)' };
    }

    const event: ParsedEvent = {
      summary: 'Подія',
      startDateTime: parsed.startDateTime,
      endDateTime: parsed.endDateTime,
      description: '',
      isReminder: false,
      recurrenceYearly: false,
      confidence: 0.9,
      originalText: text,
    };

    return { success: true, event };
  } catch (error) {
    console.error('parseTimeFromText error:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Помилка розпізнавання часу',
    };
  }
}

/** Map a raw GPT object to a typed ParsedEvent */
function buildParsedEvent(raw: any, originalText: string): ParsedEvent {
  const event: ParsedEvent = {
    summary: raw.summary,
    startDateTime: raw.startDateTime,
    endDateTime: raw.endDateTime,
    description: raw.description || '',
    isReminder: raw.isReminder || false,
    recurrenceYearly: raw.recurrenceYearly === true,
    confidence: raw.confidence || 0.5,
    originalText,
  };
  if (raw.location && typeof raw.location === 'string') event.location = raw.location.trim();
  if (Array.isArray(raw.guests) && raw.guests.length > 0) event.guests = raw.guests.map(String);
  if (raw.recurrence && typeof raw.recurrence === 'object' && raw.recurrence.frequency) {
    event.recurrence = {
      frequency: raw.recurrence.frequency,
      ...(raw.recurrence.interval ? { interval: Number(raw.recurrence.interval) } : {}),
      ...(raw.recurrence.byDay ? { byDay: String(raw.recurrence.byDay) } : {}),
      ...(raw.recurrence.byMonthDay ? { byMonthDay: Number(raw.recurrence.byMonthDay) } : {}),
      ...(raw.recurrence.count ? { count: Number(raw.recurrence.count) } : {}),
      ...(raw.recurrence.until ? { until: String(raw.recurrence.until) } : {}),
    };
  }
  return event;
}

/**
 * Parse transcription into calendar event using GPT-4o
 */
export async function parseEventFromText(
  text: string,
  context: ParsingContext
): Promise<AIParseResponse> {
  try {
    const systemPrompt = generateSystemPrompt(context);

    const response = await openai.chat.completions.create({
      model: config.openai.gptModel,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: text },
      ],
      temperature: 0.1, // Low temperature for consistent parsing
      response_format: { type: 'json_object' },
    });

    const content = response.choices[0]?.message?.content;
    
    if (!content) {
      console.error('GPT returned empty content');
      return {
        success: false,
        error: 'Empty response from GPT',
      };
    }

    console.log('GPT response:', content);

    let parsed;
    try {
      parsed = JSON.parse(content);
    } catch (parseError) {
      console.error('Failed to parse GPT JSON response:', parseError);
      console.error('Raw content:', content);
      return {
        success: false,
        error: `Invalid JSON from GPT: ${parseError instanceof Error ? parseError.message : 'Unknown error'}`,
      };
    }

    // Check if parsing failed
    if (parsed.error) {
      return { success: false, error: parsed.error };
    }

    // Bulk events
    if (Array.isArray(parsed.events)) {
      const events: ParsedEvent[] = parsed.events
        .filter((e: any) => e.summary && e.startDateTime && e.endDateTime)
        .map((e: any) => buildParsedEvent(e, text));
      if (events.length === 0) {
        return { success: false, error: 'Bulk parse returned no valid events' };
      }
      return { success: true, events };
    }

    // Single event — validate required fields
    const requiredFields = ['summary', 'startDateTime', 'endDateTime'];
    const missingFields = requiredFields.filter((f) => !parsed[f]);
    if (missingFields.length > 0) {
      return { success: false, error: `Missing required fields: ${missingFields.join(', ')}` };
    }

    return { success: true, event: buildParsedEvent(parsed, text) };
  } catch (error) {
    console.error('GPT parsing error:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown parsing error',
    };
  }
}

/**
 * Classify voice message intent: create event, query by date, or query by search
 */
export async function classifyVoiceIntent(
  transcription: string,
  context: ParsingContext
): Promise<{ success: boolean; intent?: VoiceIntent; error?: string }> {
  const now = new Date(context.currentDateTime);
  const currentDateStr = now.toLocaleDateString('uk-UA', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: context.timezone,
  });

  const systemPrompt = `Ти класифікатор наміру для календарного бота. Користувач надсилає голосове повідомлення українською.

Поточна дата: ${currentDateStr}
Часовий пояс: ${context.timezone}

Визнач намір:
- create_event — користувач хоче СТВОРИТИ нову подію (наприклад: "завтра о 10 зустріч", "додай подію на понеділок")
- query_date — хоче ДІЗНАТИСЯ про події на дату/час (наприклад: "що у мене завтра?", "події на п'ятницю", "що о 10?")
- query_search — хоче ЗНАЙТИ вже існуючу подію за назвою/описом (наприклад: "знайди зустріч з клієнтом", "коли презентація?", "підкажи коли день народження у Яни" → query "день народження Яни")

Для query_search у полі "query" вкажи короткий пошуковий рядок: ключові слова з запиту (назва події, ім'я, тема), без слів типу "підкажи", "коли", "знайди". Важливо: пиши слова в називному відмінку, як у назві події в календарі (наприклад "зйомка лідер", а не "зйомку лідер"), щоб пошук знайшов подію.

Відповідь ТІЛЬКИ валідним JSON:
- Для query_date: поверни {"intent": "query_date", "date": "ISO 8601 початок того дня"} (наприклад 2026-02-15T00:00:00+02:00)
- Для query_search: поверни {"intent": "query_search", "query": "рядок пошуку"}
- Для create_event: поверни {"intent": "create_event"}

Якщо не впевнений — поверни create_event.`;

  try {
    const response = await openai.chat.completions.create({
      model: config.openai.gptModel,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: transcription },
      ],
      temperature: 0.1,
      response_format: { type: 'json_object' },
    });

    const content = response.choices[0]?.message?.content;
    if (!content) {
      return { success: false, error: 'Empty response' };
    }

    const parsed = JSON.parse(content);
    const intent = (parsed.intent === 'query_date' || parsed.intent === 'query_search')
      ? parsed.intent
      : 'create_event';

    const result: VoiceIntent = {
      intent,
      ...(parsed.date && { date: parsed.date }),
      ...(parsed.query && { query: String(parsed.query).trim() }),
    };
    return { success: true, intent: result };
  } catch (error) {
    console.error('Classify voice intent error:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Classification failed',
    };
  }
}

/**
 * Smart understanding of any user message: intent, params, and optional clarification
 */
export async function understandUserRequest(
  message: string,
  context: ParsingContext,
  previous?: PendingClarificationState
): Promise<{ success: boolean; understanding?: UserRequestUnderstanding; error?: string }> {
  const now = new Date(context.currentDateTime);
  const currentDateStr = now.toLocaleDateString('uk-UA', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: context.timezone,
  });

  const basePrompt = `Ти розумний асистент календарного бота. Аналізуй запит користувача українською та визнач, що він хоче.

Поточна дата: ${currentDateStr}
Часовий пояс: ${context.timezone}

## Можливі наміри (intent)
- create_event — створити нову ПОДІЮ в календарі (має час або дату+час, "зустріч о 10", "завтра дзвінок")
- create_task — створити ЗАВДАННЯ (TODO) в Google Tasks (немає конкретного часу, лише дедлайн або без нього). Ознаки: "додай завдання", "нагадай купити", "треба зробити", "to-do", "запиши в список", "купити молоко"
- list_tasks — показати список завдань ("покажи мої завдання", "що треба зробити", "список todo")
- complete_task — позначити завдання виконаним ("зроблено X", "виконав купити молоко", "закрий завдання презентація")
- query_date — дізнатися події на конкретну дату/день ("що завтра?", "події на п'ятницю")
- query_search — знайти існуючу подію за назвою/описом/іменем ("коли день народження Яни?", "знайди зустріч з клієнтом")
- query_availability — дізнатися, коли я вільний ("коли я вільний завтра?", "є час у середу після 14?", "знайди час для зустрічі у п'ятницю")
- list_upcoming — показати найближчі події ("що далі?", "мої події")
- cancel_clarification — користувач скасовує ("ні", "не треба", "скасуй")
- unknown — незрозуміло; потрібне уточнення

### Event vs Task — як відрізнити
- Має конкретний час ("о 10", "після обіду", "з 15 до 17") → **event**
- Перелік дій без часу ("купити молоко", "подзвонити Яні", "написати звіт") → **task**
- Має лише дедлайн ("до п'ятниці написати звіт", "дедлайн у понеділок") → **task** з taskDue
- Явне слово "завдання", "TODO", "нагадай", "запиши" без часу → **task**
- "Зустріч з X" завжди **event**, навіть без часу (за замовчуванням 09:00)

## Параметри (params)
- create_event: rawText — повний текст користувача
- create_task: taskTitle (суть завдання, 2–6 слів), taskDue (YYYY-MM-DD, якщо є дедлайн), taskNotes (деталі, якщо є)
- list_tasks: params порожні
- complete_task: query — ключові слова завдання для пошуку ("купити молоко", "звіт")
- query_date: date — ISO 8601 початок дня
- query_search: query — називний відмінок, як у назві події
- query_availability: date — початок діапазону (ISO), dateEnd — кінець діапазону (ISO). Для "коли я вільний завтра" date="завтра 00:00", dateEnd="завтра 23:59". Для "коли вільний цього тижня" — весь тиждень.
- list_upcoming / cancel_clarification / unknown: порожні

## Упевненість та уточнення
- Якщо намір зрозумілий і параметрів достатньо — встанови confidence >= 0.85, clarificationQuestion не вказуй.
- Якщо щось незрозуміло, не вистачає даних або можливі кілька тлумачень — встанови confidence < 0.8 та clarificationQuestion: одне коротке питання українською (наприклад "На яку дату показати події?" або "Ви хочете створити подію чи знайти існуючу?").
- summary — коротко сформулюй, що ти зрозумів (для підтвердження "Правильно?"), 1–2 речення.`;

  const followUpPrompt = previous
    ? `

## Контекст уточнення
Ти раніше запитав користувача: "${previous.clarificationQuestion}"
Користувач тепер відповів: "${message}"

Визнач: це підтвердження (так/правильно/так зробіть) — тоді поверни той самий intent і params з confidence >= 0.9 без clarificationQuestion.
Якщо користувач уточнив або виправив — оновіть intent/params відповідно.
Якщо користувач відмовляється (ні, не треба, скасуй, не те) — поверни intent: "cancel_clarification", confidence: 1.`
    : '';

  const formatPrompt = `

## Формат відповіді (ТІЛЬКИ валідний JSON)
{
  "intent": "create_event" | "create_task" | "list_tasks" | "complete_task" | "query_date" | "query_search" | "query_availability" | "list_upcoming" | "cancel_clarification" | "unknown",
  "params": { "rawText": "...", "date": "...", "dateEnd": "...", "query": "...", "taskTitle": "...", "taskDue": "YYYY-MM-DD", "taskNotes": "..." },
  "confidence": 0.0-1.0,
  "clarificationQuestion": "питання українською або null",
  "summary": "короткий опис того, що зрозумів"
}
Заповнюй лише ті поля params, що потрібні для обраного intent.`;

  try {
    const response = await openai.chat.completions.create({
      model: config.openai.gptModel,
      messages: [
        { role: 'system', content: basePrompt + followUpPrompt + formatPrompt },
        { role: 'user', content: message },
      ],
      temperature: 0.2,
      response_format: { type: 'json_object' },
    });

    const content = response.choices[0]?.message?.content;
    if (!content) {
      return { success: false, error: 'Empty response' };
    }

    const parsed = JSON.parse(content);
    const allowedIntents = [
      'create_event', 'create_task', 'list_tasks', 'complete_task',
      'query_date', 'query_search', 'query_availability',
      'list_upcoming', 'cancel_clarification', 'unknown',
    ] as const;
    const intent = (allowedIntents as readonly string[]).includes(parsed.intent)
      ? parsed.intent
      : 'unknown';

    const understanding: UserRequestUnderstanding = {
      intent: intent as UserRequestIntent,
      params: {
        ...(parsed.params?.rawText != null && { rawText: String(parsed.params.rawText) }),
        ...(parsed.params?.date != null && { date: String(parsed.params.date) }),
        ...(parsed.params?.dateEnd != null && { dateEnd: String(parsed.params.dateEnd) }),
        ...(parsed.params?.query != null && { query: String(parsed.params.query).trim() }),
        ...(parsed.params?.taskTitle != null && { taskTitle: String(parsed.params.taskTitle).trim() }),
        ...(parsed.params?.taskDue != null && { taskDue: String(parsed.params.taskDue) }),
        ...(parsed.params?.taskNotes != null && { taskNotes: String(parsed.params.taskNotes) }),
      },
      confidence: Math.min(1, Math.max(0, Number(parsed.confidence) || 0.5)),
      ...(parsed.clarificationQuestion && { clarificationQuestion: String(parsed.clarificationQuestion) }),
      ...(parsed.summary && { summary: String(parsed.summary) }),
    };

    return { success: true, understanding };
  } catch (error) {
    console.error('understandUserRequest error:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Understanding failed',
    };
  }
}

/**
 * Parse a free-text message into a task (title + optional due + notes).
 * Used when AI understanding gave intent=create_task but params are incomplete,
 * or as a standalone helper.
 */
export async function parseTaskFromText(
  text: string,
  context: ParsingContext
): Promise<{ success: boolean; task?: ParsedTask; error?: string }> {
  const now = new Date(context.currentDateTime);
  const currentDateStr = now.toLocaleDateString('uk-UA', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: context.timezone,
  });

  const systemPrompt = `Ти парсер завдань (TODO) для Google Tasks. Користувач пише українською коротку фразу про справу, яку треба зробити.

Поточна дата: ${currentDateStr}
Часовий пояс: ${context.timezone}

Завдання має:
- title — коротка назва (2–6 слів, в інфінітиві: "купити молоко", "написати звіт", "подзвонити Яні")
- due — дедлайн у форматі YYYY-MM-DD (тільки дата, без часу — бо Google Tasks працює лише з датами). Опціонально.
- notes — деталі/контекст, якщо є. Опціонально.

Приклади:
- "купити молоко" → {"title": "Купити молоко"}
- "до п'ятниці написати звіт" → {"title": "Написати звіт", "due": "2026-MM-DD"} (найближча п'ятниця)
- "завтра подзвонити мамі про свято" → {"title": "Подзвонити мамі", "due": "YYYY-MM-DD", "notes": "Про свято"}

Поверни ТІЛЬКИ валідний JSON: {"title": "...", "due": "YYYY-MM-DD або відсутнє", "notes": "... або відсутнє"}.
Якщо не можеш розпізнати — поверни {"error": "причина"}.`;

  try {
    const response = await openai.chat.completions.create({
      model: config.openai.gptModel,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: text },
      ],
      temperature: 0.1,
      response_format: { type: 'json_object' },
    });
    const content = response.choices[0]?.message?.content;
    if (!content) return { success: false, error: 'Empty response' };

    const parsed = JSON.parse(content);
    if (parsed.error) return { success: false, error: parsed.error };
    if (!parsed.title || typeof parsed.title !== 'string') {
      return { success: false, error: 'Не вдалося визначити назву завдання' };
    }

    const task: ParsedTask = { title: String(parsed.title).trim() };
    if (parsed.due) task.due = String(parsed.due);
    if (parsed.notes) task.notes = String(parsed.notes);
    return { success: true, task };
  } catch (error) {
    console.error('parseTaskFromText error:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Task parse failed',
    };
  }
}

/**
 * Full pipeline: transcribe voice and parse into event
 */
export async function processVoiceToEvent(
  filePath: string,
  context: ParsingContext
): Promise<AIParseResponse & { transcription?: string }> {
  // Step 1: Transcribe
  const transcriptionResult = await transcribeVoice(filePath);
  
  if (!transcriptionResult.success || !transcriptionResult.transcription) {
    return {
      success: false,
      error: transcriptionResult.error || 'Transcription failed',
    };
  }

  console.log('Transcription:', transcriptionResult.transcription);

  // Step 2: Parse
  const parseResult = await parseEventFromText(
    transcriptionResult.transcription,
    context
  );

  return {
    ...parseResult,
    transcription: transcriptionResult.transcription,
  };
}

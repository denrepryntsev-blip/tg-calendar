import { Context, Telegraf } from 'telegraf';
import { Markup } from 'telegraf';
import { message } from 'telegraf/filters';
import { InlineKeyboardMarkup } from 'telegraf/types';
import { tasks_v1 } from 'googleapis';
import { config } from '../config/index.js';
import { processVoiceFile, cleanupTempFile } from '../services/voice.service.js';
import {
  parseEventFromText,
  parseTimeFromText,
  parseTaskFromText,
  transcribeVoice,
  understandUserRequest,
} from '../services/ai.service.js';
import {
  createCalendarEvent,
  listUpcomingEvents,
  listEventsInRange,
  searchEventsWithFallback,
  getCalendarEvent,
  deleteCalendarEvent,
  deleteCalendarEventSeries,
  updateCalendarEvent,
  getFreeSlots,
  FreeSlot,
} from '../services/calendar.service.js';
import {
  createTask,
  listTasks,
  completeTask,
  deleteTask,
} from '../services/tasks.service.js';
import {
  getAuthUrl,
  isUserAuthorized,
  getUserInfo,
  logoutUser,
} from '../services/auth.service.js';
import { ParsingContext, ParsedEvent, UserRequestUnderstanding, PendingClarificationState } from '../types/index.js';

// Simple in-memory storage for edit sessions
// In production, use Redis or database
const editSessions = new Map<number, { eventId: string; field?: string }>();

/** Очікування відповіді на уточнююче питання (користувач відповів — перевіряємо/виконуємо) */
const pendingClarification = new Map<number, PendingClarificationState>();

/** Стан пагінації подій per userId */
const eventPagination = new Map<number, {
  currentToken?: string;           // token used to load current page (undefined = page 1)
  nextToken?: string;              // token for the next page
  prevTokens: (string | undefined)[];  // stack of tokens for previous pages
  page: number;
}>();

/** Очікування підтвердження голосового редагування: транскрипція показана, чекаємо "так" або уточнення */
const pendingVoiceEdit = new Map<number, { session: { eventId: string; field?: string }; transcription: string }>();

/** Тексти кнопок постійного меню */
const MENU_BTN_EVENTS = '📅 Події';
const MENU_BTN_TASKS = '📋 Завдання';
const MENU_BTN_HELP = '❓ Допомога';
const MENU_BTN_STATUS = '📊 Статус';

/** Постійна клавіатура меню дій (завжди внизу чату) */
const mainMenuKeyboard = Markup.keyboard([
  [MENU_BTN_EVENTS, MENU_BTN_TASKS],
  [MENU_BTN_HELP, MENU_BTN_STATUS],
])
  .resize(true)
  .persistent(true);

/**
 * Check that user has authorized Google access. If not, send login link and return false.
 */
async function requireAuth(ctx: Context): Promise<boolean> {
  const userId = ctx.from?.id;
  if (!userId) {
    await ctx.reply('❌ Не вдалося визначити користувача.');
    return false;
  }
  if (!isUserAllowed(userId)) {
    await ctx.reply('⛔ У вас немає доступу до цього бота.');
    return false;
  }
  if (!isUserAuthorized(userId)) {
    const url = getAuthUrl(userId);
    await ctx.reply(
      `🔐 Спочатку підключи свій Google акаунт — це займе 15 секунд.\n\n` +
      `👉 Натисни тут щоб авторизуватись:\n${url}\n\n` +
      `Після підтвердження я сам тебе повідомлю, що все готово.`,
      { reply_markup: mainMenuKeyboard.reply_markup, link_preview_options: { is_disabled: true } as any }
    );
    return false;
  }
  return true;
}

/**
 * Format date for display
 */
function formatDateTime(isoString: string): string {
  const date = new Date(isoString);
  return date.toLocaleString('uk-UA', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: config.app.timezone,
  });
}

const DAY_NAMES: Record<string, string> = {
  MO: 'понеділок', TU: 'вівторок', WE: 'середа',
  TH: 'четвер', FR: 'п\'ятниця', SA: 'субота', SU: 'неділя',
};

function formatRecurrence(r: import('../types/index.js').EventRecurrence): string {
  const days = r.byDay ? r.byDay.split(',').map((d) => DAY_NAMES[d] ?? d).join(', ') : '';
  const interval = r.interval && r.interval > 1 ? `кожні ${r.interval} ` : 'кожного ';
  if (r.frequency === 'DAILY') return r.interval && r.interval > 1 ? `Кожні ${r.interval} дні` : 'Щодня';
  if (r.frequency === 'WEEKLY') return days ? `${interval}${days}` : 'Щотижня';
  if (r.frequency === 'MONTHLY') return r.byMonthDay ? `Щомісяця ${r.byMonthDay}-го` : 'Щомісяця';
  return r.frequency;
}

/**
 * Format event for confirmation message
 */
function formatEventConfirmation(event: ParsedEvent, transcription?: string): string {
  const lines = [
    `✅ *${escapeMarkdown('Подія створена!')}*\n`,
    `📌 *Назва:* ${escapeMarkdown(event.summary)}`,
    `🕐 *Початок:* ${escapeMarkdown(formatDateTime(event.startDateTime))}`,
    `🕑 *Кінець:* ${escapeMarkdown(formatDateTime(event.endDateTime))}`,
  ];

  if (event.description) {
    lines.push(`📝 *Опис:* ${escapeMarkdown(event.description)}`);
  }

  if (event.location) {
    lines.push(`📍 *Місце:* ${escapeMarkdown(event.location)}`);
  }

  if (event.guests && event.guests.length > 0) {
    const emailGuests = event.guests.filter((g) => g.includes('@'));
    const nameGuests = event.guests.filter((g) => !g.includes('@'));
    if (emailGuests.length > 0) {
      lines.push(`📧 *Запрошені:* ${escapeMarkdown(emailGuests.join(', '))} _\\(отримають запрошення\\)_`);
    }
    if (nameGuests.length > 0) {
      lines.push(`👤 *Учасники:* ${escapeMarkdown(nameGuests.join(', '))} _\\(додано в опис\\)_`);
    }
  }

  if (event.isReminder) {
    lines.push(`⏰ *Тип:* ${escapeMarkdown('Нагадування (цілий день)')}`);
  }

  if (event.recurrenceYearly) {
    lines.push(`🔄 *Повторення:* ${escapeMarkdown('Щороку')}`);
  }

  if (event.recurrence) {
    lines.push(`🔄 *Повторення:* ${escapeMarkdown(formatRecurrence(event.recurrence))}`);
  }

  const confidenceBadge =
    event.confidence >= 0.85 ? '✅ Впевнено розпізнано' :
    event.confidence >= 0.70 ? '⚠️ Перевір деталі події' :
    '❓ Низька впевненість — перевір';
  lines.push(`\n${escapeMarkdown(confidenceBadge)}`);

  if (transcription) {
    lines.push(`\n💬 *Розпізнаний текст:*\n_${escapeMarkdown(`"${transcription}"`)}_`);
  }

  return lines.join('\n');
}

/**
 * Escape special characters for Telegram MarkdownV2
 */
function escapeMarkdown(text: string): string {
  return text.replace(/[_*[\]()~`>#+\-=|{}.!]/g, '\\$&');
}

/**
 * Get parsing context from Telegram context
 */
function getParsingContext(ctx: Context): ParsingContext {
  const now = new Date();
  return {
    currentDateTime: now.toISOString(),
    timezone: config.app.timezone,
    userId: ctx.from?.id || 0,
    userName: ctx.from?.first_name || ctx.from?.username,
  };
}

/**
 * Check if user is allowed to use the bot
 */
function isUserAllowed(userId: number): boolean {
  if (config.telegram.allowedUserIds.length === 0) {
    return true; // No restrictions
  }
  return config.telegram.allowedUserIds.includes(userId);
}

/**
 * Format Google Calendar event for display
 */
function formatCalendarEvent(event: any): string {
  let startDate = 'Не вказано';
  let endDate = 'Не вказано';
  
  if (event.start?.dateTime) {
    // Timed event
    startDate = formatDateTime(event.start.dateTime);
  } else if (event.start?.date) {
    // All-day event
    const date = new Date(event.start.date);
    startDate = date.toLocaleDateString('uk-UA', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      timeZone: config.app.timezone,
    }) + ' (цілий день)';
  }
  
  if (event.end?.dateTime) {
    endDate = formatDateTime(event.end.dateTime);
  } else if (event.end?.date) {
    const date = new Date(event.end.date);
    endDate = date.toLocaleDateString('uk-UA', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      timeZone: config.app.timezone,
    }) + ' (цілий день)';
  }
  
  const lines = [
    `📌 *${escapeMarkdown(event.summary || 'Без назви')}*`,
    `🕐 *Початок:* ${escapeMarkdown(startDate)}`,
    `🕑 *Кінець:* ${escapeMarkdown(endDate)}`,
  ];

  if (event.description) {
    lines.push(`📝 *Опис:* ${escapeMarkdown(event.description)}`);
  }

  if (event.location) {
    lines.push(`📍 *Місце:* ${escapeMarkdown(event.location)}`);
  }

  return lines.join('\n');
}

/**
 * Encode eventId for callback_data (to avoid issues with special characters)
 * Using URL encoding instead of base64 for better compatibility
 */
function encodeEventId(eventId: string): string {
  // Use URL encoding which handles special characters better
  return encodeURIComponent(eventId);
}

/**
 * Decode eventId from callback_data
 */
function decodeEventId(encoded: string): string {
  try {
    // Remove any whitespace
    const clean = encoded.trim();
    const decoded = decodeURIComponent(clean);
    console.log('Decoding eventId:', { 
      encoded: clean.substring(0, 50) + (clean.length > 50 ? '...' : ''), 
      decoded: decoded.substring(0, 50) + (decoded.length > 50 ? '...' : ''),
      length: decoded.length 
    });
    return decoded;
  } catch (error) {
    console.error('Failed to decode eventId:', {
      encoded: encoded.substring(0, 50),
      error: error instanceof Error ? error.message : 'Unknown error',
    });
    // Try to use as-is if decoding fails
    return encoded;
  }
}

/**
 * Create inline keyboard for event actions
 */
function createEventActionsKeyboard(eventId: string): InlineKeyboardMarkup {
  const encoded = encodeEventId(eventId);
  return {
    inline_keyboard: [
      [
        { text: '✏️ Редагувати', callback_data: `edit_${encoded}` },
        { text: '🗑️ Видалити', callback_data: `delete_${encoded}` },
      ],
      [
        { text: '📅 Відкрити в Calendar', url: `https://www.google.com/calendar/event?eid=${encodeURIComponent(eventId)}` },
      ],
    ],
  };
}

/**
 * Create inline keyboard for editing event fields
 */
function createEditFieldsKeyboard(eventId: string): InlineKeyboardMarkup {
  const encoded = encodeEventId(eventId);
  // Use | as separator to avoid conflicts with base64 characters
  return {
    inline_keyboard: [
      [
        { text: '📌 Назва', callback_data: `edit_field_${encoded}|summary` },
        { text: '📝 Опис', callback_data: `edit_field_${encoded}|description` },
      ],
      [
        { text: '🕐 Початок', callback_data: `edit_field_${encoded}|start` },
        { text: '🕑 Кінець', callback_data: `edit_field_${encoded}|end` },
      ],
      [
        { text: '🔄 Повторення', callback_data: `edit_field_${encoded}|recurrence` },
      ],
      [
        { text: '❌ Скасувати', callback_data: `cancel_edit_${encoded}` },
      ],
    ],
  };
}

/**
 * Повідомлення допомоги (для команди та кнопки меню)
 */
function getHelpMessage(): string {
  return `
🆘 *Допомога*

*Підтримувані формати дат:*
• Сьогодні, завтра, післязавтра
• Наступного понеділка/вівторка/\\.\\.\\.
• Через годину/день/тиждень
• О 10 ранку, о 15:00, о пів на третю

*Автоматичні теги:*
• SaaS \\→ \\#SaaS
• Blog/блог \\→ \\#Blog  
• LEADER\\-mAh \\→ \\#LEADER\\-mAh
• Meeting/зустріч \\→ \\#Meeting

*Команди:*
/events \\- Майбутні події
/tasks \\- Список завдань Google Tasks
/date \\- Події за датою
/search \\- Пошук подій
/free \\- Коли я вільний \\(вільні слоти\\)
/status \\- Статус бота
/logout \\- Відключити Google акаунт
/cancel \\- Скасувати редагування

*Події VS Завдання:*
• Якщо є конкретний час \\("завтра о 10"\\) → подія в Calendar
• Якщо нагадування без часу \\("купити хліб"\\) → завдання в Tasks

*Редагування подій:*
• Використай /events щоб побачити список подій
• Натисни кнопки "Редагувати" або "Видалити"
• Для редагування часу напиши новий час текстом

*Поради:*
• Говори чітко та повільно
• Вказуй конкретний час
• Додавай контекст для тегів
  `.trim();
}

/**
 * Повідомлення статусу (для команди та кнопки меню)
 */
function getStatusMessage(ctx: Context): string {
  const userId = ctx.from?.id ?? 0;
  const isAllowed = isUserAllowed(userId);
  const authorized = isUserAuthorized(userId);
  const info = authorized ? getUserInfo(userId) : undefined;
  const googleLine = authorized
    ? `🔐 Google: ${escapeMarkdown(info?.email || 'підключено')}`
    : `🔐 Google: ${escapeMarkdown('не підключено — використай /start')}`;
  return `
📊 *Статус*

👤 User ID: \`${userId}\`
✅ Доступ: ${escapeMarkdown(isAllowed ? 'Дозволено' : 'Заборонено')}
${googleLine}
🌍 Часовий пояс: ${escapeMarkdown(config.app.timezone)}
⏱ Тривалість за замовчуванням: ${escapeMarkdown(config.app.defaultEventDurationMinutes.toString())} хв
  `.trim();
}

const EVENTS_PAGE_SIZE = 5;

/**
 * Показати список майбутніх подій (використовується командою /events та кнопкою меню)
 */
async function runEventsList(ctx: Context, pageToken?: string, isNextPage = false): Promise<void> {
  if (!(await requireAuth(ctx))) return;
  const userId = ctx.from?.id ?? 0;

  await ctx.sendChatAction('typing');

  try {
    if (!isNextPage) {
      eventPagination.set(userId, { currentToken: undefined, nextToken: undefined, prevTokens: [], page: 1 });
      await ctx.reply('📅 Завантажую події...', { reply_markup: mainMenuKeyboard.reply_markup });
    }

    const state = eventPagination.get(userId) ?? { currentToken: undefined, nextToken: undefined, prevTokens: [], page: 1 };
    const { events, nextPageToken } = await listUpcomingEvents(userId, EVENTS_PAGE_SIZE, pageToken);

    if (events.length === 0) {
      await ctx.reply(state.page === 1 ? '📭 Немає майбутніх подій.' : '📭 Більше подій немає.');
      return;
    }

    for (const event of events) {
      if (!event.id) continue;
      await ctx.reply(formatCalendarEvent(event), {
        parse_mode: 'MarkdownV2',
        reply_markup: createEventActionsKeyboard(event.id),
      });
    }

    // Build pagination controls
    const navButtons: { text: string; callback_data: string }[] = [];
    if (state.prevTokens.length > 0) {
      navButtons.push({ text: '⬅️ Назад', callback_data: 'events_prev' });
    }
    if (nextPageToken) {
      navButtons.push({ text: '📄 Ще події', callback_data: 'events_next' });
    }

    const pageLabel = `Сторінка ${state.page}`;
    eventPagination.set(userId, {
      currentToken: pageToken,
      nextToken: nextPageToken,
      prevTokens: state.prevTokens,
      page: state.page,
    });

    if (navButtons.length > 0) {
      await ctx.reply(escapeMarkdown(pageLabel), {
        parse_mode: 'MarkdownV2',
        reply_markup: { inline_keyboard: [navButtons] },
      });
    }
  } catch (error) {
    console.error('Events list error:', error);
    await ctx.reply('❌ Помилка завантаження подій. Спробуйте пізніше.');
  }
}

/**
 * Відправити список подій у чат (з кнопками Редагувати/Видалити)
 */
async function sendEventsToChat(
  ctx: Context,
  events: Array<{ id?: string | null; summary?: string | null; start?: any; end?: any; description?: string | null; location?: string | null }>,
  emptyMessage: string
): Promise<void> {
  if (events.length === 0) {
    await ctx.reply(emptyMessage, { reply_markup: mainMenuKeyboard.reply_markup });
    return;
  }
  for (const event of events) {
    if (!event.id) {
      console.warn('Event without ID:', event.summary);
      continue;
    }
    const eventText = formatCalendarEvent(event);
    const keyboard = createEventActionsKeyboard(event.id);
    await ctx.reply(eventText, {
      parse_mode: 'MarkdownV2',
      reply_markup: keyboard,
    });
  }
}

/**
 * Отримати timeMin/timeMax для початку та кінця дня з ISO дати (з offset)
 */
function getDayRangeFromIso(isoDateTime: string): { timeMin: string; timeMax: string } {
  const datePart = isoDateTime.slice(0, 10);
  const offsetMatch = isoDateTime.match(/[-+]\d{2}:\d{2}$/);
  const offset = offsetMatch ? offsetMatch[0] : '+00:00';
  return {
    timeMin: `${datePart}T00:00:00${offset}`,
    timeMax: `${datePart}T23:59:59${offset}`,
  };
}

/**
 * Format a UTC timestamp (ms) as ISO 8601 with the same timezone offset as the reference ISO string.
 * Prevents hardcoded +00:00 when user's timezone differs from UTC.
 */
function buildIsoWithSameOffset(utcMs: number, referenceIso: string): string {
  const offsetMatch = referenceIso.match(/([-+]\d{2}:\d{2})$/);
  const tzOffset = offsetMatch ? offsetMatch[1] : '+00:00';
  const sign = tzOffset[0] === '+' ? 1 : -1;
  const [h, m] = tzOffset.slice(1).split(':').map(Number);
  const offsetMs = sign * (h * 60 + m) * 60000;
  const local = new Date(utcMs + offsetMs);
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())}` +
    `T${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())}:${pad(local.getUTCSeconds())}${tzOffset}`
  );
}

/**
 * Застосувати оновлення поля події з тексту користувача (для текстового та голосового редагування)
 */
async function applyEventEdit(
  ctx: Context,
  session: { eventId: string; field?: string },
  text: string
): Promise<void> {
  const userId = ctx.from?.id ?? 0;
  const { eventId, field } = session;

  await ctx.sendChatAction('typing');

  try {
    const eventResult = await getCalendarEvent(userId, eventId);

    if (!eventResult.success || !eventResult.event) {
      await ctx.reply('❌ Подію не знайдено');
      editSessions.delete(userId);
      return;
    }

    let updates: Partial<ParsedEvent> = {};

    if (field === 'summary') {
      updates.summary = text;
    } else if (field === 'description') {
      updates.description = text;
    } else if (field === 'recurrence') {
      await ctx.reply('🤖 Аналізую повторення...');
      const context = getParsingContext(ctx);
      const parseResult = await parseEventFromText(`подія яка повторюється: ${text}`, context);
      if (!parseResult.success || !parseResult.event) {
        await ctx.reply(`❌ Не вдалося розпізнати повторення: ${parseResult.error}`);
        editSessions.delete(userId);
        return;
      }
      const parsedEv = parseResult.event;
      if (parsedEv.recurrence) {
        updates.recurrence = parsedEv.recurrence;
      } else if (parsedEv.recurrenceYearly) {
        updates.recurrenceYearly = true;
      } else {
        await ctx.reply('❌ Не вдалося визначити правило повторення. Спробуй ще раз, наприклад: "щотижня в понеділок", "щомісяця 15-го", "щодня до 31 травня".');
        editSessions.delete(userId);
        return;
      }
    } else if (field === 'start' || field === 'end') {
      await ctx.reply('🤖 Аналізую новий час...');

      const cur = eventResult.event;
      const curStartRaw = cur?.start?.dateTime ?? cur?.start?.date;
      const eventDateIso = curStartRaw
        ? (curStartRaw.includes('T') ? curStartRaw.slice(0, 10) : curStartRaw)
        : undefined;
      const eventStartIso = curStartRaw?.includes('T') ? curStartRaw : undefined;

      const context = getParsingContext(ctx);
      const parseResult = await parseTimeFromText(text, context, {
        eventDateIso,
        eventStartIso,
      });

      if (!parseResult.success || !parseResult.event) {
        await ctx.reply(`❌ Не вдалося розпізнати час: ${parseResult.error}`);
        editSessions.delete(userId);
        return;
      }

      // Переносимо всю подію на новий час, зберігаючи тривалість — тоді діапазон завжди валідний
      const newStartIso = parseResult.event.startDateTime;
      const curStart = cur?.start?.dateTime ?? cur?.start?.date;
      const curEnd = cur?.end?.dateTime ?? cur?.end?.date;
      const durationMs =
        curStart && curEnd
          ? Math.max(new Date(curEnd).getTime() - new Date(curStart).getTime(), 60 * 60 * 1000)
          : 60 * 60 * 1000;
      const newStartMs = new Date(newStartIso).getTime();

      updates.startDateTime = newStartIso;
      updates.endDateTime = buildIsoWithSameOffset(newStartMs + durationMs, newStartIso);
    }

    const updateResult = await updateCalendarEvent(userId, eventId, updates, eventResult.event);

    if (updateResult.success) {
      editSessions.delete(userId);

      const updatedEventResult = await getCalendarEvent(userId, eventId);
      if (updatedEventResult.success && updatedEventResult.event) {
        const eventText = formatCalendarEvent(updatedEventResult.event);
        const keyboard = createEventActionsKeyboard(eventId);

        await ctx.reply(`✅ *${escapeMarkdown('Подію оновлено!')}*\n\n${eventText}`, {
          parse_mode: 'MarkdownV2',
          reply_markup: keyboard,
        });
      } else {
        await ctx.reply('✅ Подію оновлено!');
      }
    } else {
      editSessions.delete(userId);
      await ctx.reply(`❌ Помилка оновлення: ${updateResult.error}`);
    }
  } catch (error) {
    console.error('Edit event error:', error);
    await ctx.reply('❌ Сталася помилка. Спробуйте ще раз.');
    editSessions.delete(userId);
  }
}

/** Поріг впевненості: нижче — питаємо уточнення */
const CONFIDENCE_THRESHOLD = 0.75;

/** Час життя стану уточнення: 5 хвилин */
const CLARIFICATION_TTL_MS = 5 * 60 * 1000;

/** Повертає pending-стан якщо він ще не протух, інакше видаляє і повертає undefined */
function getValidPending(uid: number): ReturnType<typeof pendingClarification.get> {
  const pending = pendingClarification.get(uid);
  if (!pending) return undefined;
  if (Date.now() - pending.timestamp > CLARIFICATION_TTL_MS) {
    pendingClarification.delete(uid);
    return undefined;
  }
  return pending;
}

/**
 * Виконати дію за розумінням запиту користувача
 * @param currentMessage — поточний текст повідомлення (для create_event/query_search, якщо params не містять даних)
 */
async function executeUserIntent(ctx: Context, u: UserRequestUnderstanding, currentMessage?: string): Promise<void> {
  const context = getParsingContext(ctx);
  const userId = ctx.from?.id ?? 0;
  const fallbackText = currentMessage ?? (ctx.message && 'text' in ctx.message ? (ctx as any).message?.text : '');

  switch (u.intent) {
    case 'create_event': {
      const rawText = u.params.rawText?.trim() || fallbackText;
      if (!rawText) {
        await ctx.reply('Не вдалося визначити текст події. Напишіть, будь ласка, що саме додати.');
        return;
      }
      await ctx.reply('📝 Аналізую...');
      const aiResult = await parseEventFromText(rawText, context);
      if (!aiResult.success) {
        await ctx.reply(`❌ Не вдалося розпізнати подію: ${aiResult.error}`);
        return;
      }

      // Bulk events
      if (aiResult.events && aiResult.events.length > 0) {
        await ctx.reply(`📅 Створюю ${aiResult.events.length} події\\.\\.\\.`, { parse_mode: 'MarkdownV2' });
        const successes: { ev: typeof aiResult.events[0]; link?: string }[] = [];
        const failures: { ev: typeof aiResult.events[0]; error: string }[] = [];

        for (const ev of aiResult.events) {
          await ctx.sendChatAction('typing');
          const res = await createCalendarEvent(userId, ev);
          if (res.success) {
            successes.push({ ev, link: res.eventLink ?? undefined });
          } else {
            failures.push({ ev, error: res.error || 'Невідома помилка' });
          }
        }

        const successLines = successes.map(({ ev }) => {
          const time = ev.isReminder
            ? formatDateTime(ev.startDateTime).split(',').slice(0, 2).join(',')
            : formatDateTime(ev.startDateTime);
          return `• ${escapeMarkdown(ev.summary)} — ${escapeMarkdown(time)}`;
        });
        const header = `✅ *Готово\\! Додано ${successes.length} з ${aiResult.events.length} подій:*`;
        await ctx.reply([header, ...successLines].join('\n'), { parse_mode: 'MarkdownV2' });

        if (failures.length > 0) {
          const failLines = failures.map(({ ev, error }) =>
            `• ${escapeMarkdown(ev.summary)}: ${escapeMarkdown(error)}`
          );
          await ctx.reply(`⚠️ *Не вдалося створити ${failures.length}:*\n${failLines.join('\n')}`, { parse_mode: 'MarkdownV2' });
        }
        return;
      }

      if (!aiResult.event) {
        await ctx.reply('❌ Не вдалося розпізнати подію.');
        return;
      }
      await ctx.sendChatAction('typing');
      const calendarResult = await createCalendarEvent(userId, aiResult.event);
      if (!calendarResult.success) {
        await ctx.reply(`❌ Помилка створення: ${calendarResult.error}`);
        return;
      }
      await ctx.reply(formatEventConfirmation(aiResult.event, rawText), { parse_mode: 'MarkdownV2' });
      if (calendarResult.eventLink) {
        await ctx.reply(`🔗 [Відкрити в Google Calendar](${calendarResult.eventLink})`, { parse_mode: 'MarkdownV2' });
      }
      break;
    }
    case 'create_task': {
      await ctx.sendChatAction('typing');
      let title = u.params.taskTitle?.trim();
      let due = u.params.taskDue?.trim();
      let notes = u.params.taskNotes?.trim();

      // If AI didn't extract taskTitle cleanly, fall back to parseTaskFromText
      if (!title) {
        const parsed = await parseTaskFromText(fallbackText, context);
        if (!parsed.success || !parsed.task) {
          await ctx.reply(`❌ Не вдалося розпізнати завдання: ${parsed.error}`);
          return;
        }
        title = parsed.task.title;
        due = due || parsed.task.due;
        notes = notes || parsed.task.notes;
      }

      const result = await createTask(userId, { title, due, notes });
      if (!result.success) {
        await ctx.reply(`❌ Не вдалося додати завдання: ${result.error}`);
        return;
      }

      const lines = [`✅ *${escapeMarkdown('Завдання додано!')}*`, `📋 ${escapeMarkdown(title)}`];
      if (due) lines.push(`📅 До: ${escapeMarkdown(formatTaskDue(due))}`);
      if (notes) lines.push(`📝 ${escapeMarkdown(notes)}`);
      await ctx.reply(lines.join('\n'), { parse_mode: 'MarkdownV2' });
      break;
    }
    case 'list_tasks': {
      await ctx.sendChatAction('typing');
      const tasks = await listTasks(userId);
      await sendTasksToChat(ctx, tasks);
      break;
    }
    case 'complete_task': {
      const query = (u.params.query && u.params.query.trim()) || fallbackText;
      if (!query) {
        await ctx.reply('Напишіть, яке завдання виконано (назву або ключові слова).');
        return;
      }
      await ctx.sendChatAction('typing');
      const tasks = await listTasks(userId);
      const matches = findTasksByQuery(tasks, query);
      if (matches.length === 0) {
        await ctx.reply(`📭 Не знайшов завдання за запитом "${query}".`);
        return;
      }
      if (matches.length === 1) {
        const t = matches[0];
        const res = await completeTask(userId, t.id!);
        if (res.success) {
          await ctx.reply(`✅ Завдання виконано: *${escapeMarkdown(t.title || '')}*`, { parse_mode: 'MarkdownV2' });
        } else {
          await ctx.reply(`❌ Не вдалося позначити: ${res.error}`);
        }
        return;
      }
      // Several matches — let user choose
      await ctx.reply(
        `🔍 Знайшов ${matches.length} завдань. Обери, яке виконано:`,
        { reply_markup: { inline_keyboard: matches.slice(0, 10).map((t) => [{
            text: `✓ ${(t.title || '').slice(0, 50)}`,
            callback_data: `complete_task_${encodeURIComponent(t.id!)}`,
          }]) } }
      );
      break;
    }
    case 'query_date': {
      if (!u.params.date) {
        await ctx.reply('Не вказано дату. Напишіть, наприклад, "завтра" або "15 березня".');
        return;
      }
      await ctx.reply('📅 Шукаю події за датою...', { reply_markup: mainMenuKeyboard.reply_markup });
      const { timeMin, timeMax } = getDayRangeFromIso(u.params.date);
      const events = await listEventsInRange(userId, timeMin, timeMax);
      await sendEventsToChat(ctx, events, '📭 На обрану дату подій не знайдено.');
      break;
    }
    case 'query_search': {
      const query = (u.params.query && u.params.query.trim()) || fallbackText;
      if (!query) {
        await ctx.reply('Напишіть, яку подію шукати (назву, ім\'я тощо).');
        return;
      }
      await ctx.reply('🔍 Шукаю події...', { reply_markup: mainMenuKeyboard.reply_markup });
      const events = await searchEventsWithFallback(userId, query);
      await sendEventsToChat(ctx, events, '📭 За вашим запитом подій не знайдено.');
      break;
    }
    case 'query_availability': {
      if (!u.params.date) {
        await ctx.reply('Не вказано дату. Напишіть, наприклад, "коли я вільний завтра" або "є час у середу".');
        return;
      }
      await ctx.reply('🔎 Шукаю вільні слоти...', { reply_markup: mainMenuKeyboard.reply_markup });
      // Always anchor timeMin to start of day so AI returning mid-day datetime
      // doesn't accidentally crop the morning.
      const startRange = getDayRangeFromIso(u.params.date);
      const timeMin = startRange.timeMin;
      const timeMax = u.params.dateEnd
        ? getDayRangeFromIso(u.params.dateEnd).timeMax
        : startRange.timeMax;
      const result = await getFreeSlots(userId, timeMin, timeMax, 30);
      if (!result.success) {
        await ctx.reply(`❌ ${result.error}`);
        return;
      }
      const slots = clipSlotsToReasonableHours(result.slots ?? [], 30);
      if (slots.length === 0) {
        await ctx.reply('📭 У цей період вільних слотів >= 30 хв не знайдено.');
        return;
      }
      const slotLines = slots.slice(0, 10).map((s) =>
        `• ${escapeMarkdown(formatSlotRange(s))} _\\(${escapeMarkdown(formatDuration(s.durationMinutes))}\\)_`
      );
      await ctx.reply(
        `🟢 *${escapeMarkdown('Вільні слоти:')}*\n${slotLines.join('\n')}`,
        { parse_mode: 'MarkdownV2' }
      );
      break;
    }
    case 'list_upcoming': {
      await runEventsList(ctx);
      break;
    }
    case 'cancel_clarification':
      await ctx.reply('Зрозуміло, нічого не змінюю.');
      break;
    case 'unknown':
    default:
      await ctx.reply(
        'Уточніть, будь ласка: ви хочете створити подію, додати завдання, знайти подію, дізнатися вільний час чи показати найближчі події?'
      );
  }
}

/**
 * Format Google Tasks "due" (date portion of ISO) as readable Ukrainian date
 */
function formatTaskDue(due: string): string {
  const d = new Date(due);
  if (isNaN(d.getTime())) return due;
  return d.toLocaleDateString('uk-UA', {
    weekday: 'short',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: config.app.timezone,
  });
}

/**
 * Format a free slot as "завтра 10:00–12:30"
 */
function formatSlotRange(s: FreeSlot): string {
  const start = new Date(s.start);
  const end = new Date(s.end);
  const dateStr = start.toLocaleDateString('uk-UA', {
    weekday: 'short', month: 'short', day: 'numeric', timeZone: config.app.timezone,
  });
  const startTime = start.toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit', timeZone: config.app.timezone });
  const endTime = end.toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit', timeZone: config.app.timezone });
  return `${dateStr}, ${startTime}–${endTime}`;
}

function formatDuration(minutes: number): string {
  if (minutes >= 60) {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return m > 0 ? `${h} год ${m} хв` : `${h} год`;
  }
  return `${minutes} хв`;
}

/**
 * Keep slots within reasonable hours (08:00 – 22:00) to avoid showing "free at 3am".
 * Slots spanning multiple days or extending past 22:00 are split/clipped per-day,
 * so a fully empty day still surfaces as 08:00–22:00.
 */
const REASONABLE_START_HOUR = 8;
const REASONABLE_END_HOUR = 22;

function clipSlotsToReasonableHours(slots: FreeSlot[], minMinutes: number): FreeSlot[] {
  const tz = config.app.timezone;
  const out: FreeSlot[] = [];
  for (const s of slots) {
    const start = new Date(s.start);
    const end = new Date(s.end);
    // Iterate per local-day from start to end
    const cursor = new Date(start);
    while (cursor < end) {
      const dayStart = startOfLocalDayWithHour(cursor, tz, REASONABLE_START_HOUR);
      const dayEnd = startOfLocalDayWithHour(cursor, tz, REASONABLE_END_HOUR);
      const segStart = new Date(Math.max(start.getTime(), dayStart.getTime()));
      const segEnd = new Date(Math.min(end.getTime(), dayEnd.getTime()));
      if (segEnd > segStart) {
        const dur = Math.floor((segEnd.getTime() - segStart.getTime()) / 60000);
        if (dur >= minMinutes) {
          out.push({ start: segStart.toISOString(), end: segEnd.toISOString(), durationMinutes: dur });
        }
      }
      // advance to next local midnight
      cursor.setTime(startOfLocalDayWithHour(cursor, tz, 24).getTime());
    }
  }
  return out;
}

/** Build a Date corresponding to `hour:00` on the local-tz day containing `ref`. */
function startOfLocalDayWithHour(ref: Date, tz: string, hour: number): Date {
  // Get YYYY-MM-DD in target tz
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
  const [y, m, d] = fmt.format(ref).split('-').map((x) => parseInt(x, 10));
  // Compute UTC offset of tz at noon that day to convert local hour → UTC ms
  const utcAtLocalNoon = Date.UTC(y, m - 1, d, 12, 0, 0);
  const local = new Date(utcAtLocalNoon).toLocaleString('en-US', { timeZone: tz, hour12: false });
  // Parse local string, compute offset
  const parsed = new Date(local + 'Z'); // treat as UTC for math
  const offsetMs = parsed.getTime() - utcAtLocalNoon;
  // Local hour:00 in UTC = UTC midnight of that day + hour*ms - offset
  const utcMidnight = Date.UTC(y, m - 1, d, 0, 0, 0);
  return new Date(utcMidnight + hour * 3600_000 - offsetMs);
}

/**
 * Fuzzy-match tasks by query (case-insensitive substring on title/notes)
 */
function findTasksByQuery(tasks: tasks_v1.Schema$Task[], query: string): tasks_v1.Schema$Task[] {
  const q = query.toLowerCase().trim();
  if (!q) return [];
  const direct = tasks.filter((t) =>
    (t.title?.toLowerCase().includes(q) || t.notes?.toLowerCase().includes(q))
  );
  if (direct.length > 0) return direct;
  // Fallback: per-word
  const words = q.split(/\s+/).filter((w) => w.length >= 3);
  if (words.length === 0) return [];
  return tasks.filter((t) => {
    const hay = `${t.title ?? ''} ${t.notes ?? ''}`.toLowerCase();
    return words.some((w) => hay.includes(w));
  });
}

/**
 * Send a formatted list of tasks with inline action buttons (complete / delete)
 */
async function sendTasksToChat(ctx: Context, tasks: tasks_v1.Schema$Task[]): Promise<void> {
  if (tasks.length === 0) {
    await ctx.reply('📭 У тебе немає активних завдань. Додай через "купити молоко до п\'ятниці" або натисни голосову.', {
      reply_markup: mainMenuKeyboard.reply_markup,
    });
    return;
  }

  await ctx.reply(`📋 *${escapeMarkdown('Твої завдання:')}*`, {
    parse_mode: 'MarkdownV2',
    reply_markup: mainMenuKeyboard.reply_markup,
  });

  for (const t of tasks) {
    if (!t.id) continue;
    const lines: string[] = [`📌 *${escapeMarkdown(t.title || 'Без назви')}*`];
    if (t.due) lines.push(`📅 До: ${escapeMarkdown(formatTaskDue(t.due))}`);
    if (t.notes) lines.push(`📝 ${escapeMarkdown(t.notes)}`);

    const encoded = encodeURIComponent(t.id);
    await ctx.reply(lines.join('\n'), {
      parse_mode: 'MarkdownV2',
      reply_markup: {
        inline_keyboard: [[
          { text: '✅ Виконано', callback_data: `complete_task_${encoded}` },
          { text: '🗑️ Видалити', callback_data: `delete_task_${encoded}` },
        ]],
      },
    });
  }
}

/**
 * Setup bot handlers
 */
export function setupHandlers(bot: Telegraf): void {
  // Показати команди бота при натисканні "/" у клієнті
  bot.telegram.setMyCommands([
    { command: 'start', description: 'Підключити Google акаунт' },
    { command: 'help', description: 'Допомога' },
    { command: 'status', description: 'Статус бота' },
    { command: 'events', description: 'Список подій' },
    { command: 'tasks', description: 'Список завдань' },
    { command: 'date', description: 'Події за датою' },
    { command: 'search', description: 'Пошук подій' },
    { command: 'free', description: 'Коли я вільний' },
    { command: 'logout', description: 'Відключити Google акаунт' },
    { command: 'cancel', description: 'Скасувати редагування' },
  ]).catch(() => {});

  // Start command
  bot.start(async (ctx) => {
    const userId = ctx.from?.id ?? 0;
    if (!isUserAllowed(userId)) {
      await ctx.reply('⛔ У вас немає доступу до цього бота.');
      return;
    }

    const authorized = isUserAuthorized(userId);
    if (!authorized) {
      const url = getAuthUrl(userId);
      const welcome = `
🗓 *Привіт, ${escapeMarkdown(ctx.from?.first_name || 'друже')}\\!*

Я AI Calendar Assistant\\. Керую твоїм Google Calendar та Google Tasks голосом або текстом українською\\.

*Крок 1 — підключи свій Google акаунт \\(15 секунд\\):*
      `.trim();
      await ctx.reply(welcome, {
        parse_mode: 'MarkdownV2',
        reply_markup: mainMenuKeyboard.reply_markup,
      });
      await ctx.reply(`👉 ${url}\n\nПісля підтвердження я сам тебе повідомлю.`, {
        link_preview_options: { is_disabled: true } as any,
      });
      return;
    }

    const info = getUserInfo(userId);
    const welcomeMessage = `
🗓 *З поверненням, ${escapeMarkdown(ctx.from?.first_name || 'друже')}\\!*

${info?.email ? `📧 Google: ${escapeMarkdown(info.email)}\n\n` : ''}*Що я вмію:*
• 📅 Події: "завтра о 10 зустріч з клієнтом"
• 📋 Завдання: "купити молоко до п'ятниці"
• 🔎 Вільний час: "коли я вільний завтра?"
• ❓ Пошук: "коли день народження Яни?"

*Команди:* /help /events /tasks /free /status /logout
    `.trim();

    await ctx.reply(welcomeMessage, {
      parse_mode: 'MarkdownV2',
      reply_markup: mainMenuKeyboard.reply_markup,
    });
  });

  // Help command
  bot.help((ctx) => {
    ctx.reply(getHelpMessage(), {
      parse_mode: 'MarkdownV2',
      reply_markup: mainMenuKeyboard.reply_markup,
    });
  });

  // Status command
  bot.command('status', (ctx) => {
    ctx.reply(getStatusMessage(ctx), {
      parse_mode: 'MarkdownV2',
      reply_markup: mainMenuKeyboard.reply_markup,
    });
  });

  // Events list command
  bot.command('events', (ctx) => runEventsList(ctx));

  // Tasks list command
  bot.command('tasks', async (ctx) => {
    if (!(await requireAuth(ctx))) return;
    const userId = ctx.from?.id ?? 0;
    await ctx.sendChatAction('typing');
    const tasks = await listTasks(userId);
    await sendTasksToChat(ctx, tasks);
  });

  // Free time command: /free завтра | /free цього тижня
  bot.command('free', async (ctx) => {
    if (!(await requireAuth(ctx))) return;
    const userId = ctx.from?.id ?? 0;
    const arg = (ctx.message as any).text?.replace(/^\/free\s*/i, '').trim() || 'сьогодні';
    await ctx.sendChatAction('typing');
    const context = getParsingContext(ctx);
    const parseResult = await parseEventFromText(`подія ${arg} о 12:00`, context);
    if (!parseResult.success || !parseResult.event) {
      await ctx.reply(`❌ Не вдалося розпізнати дату: ${parseResult.error}`);
      return;
    }
    const { timeMin, timeMax } = getDayRangeFromIso(parseResult.event.startDateTime);
    const result = await getFreeSlots(userId, timeMin, timeMax, 30);
    if (!result.success) {
      await ctx.reply(`❌ ${result.error}`);
      return;
    }
    const slots = clipSlotsToReasonableHours(result.slots ?? [], 30);
    if (slots.length === 0) {
      await ctx.reply('📭 Вільних слотів >= 30 хв у цей день немає.');
      return;
    }
    const slotLines = slots.slice(0, 10).map((s) =>
      `• ${escapeMarkdown(formatSlotRange(s))} _\\(${escapeMarkdown(formatDuration(s.durationMinutes))}\\)_`
    );
    await ctx.reply(
      `🟢 *${escapeMarkdown('Вільні слоти:')}*\n${slotLines.join('\n')}`,
      { parse_mode: 'MarkdownV2' }
    );
  });

  // Logout command: revoke Google tokens
  bot.command('logout', async (ctx) => {
    const userId = ctx.from?.id ?? 0;
    if (!isUserAuthorized(userId)) {
      await ctx.reply('Ти ще не підключений. Натисни /start щоб авторизуватись.');
      return;
    }
    await logoutUser(userId);
    await ctx.reply('✅ Google акаунт відключено. Щоб знову працювати — натисни /start.');
  });

  // Events by date: /date завтра | /date 15.02.2026
  bot.command('date', async (ctx) => {
    if (!(await requireAuth(ctx))) return;
    const userId = ctx.from?.id ?? 0;
    const arg = (ctx.message as any).text?.replace(/^\/date\s*/i, '').trim() || '';
    if (!arg) {
      await ctx.reply('Напишіть дату, наприклад: /date завтра або /date 15.02.2026', {
        reply_markup: mainMenuKeyboard.reply_markup,
      });
      return;
    }
    await ctx.sendChatAction('typing');
    try {
      await ctx.reply('📅 Шукаю події за датою...', {
        reply_markup: mainMenuKeyboard.reply_markup,
      });
      const context = getParsingContext(ctx);
      const parseResult = await parseEventFromText(`подія ${arg} о 12:00`, context);
      if (!parseResult.success || !parseResult.event) {
        await ctx.reply(`❌ Не вдалося розпізнати дату: ${parseResult.error}`);
        return;
      }
      const { timeMin, timeMax } = getDayRangeFromIso(parseResult.event.startDateTime);
      const events = await listEventsInRange(userId, timeMin, timeMax);
      await sendEventsToChat(ctx, events, `📭 Немає подій на обрану дату.`);
    } catch (error) {
      console.error('Date command error:', error);
      await ctx.reply('❌ Помилка. Спробуйте ще раз.');
    }
  });

  // Search events: /search зустріч клієнт
  bot.command('search', async (ctx) => {
    if (!(await requireAuth(ctx))) return;
    const userId = ctx.from?.id ?? 0;
    const query = (ctx.message as any).text?.replace(/^\/search\s*/i, '').trim() || '';
    if (!query) {
      await ctx.reply('Напишіть запит пошуку, наприклад: /search зустріч клієнт', {
        reply_markup: mainMenuKeyboard.reply_markup,
      });
      return;
    }
    await ctx.sendChatAction('typing');
    try {
      await ctx.reply('🔍 Шукаю події...', {
        reply_markup: mainMenuKeyboard.reply_markup,
      });
      const events = await searchEventsWithFallback(userId, query);
      await sendEventsToChat(ctx, events, '📭 За вашим запитом подій не знайдено.');
    } catch (error) {
      console.error('Search command error:', error);
      await ctx.reply('❌ Помилка пошуку. Спробуйте ще раз.');
    }
  });

  // Callback query handlers (for inline buttons)
  bot.on('callback_query', async (ctx) => {
    const userId = ctx.from?.id;
    const data = 'data' in ctx.callbackQuery ? ctx.callbackQuery.data : undefined;

    if (!isUserAllowed(userId || 0)) {
      await ctx.answerCbQuery('⛔ У вас немає доступу.');
      return;
    }
    if (!isUserAuthorized(userId || 0)) {
      const url = getAuthUrl(userId || 0);
      await ctx.answerCbQuery('🔐 Підключи Google акаунт');
      await ctx.reply(
        `🔐 Спочатку підключи свій Google акаунт:\n${url}`,
        { link_preview_options: { is_disabled: true } as any }
      );
      return;
    }

    if (!data) {
      await ctx.answerCbQuery('❌ Помилка');
      return;
    }

    try {
      // Task: mark complete
      if (data.startsWith('complete_task_')) {
        const taskId = decodeURIComponent(data.replace('complete_task_', ''));
        const result = await completeTask(userId || 0, taskId);
        if (result.success) {
          await ctx.editMessageText(`✅ *${escapeMarkdown('Завдання виконано')}*`, { parse_mode: 'MarkdownV2' });
          await ctx.answerCbQuery('Виконано!');
        } else {
          await ctx.answerCbQuery(`❌ ${result.error}`);
        }
        return;
      }

      // Task: delete
      if (data.startsWith('delete_task_')) {
        const taskId = decodeURIComponent(data.replace('delete_task_', ''));
        const result = await deleteTask(userId || 0, taskId);
        if (result.success) {
          await ctx.editMessageText(`🗑️ *${escapeMarkdown('Завдання видалено')}*`, { parse_mode: 'MarkdownV2' });
          await ctx.answerCbQuery('Видалено');
        } else {
          await ctx.answerCbQuery(`❌ ${result.error}`);
        }
        return;
      }

      // Voice edit confirmation
      if (data === 'voice_edit_confirm' || data === 'voice_edit_cancel' || data === 'voice_edit_abort') {
        const pending = pendingVoiceEdit.get(userId || 0);
        if (!pending) {
          await ctx.answerCbQuery('Сесія застаріла. Спробуй ще раз.');
          return;
        }
        pendingVoiceEdit.delete(userId || 0);

        if (data === 'voice_edit_abort') {
          editSessions.delete(userId || 0);
          await ctx.editMessageText('❌ Редагування скасовано.');
          await ctx.answerCbQuery();
          return;
        }

        if (data === 'voice_edit_cancel') {
          await ctx.editMessageText('✍️ Надішли нове значення текстом.');
          await ctx.answerCbQuery();
          return;
        }

        await ctx.deleteMessage().catch(() => {});
        await ctx.answerCbQuery();
        await applyEventEdit(ctx, pending.session, pending.transcription);
        return;
      }

      // Pagination: next page
      if (data === 'events_next') {
        const state = eventPagination.get(userId || 0);
        if (!state?.nextToken) { await ctx.answerCbQuery('Більше подій немає.'); return; }
        // Push current page's load token onto prev stack so we can reload it on "back"
        const prevTokens: (string | undefined)[] = [...state.prevTokens, state.currentToken];
        const nextToken = state.nextToken;
        eventPagination.set(userId || 0, { currentToken: nextToken, nextToken: undefined, prevTokens, page: state.page + 1 });
        await ctx.answerCbQuery();
        await ctx.deleteMessage().catch(() => {});
        await runEventsList(ctx, nextToken, true);
        return;
      }

      // Pagination: previous page
      if (data === 'events_prev') {
        const state = eventPagination.get(userId || 0);
        if (!state || state.prevTokens.length === 0) { await ctx.answerCbQuery(); return; }
        const prevTokens: (string | undefined)[] = [...state.prevTokens];
        const prevToken = prevTokens.pop(); // token that was used to load the previous page
        eventPagination.set(userId || 0, { currentToken: prevToken, nextToken: undefined, prevTokens, page: state.page - 1 });
        await ctx.answerCbQuery();
        await ctx.deleteMessage().catch(() => {});
        await runEventsList(ctx, prevToken, true);
        return;
      }

      // Edit event - show fields to edit
      if (data.startsWith('edit_') && !data.startsWith('edit_field_')) {
        const encoded = data.replace('edit_', '');
        let eventId: string;
        try {
          eventId = decodeEventId(encoded);
        } catch (decodeError) {
          console.error('Failed to decode eventId:', decodeError);
          await ctx.answerCbQuery('❌ Помилка декодування');
          return;
        }
        console.log('Getting event for edit, eventId:', eventId, 'encoded:', encoded);

        const eventResult = await getCalendarEvent(userId || 0, eventId);
        console.log('Event result:', {
          success: eventResult.success,
          hasEvent: !!eventResult.event,
          error: eventResult.error,
        });

        if (!eventResult.success || !eventResult.event) {
          console.error('Event not found:', eventId, eventResult.error);
          await ctx.answerCbQuery('❌ Подію не знайдено');
          const errorMsg = escapeMarkdown(eventResult.error || 'Подію не знайдено');
          await ctx.reply(`❌ ${escapeMarkdown('Помилка:')} ${errorMsg}\n\nEventId: \`${escapeMarkdown(eventId)}\``, {
            parse_mode: 'MarkdownV2',
          });
          return;
        }

        const eventText = formatCalendarEvent(eventResult.event);
        const keyboard = createEditFieldsKeyboard(eventId);

        await ctx.editMessageText(
          `${eventText}\n\n✏️ *${escapeMarkdown('Що хочеш редагувати?')}*`,
          {
            parse_mode: 'MarkdownV2',
            reply_markup: keyboard,
          }
        );

        await ctx.answerCbQuery();
      }

      // Edit specific field
      else if (data.startsWith('edit_field_')) {
        const rest = data.replace('edit_field_', '');
        const parts = rest.split('|');
        if (parts.length !== 2) {
          console.error('Invalid edit_field format:', data);
          await ctx.answerCbQuery('❌ Помилка формату');
          return;
        }
        const encoded = parts[0];
        const field = parts[1];
        const eventId = decodeEventId(encoded);
        console.log('Editing field:', field, 'eventId:', eventId, 'encoded:', encoded);

        const existingSession = editSessions.get(userId || 0);
        if (existingSession && existingSession.eventId !== eventId) {
          await ctx.answerCbQuery('Одне редагування вже активне. Введіть /cancel для скасування.');
          return;
        }

        editSessions.set(userId || 0, { eventId, field });

        const fieldNames: Record<string, string> = {
          summary: 'назву',
          description: 'опис',
          start: 'час початку',
          end: 'час кінця',
          recurrence: 'правило повторення',
        };

        const fieldName = escapeMarkdown(fieldNames[field] || field);

        // Fetch current value to show in banner
        let currentValueLine = '';
        try {
          const currentEventResult = await getCalendarEvent(userId || 0, eventId);
          if (currentEventResult.success && currentEventResult.event) {
            const ev = currentEventResult.event;
            let currentValue: string | undefined;
            if (field === 'summary') currentValue = ev.summary ?? undefined;
            else if (field === 'description') currentValue = ev.description ?? undefined;
            else if (field === 'start') currentValue = ev.start?.dateTime ? formatDateTime(ev.start.dateTime) : ev.start?.date ?? undefined;
            else if (field === 'end') currentValue = ev.end?.dateTime ? formatDateTime(ev.end.dateTime) : ev.end?.date ?? undefined;
            else if (field === 'recurrence') {
              if (ev.recurrence && ev.recurrence.length > 0) currentValue = ev.recurrence.join('; ');
              else currentValue = '(не повторюється)';
            }
            const displayValue = currentValue?.trim() || '(не вказано)';
            currentValueLine = `\n📋 *Зараз:* ${escapeMarkdown(displayValue)}`;
          }
        } catch { /* non-critical, skip banner */ }

        const isRecurrenceField = field === 'recurrence';
        const recurrenceHint = isRecurrenceField
          ? `\n\n📎 _Наприклад: "щотижня в понеділок", "щомісяця 15\\-го", "щодня до 31 травня", "щороку"_`
          : '';
        const promptPrefix = isRecurrenceField ? '✏️ Надішли нове' : '✏️ Надішли нову';
        await ctx.editMessageText(
          `${promptPrefix} ${fieldName} для події\\.${currentValueLine}${recurrenceHint}\n\nАбо натисни /cancel щоб скасувати\\.`,
          { parse_mode: 'MarkdownV2' }
        );

        await ctx.answerCbQuery();
      }

      // Delete event
      else if (data.startsWith('delete_') && !data.startsWith('confirm_delete_') && !data.startsWith('cancel_delete_')) {
        const encoded = data.replace('delete_', '');
        const eventId = decodeEventId(encoded);
        console.log('Deleting event, eventId:', eventId);

        const encodedForConfirm = encodeEventId(eventId);

        // Check if recurring to offer single-instance vs series delete
        let isRecurring = false;
        try {
          const eventResult = await getCalendarEvent(userId || 0, eventId);
          if (eventResult.success && eventResult.event) {
            isRecurring = !!(
              (eventResult.event.recurrence && eventResult.event.recurrence.length > 0) ||
              eventResult.event.recurringEventId
            );
          }
        } catch { /* non-critical — fall back to simple delete */ }

        if (isRecurring) {
          await ctx.editMessageText(
            `🗑️ *${escapeMarkdown('Видалити повторювану подію?')}*\n\n${escapeMarkdown('Виберіть, що саме видалити:')}`,
            {
              parse_mode: 'MarkdownV2',
              reply_markup: {
                inline_keyboard: [
                  [{ text: '📌 Тільки цю', callback_data: `confirm_delete_one_${encodedForConfirm}` }],
                  [{ text: '🔄 Всю серію повторень', callback_data: `confirm_delete_all_${encodedForConfirm}` }],
                  [{ text: '❌ Скасувати', callback_data: `cancel_delete_${encodedForConfirm}` }],
                ],
              },
            }
          );
        } else {
          await ctx.editMessageText(
            `🗑️ *${escapeMarkdown('Видалити подію?')}*\n\n${escapeMarkdown('Цю дію неможливо скасувати.')}`,
            {
              parse_mode: 'MarkdownV2',
              reply_markup: {
                inline_keyboard: [
                  [
                    { text: '✅ Так, видалити', callback_data: `confirm_delete_${encodedForConfirm}` },
                    { text: '❌ Скасувати', callback_data: `cancel_delete_${encodedForConfirm}` },
                  ],
                ],
              },
            }
          );
        }

        await ctx.answerCbQuery();
      }

      // Confirm delete one instance (recurring)
      else if (data.startsWith('confirm_delete_one_')) {
        const encoded = data.replace('confirm_delete_one_', '');
        const eventId = decodeEventId(encoded);
        console.log('Confirming delete one instance, eventId:', eventId);
        const result = await deleteCalendarEvent(userId || 0, eventId);

        if (result.success) {
          await ctx.editMessageText(
            `✅ *${escapeMarkdown('Цю подію видалено')}*\n_${escapeMarkdown('Серія повторень збережена.')}_`,
            { parse_mode: 'MarkdownV2' }
          );
          await ctx.answerCbQuery('Подію видалено');
        } else {
          await ctx.answerCbQuery(`❌ Помилка: ${result.error}`);
        }
      }

      // Confirm delete entire series (recurring)
      else if (data.startsWith('confirm_delete_all_')) {
        const encoded = data.replace('confirm_delete_all_', '');
        const eventId = decodeEventId(encoded);
        console.log('Confirming delete series, eventId:', eventId);
        const result = await deleteCalendarEventSeries(userId || 0, eventId);

        if (result.success) {
          await ctx.editMessageText(`✅ *${escapeMarkdown('Всю серію повторень видалено')}*`, {
            parse_mode: 'MarkdownV2',
          });
          await ctx.answerCbQuery('Серію видалено');
        } else {
          await ctx.answerCbQuery(`❌ Помилка: ${result.error}`);
        }
      }

      // Confirm delete (non-recurring)
      else if (data.startsWith('confirm_delete_')) {
        const encoded = data.replace('confirm_delete_', '');
        const eventId = decodeEventId(encoded);
        console.log('Confirming delete, eventId:', eventId);
        const result = await deleteCalendarEvent(userId || 0, eventId);

        if (result.success) {
          await ctx.editMessageText(`✅ *${escapeMarkdown('Подію видалено')}*`, {
            parse_mode: 'MarkdownV2',
          });
          await ctx.answerCbQuery('Подію видалено');
        } else {
          await ctx.answerCbQuery(`❌ Помилка: ${result.error}`);
        }
      }

      // Cancel delete
      else if (data.startsWith('cancel_delete_')) {
        const encoded = data.replace('cancel_delete_', '');
        const eventId = decodeEventId(encoded);
        console.log('Canceling delete, eventId:', eventId);
        const eventResult = await getCalendarEvent(userId || 0, eventId);

        if (eventResult.success && eventResult.event) {
          const eventText = formatCalendarEvent(eventResult.event);
          const keyboard = createEventActionsKeyboard(eventId);

          await ctx.editMessageText(eventText, {
            parse_mode: 'MarkdownV2',
            reply_markup: keyboard,
          });
        }

        await ctx.answerCbQuery('Скасовано');
      }

      // Cancel edit
      else if (data.startsWith('cancel_edit_')) {
        const encoded = data.replace('cancel_edit_', '');
        const eventId = decodeEventId(encoded);
        console.log('Canceling edit, eventId:', eventId);
        editSessions.delete(userId || 0);

        const eventResult = await getCalendarEvent(userId || 0, eventId);

        if (eventResult.success && eventResult.event) {
          const eventText = formatCalendarEvent(eventResult.event);
          const keyboard = createEventActionsKeyboard(eventId);

          await ctx.editMessageText(eventText, {
            parse_mode: 'MarkdownV2',
            reply_markup: keyboard,
          });
        }

        await ctx.answerCbQuery('Редагування скасовано');
      }
    } catch (error) {
      console.error('Callback query error:', error);
      await ctx.answerCbQuery('❌ Сталася помилка');
    }
  });

  // Handle text messages for editing events and creating new events
  bot.on(message('text'), async (ctx) => {
    const userId = ctx.from?.id;
    const text = ctx.message.text;

    // Кнопки постійного меню — той самий результат, що й команди
    if (text === MENU_BTN_EVENTS) {
      await runEventsList(ctx);
      return;
    }
    if (text === MENU_BTN_TASKS) {
      if (!(await requireAuth(ctx))) return;
      const uid = ctx.from?.id ?? 0;
      await ctx.sendChatAction('typing');
      const tasks = await listTasks(uid);
      await sendTasksToChat(ctx, tasks);
      return;
    }
    if (text === MENU_BTN_HELP) {
      await ctx.reply(getHelpMessage(), {
        parse_mode: 'MarkdownV2',
        reply_markup: mainMenuKeyboard.reply_markup,
      });
      return;
    }
    if (text === MENU_BTN_STATUS) {
      await ctx.reply(getStatusMessage(ctx), {
        parse_mode: 'MarkdownV2',
        reply_markup: mainMenuKeyboard.reply_markup,
      });
      return;
    }

    // Handle commands first
    if (text.startsWith('/')) {
      // Handle cancel command
      if (text === '/cancel') {
        const session = editSessions.get(userId || 0);
        if (session) {
          editSessions.delete(userId || 0);
          await ctx.reply('❌ Редагування скасовано');
        } else {
          await ctx.reply('Немає активного редагування');
        }
      }
      // Other commands are handled by their specific handlers
      return;
    }

    // If user typed text instead of pressing voice-edit confirmation buttons — use text as edit value
    const voicePending = pendingVoiceEdit.get(userId || 0);
    if (voicePending && !text.startsWith('/')) {
      if (!(await requireAuth(ctx))) return;
      pendingVoiceEdit.delete(userId || 0);
      await applyEventEdit(ctx, voicePending.session, text);
      return;
    }

    // Check if user is in edit mode
    const session = editSessions.get(userId || 0);
    if (!session) {
      // Not editing: smart understanding + optional clarification
      if (!(await requireAuth(ctx))) return;

      await ctx.sendChatAction('typing');

      try {
        const context = getParsingContext(ctx);
        const uid = userId ?? 0;
        const pending = getValidPending(uid);

        const result = pending
          ? await understandUserRequest(text, context, pending)
          : await understandUserRequest(text, context);

        if (!result.success || !result.understanding) {
          await ctx.reply(result.error ? `❌ ${result.error}` : '❌ Не вдалося зрозуміти запит. Спробуйте інакше.');
          if (pending) pendingClarification.delete(uid);
          return;
        }

        const u = result.understanding;

        if (pending) {
          pendingClarification.delete(uid);
        }

        const needsClarification =
          (u.clarificationQuestion || u.confidence < CONFIDENCE_THRESHOLD) &&
          u.intent !== 'cancel_clarification';

        if (needsClarification && !pending) {
          pendingClarification.set(uid, {
            intent: u.intent,
            params: u.params,
            clarificationQuestion: u.clarificationQuestion || 'Уточніть, будь ласка, що ви хочете зробити.',
            summary: u.summary,
            userMessage: text,
            timestamp: Date.now(),
          });
          const reply = u.summary
            ? `${u.summary}\n\nПравильно? (Напишіть "так" або уточніть.)`
            : (u.clarificationQuestion || 'Уточніть, будь ласка.');
          await ctx.reply(reply, { reply_markup: mainMenuKeyboard.reply_markup });
          return;
        }

        await executeUserIntent(ctx, u, text);
      } catch (error) {
        console.error('Text handler error:', error);
        await ctx.reply('❌ Сталася помилка. Спробуйте ще раз.');
        pendingClarification.delete(userId ?? 0);
      }
      return;
    }

    // User is editing an event
    if (!(await requireAuth(ctx))) {
      editSessions.delete(userId || 0);
      return;
    }

    await applyEventEdit(ctx, session, text);
  });

  // Voice message handler
  bot.on(message('voice'), async (ctx) => {
    const userId = ctx.from?.id;

    // Check access + OAuth
    if (!(await requireAuth(ctx))) return;

    // If user is in edit mode, treat voice as the new value for the field
    const editSession = editSessions.get(userId || 0);
    if (editSession) {
      await ctx.sendChatAction('typing');
      try {
        const voice = ctx.message.voice;
        const file = await ctx.telegram.getFile(voice.file_id);
        if (!file.file_path) {
          await ctx.reply('❌ Не вдалося отримати голосове повідомлення.');
          return;
        }
        await ctx.reply('🎤 Обробляю голос...');
        const voiceResult = await processVoiceFile(file.file_path, voice.file_id);
        if (!voiceResult.success || !voiceResult.localPath) {
          await ctx.reply(`❌ Помилка обробки аудіо: ${voiceResult.error}`);
          return;
        }
        const transcriptionResult = await transcribeVoice(voiceResult.localPath);
        cleanupTempFile(voiceResult.localPath);
        if (!transcriptionResult.success || !transcriptionResult.transcription) {
          await ctx.reply(`❌ Не вдалося розпізнати мову: ${transcriptionResult.error}`);
          return;
        }
        const editTranscription = transcriptionResult.transcription.trim();
        if (!editTranscription) {
          await ctx.reply('🎤 Не вдалося розпізнати мову — повідомлення порожнє. Спробуй ще раз.');
          return;
        }

        // Show transcription for confirmation before applying
        pendingVoiceEdit.set(userId || 0, { session: editSession, transcription: editTranscription });
        await ctx.reply(
          `🎤 *Розпізнав:* _${escapeMarkdown(`"${editTranscription}"`)}_\n\nЗастосувати?`,
          {
            parse_mode: 'MarkdownV2',
            reply_markup: {
              inline_keyboard: [
                [
                  { text: '✅ Так', callback_data: 'voice_edit_confirm' },
                  { text: '✍️ Ввести інакше', callback_data: 'voice_edit_cancel' },
                ],
                [
                  { text: '❌ Скасувати редагування', callback_data: 'voice_edit_abort' },
                ],
              ],
            },
          }
        );
      } catch (error) {
        console.error('Voice edit error:', error);
        await ctx.reply('❌ Сталася помилка. Спробуйте ще раз.');
      }
      return;
    }

    // Show typing indicator
    await ctx.sendChatAction('typing');

    try {
      // Get voice file info
      const voice = ctx.message.voice;
      const fileId = voice.file_id;

      // Get file path from Telegram
      const file = await ctx.telegram.getFile(fileId);
      
      if (!file.file_path) {
        await ctx.reply('❌ Не вдалося отримати голосове повідомлення.');
        return;
      }

      // Process voice file (download & convert)
      await ctx.reply('🎤 Обробляю голосове повідомлення...');

      const voiceResult = await processVoiceFile(file.file_path, fileId);

      if (!voiceResult.success || !voiceResult.localPath) {
        await ctx.reply(`❌ Помилка обробки аудіо: ${voiceResult.error}`);
        return;
      }

      const context = getParsingContext(ctx);
      const transcriptionResult = await transcribeVoice(voiceResult.localPath);
      cleanupTempFile(voiceResult.localPath);

      if (!transcriptionResult.success || !transcriptionResult.transcription) {
        await ctx.reply(`❌ Не вдалося розпізнати мову: ${transcriptionResult.error}`);
        return;
      }

      const transcription = transcriptionResult.transcription.trim();
      if (!transcription) {
        await ctx.reply('🎤 Не вдалося розпізнати мову — повідомлення порожнє. Спробуй ще раз.');
        return;
      }

      const uid = userId ?? 0;
      const pending = getValidPending(uid);

      const result = pending
        ? await understandUserRequest(transcription, context, pending)
        : await understandUserRequest(transcription, context);

      if (!result.success || !result.understanding) {
        await ctx.reply(result.error ? `❌ ${result.error}` : '❌ Не вдалося зрозуміти. Спробуйте інакше.');
        if (pending) pendingClarification.delete(uid);
        return;
      }

      const u = result.understanding;

      if (pending) {
        pendingClarification.delete(uid);
      }

      const needsClarification =
        (u.clarificationQuestion || u.confidence < CONFIDENCE_THRESHOLD) &&
        u.intent !== 'cancel_clarification';

      if (needsClarification && !pending) {
        pendingClarification.set(uid, {
          intent: u.intent,
          params: u.params,
          clarificationQuestion: u.clarificationQuestion || 'Уточніть, будь ласка, що ви хочете зробити.',
          summary: u.summary,
          userMessage: transcription,
          timestamp: Date.now(),
        });
        const reply = u.summary
          ? `${u.summary}\n\nПравильно? (Напишіть "так" або уточніть.)`
          : (u.clarificationQuestion || 'Уточніть, будь ласка.');
        await ctx.reply(reply, { reply_markup: mainMenuKeyboard.reply_markup });
        return;
      }

      await executeUserIntent(ctx, u, transcription);
    } catch (error) {
      console.error('Voice handler error:', error);
      await ctx.reply('❌ Сталася помилка. Спробуйте ще раз.');
      pendingClarification.delete(userId ?? 0);
    }
  });

  // Error handler
  bot.catch((err, ctx) => {
    console.error('Bot error:', err);
    ctx.reply('❌ Сталася внутрішня помилка. Спробуйте пізніше.');
  });
}

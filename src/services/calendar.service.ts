import { google, calendar_v3 } from 'googleapis';
import { config } from '../config/index.js';
import { ParsedEvent, CalendarEventResult, EventRecurrence } from '../types/index.js';
import { getAuthForUser } from './auth.service.js';

/**
 * Build a Calendar API client for a specific Telegram user.
 * Returns undefined if the user has not authorized.
 */
function calendarFor(userId: number): calendar_v3.Calendar | undefined {
  const auth = getAuthForUser(userId);
  if (!auth) return undefined;
  return google.calendar({ version: 'v3', auth });
}

/**
 * Default calendar id for a user (currently always 'primary' or env override).
 */
function calendarIdFor(_userId: number): string {
  return config.google.defaultCalendarId;
}

/**
 * Build RRULE for yearly recurrence on the same date (e.g. birthdays)
 */
function buildYearlyRrule(startDateTime: string): string {
  const datePart = startDateTime.slice(0, 10);
  const [, month, day] = datePart.split('-');
  return `RRULE:FREQ=YEARLY;BYMONTH=${parseInt(month, 10)};BYMONTHDAY=${parseInt(day, 10)}`;
}

/**
 * Build RRULE from EventRecurrence object (weekly, monthly, daily)
 */
function buildRrule(r: EventRecurrence): string {
  const parts: string[] = [`FREQ=${r.frequency}`];
  if (r.interval && r.interval > 1) parts.push(`INTERVAL=${r.interval}`);
  if (r.byDay) parts.push(`BYDAY=${r.byDay}`);
  if (r.byMonthDay) parts.push(`BYMONTHDAY=${r.byMonthDay}`);
  if (r.count) parts.push(`COUNT=${r.count}`);
  if (r.until) parts.push(`UNTIL=${r.until.replace(/-/g, '')}T000000Z`);
  return `RRULE:${parts.join(';')}`;
}

/**
 * Create a calendar event from parsed AI data
 */
export async function createCalendarEvent(
  userId: number,
  event: ParsedEvent
): Promise<CalendarEventResult> {
  const calendar = calendarFor(userId);
  if (!calendar) return { success: false, error: 'Не авторизовано. Виконай /start для підключення Google.' };

  try {
    const baseStart = event.isReminder
      ? { date: event.startDateTime.split('T')[0], timeZone: config.app.timezone }
      : { dateTime: event.startDateTime, timeZone: config.app.timezone };
    const baseEnd = event.isReminder
      ? { date: event.endDateTime.split('T')[0], timeZone: config.app.timezone }
      : { dateTime: event.endDateTime, timeZone: config.app.timezone };

    const emailGuests = (event.guests ?? []).filter((g) => g.includes('@'));
    const nameGuests = (event.guests ?? []).filter((g) => !g.includes('@'));

    let description = event.description || '';
    if (nameGuests.length > 0) {
      const participantsLine = `Учасники: ${nameGuests.join(', ')}`;
      description = description ? `${description}\n${participantsLine}` : participantsLine;
    }

    const eventResource: calendar_v3.Schema$Event = {
      summary: event.summary,
      description,
      start: baseStart,
      end: baseEnd,
      ...(event.location ? { location: event.location } : {}),
      ...(emailGuests.length > 0 ? { attendees: emailGuests.map((email) => ({ email })) } : {}),
      reminders: {
        useDefault: false,
        overrides: event.isReminder
          ? [
              { method: 'popup', minutes: 60 * 24 },
              { method: 'popup', minutes: 60 },
            ]
          : [
              { method: 'popup', minutes: 30 },
              { method: 'popup', minutes: 10 },
            ],
      },
    };

    if (event.recurrenceYearly) {
      eventResource.recurrence = [buildYearlyRrule(event.startDateTime)];
    } else if (event.recurrence) {
      eventResource.recurrence = [buildRrule(event.recurrence)];
    }

    const response = await calendar.events.insert({
      calendarId: calendarIdFor(userId),
      requestBody: eventResource,
    });

    return {
      success: true,
      eventId: response.data.id || undefined,
      eventLink: response.data.htmlLink || undefined,
    };
  } catch (error) {
    console.error('Google Calendar API error:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to create calendar event',
    };
  }
}

/**
 * Get a specific event by ID
 */
export async function getCalendarEvent(
  userId: number,
  eventId: string
): Promise<{ success: boolean; event?: calendar_v3.Schema$Event; error?: string }> {
  const calendar = calendarFor(userId);
  if (!calendar) return { success: false, error: 'Не авторизовано' };

  try {
    const response = await calendar.events.get({
      calendarId: calendarIdFor(userId),
      eventId,
    });
    return { success: true, event: response.data };
  } catch (error: any) {
    console.error('Failed to get event:', { eventId, error: error.message });
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to get event',
    };
  }
}

/**
 * List upcoming events (up to +1 year) with optional pagination.
 */
export async function listUpcomingEvents(
  userId: number,
  maxResults: number = 10,
  pageToken?: string
): Promise<{ events: calendar_v3.Schema$Event[]; nextPageToken?: string }> {
  const calendar = calendarFor(userId);
  if (!calendar) return { events: [] };

  try {
    const now = new Date();
    const oneYearLater = new Date(now);
    oneYearLater.setFullYear(oneYearLater.getFullYear() + 1);

    const response = await calendar.events.list({
      calendarId: calendarIdFor(userId),
      timeMin: now.toISOString(),
      timeMax: oneYearLater.toISOString(),
      maxResults,
      singleEvents: true,
      orderBy: 'startTime',
      ...(pageToken ? { pageToken } : {}),
    });

    return {
      events: response.data.items || [],
      nextPageToken: response.data.nextPageToken ?? undefined,
    };
  } catch (error) {
    console.error('Failed to list events:', error);
    return { events: [] };
  }
}

/**
 * List events in a date/time range (RFC 3339)
 */
export async function listEventsInRange(
  userId: number,
  timeMin: string,
  timeMax: string,
  maxResults: number = 50
): Promise<calendar_v3.Schema$Event[]> {
  const calendar = calendarFor(userId);
  if (!calendar) return [];

  try {
    const response = await calendar.events.list({
      calendarId: calendarIdFor(userId),
      timeMin,
      timeMax,
      maxResults,
      singleEvents: true,
      orderBy: 'startTime',
    });
    return response.data.items || [];
  } catch (error) {
    console.error('Failed to list events in range:', error);
    return [];
  }
}

/**
 * Search events by free text. Limits results to next 2 years to avoid yearly duplicates.
 */
export async function searchEvents(
  userId: number,
  q: string,
  maxResults: number = 20
): Promise<calendar_v3.Schema$Event[]> {
  const calendar = calendarFor(userId);
  if (!calendar) return [];

  try {
    const now = new Date();
    const twoYearsLater = new Date(now);
    twoYearsLater.setFullYear(twoYearsLater.getFullYear() + 2);

    const response = await calendar.events.list({
      calendarId: calendarIdFor(userId),
      q: q.trim(),
      timeMin: now.toISOString(),
      timeMax: twoYearsLater.toISOString(),
      maxResults,
      singleEvents: true,
      orderBy: 'startTime',
    });
    return response.data.items || [];
  } catch (error) {
    console.error('Failed to search events:', error);
    return [];
  }
}

/**
 * Search with fallback: if full query has no results, try per-word (helps with Ukrainian case variations).
 */
export async function searchEventsWithFallback(
  userId: number,
  q: string,
  maxResults: number = 20
): Promise<calendar_v3.Schema$Event[]> {
  const trimmed = q.trim();
  if (!trimmed) return [];

  const first = await searchEvents(userId, trimmed, maxResults);
  if (first.length > 0) return first;

  const words = trimmed.split(/\s+/).filter((w) => w.length >= 2);
  if (words.length <= 1) return [];

  const seen = new Set<string>();
  const merged: calendar_v3.Schema$Event[] = [];
  for (const word of words) {
    const items = await searchEvents(userId, word, maxResults);
    for (const ev of items) {
      const id = ev.id ?? ev.iCalUID ?? '';
      if (id && !seen.has(id)) {
        seen.add(id);
        merged.push(ev);
      }
    }
  }
  merged.sort((a, b) => {
    const aStart = a.start?.dateTime ?? a.start?.date ?? '';
    const bStart = b.start?.dateTime ?? b.start?.date ?? '';
    return aStart.localeCompare(bStart);
  });
  return merged.slice(0, maxResults);
}

/**
 * Delete a single calendar event (or one instance of a recurring series) by ID
 */
export async function deleteCalendarEvent(
  userId: number,
  eventId: string
): Promise<{ success: boolean; error?: string }> {
  const calendar = calendarFor(userId);
  if (!calendar) return { success: false, error: 'Не авторизовано' };

  try {
    await calendar.events.delete({ calendarId: calendarIdFor(userId), eventId });
    return { success: true };
  } catch (error) {
    console.error('Failed to delete event:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to delete event',
    };
  }
}

/**
 * Delete an entire recurring series.
 * Recurring instance IDs look like "<baseId>_<date>". Strip the suffix to get the base ID.
 */
export async function deleteCalendarEventSeries(
  userId: number,
  eventId: string
): Promise<{ success: boolean; error?: string }> {
  const baseId = eventId.replace(/_\d{8}T\d{6}Z$/, '').replace(/_\d{8}$/, '');
  return deleteCalendarEvent(userId, baseId);
}

/**
 * Update a calendar event.
 */
export async function updateCalendarEvent(
  userId: number,
  eventId: string,
  updates: Partial<ParsedEvent>,
  currentEvent?: calendar_v3.Schema$Event
): Promise<CalendarEventResult> {
  const calendar = calendarFor(userId);
  if (!calendar) return { success: false, error: 'Не авторизовано' };

  try {
    const eventResource: calendar_v3.Schema$Event = {};

    if (updates.summary) eventResource.summary = updates.summary;
    if (updates.description) eventResource.description = updates.description;

    if (updates.recurrenceYearly) {
      eventResource.recurrence = [buildYearlyRrule(
        currentEvent?.start?.dateTime ?? currentEvent?.start?.date ?? new Date().toISOString()
      )];
    } else if (updates.recurrence) {
      eventResource.recurrence = [buildRrule(updates.recurrence)];
    }

    const isAllDay = currentEvent?.start?.date != null && !currentEvent?.start?.dateTime;
    const hasStartUpdate = updates.startDateTime != null;
    const hasEndUpdate = updates.endDateTime != null;

    if (hasStartUpdate || hasEndUpdate) {
      if (isAllDay) {
        const dateOnly = currentEvent?.start?.date ?? new Date().toISOString().slice(0, 10);
        const endDateOnly = currentEvent?.end?.date ?? dateOnly;
        const tz = config.app.timezone;
        eventResource.start = {
          dateTime: hasStartUpdate ? updates.startDateTime! : `${dateOnly}T00:00:00`,
          timeZone: tz,
        };
        eventResource.end = {
          dateTime: hasEndUpdate ? updates.endDateTime! : `${endDateOnly}T23:59:59`,
          timeZone: tz,
        };
      } else {
        if (hasStartUpdate) {
          eventResource.start = { dateTime: updates.startDateTime!, timeZone: config.app.timezone };
        }
        if (hasEndUpdate) {
          eventResource.end = { dateTime: updates.endDateTime!, timeZone: config.app.timezone };
        }
        if (currentEvent?.start?.dateTime && hasEndUpdate && !hasStartUpdate) {
          eventResource.start = {
            dateTime: currentEvent.start.dateTime,
            timeZone: currentEvent.start.timeZone ?? config.app.timezone,
          };
        }
        if (currentEvent?.end?.dateTime && hasStartUpdate && !hasEndUpdate) {
          eventResource.end = {
            dateTime: currentEvent.end.dateTime,
            timeZone: currentEvent.end.timeZone ?? config.app.timezone,
          };
        }

        // Ensure end > start after partial update
        const startDt = eventResource.start?.dateTime;
        const endDt = eventResource.end?.dateTime;
        if (startDt && endDt) {
          const startMs = new Date(startDt).getTime();
          const endMs = new Date(endDt).getTime();
          if (endMs <= startMs && currentEvent?.start?.dateTime && currentEvent?.end?.dateTime) {
            const curStartMs = new Date(currentEvent.start.dateTime).getTime();
            const curEndMs = new Date(currentEvent.end.dateTime).getTime();
            const durationMs = Math.max(curEndMs - curStartMs, 60 * 60 * 1000);
            const tz = config.app.timezone;
            if (hasStartUpdate && !hasEndUpdate) {
              eventResource.end = {
                dateTime: new Date(startMs + durationMs).toISOString().slice(0, 19).replace('Z', '+00:00'),
                timeZone: tz,
              };
            } else if (hasEndUpdate && !hasStartUpdate) {
              eventResource.start = {
                dateTime: new Date(endMs - durationMs).toISOString().slice(0, 19).replace('Z', '+00:00'),
                timeZone: tz,
              };
            } else {
              eventResource.end = {
                dateTime: new Date(startMs + durationMs).toISOString().slice(0, 19).replace('Z', '+00:00'),
                timeZone: tz,
              };
            }
          }
        }
      }
    }

    const response = await calendar.events.patch({
      calendarId: calendarIdFor(userId),
      eventId,
      requestBody: eventResource,
    });

    return {
      success: true,
      eventId: response.data.id || undefined,
      eventLink: response.data.htmlLink || undefined,
    };
  } catch (error) {
    console.error('Failed to update event:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to update event',
    };
  }
}

/**
 * Free time slot within a requested range
 */
export interface FreeSlot {
  start: string;
  end: string;
  durationMinutes: number;
}

/**
 * Query Free/Busy and return a list of free slots within [timeMin, timeMax].
 * Only counts slots >= minSlotMinutes as "free" (default 30 min).
 */
export async function getFreeSlots(
  userId: number,
  timeMin: string,
  timeMax: string,
  minSlotMinutes: number = 30
): Promise<{ success: boolean; slots?: FreeSlot[]; error?: string }> {
  const calendar = calendarFor(userId);
  if (!calendar) return { success: false, error: 'Не авторизовано' };

  try {
    const response = await calendar.freebusy.query({
      requestBody: {
        timeMin,
        timeMax,
        timeZone: config.app.timezone,
        items: [{ id: calendarIdFor(userId) }],
      },
    });

    const calId = calendarIdFor(userId);
    const busyRanges = response.data.calendars?.[calId]?.busy ?? [];

    // Compute complement of busy ranges within [timeMin, timeMax]
    const startMs = new Date(timeMin).getTime();
    const endMs = new Date(timeMax).getTime();
    const busy = busyRanges
      .map((b) => ({ start: new Date(b.start!).getTime(), end: new Date(b.end!).getTime() }))
      .filter((b) => !isNaN(b.start) && !isNaN(b.end))
      .sort((a, b) => a.start - b.start);

    const slots: FreeSlot[] = [];
    let cursor = startMs;
    for (const b of busy) {
      if (b.start > cursor) {
        const gap = b.start - cursor;
        if (gap >= minSlotMinutes * 60 * 1000) {
          slots.push({
            start: new Date(cursor).toISOString(),
            end: new Date(b.start).toISOString(),
            durationMinutes: Math.round(gap / 60000),
          });
        }
      }
      cursor = Math.max(cursor, b.end);
    }
    if (cursor < endMs) {
      const gap = endMs - cursor;
      if (gap >= minSlotMinutes * 60 * 1000) {
        slots.push({
          start: new Date(cursor).toISOString(),
          end: new Date(endMs).toISOString(),
          durationMinutes: Math.round(gap / 60000),
        });
      }
    }

    return { success: true, slots };
  } catch (error) {
    console.error('Free/busy query failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Free/busy query failed',
    };
  }
}

/**
 * Recurring event rule (weekly, monthly, daily)
 */
export interface EventRecurrence {
  frequency: 'DAILY' | 'WEEKLY' | 'MONTHLY';
  /** Repeat every N units, default 1 */
  interval?: number;
  /** For WEEKLY: comma-separated day codes "MO", "TU", "WE", "TH", "FR", "SA", "SU" */
  byDay?: string;
  /** For MONTHLY: day of month 1-31 */
  byMonthDay?: number;
  /** Repeat exactly N times */
  count?: number;
  /** End date YYYY-MM-DD */
  until?: string;
}

/**
 * Parsed calendar event from AI
 */
export interface ParsedEvent {
  /** Event title/summary */
  summary: string;
  /** Start date and time in ISO 8601 format */
  startDateTime: string;
  /** End date and time in ISO 8601 format */
  endDateTime: string;
  /** Event description with tags */
  description: string;
  /** Whether this is a reminder (all-day event) vs timed event */
  isReminder: boolean;
  /** Repeat every year (e.g. birthdays, anniversaries) */
  recurrenceYearly?: boolean;
  /** Non-yearly recurrence rule */
  recurrence?: EventRecurrence;
  /** Physical or virtual location */
  location?: string;
  /** Guest list: emails or names */
  guests?: string[];
  /** Confidence level of parsing (0-1) */
  confidence: number;
  /** Original transcription */
  originalText?: string;
}

/**
 * AI parsing response — single event or bulk
 */
export interface AIParseResponse {
  success: boolean;
  event?: ParsedEvent;
  events?: ParsedEvent[];
  error?: string;
}

/**
 * Google Calendar event creation result
 */
export interface CalendarEventResult {
  success: boolean;
  eventId?: string;
  eventLink?: string;
  error?: string;
}

/**
 * Voice processing result
 */
export interface VoiceProcessingResult {
  success: boolean;
  transcription?: string;
  error?: string;
}

/**
 * Context for AI parsing
 */
export interface ParsingContext {
  currentDateTime: string;
  timezone: string;
  userId: number;
  userName?: string;
}

/**
 * Voice intent classification (create event vs query by date vs query by search)
 */
export interface VoiceIntent {
  intent: 'create_event' | 'query_date' | 'query_search';
  /** ISO date for start of day (for query_date) */
  date?: string;
  /** Search query string (for query_search) */
  query?: string;
}

/**
 * User request intent (smart understanding)
 */
export type UserRequestIntent =
  | 'create_event'
  | 'create_task'
  | 'list_tasks'
  | 'complete_task'
  | 'query_date'
  | 'query_search'
  | 'query_availability'
  | 'list_upcoming'
  | 'cancel_clarification'
  | 'unknown';

/**
 * Params extracted by AI for each intent
 */
export interface UserRequestParams {
  /** For create_event: original user text to parse as event */
  rawText?: string;
  /** For query_date / query_availability: ISO date (start of day or range start) */
  date?: string;
  /** For query_availability: ISO date (end of range) */
  dateEnd?: string;
  /** For query_search / complete_task: search query string */
  query?: string;
  /** For create_task: task title */
  taskTitle?: string;
  /** For create_task: optional due (YYYY-MM-DD or ISO) */
  taskDue?: string;
  /** For create_task: optional notes */
  taskNotes?: string;
}

/**
 * Parsed task from AI (lightweight sibling of ParsedEvent).
 */
export interface ParsedTask {
  title: string;
  /** Optional due date (YYYY-MM-DD or ISO). Google Tasks only uses the date portion. */
  due?: string;
  notes?: string;
}

/**
 * Result of AI understanding user message (with optional clarification)
 */
export interface UserRequestUnderstanding {
  intent: UserRequestIntent;
  params: UserRequestParams;
  /** 0–1; if < 0.8 or missing key info, ask clarification */
  confidence: number;
  /** Short question to ask user if not sure */
  clarificationQuestion?: string;
  /** Short summary for "Я зрозумів так: ... Правильно?" */
  summary?: string;
}

/**
 * State when bot asked for clarification and waits for user reply
 */
export interface PendingClarificationState {
  intent: UserRequestIntent;
  params: UserRequestParams;
  clarificationQuestion: string;
  summary?: string;
  userMessage: string;
  /** Unix ms — used to expire stale clarification state after TTL */
  timestamp: number;
}

/**
 * Tags configuration for specific keywords
 */
export interface TagConfig {
  keywords: string[];
  tag: string;
  description?: string;
}

/**
 * Default tag configurations
 * Customize these to match your workflow and projects.
 */
export const DEFAULT_TAGS: TagConfig[] = [
  {
    keywords: ['meeting', 'зустріч', 'мітинг', 'колл', 'call', 'дзвінок', 'sync', 'синк'],
    tag: '#Meeting',
    description: 'Meeting / call',
  },
  {
    keywords: ['deadline', 'дедлайн', 'термін', 'здати', 'submit'],
    tag: '#Deadline',
    description: 'Deadline / due date',
  },
  {
    keywords: ['навчання', 'курс', 'лекція', 'вебінар', 'workshop', 'тренінг', 'study', 'learn'],
    tag: '#Learning',
    description: 'Learning / education',
  },
  {
    keywords: ['спорт', 'тренування', 'gym', 'біг', 'йога', 'workout', 'фітнес'],
    tag: '#Sport',
    description: 'Sport / workout',
  },
  {
    keywords: ['лікар', 'лікарня', 'клініка', 'doctor', 'hospital', 'health', 'здоров'],
    tag: '#Health',
    description: 'Health / medical',
  },
  {
    keywords: ['подорож', 'відпустка', 'поїздка', 'відрядження', 'travel', 'trip', 'flight', 'готель'],
    tag: '#Travel',
    description: 'Travel / trip',
  },
  {
    keywords: ['день народження', 'birthday', 'ювілей', 'річниця', 'anniversary'],
    tag: '#Birthday',
    description: 'Birthday / anniversary',
  },
  {
    keywords: ['особисте', 'сім\'я', 'family', 'personal', 'приватне'],
    tag: '#Personal',
    description: 'Personal / family',
  },
];

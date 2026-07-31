import 'dotenv/config';

export const config = {
  // Telegram
  telegram: {
    botToken: process.env.TELEGRAM_BOT_TOKEN!,
    /** If set, only these Telegram user IDs can register. Empty = open to all. */
    allowedUserIds: process.env.ALLOWED_USER_IDS
      ? process.env.ALLOWED_USER_IDS.split(',').map((id) => parseInt(id.trim(), 10))
      : [],
  },

  // OpenAI
  openai: {
    apiKey: process.env.OPENAI_API_KEY!,
    whisperModel: process.env.OPENAI_WHISPER_MODEL || 'whisper-1',
    gptModel: process.env.OPENAI_GPT_MODEL || 'gpt-4o',
  },

  // Google OAuth 2.0
  google: {
    clientId: process.env.GOOGLE_CLIENT_ID || '',
    clientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
    /** Public URL where Google will redirect after auth. e.g. https://example.com/oauth/callback or http://localhost:3000/oauth/callback */
    redirectUri: process.env.GOOGLE_REDIRECT_URI || 'http://localhost:3001/oauth/callback',
    /** Where OAuth callback server listens */
    oauthServerPort: parseInt(process.env.OAUTH_SERVER_PORT || '3001', 10),
    /** Default calendar id per user. 'primary' = user's main calendar. */
    defaultCalendarId: process.env.GOOGLE_CALENDAR_ID || 'primary',
    /** Token storage location (JSON file). */
    tokenStorePath: process.env.TOKEN_STORE_PATH || './data/tokens.json',
  },

  // Application
  app: {
    timezone: process.env.TIMEZONE || 'Europe/Kyiv',
    defaultEventDurationMinutes: parseInt(
      process.env.DEFAULT_EVENT_DURATION_MINUTES || '60',
      10
    ),
    debug: process.env.DEBUG === 'true',
    logLevel: process.env.LOG_LEVEL || 'info',
  },
} as const;

// Validate required config
export function validateConfig(): void {
  const errors: string[] = [];

  if (!config.telegram.botToken) errors.push('TELEGRAM_BOT_TOKEN');
  if (!config.openai.apiKey) errors.push('OPENAI_API_KEY');
  if (!config.google.clientId) errors.push('GOOGLE_CLIENT_ID');
  if (!config.google.clientSecret) errors.push('GOOGLE_CLIENT_SECRET');
  if (!config.google.redirectUri) errors.push('GOOGLE_REDIRECT_URI');

  if (errors.length > 0) {
    throw new Error(`Missing required environment variables: ${errors.join(', ')}`);
  }
}

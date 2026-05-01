import { google } from 'googleapis';
import { OAuth2Client, Credentials } from 'google-auth-library';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { config } from '../config/index.js';

/**
 * Stored user authorization record.
 */
export interface UserAuthRecord {
  telegramUserId: number;
  /** Google account email (from userinfo), for display */
  email?: string;
  /** Google account display name, for display */
  name?: string;
  /** OAuth tokens (access_token refreshed automatically by google-auth-library) */
  tokens: Credentials;
  /** ISO timestamp when tokens were stored */
  authorizedAt: string;
}

/**
 * Scopes requested during OAuth.
 * - calendar: full read/write calendars and events
 * - tasks: full read/write tasks
 * - userinfo.email/profile: to display which account is connected
 */
export const OAUTH_SCOPES = [
  'https://www.googleapis.com/auth/calendar',
  'https://www.googleapis.com/auth/tasks',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile',
];

// In-memory cache of { userId → UserAuthRecord }, synced to disk on each change.
const store: Map<number, UserAuthRecord> = new Map();
let loaded = false;

/** Load tokens from disk on first access */
function loadStore(): void {
  if (loaded) return;
  loaded = true;

  const filePath = path.resolve(config.google.tokenStorePath);
  try {
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf8');
      const data = JSON.parse(raw) as UserAuthRecord[];
      for (const record of data) {
        store.set(record.telegramUserId, record);
      }
      console.log(`🔐 Loaded ${store.size} user token(s) from ${filePath}`);
    }
  } catch (error) {
    console.warn('Failed to load token store:', error);
  }
}

/** Persist tokens to disk atomically (write to temp + rename, restrict permissions) */
function saveStore(): void {
  const filePath = path.resolve(config.google.tokenStorePath);
  const dir = path.dirname(filePath);
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const data = Array.from(store.values());
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, filePath);
    try { fs.chmodSync(filePath, 0o600); } catch { /* ignore on platforms that don't support */ }
  } catch (error) {
    console.error('Failed to save token store:', error);
    try { fs.existsSync(tmpPath) && fs.unlinkSync(tmpPath); } catch { /* ignore */ }
  }
}

/**
 * Sign telegramUserId with HMAC for OAuth state parameter to prevent
 * an attacker from binding their Google account to someone else's Telegram ID.
 * Format: "<userId>.<base64url(hmac)>"
 */
function getStateSecret(): string {
  // Reuse client secret as HMAC key — never leaves the server, rotates with credentials.
  return config.google.clientSecret || 'fallback-state-secret-change-me';
}

function signState(telegramUserId: number): string {
  const payload = String(telegramUserId);
  const sig = crypto
    .createHmac('sha256', getStateSecret())
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

function verifyState(state: string): number | undefined {
  const idx = state.indexOf('.');
  if (idx <= 0) return undefined;
  const payload = state.slice(0, idx);
  const sig = state.slice(idx + 1);
  const expected = crypto
    .createHmac('sha256', getStateSecret())
    .update(payload)
    .digest('base64url');
  // timingSafeEqual requires equal length
  if (sig.length !== expected.length) return undefined;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return undefined;
  const userId = parseInt(payload, 10);
  return Number.isFinite(userId) && userId > 0 ? userId : undefined;
}

/** Build a fresh OAuth2Client (no credentials set) */
function createOAuthClient(): OAuth2Client {
  return new google.auth.OAuth2(
    config.google.clientId,
    config.google.clientSecret,
    config.google.redirectUri
  );
}

/**
 * Generate Google OAuth authorization URL for a user.
 * The Telegram userId is embedded in `state` so the callback handler can route tokens correctly.
 */
export function getAuthUrl(telegramUserId: number): string {
  const client = createOAuthClient();
  return client.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent', // force refresh_token on every auth
    scope: OAUTH_SCOPES,
    state: signState(telegramUserId),
  });
}

/**
 * Exchange auth code for tokens, fetch user info, persist.
 * Called by the OAuth callback server.
 */
export async function handleOAuthCallback(
  code: string,
  state: string
): Promise<{ success: boolean; record?: UserAuthRecord; error?: string }> {
  const telegramUserId = verifyState(state);
  if (!telegramUserId) {
    return { success: false, error: 'Invalid or tampered state parameter' };
  }

  try {
    const client = createOAuthClient();
    const { tokens } = await client.getToken(code);
    client.setCredentials(tokens);

    // Fetch Google account email/name for display
    let email: string | undefined;
    let name: string | undefined;
    try {
      const oauth2 = google.oauth2({ version: 'v2', auth: client });
      const userinfo = await oauth2.userinfo.get();
      email = userinfo.data.email ?? undefined;
      name = userinfo.data.name ?? undefined;
    } catch (error) {
      console.warn('Failed to fetch userinfo:', error);
    }

    const record: UserAuthRecord = {
      telegramUserId,
      email,
      name,
      tokens,
      authorizedAt: new Date().toISOString(),
    };

    loadStore();
    store.set(telegramUserId, record);
    saveStore();

    return { success: true, record };
  } catch (error) {
    console.error('OAuth callback error:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'OAuth exchange failed',
    };
  }
}

/**
 * Return an authenticated OAuth2Client for a user, or undefined if not authorized.
 * Auto-refreshes tokens and persists new ones back to store.
 */
export function getAuthForUser(telegramUserId: number): OAuth2Client | undefined {
  loadStore();
  const record = store.get(telegramUserId);
  if (!record) return undefined;

  const client = createOAuthClient();
  client.setCredentials(record.tokens);

  // When google-auth-library refreshes the access_token, persist new creds
  client.on('tokens', (newTokens) => {
    const existing = store.get(telegramUserId);
    if (!existing) return;
    existing.tokens = { ...existing.tokens, ...newTokens };
    store.set(telegramUserId, existing);
    saveStore();
  });

  return client;
}

/** Check whether a user has authorized Google access */
export function isUserAuthorized(telegramUserId: number): boolean {
  loadStore();
  return store.has(telegramUserId);
}

/** Get the stored user info (for /status display) */
export function getUserInfo(telegramUserId: number): UserAuthRecord | undefined {
  loadStore();
  return store.get(telegramUserId);
}

/** Revoke a user's tokens (used by /logout) */
export async function logoutUser(telegramUserId: number): Promise<{ success: boolean; error?: string }> {
  loadStore();
  const record = store.get(telegramUserId);
  if (!record) return { success: true };

  try {
    const client = createOAuthClient();
    client.setCredentials(record.tokens);
    try {
      await client.revokeCredentials();
    } catch (revokeError) {
      console.warn('Token revoke failed (tokens may already be invalid):', revokeError);
    }
  } finally {
    store.delete(telegramUserId);
    saveStore();
  }

  return { success: true };
}

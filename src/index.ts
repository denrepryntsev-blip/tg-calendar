import { Telegraf } from 'telegraf';
import { config, validateConfig } from './config/index.js';
import { setupHandlers } from './bot/handlers.js';
import { startOAuthServer } from './services/oauth-server.js';

/**
 * Main application entry point
 */
async function main(): Promise<void> {
  console.log('🚀 Starting AI Calendar Assistant Bot...');

  // Validate configuration
  try {
    validateConfig();
    console.log('✅ Configuration validated');
  } catch (error) {
    console.error('❌ Configuration error:', error);
    process.exit(1);
  }

  // Initialize bot
  const bot = new Telegraf(config.telegram.botToken);

  // Setup handlers
  setupHandlers(bot);
  console.log('✅ Handlers registered');

  // Start OAuth callback server
  try {
    startOAuthServer(bot);
    console.log(`✅ OAuth server listening on port ${config.google.oauthServerPort}`);
  } catch (error) {
    console.error('❌ Failed to start OAuth server:', error);
    process.exit(1);
  }

  // Graceful shutdown
  const shutdown = async (signal: string) => {
    console.log(`\n📴 Received ${signal}. Shutting down gracefully...`);
    bot.stop(signal);
    process.exit(0);
  };

  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));

  // Launch bot
  try {
    await bot.launch();
    console.log('✅ Bot is running!');
    console.log(`📊 Debug mode: ${config.app.debug ? 'ON' : 'OFF'}`);
    console.log(`🌍 Timezone: ${config.app.timezone}`);
    console.log(`⏱  Default event duration: ${config.app.defaultEventDurationMinutes} minutes`);
    
    if (config.telegram.allowedUserIds.length > 0) {
      console.log(`🔒 Allowed users: ${config.telegram.allowedUserIds.join(', ')}`);
    } else {
      console.log('🔓 Access: Open to all users');
    }
  } catch (error) {
    console.error('❌ Failed to launch bot:', error);
    process.exit(1);
  }
}

// Run
main().catch((error) => {
  console.error('❌ Fatal error:', error);
  process.exit(1);
});

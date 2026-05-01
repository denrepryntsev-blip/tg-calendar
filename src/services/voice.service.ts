import axios from 'axios';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import { exec } from 'child_process';
import { config } from '../config/index.js';

const execAsync = promisify(exec);

// Temp directory for voice files
const TEMP_DIR = path.join(process.cwd(), 'temp');

// Ensure temp directory exists
if (!fs.existsSync(TEMP_DIR)) {
  fs.mkdirSync(TEMP_DIR, { recursive: true });
}

/**
 * Download file from Telegram servers
 */
export async function downloadTelegramFile(
  fileUrl: string,
  fileId: string
): Promise<string> {
  const outputPath = path.join(TEMP_DIR, `${fileId}.oga`);

  const response = await axios({
    method: 'GET',
    url: fileUrl,
    responseType: 'stream',
  });

  const writer = fs.createWriteStream(outputPath);
  response.data.pipe(writer);

  return new Promise((resolve, reject) => {
    writer.on('finish', () => resolve(outputPath));
    writer.on('error', reject);
  });
}

/**
 * Convert OGA/OGG to MP3 using ffmpeg
 * OpenAI Whisper works better with MP3 format
 */
export async function convertToMp3(inputPath: string): Promise<string> {
  const outputPath = inputPath.replace(/\.(oga|ogg)$/, '.mp3');

  try {
    // Check if ffmpeg is available
    await execAsync('which ffmpeg');
    
    // Convert using ffmpeg
    await execAsync(
      `ffmpeg -i "${inputPath}" -acodec libmp3lame -ab 128k -y "${outputPath}"`,
      { timeout: 30000 } // 30 second timeout
    );

    // Clean up original file
    fs.unlinkSync(inputPath);

    return outputPath;
  } catch (error) {
    console.warn('ffmpeg not available or conversion failed, using original file');
    // If ffmpeg is not available, try with original file
    // OpenAI Whisper can handle OGG/OGA in some cases
    return inputPath;
  }
}

/**
 * Clean up temporary file
 */
export function cleanupTempFile(filePath: string): void {
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch (error) {
    console.error('Failed to cleanup temp file:', error);
  }
}

/**
 * Get Telegram file URL
 */
export function getTelegramFileUrl(filePath: string): string {
  return `https://api.telegram.org/file/bot${config.telegram.botToken}/${filePath}`;
}

/**
 * Process voice message: download and convert
 */
export async function processVoiceFile(
  filePath: string,
  fileId: string
): Promise<{ success: boolean; localPath?: string; error?: string }> {
  try {
    const fileUrl = getTelegramFileUrl(filePath);
    
    // Download file
    const downloadedPath = await downloadTelegramFile(fileUrl, fileId);
    
    // Convert to MP3 for better Whisper compatibility
    const convertedPath = await convertToMp3(downloadedPath);

    return {
      success: true,
      localPath: convertedPath,
    };
  } catch (error) {
    console.error('Voice file processing error:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to process voice file',
    };
  }
}

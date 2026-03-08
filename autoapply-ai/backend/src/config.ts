import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';

dotenv.config({ path: path.resolve(__dirname, '..', '.env') });

const dataDir = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.resolve(__dirname, '..', '..', 'data');

const screenshotDir = process.env.SCREENSHOT_DIR
  ? path.resolve(process.env.SCREENSHOT_DIR)
  : path.join(dataDir, 'screenshots');

const userDataDir = process.env.PLAYWRIGHT_USER_DATA_DIR
  ? path.resolve(process.env.PLAYWRIGHT_USER_DATA_DIR)
  : path.resolve(__dirname, '..', '..', '.sessions');

// Ensure directories exist
for (const dir of [dataDir, screenshotDir, userDataDir]) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

export const config = {
  port: parseInt(process.env.PORT || '5000', 10),
  agentMode: (process.env.BACKEND_MODE || process.env.AGENT_MODE || 'auto') as 'auto' | 'tinyfish' | 'playwright',
  defaultProvider: (process.env.DEFAULT_PROVIDER || 'linkedin') as 'auto' | 'linkedin' | 'greenhouse' | 'lever' | 'indeed' | 'generic',
  defaultFlowMode: (process.env.DEFAULT_FLOW_MODE || 'apply') as 'explore' | 'apply',
  tinyfish: {
    apiKey: process.env.TINYFISH_API_KEY || '',
    baseUrl: process.env.TINYFISH_BASE_URL || 'https://agent.tinyfish.ai/v1',
  },
  headless: process.env.HEADLESS !== 'false',
  dataDir,
  screenshotDir,
  userDataDir,
};

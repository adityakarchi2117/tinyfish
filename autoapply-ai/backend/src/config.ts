import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '..', '.env') });

export const config = {
  port: parseInt(process.env.PORT || '5000', 10),
  agentMode: (process.env.AGENT_MODE || 'auto') as 'auto' | 'tinyfish' | 'playwright',
  defaultProvider: (process.env.DEFAULT_PROVIDER || 'linkedin') as 'auto' | 'linkedin' | 'indeed' | 'generic',
  tinyfish: {
    apiKey: process.env.TINYFISH_API_KEY || '',
    baseUrl: process.env.TINYFISH_BASE_URL || 'https://agent.tinyfish.ai/v1',
  },
  headless: process.env.HEADLESS !== 'false',
  dataDir: path.resolve(__dirname, '..', '..', 'data'),
};

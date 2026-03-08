import fs from 'fs';
import path from 'path';
import { RunRecord } from './types';
import { config } from './config';

const DATA_FILE = path.join(config.dataDir, 'runs.json');

function ensureDir() {
  if (!fs.existsSync(config.dataDir)) {
    fs.mkdirSync(config.dataDir, { recursive: true });
  }
}

export function loadRuns(): RunRecord[] {
  ensureDir();
  try {
    if (fs.existsSync(DATA_FILE)) {
      return JSON.parse(fs.readFileSync(DATA_FILE, 'utf-8'));
    }
  } catch (e) {
    console.error('Error loading runs:', e);
  }
  return [];
}

export function saveRuns(runs: RunRecord[]) {
  ensureDir();
  fs.writeFileSync(DATA_FILE, JSON.stringify(runs, null, 2));
}

export function persistRun(run: RunRecord) {
  const runs = loadRuns();
  const idx = runs.findIndex(r => r.id === run.id);
  if (idx >= 0) {
    runs[idx] = run;
  } else {
    runs.push(run);
  }
  saveRuns(runs);
}

export function getPersistedRun(id: string): RunRecord | undefined {
  return loadRuns().find(r => r.id === id);
}

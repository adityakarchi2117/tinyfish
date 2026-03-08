import fs from 'fs';
import path from 'path';
import { RunRecord, CandidateProfile } from './types';
import { config } from './config';

const DATA_FILE = path.join(config.dataDir, 'runs.json');
const PROFILE_FILE = path.join(config.dataDir, 'profile.json');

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
  // Atomic write: write to temp file then rename
  const tmpFile = DATA_FILE + '.tmp';
  fs.writeFileSync(tmpFile, JSON.stringify(runs, null, 2));
  fs.renameSync(tmpFile, DATA_FILE);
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

// ── Profile Persistence ──

export function loadProfile(): CandidateProfile | null {
  ensureDir();
  try {
    if (fs.existsSync(PROFILE_FILE)) {
      return JSON.parse(fs.readFileSync(PROFILE_FILE, 'utf-8'));
    }
  } catch (e) {
    console.error('Error loading profile:', e);
  }
  return null;
}

export function saveProfile(profile: CandidateProfile): void {
  ensureDir();
  const tmpFile = PROFILE_FILE + '.tmp';
  fs.writeFileSync(tmpFile, JSON.stringify(profile, null, 2));
  fs.renameSync(tmpFile, PROFILE_FILE);
}

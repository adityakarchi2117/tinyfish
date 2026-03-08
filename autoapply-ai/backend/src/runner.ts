import { v4 as uuid } from 'uuid';
import { RunRecord, RunRequest, LogEntry, ApplicationResult, AgentMode, Provider, WorkflowStep, RunSummaryMetrics, StepState, FlowMode } from './types';
import { persistRun, loadRuns, getPersistedRun } from './storage';
import { PlaywrightAgentAdapter } from './agents/playwright-adapter';
import { TinyFishAgentAdapter } from './agents/tinyfish-adapter';
import { AgentAdapter, AgentContext } from './agents/adapter';
import { emitLog, emitResult, emitStep, emitStatus, emitMetrics, emitJobProgress, emitBrowserState, emitDone, cleanupRunEmitter } from './events';
import { config } from './config';

const runs = new Map<string, RunRecord>();

function getAdapter(mode: AgentMode): AgentAdapter {
  const tinyfish = new TinyFishAgentAdapter();
  const playwright = new PlaywrightAgentAdapter();

  switch (mode) {
    case 'tinyfish':
      if (!tinyfish.isAvailable()) throw new Error('TinyFish API key not configured. Set TINYFISH_API_KEY in .env');
      return tinyfish;
    case 'playwright':
      if (!playwright.isAvailable()) throw new Error('Playwright not installed');
      return playwright;
    case 'auto':
    default:
      if (tinyfish.isAvailable()) return tinyfish;
      if (playwright.isAvailable()) return playwright;
      throw new Error('No agent adapter available. Install playwright or set TINYFISH_API_KEY.');
  }
}

function resolveProvider(provider: Provider): 'linkedin' | 'greenhouse' | 'lever' | 'indeed' | 'generic' {
  if (provider === 'auto') {
    const dp = config.defaultProvider;
    return (dp === 'auto' ? 'linkedin' : dp) as 'linkedin' | 'greenhouse' | 'lever' | 'indeed' | 'generic';
  }
  return provider;
}

function computeMetrics(results: ApplicationResult[]): RunSummaryMetrics {
  return {
    totalJobsFound: results.length,
    jobsVisited: results.filter(r => r.status !== 'SEARCHED').length,
    applyFlowsOpened: results.filter(r => ['EASY_APPLY_CLICKED', 'APPLY_CLICKED', 'FORM_OPENED', 'FORM_PARTIALLY_FILLED', 'FORM_FILLED', 'REVIEW_READY', 'SUBMITTED'].includes(r.status)).length,
    formsPartiallyFilled: results.filter(r => r.status === 'FORM_PARTIALLY_FILLED').length,
    formsFilled: results.filter(r => ['FORM_FILLED', 'REVIEW_READY', 'SUBMITTED'].includes(r.status)).length,
    submitted: results.filter(r => r.status === 'SUBMITTED').length,
    skipped: results.filter(r => r.status === 'SKIPPED').length,
    failed: results.filter(r => r.status === 'FAILED').length,
    externalRedirects: results.filter(r => r.status === 'EXTERNAL_REDIRECT').length,
  };
}

export function startRun(req: RunRequest): RunRecord {
  // Determine flow mode: explicit, or auto-downgrade if minimal profile is missing
  const profile = req.candidateProfile;
  const hasMinimalProfile = !!(profile?.fullName && profile?.email && profile?.phone && profile?.location);
  let flowMode: FlowMode = req.flowMode || config.defaultFlowMode;
  if (flowMode === 'apply' && !hasMinimalProfile) {
    flowMode = 'explore'; // auto-downgrade
  }

  const run: RunRecord = {
    id: uuid(),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    role: req.role,
    location: req.location,
    maxApplications: Math.min(req.maxApplications || 3, 10),
    mode: req.mode || 'auto',
    provider: req.provider || 'linkedin',
    flowMode,
    headless: req.headless ?? config.headless,
    candidateProfile: req.candidateProfile,
    status: 'PENDING',
    logs: [],
    steps: [],
    results: [],
    browserState: 'idle',
    currentContext: {},
  };

  runs.set(run.id, run);

  executeRun(run).catch(err => {
    console.error(`[Run ${run.id}] Fatal:`, err);
    run.status = 'FAILED';
    run.summary = `Fatal: ${err instanceof Error ? err.message : 'Unknown error'}`;
    run.updatedAt = new Date().toISOString();
    run.metrics = computeMetrics(run.results);
    persistRun(run);
    emitStatus(run.id, 'FAILED');
    emitDone(run.id);
    cleanupRunEmitter(run.id);
  });

  return run;
}

export function cancelRun(id: string): boolean {
  const run = runs.get(id);
  if (!run || run.status === 'COMPLETED' || run.status === 'FAILED' || run.status === 'CANCELLED') return false;
  run.cancelled = true;
  run.status = 'CANCELLED';
  run.updatedAt = new Date().toISOString();
  run.metrics = computeMetrics(run.results);
  run.summary = 'Run cancelled by user';
  persistRun(run);
  emitStatus(run.id, 'CANCELLED');
  emitDone(run.id);
  return true;
}

function addStep(run: RunRecord, label: string, state: StepState, details?: string): WorkflowStep {
  const step: WorkflowStep = {
    id: uuid(),
    timestamp: new Date().toISOString(),
    label,
    state,
    details,
  };
  run.steps.push(step);
  run.updatedAt = new Date().toISOString();
  emitStep(run.id, step);
  return step;
}

function updateStep(run: RunRecord, stepId: string, state: StepState, details?: string) {
  const step = run.steps.find(s => s.id === stepId);
  if (step) {
    step.state = state;
    step.timestamp = new Date().toISOString();
    if (details) step.details = details;
    run.updatedAt = new Date().toISOString();
    emitStep(run.id, step);
  }
}

async function executeRun(run: RunRecord) {
  run.status = 'RUNNING';
  run.updatedAt = new Date().toISOString();
  emitStatus(run.id, 'RUNNING');

  const initStep = addStep(run, 'Initialized', 'completed');

  // Log flow mode downgrade if it happened
  if (run.flowMode === 'explore' && run.candidateProfile) {
    const p = run.candidateProfile;
    if (!(p.fullName && p.email && p.phone && p.location)) {
      addStep(run, 'Profile Incomplete', 'skipped', 'Downgraded to Explore mode — missing required fields');
    }
  }

  const addLog = (entry: LogEntry) => {
    run.logs.push(entry);
    run.updatedAt = new Date().toISOString();
    emitLog(run.id, entry);
  };

  const addResult = (result: ApplicationResult) => {
    run.results.push(result);
    run.updatedAt = new Date().toISOString();
    run.metrics = computeMetrics(run.results);
    emitResult(run.id, result);
    emitMetrics(run.id, run.metrics);
  };

  const onStep = (label: string, state: StepState, details?: string) => {
    addStep(run, label, state, details);
  };

  const onBrowserState = (state: string) => {
    run.browserState = state;
    run.updatedAt = new Date().toISOString();
    emitBrowserState(run.id, state);
  };

  const onJobProgress = (index: number, total: number, title?: string, company?: string) => {
    run.currentContext = {
      currentJobIndex: index,
      currentJobTitle: title,
      currentJobCompany: company,
    };
    run.updatedAt = new Date().toISOString();
    emitJobProgress(run.id, { index, total, title, company });
  };

  const onStatusChange = (status: 'WAITING_FOR_LOGIN' | 'RUNNING') => {
    run.status = status;
    run.updatedAt = new Date().toISOString();
    emitStatus(run.id, status);
  };

  try {
    addLog({ timestamp: new Date().toISOString(), level: 'info', message: 'Initializing agent...' });

    const adapter = getAdapter(run.mode);
    addLog({
      timestamp: new Date().toISOString(),
      level: 'info',
      message: `Using ${adapter.name} adapter | Provider: ${run.provider} | Flow: ${run.flowMode}`,
    });

    const resolvedProvider = resolveProvider(run.provider);

    const ctx: AgentContext = {
      runId: run.id,
      role: run.role,
      location: run.location,
      maxApplications: run.maxApplications,
      provider: resolvedProvider,
      headless: run.headless,
      flowMode: run.flowMode,
      candidateProfile: run.candidateProfile,
      onLog: addLog,
      onResult: addResult,
      onStep,
      onBrowserState,
      onJobProgress,
      onStatusChange,
      isCancelled: () => !!run.cancelled,
    };

    const TIMEOUT_MS = 10 * 60 * 1000; // 10 minutes max
    await Promise.race([
      adapter.execute(ctx),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Agent execution timed out after 10 minutes')), TIMEOUT_MS)
      ),
    ]);

    if (run.cancelled) {
      run.status = 'CANCELLED';
    } else {
      run.status = 'COMPLETED';
    }
    run.metrics = computeMetrics(run.results);
    const m = run.metrics;
    run.summary = `Found ${m.totalJobsFound} job(s). Visited ${m.jobsVisited}. Apply flows ${m.applyFlowsOpened}. Filled ${m.formsFilled}. Submitted ${m.submitted}. Skipped ${m.skipped}. Failed ${m.failed}.`;
    addStep(run, 'Run Completed', 'completed', run.summary);
    addLog({ timestamp: new Date().toISOString(), level: 'info', message: run.summary });
    emitStatus(run.id, run.status);
  } catch (err) {
    if (!run.cancelled) {
      run.status = 'FAILED';
      const msg = err instanceof Error ? err.message : 'Unknown error';
      addLog({ timestamp: new Date().toISOString(), level: 'error', message: `Run failed: ${msg}` });
      run.summary = `Run failed: ${msg}`;
      run.metrics = computeMetrics(run.results);
      addStep(run, 'Run Failed', 'failed', msg);
      emitStatus(run.id, 'FAILED');
    }
  }

  run.updatedAt = new Date().toISOString();
  run.browserState = 'closed';
  persistRun(run);
  emitDone(run.id);

  // Clean up emitter after a delay to let SSE clients receive final events
  setTimeout(() => cleanupRunEmitter(run.id), 5000);
}

export function getRun(id: string): RunRecord | undefined {
  return runs.get(id) || getPersistedRun(id);
}

export function getAllRuns(): RunRecord[] {
  const persisted = loadRuns();
  const merged = new Map<string, RunRecord>();
  for (const r of persisted) merged.set(r.id, r);
  for (const [id, r] of runs) merged.set(id, r);
  return Array.from(merged.values()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function getActiveMode(): string {
  const tinyfish = new TinyFishAgentAdapter();
  const playwright = new PlaywrightAgentAdapter();
  if (tinyfish.isAvailable() && playwright.isAvailable()) return 'auto (tinyfish + playwright)';
  if (tinyfish.isAvailable()) return 'tinyfish';
  if (playwright.isAvailable()) return 'playwright';
  return 'none';
}

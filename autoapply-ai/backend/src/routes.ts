import { Router, Request, Response } from 'express';
import { startRun, getRun, getAllRuns, getActiveMode, cancelRun } from './runner';
import { RunRequest } from './types';
import { getRunEmitter, RunEvent } from './events';
import { config } from './config';
import { loadProfile, saveProfile } from './storage';

export const router = Router();

// Root info endpoint
router.get('/', (_req: Request, res: Response) => {
  res.json({
    service: 'AutoApply AI Backend',
    status: 'ok',
    docs: {
      health: '/health',
      profile: 'GET/POST /api/profile',
      startRun: 'POST /api/run',
      runStatus: 'GET /api/run/:id',
      cancelRun: 'POST /api/run/:id/cancel',
      runs: 'GET /api/runs',
      events: 'GET /api/run/:id/events',
    },
  });
});

// Health check
router.get('/health', (_req: Request, res: Response) => {
  res.json({
    status: 'ok',
    mode: getActiveMode(),
    availableProviders: ['linkedin', 'greenhouse', 'lever', 'indeed', 'generic'],
    defaultProvider: config.defaultProvider,
    tinyfishConfigured: !!config.tinyfish.apiKey && config.tinyfish.apiKey !== 'your_tinyfish_api_key_here',
    timestamp: new Date().toISOString(),
  });
});

// ── Profile Endpoints ──
router.get('/api/profile', (_req: Request, res: Response) => {
  const profile = loadProfile();
  res.json(profile || {});
});

router.post('/api/profile', (req: Request, res: Response) => {
  const body = req.body;
  if (!body || !body.fullName || !body.email) {
    res.status(400).json({ error: 'fullName and email are required' });
    return;
  }
  saveProfile(body);
  res.json({ message: 'Profile saved', profile: body });
});

// Start a new run
router.post('/api/run', (req: Request, res: Response) => {
  const body = req.body as RunRequest;

  if (!body.role || !body.location) {
    res.status(400).json({ error: 'role and location are required' });
    return;
  }

  // Resolve mode: backendMode takes priority over mode
  const resolvedMode = body.backendMode || (body as any).mode || 'auto';

  // Resolve headless: visibleBrowser inverts headless
  let resolvedHeadless = config.headless;
  if (body.visibleBrowser !== undefined) resolvedHeadless = !body.visibleBrowser;
  if (body.headless !== undefined) resolvedHeadless = body.headless;

  try {
    const run = startRun({
      role: body.role.trim(),
      location: body.location.trim(),
      maxApplications: body.maxApplications || 3,
      mode: resolvedMode,
      provider: body.provider || config.defaultProvider,
      headless: resolvedHeadless,
      flowMode: body.flowMode || config.defaultFlowMode,
      dailyLimit: body.dailyLimit,
      rateDelay: body.rateDelay,
      candidateProfile: body.candidateProfile,
    });

    res.json({
      id: run.id,
      status: run.status,
      message: 'Run started',
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to start run';
    res.status(500).json({ error: msg });
  }
});

// Get run status & results
router.get('/api/run/:id', (req: Request, res: Response) => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const run = getRun(id);
  if (!run) {
    res.status(404).json({ error: 'Run not found' });
    return;
  }
  res.json(run);
});

// Cancel a run
router.post('/api/run/:id/cancel', (req: Request, res: Response) => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const success = cancelRun(id);
  if (!success) {
    res.status(404).json({ error: 'Run not found or already completed' });
    return;
  }
  res.json({ message: 'Run cancelled', id });
});

// List all runs
router.get('/api/runs', (_req: Request, res: Response) => {
  const runs = getAllRuns();
  const summaries = runs.map(r => ({
    id: r.id,
    createdAt: r.createdAt,
    role: r.role,
    location: r.location,
    maxApplications: r.maxApplications,
    mode: r.mode,
    provider: r.provider,
    flowMode: r.flowMode,
    status: r.status,
    resultCount: r.results.length,
    summary: r.summary,
    metrics: r.metrics,
  }));
  res.json(summaries);
});

// SSE stream for live workflow updates
router.get('/api/run/:id/events', (req: Request, res: Response) => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const run = getRun(id);
  if (!run) {
    res.status(404).json({ error: 'Run not found' });
    return;
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'Access-Control-Allow-Origin': '*',
  });

  // Send current state as initial event
  res.write(`data: ${JSON.stringify({ type: 'init', data: run })}\n\n`);

  const emitter = getRunEmitter(id);

  const handler = (event: RunEvent) => {
    try {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    } catch {
      // Client disconnected
    }

    if (event.type === 'done') {
      cleanup();
    }
  };

  emitter.on('event', handler);

  const keepAlive = setInterval(() => {
    try {
      res.write(': keepalive\n\n');
    } catch {
      cleanup();
    }
  }, 15000);

  function cleanup() {
    emitter.off('event', handler);
    clearInterval(keepAlive);
  }

  req.on('close', cleanup);
});

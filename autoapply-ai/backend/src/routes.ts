import { Router, Request, Response } from 'express';
import { startRun, getRun, getAllRuns, getActiveMode } from './runner';
import { RunRequest } from './types';
import { getRunEmitter, RunEvent } from './events';
import { config } from './config';

export const router = Router();

// Root info endpoint
router.get('/', (_req: Request, res: Response) => {
  res.json({
    service: 'AutoApply AI Backend',
    status: 'ok',
    docs: {
      health: '/health',
      startRun: 'POST /api/run',
      runStatus: 'GET /api/run/:id',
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
    availableProviders: ['linkedin', 'indeed', 'generic'],
    defaultProvider: config.defaultProvider,
    tinyfishConfigured: !!config.tinyfish.apiKey && config.tinyfish.apiKey !== 'your_tinyfish_api_key_here',
    timestamp: new Date().toISOString(),
  });
});

// Start a new run
router.post('/api/run', (req: Request, res: Response) => {
  const body = req.body as RunRequest;

  if (!body.role || !body.location) {
    res.status(400).json({ error: 'role and location are required' });
    return;
  }

  try {
    const run = startRun({
      role: body.role.trim(),
      location: body.location.trim(),
      maxApplications: body.maxApplications || 3,
      mode: body.mode || 'auto',
      provider: body.provider || config.defaultProvider,
      headless: body.headless ?? config.headless,
      exploreMode: body.exploreMode,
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

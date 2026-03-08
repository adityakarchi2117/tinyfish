import { EventEmitter } from 'events';
import { LogEntry, ApplicationResult, WorkflowStep, RunStatus, RunSummaryMetrics } from './types';

// Per-run event emitter for SSE streaming
const runEmitters = new Map<string, EventEmitter>();

export function getRunEmitter(runId: string): EventEmitter {
  let emitter = runEmitters.get(runId);
  if (!emitter) {
    emitter = new EventEmitter();
    emitter.setMaxListeners(20);
    runEmitters.set(runId, emitter);
  }
  return emitter;
}

export function cleanupRunEmitter(runId: string) {
  const emitter = runEmitters.get(runId);
  if (emitter) {
    emitter.removeAllListeners();
    runEmitters.delete(runId);
  }
}

// Event types
export interface RunEvent {
  type: 'log' | 'result' | 'step' | 'status' | 'metrics' | 'job_progress' | 'browser_state' | 'done';
  data: unknown;
}

export function emitLog(runId: string, entry: LogEntry) {
  getRunEmitter(runId).emit('event', { type: 'log', data: entry } as RunEvent);
}

export function emitResult(runId: string, result: ApplicationResult) {
  getRunEmitter(runId).emit('event', { type: 'result', data: result } as RunEvent);
}

export function emitStep(runId: string, step: WorkflowStep) {
  getRunEmitter(runId).emit('event', { type: 'step', data: step } as RunEvent);
}

export function emitStatus(runId: string, status: RunStatus | string) {
  getRunEmitter(runId).emit('event', { type: 'status', data: { status } } as RunEvent);
}

export function emitMetrics(runId: string, metrics: RunSummaryMetrics) {
  getRunEmitter(runId).emit('event', { type: 'metrics', data: metrics } as RunEvent);
}

export function emitJobProgress(runId: string, data: { index: number; total: number; title?: string; company?: string }) {
  getRunEmitter(runId).emit('event', { type: 'job_progress', data } as RunEvent);
}

export function emitBrowserState(runId: string, state: string) {
  getRunEmitter(runId).emit('event', { type: 'browser_state', data: { state } } as RunEvent);
}

export function emitDone(runId: string) {
  getRunEmitter(runId).emit('event', { type: 'done', data: {} } as RunEvent);
}

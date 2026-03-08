import { ApplicationResult, CandidateProfile, LogEntry, StepState, FlowMode } from '../types';

export interface AgentContext {
  runId: string;
  role: string;
  location: string;
  maxApplications: number;
  provider: 'linkedin' | 'greenhouse' | 'lever' | 'indeed' | 'generic';
  headless: boolean;
  flowMode: FlowMode;
  candidateProfile?: CandidateProfile;
  rateDelay?: number;
  onLog: (entry: LogEntry) => void;
  onResult: (result: ApplicationResult) => void;
  onStep: (label: string, state: StepState, details?: string) => void;
  onBrowserState: (state: string) => void;
  onJobProgress: (index: number, total: number, title?: string, company?: string) => void;
  onStatusChange: (status: 'WAITING_FOR_LOGIN' | 'RUNNING') => void;
  isCancelled: () => boolean;
}

export interface AgentAdapter {
  name: string;
  isAvailable(): boolean;
  execute(ctx: AgentContext): Promise<void>;
}

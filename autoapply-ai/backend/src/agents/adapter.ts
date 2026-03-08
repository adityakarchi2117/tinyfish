import { ApplicationResult, CandidateProfile, Provider, LogEntry, StepState } from '../types';

export interface AgentContext {
  runId: string;
  role: string;
  location: string;
  maxApplications: number;
  provider: 'linkedin' | 'indeed' | 'generic';
  headless: boolean;
  exploreMode: boolean;
  candidateProfile?: CandidateProfile;
  onLog: (entry: LogEntry) => void;
  onResult: (result: ApplicationResult) => void;
  onStep: (label: string, state: StepState, details?: string) => void;
  onBrowserState: (state: string) => void;
  onJobProgress: (index: number, total: number, title?: string, company?: string) => void;
  onStatusChange: (status: 'WAITING_FOR_LOGIN' | 'RUNNING') => void;
}

export interface AgentAdapter {
  name: string;
  isAvailable(): boolean;
  execute(ctx: AgentContext): Promise<void>;
}

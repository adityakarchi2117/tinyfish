// ══════════════════════════════════════════
// AutoApply AI — Shared Types & Zod Schemas
// ══════════════════════════════════════════

// ── Run Status ──
export const RUN_STATUSES = [
  'PENDING', 'RUNNING', 'WAITING_FOR_LOGIN', 'PAUSED',
  'COMPLETED', 'FAILED', 'CANCELLED',
] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

// ── Application Status ──
export const APPLICATION_STATUSES = [
  'SEARCHED', 'OPENED', 'LOGIN_REQUIRED', 'LOGIN_CONFIRMED',
  'EASY_APPLY_CLICKED', 'APPLY_CLICKED', 'FORM_OPENED',
  'FORM_PARTIALLY_FILLED', 'FORM_FILLED', 'NEXT_STEP_CLICKED',
  'REVIEW_READY', 'SUBMITTED', 'EXTERNAL_REDIRECT',
  'LIMITED_PROFILE', 'CAPTCHA_REQUIRED', 'SKIPPED', 'FAILED',
] as const;
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];

// ── Agent Mode ──
export type AgentMode = 'auto' | 'tinyfish' | 'playwright';

// ── Provider ──
export type Provider = 'auto' | 'linkedin' | 'greenhouse' | 'lever' | 'indeed' | 'generic';

// ── Flow Mode ──
export type FlowMode = 'explore' | 'apply';

// ── Step State ──
export type StepState = 'pending' | 'active' | 'completed' | 'failed' | 'skipped';

// ── Candidate Profile ──
export interface CandidateProfile {
  fullName: string;
  email: string;
  phone?: string;
  location?: string;
  linkedinUrl?: string;
  portfolioUrl?: string;
  summary?: string;
  skills?: string[];
  yearsExperience?: number;
  workAuthorization?: string;
  noticePeriod?: string;
  resumePath?: string;
  coverLetterText?: string;
}

// ── Workflow Step ──
export interface WorkflowStep {
  id: string;
  timestamp: string;
  label: string;
  state: StepState;
  details?: string;
}

// ── Log Entry ──
export interface LogEntry {
  timestamp: string;
  level: 'info' | 'warn' | 'error';
  message: string;
  meta?: Record<string, unknown>;
}

// ── Application Result ──
export interface ApplicationResult {
  id: string;
  runId: string;
  timestamp: string;
  provider: string;
  company: string;
  role: string;
  location: string;
  jobUrl: string;
  status: ApplicationStatus;
  actionTaken: string;
  notes: string;
  screenshotPath?: string;
}

// ── Run Summary Metrics ──
export interface RunSummaryMetrics {
  totalJobsFound: number;
  jobsVisited: number;
  applyFlowsOpened: number;
  formsPartiallyFilled: number;
  formsFilled: number;
  submitted: number;
  skipped: number;
  failed: number;
  externalRedirects: number;
}

// ── Run Record ──
export interface RunRecord {
  id: string;
  createdAt: string;
  updatedAt: string;
  role: string;
  location: string;
  maxApplications: number;
  mode: AgentMode;
  provider: Provider;
  flowMode: FlowMode;
  headless: boolean;
  candidateProfile?: CandidateProfile;
  status: RunStatus;
  currentContext?: {
    currentJobIndex?: number;
    currentJobTitle?: string;
    currentJobCompany?: string;
    currentUrl?: string;
  };
  logs: LogEntry[];
  steps: WorkflowStep[];
  results: ApplicationResult[];
  summary?: string;
  metrics?: RunSummaryMetrics;
  browserState?: string;
}

// ── Run Request ──
export interface RunRequest {
  role: string;
  location: string;
  maxApplications?: number;
  provider?: Provider;
  backendMode?: AgentMode;
  flowMode?: FlowMode;
  visibleBrowser?: boolean;
  headless?: boolean;
  dailyLimit?: number;
  rateDelay?: number;
  candidateProfile?: CandidateProfile;
}

// ── Run Summary for list view ──
export interface RunListItem {
  id: string;
  createdAt: string;
  role: string;
  location: string;
  maxApplications: number;
  mode: AgentMode;
  provider: Provider;
  flowMode: FlowMode;
  status: RunStatus;
  resultCount: number;
  summary?: string;
  metrics?: RunSummaryMetrics;
}

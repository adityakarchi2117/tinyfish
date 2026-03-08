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
  workAuthorization?: string;
  yearsExperience?: number;
  noticePeriod?: string;
  resumePath?: string;
  coverLetterText?: string;
}

// ── Agent Mode ──
export type AgentMode = 'auto' | 'tinyfish' | 'playwright';

// ── Provider ──
export type Provider = 'auto' | 'linkedin' | 'greenhouse' | 'lever' | 'indeed' | 'generic';

// ── Flow Mode ──
export type FlowMode = 'explore' | 'apply';

// ── Run Status ──
export type RunStatus = 'PENDING' | 'RUNNING' | 'WAITING_FOR_LOGIN' | 'PAUSED' | 'COMPLETED' | 'FAILED' | 'CANCELLED';

// ── Application Status ──
export type ApplicationStatus =
  | 'SEARCHED'
  | 'OPENED'
  | 'EASY_APPLY_CLICKED'
  | 'APPLY_CLICKED'
  | 'FORM_OPENED'
  | 'FORM_PARTIALLY_FILLED'
  | 'FORM_FILLED'
  | 'NEXT_STEP_CLICKED'
  | 'REVIEW_READY'
  | 'SUBMITTED'
  | 'EXTERNAL_REDIRECT'
  | 'LOGIN_REQUIRED'
  | 'LOGIN_CONFIRMED'
  | 'LIMITED_PROFILE'
  | 'CAPTCHA_REQUIRED'
  | 'SKIPPED'
  | 'FAILED';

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

// ── Log Entry ──
export interface LogEntry {
  timestamp: string;
  level: 'info' | 'warn' | 'error';
  message: string;
  meta?: Record<string, unknown>;
}

// ── Workflow Step ──
export type StepState = 'pending' | 'active' | 'completed' | 'failed' | 'skipped';

export interface WorkflowStep {
  id: string;
  timestamp: string;
  label: string;
  state: StepState;
  details?: string;
}

// ── Run Summary ──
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
  logs: LogEntry[];
  steps: WorkflowStep[];
  results: ApplicationResult[];
  summary?: string;
  metrics?: RunSummaryMetrics;
  currentContext?: {
    currentJobIndex?: number;
    currentJobTitle?: string;
    currentJobCompany?: string;
    currentUrl?: string;
  };
  browserState?: string;
  cancelled?: boolean;
}

// ── API Request ──
export interface RunRequest {
  role: string;
  location: string;
  maxApplications?: number;
  mode?: AgentMode;
  provider?: Provider;
  headless?: boolean;
  flowMode?: FlowMode;
  backendMode?: AgentMode;
  visibleBrowser?: boolean;
  dailyLimit?: number;
  rateDelay?: number;
  candidateProfile?: CandidateProfile;
}

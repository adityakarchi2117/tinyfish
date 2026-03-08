"use client";

import { useState, useEffect, useRef, useCallback } from "react";

const API = process.env.NEXT_PUBLIC_API_BASE_URL || "http://localhost:5000";

// ── Types ──
type AgentMode = "auto" | "tinyfish" | "playwright";
type Provider = "auto" | "linkedin" | "indeed" | "greenhouse" | "lever" | "generic";
type FlowMode = "explore" | "apply";
type RunStatus = "PENDING" | "RUNNING" | "WAITING_FOR_LOGIN" | "PAUSED" | "COMPLETED" | "FAILED" | "CANCELLED";
type AppStatus =
  | "SEARCHED" | "OPENED" | "EASY_APPLY_CLICKED" | "APPLY_CLICKED"
  | "FORM_OPENED" | "FORM_PARTIALLY_FILLED" | "FORM_FILLED" | "NEXT_STEP_CLICKED"
  | "SUBMITTED" | "EXTERNAL_REDIRECT" | "LOGIN_REQUIRED" | "LOGIN_CONFIRMED"
  | "LIMITED_PROFILE" | "SKIPPED" | "FAILED" | "REVIEW_READY" | "CAPTCHA_REQUIRED";

interface LogEntry { timestamp: string; level: string; message: string; }
interface WorkflowStep { id: string; timestamp: string; label: string; state: string; details?: string; }
interface Metrics { totalJobsFound: number; jobsVisited: number; applyFlowsOpened: number; formsPartiallyFilled: number; formsFilled: number; submitted: number; skipped: number; failed: number; externalRedirects: number; }
interface AppResult { id: string; provider: string; company: string; role: string; location: string; jobUrl: string; status: AppStatus; actionTaken: string; notes: string; timestamp: string; }
interface Run {
  id: string; createdAt: string; role: string; location: string;
  maxApplications: number; mode: AgentMode; provider: Provider;
  status: RunStatus; logs: LogEntry[]; steps: WorkflowStep[];
  results: AppResult[]; summary?: string; metrics?: Metrics;
  browserState?: string; currentJobIndex?: number;
  currentJobTitle?: string; currentJobCompany?: string;
}
interface RunSummary {
  id: string; createdAt: string; role: string; location: string;
  status: RunStatus; resultCount: number; summary?: string; provider: Provider; metrics?: Metrics;
}

// ── Status Display Config ──
const STATUS_CFG: Record<string, { icon: string; color: string; bg: string }> = {
  SEARCHED:              { icon: "🔍", color: "text-red-300",     bg: "bg-red-950/40" },
  OPENED:                { icon: "📂", color: "text-orange-300",  bg: "bg-orange-950/40" },
  EASY_APPLY_CLICKED:    { icon: "⚡", color: "text-red-400",     bg: "bg-red-950/40" },
  APPLY_CLICKED:         { icon: "✅", color: "text-emerald-400", bg: "bg-emerald-950/40" },
  FORM_OPENED:           { icon: "📄", color: "text-blue-400",    bg: "bg-blue-950/40" },
  FORM_PARTIALLY_FILLED: { icon: "📝", color: "text-amber-400",  bg: "bg-amber-950/40" },
  FORM_FILLED:           { icon: "📋", color: "text-emerald-300", bg: "bg-emerald-950/40" },
  NEXT_STEP_CLICKED:     { icon: "➡️", color: "text-blue-300",    bg: "bg-blue-950/40" },
  SUBMITTED:             { icon: "🎉", color: "text-green-300",   bg: "bg-green-950/40" },
  EXTERNAL_REDIRECT:     { icon: "🔗", color: "text-orange-400",  bg: "bg-orange-950/40" },
  LOGIN_REQUIRED:        { icon: "🔒", color: "text-yellow-400",  bg: "bg-yellow-950/40" },
  LOGIN_CONFIRMED:       { icon: "🔓", color: "text-green-400",   bg: "bg-green-950/40" },
  LIMITED_PROFILE:       { icon: "⚠️", color: "text-amber-400",   bg: "bg-amber-950/40" },
  SKIPPED:               { icon: "⏭️", color: "text-yellow-400",  bg: "bg-yellow-950/40" },
  FAILED:                { icon: "❌", color: "text-red-400",     bg: "bg-red-950/40" },
  REVIEW_READY:          { icon: "👁️", color: "text-purple-400",  bg: "bg-purple-950/40" },
  CAPTCHA_REQUIRED:      { icon: "🤖", color: "text-orange-400",  bg: "bg-orange-950/40" },
};

const STEP_COLORS: Record<string, string> = {
  pending: "border-neutral-700 text-neutral-500",
  active: "border-red-500 text-red-400 animate-pulse",
  completed: "border-emerald-500 text-emerald-400",
  failed: "border-red-600 text-red-400",
  skipped: "border-yellow-600 text-yellow-500",
};

export default function Home() {
  // ── Form state ──
  const [role, setRole] = useState("Machine Learning Engineer");
  const [location, setLocation] = useState("Bangalore");
  const [maxApps, setMaxApps] = useState(3);
  const [mode, setMode] = useState<AgentMode>("auto");
  const [provider, setProvider] = useState<Provider>("linkedin");
  const [headless, setHeadless] = useState(false);
  const [showProfile, setShowProfile] = useState(false);
  const [flowMode, setFlowMode] = useState<FlowMode>("apply");

  // Candidate profile
  const [fullName, setFullName] = useState("Aditya Karchi");
  const [email, setEmail] = useState("adityakarchi@gmail.com");
  const [phone, setPhone] = useState("");
  const [profLocation, setProfLocation] = useState("Bangalore");
  const [linkedinUrl, setLinkedinUrl] = useState("");
  const [portfolioUrl, setPortfolioUrl] = useState("");
  const [summary, setSummary] = useState("AI engineer with strong full-stack and agent systems experience");
  const [skills, setSkills] = useState("TypeScript, Node.js, Next.js, Python, Automation, LLMs");
  const [yearsExp, setYearsExp] = useState("3");
  const [workAuth, setWorkAuth] = useState("Authorized to work in India");
  const [noticePeriod, setNoticePeriod] = useState("Immediate");

  // ── Run state ──
  const [isRunning, setIsRunning] = useState(false);
  const [currentRun, setCurrentRun] = useState<Run | null>(null);
  const [history, setHistory] = useState<RunSummary[]>([]);
  const [error, setError] = useState("");
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const eventSourceRef = useRef<EventSource | null>(null);
  const logEndRef = useRef<HTMLDivElement>(null);
  const [activeTab, setActiveTab] = useState<"workflow" | "logs" | "results">("workflow");

  // Scroll logs
  useEffect(() => {
    if (activeTab === "logs") logEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [currentRun?.logs?.length, activeTab]);

  useEffect(() => { return () => { if (pollRef.current) clearInterval(pollRef.current); eventSourceRef.current?.close(); }; }, []);

  const loadHistory = useCallback(() => {
    fetch(`${API}/api/runs`).then(r => r.json()).then(setHistory).catch(() => {});
  }, []);

  useEffect(() => { loadHistory(); }, [loadHistory]);

  // ── SSE Connection ──
  function connectSSE(runId: string) {
    const es = new EventSource(`${API}/api/run/${runId}/events`);
    eventSourceRef.current = es;

    es.onmessage = (event) => {
      try {
        const parsed = JSON.parse(event.data);
        setCurrentRun(prev => {
          if (!prev) return prev;
          const updated = { ...prev };

          switch (parsed.type) {
            case "init":
              return { ...parsed.data };
            case "log":
              updated.logs = [...updated.logs, parsed.data];
              break;
            case "result":
              updated.results = [...updated.results, parsed.data];
              break;
            case "step":
              const existingIdx = updated.steps.findIndex((s: WorkflowStep) => s.id === parsed.data.id);
              if (existingIdx >= 0) {
                updated.steps = [...updated.steps]; updated.steps[existingIdx] = parsed.data;
              } else {
                updated.steps = [...updated.steps, parsed.data];
              }
              break;
            case "status":
              updated.status = parsed.data.status;
              break;
            case "metrics":
              updated.metrics = parsed.data;
              break;
            case "job_progress":
              updated.currentJobIndex = parsed.data.index;
              updated.currentJobTitle = parsed.data.title;
              updated.currentJobCompany = parsed.data.company;
              break;
            case "browser_state":
              updated.browserState = parsed.data.state;
              break;
            case "done":
              es.close();
              setIsRunning(false);
              loadHistory();
              break;
          }
          return updated;
        });
      } catch {}
    };

    es.onerror = () => {
      es.close();
      // Fallback to polling
      startPolling(runId);
    };
  }

  function startPolling(runId: string) {
    pollRef.current = setInterval(async () => {
      try {
        const r = await fetch(`${API}/api/run/${runId}`);
        if (!r.ok) return;
        const run: Run = await r.json();
        setCurrentRun(run);
        if (run.status === "COMPLETED" || run.status === "FAILED" || run.status === "CANCELLED") {
          if (pollRef.current) clearInterval(pollRef.current);
          pollRef.current = null;
          setIsRunning(false);
          loadHistory();
        }
      } catch {}
    }, 1500);
  }

  // ── Start Run ──
  async function handleRun(e: React.FormEvent) {
    e.preventDefault();
    if (!role.trim() || !location.trim() || isRunning) return;

    setIsRunning(true);
    setCurrentRun(null);
    setError("");
    setActiveTab("workflow");

    const candidateProfile = {
      fullName: fullName.trim(),
      email: email.trim(),
      phone: phone.trim() || undefined,
      location: profLocation.trim() || undefined,
      linkedinUrl: linkedinUrl.trim() || undefined,
      portfolioUrl: portfolioUrl.trim() || undefined,
      summary: summary.trim() || undefined,
      skills: skills.trim() ? skills.split(",").map(s => s.trim()).filter(Boolean) : undefined,
      yearsExperience: yearsExp ? parseInt(yearsExp) : undefined,
      workAuthorization: workAuth.trim() || undefined,
      noticePeriod: noticePeriod.trim() || undefined,
    };

    try {
      const res = await fetch(`${API}/api/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          role: role.trim(), location: location.trim(),
          maxApplications: maxApps, mode, provider, headless,
          flowMode,
          candidateProfile,
        }),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: "Server error" }));
        setError(err.error || "Failed to start run");
        setIsRunning(false);
        return;
      }

      const data = await res.json();
      const runId = data.id;

      // Initialize run state
      setCurrentRun({
        id: runId, createdAt: new Date().toISOString(), role: role.trim(),
        location: location.trim(), maxApplications: maxApps, mode, provider,
        status: "PENDING", logs: [], steps: [], results: [], browserState: "idle",
      });

      // Try SSE first
      connectSSE(runId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error");
      setIsRunning(false);
    }
  }

  // ── Cancel Run ──
  async function handleCancel() {
    if (!currentRun) return;
    try {
      await fetch(`${API}/api/run/${currentRun.id}/cancel`, { method: "POST" });
    } catch {}
  }

  // ── Load historical run ──
  async function viewRun(id: string) {
    try {
      const r = await fetch(`${API}/api/run/${id}`);
      if (r.ok) { const run: Run = await r.json(); setCurrentRun(run); setActiveTab("workflow"); }
    } catch {}
  }

  // ── Derived ──
  const metrics = currentRun?.metrics;
  const steps = currentRun?.steps || [];
  const isWaitingLogin = currentRun?.status === "WAITING_FOR_LOGIN";

  const inputCls = "w-full px-3.5 py-2.5 bg-[#141414] border border-[#2a2a2a] rounded-xl text-white placeholder-neutral-600 focus:outline-none focus:border-red-500/60 focus:ring-1 focus:ring-red-500/30 transition text-sm";
  const labelCls = "block text-[11px] text-neutral-500 mb-1.5 uppercase tracking-wider font-medium";

  return (
    <div className="min-h-screen bg-[#0a0a0a] text-white relative overflow-hidden">
      {/* Background glow effects */}
      <div className="hero-glow" />
      <div className="fixed bottom-[-200px] left-[-200px] w-[500px] h-[500px] bg-[radial-gradient(circle,rgba(220,38,38,0.05)_0%,transparent_70%)] pointer-events-none z-0" />

      {/* ── Header ── */}
      <header className="border-b border-white/[0.06] bg-[#0a0a0a]/90 backdrop-blur-xl sticky top-0 z-50">
        <div className="max-w-7xl mx-auto px-6 py-3.5 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-red-600 to-red-800 flex items-center justify-center font-bold text-sm shadow-lg shadow-red-900/30 border border-red-500/20">
              AA
            </div>
            <div>
              <h1 className="text-lg font-bold tracking-tight text-white">
                AutoApply <span className="text-gradient-red">AI</span>
              </h1>
              <p className="text-[10px] text-neutral-500 leading-none tracking-wide">
                Autonomous Job Application Agent
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            {isRunning && (
              <span className="flex items-center gap-1.5 text-xs text-red-400 font-medium">
                <span className="relative flex h-2 w-2">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-red-400 opacity-75"></span>
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-red-500"></span>
                </span>
                Live
              </span>
            )}
            {currentRun && (
              <span className={`text-[10px] px-3 py-1.5 rounded-full font-semibold tracking-wide ${
                currentRun.status === "COMPLETED" ? "bg-emerald-950/50 text-emerald-400 border border-emerald-800/30" :
                currentRun.status === "RUNNING" ? "bg-red-950/50 text-red-400 border border-red-800/30" :
                currentRun.status === "WAITING_FOR_LOGIN" ? "bg-yellow-950/50 text-yellow-400 border border-yellow-800/30" :
                currentRun.status === "FAILED" ? "bg-red-950/60 text-red-400 border border-red-800/40" :
                currentRun.status === "CANCELLED" ? "bg-orange-950/50 text-orange-400 border border-orange-800/30" :
                currentRun.status === "PAUSED" ? "bg-amber-950/50 text-amber-400 border border-amber-800/30" :
                "bg-neutral-900 text-neutral-400 border border-neutral-800/40"
              }`}>
                {currentRun.status === "WAITING_FOR_LOGIN" ? "AWAITING LOGIN" : currentRun.status}
              </span>
            )}
            <span className="text-[10px] text-neutral-500 bg-neutral-900/80 px-3 py-1.5 rounded-full border border-white/[0.06] font-medium">
              TinyFish Hackathon
            </span>
          </div>
        </div>
      </header>

      {/* ── Login Banner ── */}
      {isWaitingLogin && (
        <div className="bg-gradient-to-r from-amber-950/40 via-yellow-950/30 to-amber-950/40 border-b border-yellow-800/30">
          <div className="max-w-7xl mx-auto px-6 py-3 flex items-center gap-3">
            <span className="text-yellow-400 text-lg">🔒</span>
            <div>
              <p className="text-sm font-semibold text-yellow-300">Login Required</p>
              <p className="text-xs text-yellow-600">Please complete login in the opened browser window. Automation will continue once login is detected.</p>
            </div>
            <span className="ml-auto flex items-center gap-1.5 text-xs text-yellow-400">
              <svg className="animate-spin h-3.5 w-3.5" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none"/><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/></svg>
              Waiting...
            </span>
          </div>
        </div>
      )}

      <main className="max-w-7xl mx-auto px-6 py-8 relative z-10">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* ── Left Column: Form + History ── */}
          <div className="lg:col-span-4 space-y-5">
            {/* Search Form */}
            <form onSubmit={handleRun} className="glass-card p-6 red-glow">
              <h2 className="text-sm font-bold text-white mb-5 flex items-center gap-2.5">
                <span className="w-2 h-2 rounded-full bg-red-500 shadow-[0_0_8px_rgba(220,38,38,0.5)]"></span>
                Job Search Configuration
              </h2>

              <div className="space-y-4">
                <div>
                  <label className={labelCls}>Job Role</label>
                  <input type="text" value={role} onChange={e => setRole(e.target.value)} placeholder="Machine Learning Engineer" className={inputCls} disabled={isRunning}/>
                </div>
                <div>
                  <label className={labelCls}>Location</label>
                  <input type="text" value={location} onChange={e => setLocation(e.target.value)} placeholder="Bangalore" className={inputCls} disabled={isRunning}/>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className={labelCls}>Max Applications</label>
                    <input type="number" value={maxApps} onChange={e => setMaxApps(Math.max(1, Math.min(10, parseInt(e.target.value) || 1)))} min={1} max={10} className={inputCls} disabled={isRunning} title="Max Applications" placeholder="5"/>
                  </div>
                  <div>
                    <label className={labelCls}>Provider</label>
                    <select value={provider} onChange={e => setProvider(e.target.value as Provider)} className={inputCls} disabled={isRunning} title="Provider">
                      <option value="auto">Auto</option>
                      <option value="linkedin">LinkedIn</option>
                      <option value="indeed">Indeed</option>
                      <option value="greenhouse">Greenhouse</option>
                      <option value="lever">Lever</option>
                      <option value="generic">Generic</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className={labelCls}>Agent Backend</label>
                    <select value={mode} onChange={e => setMode(e.target.value as AgentMode)} className={inputCls} disabled={isRunning} title="Agent Backend">
                      <option value="auto">Auto</option>
                      <option value="tinyfish">TinyFish</option>
                      <option value="playwright">Playwright</option>
                    </select>
                  </div>
                  <div className="flex items-end pb-0.5">
                    <label className="flex items-center gap-2 cursor-pointer select-none">
                      <input type="checkbox" checked={!headless} onChange={e => setHeadless(!e.target.checked)} className="w-4 h-4 rounded border-neutral-600 bg-neutral-800 text-red-500 focus:ring-red-500/50 accent-red-500" disabled={isRunning}/>
                      <span className="text-xs text-neutral-400">Browser Visible</span>
                    </label>
                  </div>
                </div>

                {/* Mode Toggle: Explore vs Apply */}
                <div className="flex gap-2">
                  <button type="button" onClick={() => setFlowMode("apply")} disabled={isRunning}
                    className={`flex-1 py-2.5 rounded-xl text-xs font-bold transition-all border ${
                      flowMode === "apply"
                        ? "bg-gradient-to-r from-red-600/20 to-red-700/10 text-red-400 border-red-500/30 shadow-sm"
                        : "bg-[#141414] text-neutral-500 border-white/[0.06] hover:text-neutral-300"
                    }`}>
                    Apply Mode
                  </button>
                  <button type="button" onClick={() => setFlowMode("explore")} disabled={isRunning}
                    className={`flex-1 py-2.5 rounded-xl text-xs font-bold transition-all border ${
                      flowMode === "explore"
                        ? "bg-gradient-to-r from-blue-600/20 to-blue-700/10 text-blue-400 border-blue-500/30 shadow-sm"
                        : "bg-[#141414] text-neutral-500 border-white/[0.06] hover:text-neutral-300"
                    }`}>
                    Explore Mode
                  </button>
                </div>
                {flowMode === "explore" && (
                  <p className="text-[10px] text-blue-400/80 bg-blue-950/30 border border-blue-900/20 rounded-lg px-3 py-2">
                    Explore mode: searches, opens listings, and detects apply flows — but does not fill or submit applications.
                  </p>
                )}
                {flowMode === "apply" && (!fullName.trim() || !email.trim() || !phone.trim() || !profLocation.trim()) && (
                  <p className="text-[10px] text-amber-400/80 bg-amber-950/30 border border-amber-900/20 rounded-lg px-3 py-2">
                    Apply mode requires Full Name, Email, Phone, and Location. Missing fields will limit auto-fill. Open Candidate Profile below to add details.
                  </p>
                )}

                {/* Profile Toggle */}
                <button type="button" onClick={() => setShowProfile(!showProfile)} className="text-xs text-red-400 hover:text-red-300 transition flex items-center gap-1.5 w-full py-1 font-medium">
                  <svg className={`w-3 h-3 transition-transform ${showProfile ? "rotate-90" : ""}`} fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7"/></svg>
                  Candidate Profile
                </button>

                {showProfile && (
                  <div className="space-y-3 border-t border-white/[0.06] pt-4 animate-fade-in">
                    <div className="grid grid-cols-2 gap-3">
                      <div><label className={labelCls}>Full Name</label><input type="text" value={fullName} onChange={e => setFullName(e.target.value)} placeholder="Full Name" className={inputCls} disabled={isRunning}/></div>
                      <div><label className={labelCls}>Email</label><input type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="Email" className={inputCls} disabled={isRunning}/></div>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div><label className={labelCls}>Phone</label><input type="tel" value={phone} onChange={e => setPhone(e.target.value)} placeholder="+91..." className={inputCls} disabled={isRunning}/></div>
                      <div><label className={labelCls}>Current Location</label><input type="text" value={profLocation} onChange={e => setProfLocation(e.target.value)} placeholder="City" className={inputCls} disabled={isRunning}/></div>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div><label className={labelCls}>LinkedIn URL</label><input type="url" value={linkedinUrl} onChange={e => setLinkedinUrl(e.target.value)} placeholder="https://linkedin.com/in/..." className={inputCls} disabled={isRunning}/></div>
                      <div><label className={labelCls}>Portfolio URL</label><input type="url" value={portfolioUrl} onChange={e => setPortfolioUrl(e.target.value)} placeholder="https://..." className={inputCls} disabled={isRunning}/></div>
                    </div>
                    <div><label className={labelCls}>Professional Summary</label><textarea value={summary} onChange={e => setSummary(e.target.value)} placeholder="Brief summary..." rows={2} className={inputCls + " resize-none"} disabled={isRunning}/></div>
                    <div><label className={labelCls}>Skills (comma-separated)</label><input type="text" value={skills} onChange={e => setSkills(e.target.value)} placeholder="TypeScript, Python, ML..." className={inputCls} disabled={isRunning}/></div>
                    <div className="grid grid-cols-3 gap-3">
                      <div><label className={labelCls}>Years Exp</label><input type="number" value={yearsExp} onChange={e => setYearsExp(e.target.value)} placeholder="3" className={inputCls} disabled={isRunning}/></div>
                      <div><label className={labelCls}>Work Auth</label><input type="text" value={workAuth} onChange={e => setWorkAuth(e.target.value)} placeholder="Authorized" className={inputCls} disabled={isRunning}/></div>
                      <div><label className={labelCls}>Notice Period</label><input type="text" value={noticePeriod} onChange={e => setNoticePeriod(e.target.value)} placeholder="Immediate" className={inputCls} disabled={isRunning}/></div>
                    </div>
                  </div>
                )}

                {error && (
                  <div className="text-xs text-red-400 bg-red-950/40 border border-red-900/30 rounded-xl px-3.5 py-2.5 font-medium">{error}</div>
                )}

                <button type="submit" disabled={isRunning || !role.trim() || !location.trim()}
                  className="w-full py-3.5 bg-gradient-to-r from-red-600 to-red-700 hover:from-red-500 hover:to-red-600 disabled:from-neutral-800 disabled:to-neutral-800 disabled:cursor-not-allowed rounded-xl font-bold text-sm transition-all shadow-lg shadow-red-900/30 hover:shadow-red-900/50 disabled:shadow-none flex items-center justify-center gap-2 border border-red-500/20 hover:border-red-500/40 disabled:border-neutral-700">
                  {isRunning ? (
                    <><svg className="animate-spin h-4 w-4" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none"/><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/></svg> Agent Running...</>
                  ) : (
                    <><svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z"/></svg> Run AutoApply</>
                  )}
                </button>
                {isRunning && (
                  <button type="button" onClick={handleCancel}
                    className="w-full py-2.5 mt-2 bg-[#141414] hover:bg-red-950/30 border border-white/[0.06] hover:border-red-500/30 rounded-xl text-xs font-bold text-neutral-400 hover:text-red-400 transition-all flex items-center justify-center gap-2">
                    <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12"/></svg>
                    Cancel Run
                  </button>
                )}
              </div>
            </form>

            {/* Browser State Card */}
            {currentRun && currentRun.browserState && currentRun.browserState !== "idle" && (
              <div className="glass-card p-4 animate-fade-in">
                <h3 className="text-[11px] font-bold text-neutral-400 uppercase tracking-wider mb-3 flex items-center gap-2">
                  <span className="w-1.5 h-1.5 rounded-full bg-orange-500 shadow-[0_0_6px_rgba(249,115,22,0.5)]"></span>
                  Browser Session
                </h3>
                <div className="flex items-center gap-3">
                  <div className={`w-9 h-9 rounded-xl flex items-center justify-center text-sm ${
                    currentRun.browserState === "open" || currentRun.browserState === "tinyfish_running" ? "bg-emerald-950/40 text-emerald-400 border border-emerald-800/30" :
                    currentRun.browserState === "awaiting_login" ? "bg-yellow-950/40 text-yellow-400 border border-yellow-800/30" :
                    currentRun.browserState === "closed" ? "bg-neutral-900 text-neutral-500 border border-neutral-800" :
                    "bg-red-950/40 text-red-400 border border-red-800/30"
                  }`}>
                    {currentRun.browserState === "closed" ? "⬛" : currentRun.browserState === "awaiting_login" ? "🔒" : "🌐"}
                  </div>
                  <div>
                    <p className="text-xs font-semibold text-neutral-200 capitalize">{currentRun.browserState.replace(/_/g, " ")}</p>
                    {currentRun.currentJobTitle && (
                      <p className="text-[10px] text-neutral-500">
                        Job {currentRun.currentJobIndex}/{currentRun.maxApplications}: {currentRun.currentJobTitle}
                        {currentRun.currentJobCompany && ` at ${currentRun.currentJobCompany}`}
                      </p>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Run History */}
            {history.length > 0 && (
              <div className="glass-card p-5">
                <h2 className="text-[11px] font-bold text-neutral-400 mb-3 uppercase tracking-wider flex items-center gap-2">
                  <span className="w-1.5 h-1.5 rounded-full bg-red-500/70"></span>
                  Previous Runs
                </h2>
                <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                  {history.map(h => (
                    <button key={h.id} onClick={() => viewRun(h.id)}
                      className="w-full text-left bg-[#141414] hover:bg-[#1a1a1a] border border-white/[0.06] hover:border-red-500/20 rounded-xl px-3.5 py-3 transition group">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-neutral-200 truncate">{h.role}</span>
                        <span className={`text-[10px] px-2 py-0.5 rounded-lg font-semibold ${
                          h.status === "COMPLETED" ? "bg-emerald-950/50 text-emerald-400" :
                          h.status === "RUNNING" ? "bg-red-950/50 text-red-400" :
                          "bg-red-950/50 text-red-400"
                        }`}>{h.status}</span>
                      </div>
                      <div className="text-[10px] text-neutral-500 mt-1 flex items-center gap-1.5">
                        <span>{h.location}</span>
                        <span className="text-neutral-700">&middot;</span>
                        <span className="capitalize">{h.provider}</span>
                        <span className="text-neutral-700">&middot;</span>
                        <span>{h.resultCount} results</span>
                        <span className="text-neutral-700">&middot;</span>
                        <span>{new Date(h.createdAt).toLocaleDateString()}</span>
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* ── Right Column: Workflow + Logs + Results ── */}
          <div className="lg:col-span-8 space-y-5">
            {/* Summary Metrics Cards */}
            {metrics && (
              <div className="grid grid-cols-4 sm:grid-cols-7 gap-2.5 animate-fade-in">
                {[
                  { label: "Found", value: metrics.totalJobsFound, color: "text-red-400" },
                  { label: "Visited", value: metrics.jobsVisited, color: "text-orange-400" },
                  { label: "Flows", value: metrics.applyFlowsOpened, color: "text-emerald-400" },
                  { label: "Filled", value: metrics.formsFilled, color: "text-amber-400" },
                  { label: "Submitted", value: metrics.submitted, color: "text-green-400" },
                  { label: "Skipped", value: metrics.skipped, color: "text-yellow-400" },
                  { label: "Failed", value: metrics.failed, color: "text-red-500" },
                ].map(m => (
                  <div key={m.label} className="glass-card !rounded-xl p-3.5 text-center">
                    <p className={`text-2xl font-bold ${m.color}`}>{m.value}</p>
                    <p className="text-[10px] text-neutral-500 uppercase tracking-wider mt-1 font-medium">{m.label}</p>
                  </div>
                ))}
              </div>
            )}

            {/* Progress Bar */}
            {currentRun && isRunning && currentRun.currentJobIndex && (
              <div className="glass-card !rounded-xl p-4 animate-fade-in">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-[11px] text-neutral-400 font-medium">
                    Processing job {currentRun.currentJobIndex} of {currentRun.maxApplications}
                    {currentRun.currentJobTitle && `: ${currentRun.currentJobTitle}`}
                  </span>
                  <span className="text-[11px] text-red-400 font-bold">{Math.round(((currentRun.currentJobIndex ?? 0) / currentRun.maxApplications) * 100)}%</span>
                </div>
                <div className="w-full bg-neutral-800/60 rounded-full h-2">
                  <div className="bg-gradient-to-r from-red-600 to-red-500 h-2 rounded-full transition-all duration-500 shadow-[0_0_10px_rgba(220,38,38,0.4)]"
                    ref={(el) => { if (el) el.style.width = `${((currentRun.currentJobIndex ?? 0) / currentRun.maxApplications) * 100}%`; }}/>
                </div>
              </div>
            )}

            {/* Tab Navigation */}
            {currentRun && (
              <div className="flex gap-1 bg-[#111111] border border-white/[0.06] rounded-2xl p-1.5">
                {(["workflow", "logs", "results"] as const).map(tab => (
                  <button key={tab} onClick={() => setActiveTab(tab)}
                    className={`flex-1 py-2.5 px-4 rounded-xl text-xs font-semibold transition-all ${
                      activeTab === tab
                        ? "bg-gradient-to-r from-red-600/20 to-red-700/10 text-red-400 shadow-sm border border-red-500/20"
                        : "text-neutral-500 hover:text-neutral-300 border border-transparent"
                    }`}>
                    {tab === "workflow" ? `Workflow${steps.length > 0 ? ` (${steps.length})` : ""}` :
                     tab === "logs" ? `Logs${currentRun.logs.length > 0 ? ` (${currentRun.logs.length})` : ""}` :
                     `Results${currentRun.results.length > 0 ? ` (${currentRun.results.length})` : ""}`}
                  </button>
                ))}
              </div>
            )}

            {/* Workflow Timeline */}
            {currentRun && activeTab === "workflow" && (
              <div className="glass-card p-6 animate-fade-in">
                <h2 className="text-[11px] font-bold text-neutral-400 mb-5 uppercase tracking-wider flex items-center gap-2">
                  <span className="w-1.5 h-1.5 rounded-full bg-red-500 shadow-[0_0_6px_rgba(220,38,38,0.5)]"></span>
                  Workflow Timeline
                </h2>

                {steps.length === 0 ? (
                  <div className="text-center py-10">
                    {isRunning ? (
                      <><svg className="animate-spin h-6 w-6 mx-auto text-red-400 mb-3" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none"/><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/></svg>
                      <p className="text-xs text-neutral-500 font-medium">Initializing workflow...</p></>
                    ) : (
                      <p className="text-xs text-neutral-600">No workflow steps recorded yet.</p>
                    )}
                  </div>
                ) : (
                  <div className="space-y-0">
                    {steps.map((step, i) => (
                      <div key={step.id} className={`flex gap-3.5 animate-slide-in step-delay-${Math.min(i, 20)}`}>
                        {/* Timeline connector */}
                        <div className="flex flex-col items-center">
                          <div className={`w-7 h-7 rounded-full border-2 flex items-center justify-center text-[10px] shrink-0 ${STEP_COLORS[step.state] || STEP_COLORS.pending}`}>
                            {step.state === "completed" ? "✓" :
                             step.state === "active" ? "●" :
                             step.state === "failed" ? "✗" :
                             step.state === "skipped" ? "–" : "○"}
                          </div>
                          {i < steps.length - 1 && (
                            <div className={`w-0.5 min-h-[24px] flex-1 ${
                              step.state === "completed" ? "bg-emerald-800/40" : "bg-neutral-800/60"
                            }`}/>
                          )}
                        </div>
                        {/* Step content */}
                        <div className="pb-4 min-w-0 flex-1">
                          <p className={`text-xs font-semibold ${
                            step.state === "active" ? "text-red-300" :
                            step.state === "completed" ? "text-neutral-300" :
                            step.state === "failed" ? "text-red-400" :
                            "text-neutral-500"
                          }`}>{step.label}</p>
                          {step.details && <p className="text-[10px] text-neutral-500 mt-0.5 truncate">{step.details}</p>}
                          <p className="text-[10px] text-neutral-700 mt-0.5">{new Date(step.timestamp).toLocaleTimeString()}</p>
                        </div>
                      </div>
                    ))}
                    {isRunning && (
                      <div className="flex gap-3.5 items-center pt-1">
                        <div className="w-7 h-7 rounded-full border-2 border-red-500/40 flex items-center justify-center">
                          <svg className="animate-spin h-3 w-3 text-red-400" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none"/><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/></svg>
                        </div>
                        <span className="text-[10px] text-neutral-500 animate-pulse font-medium">Working...</span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Agent Logs */}
            {currentRun && activeTab === "logs" && (
              <div className="glass-card p-6 animate-fade-in">
                <h2 className="text-[11px] font-bold text-neutral-400 mb-4 uppercase tracking-wider flex items-center gap-2">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shadow-[0_0_6px_rgba(16,185,129,0.4)]"></span>
                  Agent Activity Log
                </h2>
                <div className="bg-[#080808] rounded-xl p-4 font-mono text-xs space-y-0.5 max-h-[420px] overflow-y-auto border border-white/[0.04]">
                  {currentRun.logs.length === 0 ? (
                    <p className="text-neutral-700 py-6 text-center font-sans">No log entries yet.</p>
                  ) : (
                    currentRun.logs.map((log, i) => (
                      <div key={i} className={`flex gap-2.5 py-0.5 ${
                        log.level === "error" ? "text-red-400" :
                        log.level === "warn" ? "text-yellow-400" : "text-neutral-400"
                      }`}>
                        <span className="text-neutral-600 shrink-0 select-none">{new Date(log.timestamp).toLocaleTimeString()}</span>
                        <span className={`shrink-0 w-3 text-center font-bold ${
                          log.level === "error" ? "text-red-500" :
                          log.level === "warn" ? "text-yellow-500" : "text-neutral-600"
                        }`}>
                          {log.level === "error" ? "E" : log.level === "warn" ? "W" : "I"}
                        </span>
                        <span className="break-all">{log.message}</span>
                      </div>
                    ))
                  )}
                  {isRunning && <div className="text-red-500/60 animate-pulse mt-1 font-sans text-[11px]">● Waiting for agent...</div>}
                  <div ref={logEndRef}/>
                </div>
              </div>
            )}

            {/* Results Table */}
            {currentRun && activeTab === "results" && (
              <div className="glass-card p-6 animate-fade-in">
                <div className="flex items-center justify-between mb-4">
                  <h2 className="text-[11px] font-bold text-neutral-400 uppercase tracking-wider flex items-center gap-2">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shadow-[0_0_6px_rgba(16,185,129,0.4)]"></span>
                    Application Results
                  </h2>
                  <span className="text-[10px] text-neutral-500 bg-neutral-900 px-2.5 py-1 rounded-lg font-medium border border-white/[0.06]">{currentRun.results.length} job(s)</span>
                </div>

                {currentRun.results.length === 0 ? (
                  <p className="text-xs text-neutral-600 text-center py-10">No results yet.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="text-neutral-500 border-b border-white/[0.06]">
                          <th className="text-left pb-3 pr-2 font-semibold">#</th>
                          <th className="text-left pb-3 pr-2 font-semibold">Time</th>
                          <th className="text-left pb-3 pr-2 font-semibold">Provider</th>
                          <th className="text-left pb-3 pr-2 font-semibold">Company</th>
                          <th className="text-left pb-3 pr-2 font-semibold">Role</th>
                          <th className="text-left pb-3 pr-2 font-semibold">Status</th>
                          <th className="text-left pb-3 pr-2 font-semibold">Action</th>
                          <th className="text-left pb-3 font-semibold">Notes</th>
                        </tr>
                      </thead>
                      <tbody>
                        {currentRun.results.map((r, i) => {
                          const cfg = STATUS_CFG[r.status] || STATUS_CFG.OPENED;
                          return (
                            <tr key={r.id || i} className="border-b border-white/[0.04] hover:bg-white/[0.02] transition">
                              <td className="py-2.5 pr-2 text-neutral-600 font-medium">{i + 1}</td>
                              <td className="py-2.5 pr-2 text-neutral-500 whitespace-nowrap">{new Date(r.timestamp).toLocaleTimeString()}</td>
                              <td className="py-2.5 pr-2 text-neutral-400">{r.provider}</td>
                              <td className="py-2.5 pr-2 font-semibold text-neutral-200 max-w-[120px] truncate">{r.company}</td>
                              <td className="py-2.5 pr-2 text-neutral-400 max-w-[120px] truncate">{r.role}</td>
                              <td className="py-2.5 pr-2">
                                <span className={`inline-flex items-center gap-1 text-[10px] font-bold px-2 py-1 rounded-lg ${cfg.color} ${cfg.bg}`}>
                                  <span>{cfg.icon}</span>{r.status.replace(/_/g, " ")}
                                </span>
                              </td>
                              <td className="py-2.5 pr-2 text-neutral-400 max-w-[120px] truncate">{r.actionTaken}</td>
                              <td className="py-2.5 text-neutral-500 max-w-[150px] truncate">{r.notes || "—"}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}

                {currentRun.summary && (
                  <div className="mt-4 text-xs text-neutral-500 border-t border-white/[0.06] pt-4 bg-[#141414] rounded-xl px-4 py-3">
                    {currentRun.summary}
                  </div>
                )}
              </div>
            )}

            {/* Empty State */}
            {!currentRun && !isRunning && (
              <div className="glass-card p-12 text-center red-glow">
                <div className="w-20 h-20 rounded-2xl bg-gradient-to-br from-red-600/20 to-red-800/10 border border-red-500/15 flex items-center justify-center mx-auto mb-5">
                  <svg className="w-10 h-10 text-red-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M13 10V3L4 14h7v7l9-11h-7z"/>
                  </svg>
                </div>
                <h3 className="text-2xl font-bold text-white mb-3">Ready to <span className="text-gradient-red">AutoApply</span></h3>
                <p className="text-sm text-neutral-500 max-w-lg mx-auto mb-8 leading-relaxed">
                  Enter a job role and location, then click <strong className="text-red-400">Run AutoApply</strong>.
                  The AI agent will open a real browser, navigate job sites, search for matching positions, and attempt to apply — all autonomously.
                </p>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 max-w-md mx-auto">
                  {[
                    { icon: "🌐", text: "Opens real browser" },
                    { icon: "🔍", text: "Searches job listings" },
                    { icon: "🔒", text: "Login checkpoint support" },
                    { icon: "⚡", text: "Clicks Easy Apply" },
                    { icon: "📝", text: "Fills application forms" },
                    { icon: "📊", text: "Logs every action" },
                  ].map(f => (
                    <div key={f.text} className="bg-[#141414] border border-white/[0.06] hover:border-red-500/20 rounded-xl px-3.5 py-3 text-center transition group">
                      <span className="text-lg">{f.icon}</span>
                      <p className="text-[10px] text-neutral-400 mt-1.5 font-medium group-hover:text-neutral-300 transition">{f.text}</p>
                    </div>
                  ))}
                </div>
                <div className="mt-8 flex flex-wrap justify-center gap-2.5">
                  {["LinkedIn", "Indeed", "Greenhouse", "Lever", "Generic"].map(p => (
                    <span key={p} className="text-[10px] bg-[#141414] text-neutral-400 px-4 py-1.5 rounded-full border border-white/[0.06] font-medium">
                      {p} supported
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </main>

      {/* Footer */}
      <footer className="border-t border-white/[0.04] mt-16">
        <div className="max-w-7xl mx-auto px-6 py-4 text-center text-[10px] text-neutral-600 font-medium tracking-wide">
          AutoApply AI — TinyFish  Built by Aditya Karchi
        </div>
      </footer>
    </div>
  );
}

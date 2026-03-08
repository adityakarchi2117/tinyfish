# AutoApply AI

> Autonomous AI web agent that searches for jobs and applies — built for the **TinyFish $2M Pre-Accelerator Hackathon**.

## What It Does

AutoApply AI is an autonomous job application agent. You enter a job role, location, and number of applications — and the agent:

1. Opens a real web browser (Playwright or TinyFish cloud)
2. Navigates to LinkedIn, Indeed, or Google Jobs
3. Searches for matching positions
4. Visits each listing
5. Detects login gates — pauses and lets you sign in
6. Clicks Easy Apply / Apply buttons
7. Autofills 10+ form fields (name, email, phone, location, LinkedIn, portfolio, summary, experience, work authorization, notice period)
8. Uploads resume and cover letter when available
9. Handles multi-step LinkedIn Easy Apply dialogs
10. Supports **Explore** mode (browse only, no submitting) and **Apply** mode (full submit)
11. Streams every step live to the dashboard via SSE
12. Produces per-run summary metrics
13. Allows in-flight **cancellation** from the dashboard

## Architecture

```
Frontend (Next.js :3000)  ←SSE→  Backend (Express :5000)  ←→  Agent Adapter
                                                               ├── TinyFish (cloud agent)
                                                               └── Playwright (local browser)
```

- **Frontend**: Next.js 16 + React 19 + Tailwind CSS 4 — polished dark dashboard with workflow timeline, live logs, metrics cards, login checkpoint banner, results table
- **Backend**: Express + TypeScript — REST API, SSE streaming, run orchestration, workflow step tracking
- **Agents**: Dual-adapter system — TinyFish Web Agent API or Playwright local automation
- **Storage**: JSON file persistence (`data/runs.json`, `data/profile.json`) with atomic writes

## Providers

| Provider | Description |
|----------|-------------|
| `auto` | Resolves to LinkedIn if API key is set, else Indeed |
| `linkedin` | LinkedIn Jobs — supports Easy Apply with multi-step handling and login checkpoint |
| `indeed` | Indeed Jobs — search → open → apply |
| `greenhouse` | Greenhouse ATS boards — Google `site:boards.greenhouse.io` search → form fill |
| `lever` | Lever job boards — routed through generic Google search flow |
| `generic` | Google Jobs fallback — search → open → attempt apply |

## Agent Modes

| Mode | Description |
|------|------------|
| `auto` | Uses TinyFish if API key is set, otherwise Playwright |
| `tinyfish` | TinyFish Web Agent API only |
| `playwright` | Local Playwright browser automation only |

## Quick Start

### 1. Install

```bash
cd autoapply-ai/backend
npm install
npx playwright install chromium

cd ../frontend
npm install
```

### 2. Configure

Edit `backend/.env` (see `.env.example` for all options):
```
TINYFISH_API_KEY=your_key_here   # Optional — only needed for TinyFish mode
HEADLESS=false                    # false = visible browser for demo
DEFAULT_PROVIDER=linkedin         # auto | linkedin | indeed | greenhouse | lever | generic
DEFAULT_FLOW_MODE=apply           # apply = submit forms, explore = browse only
```

### 3. Run

**Windows (easiest):**
```bash
start-all.bat
```

**Manual — Terminal 1 (Backend):**
```bash
cd backend && npm run dev
```

**Manual — Terminal 2 (Frontend):**
```bash
cd frontend && npm run dev
```

Open **http://localhost:3000**

### 4. Demo Flow (fastest)

1. Open http://localhost:3000
2. Enter **"Machine Learning Engineer"** as role, **"Bangalore"** as location
3. Set Max Applications to **3**, Provider to **LinkedIn**, Mode to **Apply**
4. Click **Run AutoApply**
5. A browser window opens → LinkedIn login page appears
6. Login checkpoint banner appears in dashboard → **sign in to LinkedIn in the browser**
7. Agent detects login → continues automatically
8. Watch the workflow timeline, live logs, and metrics update in real time
9. When done → view results table + summary

**Human Actions Required:**
- LinkedIn login (one-time) when the login checkpoint banner appears
- No other interaction needed; the agent is fully autonomous after login

## API Endpoints

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/health` | Health check + available providers + TinyFish status |
| `POST` | `/api/run` | Start a new agent run |
| `GET` | `/api/run/:id` | Get run status, logs, steps & results |
| `GET` | `/api/run/:id/events` | **SSE** — stream live events for a run |
| `GET` | `/api/runs` | List all previous runs (summaries) |
| `POST` | `/api/run/:id/cancel` | Cancel a running agent run |
| `GET` | `/api/profile` | Get saved candidate profile |
| `POST` | `/api/profile` | Save / update candidate profile |

## SSE Event Types

| Event | Payload |
|-------|---------|
| `init` | Full run state on connect |
| `log` | `{ timestamp, level, message }` |
| `result` | Application result object |
| `step` | `{ id, timestamp, label, state, details }` |
| `status` | `{ status }` — run status change |
| `metrics` | Aggregated metrics object |
| `job_progress` | `{ index, title, company }` |
| `browser_state` | `{ state }` — browser lifecycle |
| `done` | Run finished |

## Tech Stack

- Next.js 16 + React 19 + TypeScript + Tailwind CSS 4
- Express + TypeScript (via tsx)
- Playwright for local browser automation
- TinyFish Web Agent API for cloud automation
- Server-Sent Events for real-time streaming
- JSON file storage

## Known Limitations

- Job site layouts change frequently — selectors may need updates
- LinkedIn may require CAPTCHA or 2FA during login
- External application redirects (company career sites) are detected but not filled
- Form filling covers common fields; custom form widgets may be skipped
- This is a hackathon prototype, not production software

---

Built by **Aditya Karchi** for the TinyFish $2M Pre-Accelerator Hackathon.

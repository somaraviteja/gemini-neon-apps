# Autonomous Orchestration & Continuous Scheduling Guide

This guide documents how the **Antigravity Physics & Simulation Studios** orchestrator (`/home/antigravity/studios/orchestrator/`) runs continuous verification, visual QA, telemetry, checkpointing, and multi-day milestone continuation across **Sonic Glass**, **LumenForge**, and **AeroThermal Twin**.

---

## 1. What Runs 100% Autonomously Inside This VM

Everything deterministic and local executes hands-off inside the Linux VM with zero external network dependencies:

| Component | Script | Autonomous Responsibility |
| :--- | :--- | :--- |
| **Studio Registry** | `registry.json` | Single source of truth for studio paths, `node --test` suites, `build.mjs` commands, `dist/*.html` targets, and `MILESTONES.json` / `STATE.md` contracts. |
| **Headless Visual QA** | `visual_qa.py` | Launches Playwright + `/usr/bin/google-chrome` (1440×900 desktop + 390×844 mobile), blocks & fails on any external network request, asserts zero `pageerror`/`console.error`, verifies non-trivial `<canvas>` pixels via Pillow, clicks through presets/controls, measures live rAF FPS, and writes PNG screenshots + `reports/qa_report.json`. |
| **Continuous Scheduler** | `scheduler.mjs` | Acquires PID lockfile (`/tmp/studios-orchestrator.lock`), executes unit tests → builds → Visual QA → milestone scan → Mission Control dashboard rebuild, appends structured metrics to `telemetry.jsonl`, maintains the quota/backoff state machine in `scheduler_state.json`, and commits clean local git checkpoints when all gates pass. |
| **Background Loop Daemon** | `watchdog.sh` | Runs `scheduler.mjs --once` on a configurable interval (`--interval 1800`, `--daemon`), rotates `logs/scheduler.log`, and automatically extends sleep when `scheduler_state.json` enters a backoff or cooldown window. |
| **Crontab Installer** | `install_cron.sh` | Installs an idempotent `crontab` entry when `cron`/`crontab` is available on the host, or prints the exact `watchdog.sh --daemon` equivalent in minimal containers where `cron` is absent. |
| **Mission Control Dashboard** | `build_dashboard.mjs` | Generates the completely offline, self-contained `dist/mission-control.html` dashboard with live KPIs, M1–M20 milestone matrices, scheduler state gauges, telemetry SVG charts, and base64-embedded Playwright screenshots. |

---

## 2. Exact Platform Boundary (Honest Architecture Contract)

Inside a sandboxed Linux VM, OS processes (`cron`, `watchdog.sh`, `scheduler.mjs`) operate strictly inside the container boundary:

1. **No Private Quota API Access:** Local OS scripts **cannot** query Antigravity's private 5-hour rolling window or weekly LLM usage/quota APIs.
2. **No Remote Conversation Wakeup:** Local OS scripts **cannot** wake a paused Antigravity chat session or invoke a new LLM reasoning turn on their own once a conversation is idle.

### How True Hands-Off Multi-Day LLM Continuation Works

To achieve clean, zero-manual-step continuation across multi-hour or multi-day builds, combine **two layers**:

1. **Antigravity Native Sentinel Loop (`/goal` or `/teamwork`):**
   - Antigravity's native `/goal` (or `/teamwork` swarm) manages LLM turn execution, quota awareness, and long-running continuation across turns.
2. **Persistent On-Disk Resume Contract (`MILESTONES.json` + `STATE.md` + `scheduler_state.json`):**
   - After every cycle, `scheduler.mjs` computes an ordered `dispatchQueue` of every unfinished milestone (M1–M20) across all three studios and writes `resumeContract.nextTarget` into `orchestrator/scheduler_state.json`.
   - When `/goal`, `/teamwork`, or a fresh agent session resumes, it reads `orchestrator/scheduler_state.json` (or runs `node orchestrator/scheduler.mjs --status`), picks up `resumeContract.nextTarget` immediately with zero manual triage, implements the milestone, updates that studio's `MILESTONES.json` and `STATE.md`, and runs `node orchestrator/scheduler.mjs --once` to verify tests, rebuild bundles, pass Playwright visual QA, refresh Mission Control, and record a clean git checkpoint.

---

## 3. Quota / Backoff State Machine (`scheduler_state.json`)

```mermaid
stateDiagram-v2
    [*] --> READY
    READY --> RUNNING: scheduler.mjs --once
    RUNNING --> READY: All gates green & milestones remain
    RUNNING --> IDLE_ALL_DONE: All gates green & M1-M20 complete
    RUNNING --> BACKOFF: Test / Build / Visual QA failure (exp backoff)
    READY --> COOLDOWN_5H: 5h rolling cap reached or rate_limit event
    READY --> BUDGET_EXHAUSTED_WEEKLY: 7d weekly cap reached
    BACKOFF --> READY: Cooldown expires (or --force)
    COOLDOWN_5H --> READY: 5h window rolls over
    BUDGET_EXHAUSTED_WEEKLY --> READY: 7d window rolls over
```

External triggers or `/goal` wrappers can notify the state machine explicitly:

```bash
# Inspect current state machine & exact next unfinished milestone
node /home/antigravity/studios/orchestrator/scheduler.mjs --status

# Record an external rate-limit / cooldown event (e.g., 30 min pause)
node /home/antigravity/studios/orchestrator/scheduler.mjs --record-quota-event rate_limit --cooldown-sec 1800

# Clear backoff/cooldown manually
node /home/antigravity/studios/orchestrator/scheduler.mjs --record-quota-event reset
```

---

## 4. Operational Commands

### Run a Single Full Verification & Checkpoint Cycle
```bash
node /home/antigravity/studios/orchestrator/scheduler.mjs --once
```

### Run Headless Visual QA Standalone
```bash
python3 /home/antigravity/studios/orchestrator/visual_qa.py
# Or target one studio:
python3 /home/antigravity/studios/orchestrator/visual_qa.py --studio lumen-forge
```

### Rebuild Mission Control Dashboard Standalone
```bash
node /home/antigravity/studios/orchestrator/build_dashboard.mjs
```

### Continuous Background Loop (`watchdog.sh`)
```bash
# Start detached background daemon running every 30 minutes (1800s)
/home/antigravity/studios/orchestrator/watchdog.sh --daemon --interval 1800

# Check daemon health & recent logs
/home/antigravity/studios/orchestrator/watchdog.sh --status

# Gracefully stop background daemon
/home/antigravity/studios/orchestrator/watchdog.sh --stop
```

### Local Cron Installation (`install_cron.sh`)
```bash
# Preview generated cron entry
/home/antigravity/studios/orchestrator/install_cron.sh --dry-run

# Install (or print watchdog fallback if cron is absent in container)
/home/antigravity/studios/orchestrator/install_cron.sh --interval-minutes 30

# Remove cron entry
/home/antigravity/studios/orchestrator/install_cron.sh --uninstall
```

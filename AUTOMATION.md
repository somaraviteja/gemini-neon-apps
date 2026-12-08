# Continuous Autonomous Execution & Quota Constraints

## Platform Truth (Important)
Inside the Antigravity VM:
1. **No Quota API Exists**: Antigravity does not expose a documented CLI or API inside the VM to query your 5-hour rolling quota or weekly quota balance.
2. **VM Suspends Between Turns**: While a conversation is paused or waiting for user input, this VM is suspended and restored when the conversation resumes—so a local Linux `cron` daemon inside the VM cannot run while the conversation is paused or inject prompts to resume Antigravity after a quota reset.

## Supported Zero-Manual-Step Paths

### Path A: Native Antigravity Long-Running Orchestration (No External Setup)
- **Active Swarm (Running Now)**: Three parallel workers (`photonic-dev`, `resonance-dev`, `strata-dev`) build and verify Wave 1 (M01–M06) in isolated directories, then continue into Waves 2–4 (M07–M20) in continuous cycles within the conversation.
- **`/teamwork`**: Use `/teamwork` for multi-hour/multi-day project orchestration—its built-in sentinel tracks requests, runs periodic progress reporting via native cron, and restarts orchestrators automatically.
- **`/goal`**: Use `/goal` when you want the agent to keep iterating thoroughly across milestones (`MILESTONES.md`) without stopping prematurely.

### Path B: True 24/7 Scheduled Cron Across Rate-Limit Windows (External Runner)
If you want completely unattended 24/7 scheduling that wakes up every 5 hours over a full week and handles rate limits (`HTTP 429`) automatically without touching Antigravity's UI:
- Host this repository on GitHub and schedule a GitHub Actions workflow (`cron: '0 */5 * * *'`) backed by a Gemini API key.
- Each scheduled run reads `STATE.md` + each project's `MILESTONES.md`, executes the next milestone, runs `scripts/verify-all.sh`, backs off gracefully on `HTTP 429`, and pushes a checkpoint commit.

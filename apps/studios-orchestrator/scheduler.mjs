#!/usr/bin/env node
/**
 * Autonomous Continuous Scheduler & Checkpoint Engine
 *
 * Designed to run repeatedly via cron (`install_cron.sh`), background loop
 * (`watchdog.sh`), or agent resume (`/goal`, `/teamwork`).
 *
 * Responsibilities:
 *  1. Clean PID lockfile (/tmp/studios-orchestrator.lock) with stale-PID recovery.
 *  2. Quota/backoff-aware state machine (scheduler_state.json) tracking:
 *     - 5-hour rolling window run counters & reset timestamps
 *     - 7-day weekly budget counters
 *     - Exponential backoff & cooldown windows on consecutive failures or quota events
 *     - Ordered next-milestone dispatch queue across all 3 studios
 *  3. Executes per-studio physics tests (`node --test`) and bundle builds (`node build.mjs`).
 *  4. Executes Playwright headless Visual QA (`visual_qa.py`).
 *  5. Parses all 3 studios' MILESTONES.json & STATE.md files.
 *  6. Rebuilds self-contained Mission Control dashboard (`build_dashboard.mjs`).
 *  7. Records structured telemetry to `telemetry.jsonl`.
 *  8. Commits clean local git checkpoints when all gates pass.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadStudioMilestones } from './lib/milestones.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_REGISTRY = path.join(__dirname, 'registry.json');

const HOUR_MS = 3600 * 1000;
const DAY_MS = 24 * HOUR_MS;
const STALE_LOCK_MS = 2 * HOUR_MS;

function nowIso(date = new Date()) {
  return date.toISOString();
}

function parseCliArgs(argv) {
  const opts = {
    registry: DEFAULT_REGISTRY,
    studios: [],
    skipGit: false,
    skipQa: false,
    skipDashboard: false,
    dryRun: false,
    force: false,
    statusOnly: false,
    recordQuotaEvent: null,
    cooldownSec: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--registry' && argv[i + 1]) opts.registry = argv[++i];
    else if (arg === '--studio' && argv[i + 1]) {
      argv[++i]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .forEach((s) => opts.studios.push(s));
    } else if (arg === '--once') {
      /* default behavior */
    } else if (arg === '--skip-git') opts.skipGit = true;
    else if (arg === '--skip-qa') opts.skipQa = true;
    else if (arg === '--skip-dashboard') opts.skipDashboard = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--force') opts.force = true;
    else if (arg === '--status') opts.statusOnly = true;
    else if (arg === '--record-quota-event' && argv[i + 1]) opts.recordQuotaEvent = argv[++i];
    else if (arg === '--cooldown-sec' && argv[i + 1]) opts.cooldownSec = Number(argv[++i]);
    else if (arg === '--help' || arg === '-h') {
      console.log(`Usage: scheduler.mjs [options]
  --once                         Run one full orchestration cycle (default)
  --studio <id[,id2]>            Filter to specific studio(s)
  --skip-git                     Skip automatic local git checkpoint commit
  --skip-qa                      Skip Playwright visual_qa.py gate
  --skip-dashboard               Skip rebuilding dist/mission-control.html
  --dry-run                      Run checks without committing or consuming budget
  --force                        Bypass active backoff/cooldown window
  --status                       Print scheduler_state.json + dispatch queue and exit
  --record-quota-event <event>   Record external event: rate_limit | cooldown | reset
  --cooldown-sec <seconds>       Optional cooldown duration for --record-quota-event
`);
      process.exit(0);
    }
  }
  return opts;
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}

function acquireLock(lockFile) {
  const payload = JSON.stringify(
    {
      pid: process.pid,
      startedAt: nowIso(),
      hostname: os.hostname(),
      argv: process.argv.slice(1),
    },
    null,
    2,
  );

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(lockFile, 'wx', 0o644);
      fs.writeFileSync(fd, payload + '\n', 'utf8');
      fs.closeSync(fd);
      return { acquired: true, lockFile };
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      let existing = null;
      try {
        existing = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
      } catch {
        existing = null;
      }
      const existingPid = existing?.pid;
      const startedMs = existing?.startedAt ? Date.parse(existing.startedAt) : 0;
      const ageMs = startedMs ? Date.now() - startedMs : STALE_LOCK_MS + 1;
      const alive = isPidAlive(existingPid);

      if (!alive || ageMs > STALE_LOCK_MS) {
        try {
          fs.unlinkSync(lockFile);
        } catch {
          /* ignore race */
        }
        continue;
      }
      return {
        acquired: false,
        lockFile,
        holder: existing,
      };
    }
  }
  return { acquired: false, lockFile, holder: null };
}

function releaseLock(lockFile) {
  try {
    if (!fs.existsSync(lockFile)) return;
    const raw = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
    if (raw?.pid === process.pid) {
      fs.unlinkSync(lockFile);
    }
  } catch {
    /* best effort */
  }
}

function createInitialState(policy, nowMs = Date.now()) {
  const winHours = policy.rollingWindowHours ?? 5;
  const winMs = winHours * HOUR_MS;
  const weekMs = 7 * DAY_MS;
  return {
    schemaVersion: '1.0.0',
    updatedAt: nowIso(new Date(nowMs)),
    mode: 'READY',
    rolling5hWindow: {
      windowHours: winHours,
      windowStartIso: nowIso(new Date(nowMs)),
      nextResetIso: nowIso(new Date(nowMs + winMs)),
      runsInWindow: 0,
      maxRunsPerWindow: policy.maxRunsPerRollingWindow ?? 20,
    },
    weeklyBudget: {
      weekStartIso: nowIso(new Date(nowMs)),
      nextResetIso: nowIso(new Date(nowMs + weekMs)),
      runsThisWeek: 0,
      maxRunsPerWeek: policy.weeklyMaxRuns ?? 200,
    },
    backoff: {
      consecutiveFailures: 0,
      baseDelaySec: policy.baseBackoffSec ?? 60,
      maxDelaySec: policy.maxBackoffSec ?? 3600,
      currentDelaySec: 0,
      cooldownUntilIso: null,
      lastReason: null,
    },
    dispatchQueue: [],
    resumeContract: {
      version: '1.0',
      description:
        'Machine-readable continuation contract for /goal, /teamwork, or external triggers. Pick dispatchQueue[0] and update the studio MILESTONES.json + STATE.md upon completion.',
      nextTarget: null,
      platformBoundary:
        'Inside a sandboxed VM, OS scripts cannot query Antigravity private 5h/weekly quota APIs or wake a paused Antigravity conversation. Use native /goal or /teamwork sentinel loops with this persistent state file for multi-day LLM continuation.',
    },
    lastRun: null,
  };
}

function loadAndRollState(stateFile, policy, nowMs = Date.now()) {
  let state;
  if (fs.existsSync(stateFile)) {
    try {
      state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    } catch {
      state = createInitialState(policy, nowMs);
    }
  } else {
    state = createInitialState(policy, nowMs);
  }

  // Ensure rolling 5h window rolls cleanly
  const winHours = policy.rollingWindowHours ?? 5;
  const winMs = winHours * HOUR_MS;
  const winStart = Date.parse(state.rolling5hWindow?.windowStartIso || '');
  if (!Number.isFinite(winStart) || nowMs - winStart >= winMs) {
    state.rolling5hWindow = {
      windowHours: winHours,
      windowStartIso: nowIso(new Date(nowMs)),
      nextResetIso: nowIso(new Date(nowMs + winMs)),
      runsInWindow: 0,
      maxRunsPerWindow: policy.maxRunsPerRollingWindow ?? 20,
    };
  } else {
    state.rolling5hWindow.nextResetIso = nowIso(new Date(winStart + winMs));
  }

  // Ensure 7-day weekly budget rolls cleanly
  const weekMs = 7 * DAY_MS;
  const weekStart = Date.parse(state.weeklyBudget?.weekStartIso || '');
  if (!Number.isFinite(weekStart) || nowMs - weekStart >= weekMs) {
    state.weeklyBudget = {
      weekStartIso: nowIso(new Date(nowMs)),
      nextResetIso: nowIso(new Date(nowMs + weekMs)),
      runsThisWeek: 0,
      maxRunsPerWeek: policy.weeklyMaxRuns ?? 200,
    };
  } else {
    state.weeklyBudget.nextResetIso = nowIso(new Date(weekStart + weekMs));
  }

  // Clear expired cooldown automatically
  if (state.backoff?.cooldownUntilIso) {
    const until = Date.parse(state.backoff.cooldownUntilIso);
    if (!Number.isFinite(until) || nowMs >= until) {
      state.backoff.cooldownUntilIso = null;
      state.backoff.currentDelaySec = 0;
      if (state.mode === 'BACKOFF' || state.mode === 'COOLDOWN_5H') {
        state.mode = 'READY';
      }
    }
  }

  state.updatedAt = nowIso(new Date(nowMs));
  return state;
}

function saveState(stateFile, state) {
  fs.mkdirSync(path.dirname(stateFile), { recursive: true });
  const tmp = `${stateFile}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, stateFile);
}

function buildDispatchQueue(studios, expectedMilestones = 20) {
  const milestoneReports = {};
  const perStudioPending = [];

  for (const studio of studios) {
    const report = loadStudioMilestones(studio.milestonesFile, expectedMilestones);
    report.stateMdExists = fs.existsSync(studio.stateFile);
    milestoneReports[studio.id] = report;

    const pending = report.items
      .filter((m) => m.status !== 'done')
      .map((m) => ({
        studioId: studio.id,
        studioName: studio.name,
        milestoneId: m.id,
        order: m.order,
        title: m.title,
        phase: m.phase,
        status: m.status,
        milestonesFile: studio.milestonesFile,
        stateFile: studio.stateFile,
        resumePrompt: `Continue ${studio.name} (${studio.id}) milestone ${m.id}: ${m.title}. Read ${studio.stateFile} and ${studio.milestonesFile}, implement cleanly, verify with ${studio.testCommand.join(' ')} and ${studio.buildCommand.join(' ')}, then mark ${m.id} done.`,
      }));
    perStudioPending.push(pending);
  }

  // Round-robin interleave across studios (in_progress items prioritized first)
  const queue = [];
  const maxLen = Math.max(0, ...perStudioPending.map((arr) => arr.length));
  for (let i = 0; i < maxLen; i++) {
    for (const list of perStudioPending) {
      if (list[i]) queue.push(list[i]);
    }
  }
  queue.sort((a, b) => {
    const aProg = a.status === 'in_progress' ? 0 : 1;
    const bProg = b.status === 'in_progress' ? 0 : 1;
    if (aProg !== bProg) return aProg - bProg;
    return a.order - b.order;
  });

  return { milestoneReports, dispatchQueue: queue };
}

function runSubcommand(cmd, args, cwd, timeoutMs = 120000) {
  const started = Date.now();
  const proc = spawnSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 8 * 1024 * 1024,
  });
  return {
    ok: proc.status === 0 && !proc.error,
    exitCode: proc.status ?? -1,
    signal: proc.signal || null,
    error: proc.error ? String(proc.error.message || proc.error) : null,
    stdout: proc.stdout || '',
    stderr: proc.stderr || '',
    durationMs: Date.now() - started,
  };
}

function parseNodeTestOutput(stdout, stderr) {
  const combined = `${stdout}\n${stderr}`;
  const extract = (label) => {
    const m = combined.match(new RegExp(`(?:^|\\n)[ℹ# ]*${label}\\s+(\\d+)`, 'i'));
    return m ? Number.parseInt(m[1], 10) : null;
  };
  let tests = extract('tests');
  let pass = extract('pass');
  let fail = extract('fail');
  let skipped = extract('skipped') ?? 0;

  // Fallback count of TAP lines if summary lines weren't matched
  if (tests === null) {
    const okLines = (combined.match(/^ok \d+/gm) || []).length;
    const notOkLines = (combined.match(/^not ok \d+/gm) || []).length;
    if (okLines + notOkLines > 0) {
      pass = okLines;
      fail = notOkLines;
      tests = okLines + notOkLines;
    }
  }
  return {
    total: tests ?? 0,
    passed: pass ?? 0,
    failed: fail ?? 0,
    skipped,
  };
}

function maybeCommitCheckpoint(repoRoot, summaryLabel, dryRun) {
  const statusRes = runSubcommand('git', ['-C', repoRoot, 'status', '--porcelain'], repoRoot, 15000);
  if (!statusRes.ok) {
    return { attempted: false, committed: false, reason: `git status failed: ${statusRes.stderr.trim()}` };
  }
  const dirtyLines = statusRes.stdout
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (dirtyLines.length === 0) {
    return { attempted: false, committed: false, reason: 'working tree clean' };
  }
  if (dryRun) {
    return { attempted: false, committed: false, reason: `dry-run (${dirtyLines.length} pending paths)` };
  }

  const addRes = runSubcommand('git', ['-C', repoRoot, 'add', '-A'], repoRoot, 20000);
  if (!addRes.ok) {
    return { attempted: true, committed: false, reason: `git add failed: ${addRes.stderr.trim()}` };
  }

  const commitMsg = `chore(checkpoint): ${summaryLabel}`;
  const commitRes = runSubcommand('git', ['-C', repoRoot, 'commit', '-m', commitMsg], repoRoot, 20000);
  if (!commitRes.ok) {
    return {
      attempted: true,
      committed: false,
      reason: `git commit failed: ${(commitRes.stderr || commitRes.stdout).trim()}`,
    };
  }

  const shaRes = runSubcommand('git', ['-C', repoRoot, 'rev-parse', '--short', 'HEAD'], repoRoot, 10000);
  return {
    attempted: true,
    committed: true,
    sha: shaRes.ok ? shaRes.stdout.trim() : null,
    message: commitMsg,
    changedFiles: dirtyLines.length,
  };
}

function appendTelemetry(telemetryFile, record) {
  fs.mkdirSync(path.dirname(telemetryFile), { recursive: true });
  fs.appendFileSync(telemetryFile, JSON.stringify(record) + '\n', 'utf8');
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (!fs.existsSync(opts.registry)) {
    console.error(`[scheduler] Registry not found: ${opts.registry}`);
    process.exit(2);
  }

  const registry = JSON.parse(fs.readFileSync(opts.registry, 'utf8'));
  const orch = registry.orchestrator;
  const policy = registry.quotaPolicy || {};
  const expectedMilestones = registry.defaults?.totalExpectedMilestonesPerStudio ?? 20;

  let studios = registry.studios || [];
  if (opts.studios.length > 0) {
    const wanted = new Set(opts.studios);
    studios = studios.filter((s) => wanted.has(s.id));
    if (studios.length === 0) {
      console.error(`[scheduler] No studios matched: ${opts.studios.join(', ')}`);
      process.exit(2);
    }
  }

  const nowMs = Date.now();
  const state = loadAndRollState(orch.schedulerStateFile, policy, nowMs);

  // Handle manual quota/backoff event recording
  if (opts.recordQuotaEvent) {
    const ev = opts.recordQuotaEvent.toLowerCase();
    if (ev === 'rate_limit' || ev === 'cooldown') {
      const delaySec = opts.cooldownSec ?? (ev === 'rate_limit' ? 1800 : 600);
      state.mode = ev === 'rate_limit' ? 'COOLDOWN_5H' : 'BACKOFF';
      state.backoff.currentDelaySec = delaySec;
      state.backoff.cooldownUntilIso = nowIso(new Date(nowMs + delaySec * 1000));
      state.backoff.lastReason = `External quota event recorded: ${ev}`;
    } else if (ev === 'reset') {
      state.mode = 'READY';
      state.backoff.consecutiveFailures = 0;
      state.backoff.currentDelaySec = 0;
      state.backoff.cooldownUntilIso = null;
      state.backoff.lastReason = 'Manual state reset';
    } else {
      console.error(`[scheduler] Unknown quota event: ${opts.recordQuotaEvent}`);
      process.exit(2);
    }
    const { dispatchQueue } = buildDispatchQueue(registry.studios || [], expectedMilestones);
    state.dispatchQueue = dispatchQueue;
    state.resumeContract.nextTarget = dispatchQueue[0] || null;
    saveState(orch.schedulerStateFile, state);
    console.log(JSON.stringify(state, null, 2));
    return;
  }

  // Handle --status inspection
  if (opts.statusOnly) {
    const { dispatchQueue } = buildDispatchQueue(registry.studios || [], expectedMilestones);
    state.dispatchQueue = dispatchQueue;
    state.resumeContract.nextTarget = dispatchQueue[0] || null;
    console.log(JSON.stringify(state, null, 2));
    return;
  }

  // Respect active cooldown / budget gates unless --force is supplied
  if (!opts.force) {
    if (state.backoff.cooldownUntilIso && nowMs < Date.parse(state.backoff.cooldownUntilIso)) {
      console.log(
        `[scheduler] Skipping cycle: state=${state.mode}, cooldown until ${state.backoff.cooldownUntilIso}`,
      );
      return;
    }
    if (state.rolling5hWindow.runsInWindow >= state.rolling5hWindow.maxRunsPerWindow) {
      state.mode = 'COOLDOWN_5H';
      state.backoff.cooldownUntilIso = state.rolling5hWindow.nextResetIso;
      state.backoff.lastReason = '5-hour rolling run cap reached';
      saveState(orch.schedulerStateFile, state);
      console.log(
        `[scheduler] 5h rolling cap (${state.rolling5hWindow.maxRunsPerWindow}) reached; pausing until ${state.rolling5hWindow.nextResetIso}`,
      );
      return;
    }
    if (state.weeklyBudget.runsThisWeek >= state.weeklyBudget.maxRunsPerWeek) {
      state.mode = 'BUDGET_EXHAUSTED_WEEKLY';
      state.backoff.cooldownUntilIso = state.weeklyBudget.nextResetIso;
      state.backoff.lastReason = 'Weekly run budget reached';
      saveState(orch.schedulerStateFile, state);
      console.log(
        `[scheduler] Weekly cap (${state.weeklyBudget.maxRunsPerWeek}) reached; pausing until ${state.weeklyBudget.nextResetIso}`,
      );
      return;
    }
  }

  // Acquire PID lockfile
  const lock = acquireLock(orch.lockFile);
  if (!lock.acquired) {
    console.log(
      `[scheduler] Another orchestrator run is active (PID=${lock.holder?.pid ?? 'unknown'}, started=${lock.holder?.startedAt ?? 'unknown'}). Exiting cleanly.`,
    );
    return;
  }

  const cleanup = () => releaseLock(orch.lockFile);
  process.on('exit', cleanup);
  process.on('SIGINT', () => {
    cleanup();
    process.exit(130);
  });
  process.on('SIGTERM', () => {
    cleanup();
    process.exit(143);
  });

  const cycleStartMs = Date.now();
  state.mode = 'RUNNING';
  saveState(orch.schedulerStateFile, state);

  console.log(`[scheduler] Cycle started at ${nowIso()} (PID=${process.pid})`);

  const studioSummaries = [];
  for (const studio of studios) {
    const entry = {
      id: studio.id,
      name: studio.name,
      present: fs.existsSync(studio.testFile) || fs.existsSync(studio.buildScript) || fs.existsSync(studio.distHtml),
      tests: { status: 'missing', passed: 0, failed: 0, total: 0, durationMs: 0, error: null },
      build: { status: 'missing', durationMs: 0, bundleSizeBytes: 0, error: null },
      qa: { status: 'skipped', passed: false, fps: null, externalRequests: 0, pageErrors: 0, consoleErrors: 0 },
      milestones: loadStudioMilestones(studio.milestonesFile, expectedMilestones),
    };

    // 1. Unit tests
    if (fs.existsSync(studio.testFile)) {
      const [cmd, ...args] = studio.testCommand;
      const res = runSubcommand(cmd, args, studio.dir, 240000);
      const parsed = parseNodeTestOutput(res.stdout, res.stderr);
      entry.tests = {
        status: res.ok ? 'passed' : 'failed',
        passed: parsed.passed,
        failed: parsed.failed,
        total: parsed.total,
        durationMs: res.durationMs,
        error: res.ok ? null : (res.stderr || res.stdout).slice(-600).trim(),
      };
      console.log(
        `[scheduler]   tests ${studio.id}: ${entry.tests.status.toUpperCase()} (${parsed.passed}/${parsed.total}, ${res.durationMs}ms)`,
      );
    } else {
      console.log(`[scheduler]   tests ${studio.id}: MISSING (${studio.testFile})`);
    }

    // 2. Bundle build
    if (fs.existsSync(studio.buildScript)) {
      const [cmd, ...args] = studio.buildCommand;
      const res = runSubcommand(cmd, args, studio.dir, 120000);
      const bundleBytes = fs.existsSync(studio.distHtml) ? fs.statSync(studio.distHtml).size : 0;
      const ok = res.ok && bundleBytes > 0;
      entry.build = {
        status: ok ? 'passed' : 'failed',
        durationMs: res.durationMs,
        bundleSizeBytes: bundleBytes,
        error: ok ? null : (res.stderr || res.stdout || 'dist bundle empty').slice(-600).trim(),
      };
      console.log(
        `[scheduler]   build ${studio.id}: ${entry.build.status.toUpperCase()} (${(bundleBytes / 1024).toFixed(1)} KB, ${res.durationMs}ms)`,
      );
    } else if (fs.existsSync(studio.distHtml)) {
      const bundleBytes = fs.statSync(studio.distHtml).size;
      entry.build = {
        status: 'prebuilt',
        durationMs: 0,
        bundleSizeBytes: bundleBytes,
        error: null,
      };
    } else {
      console.log(`[scheduler]   build ${studio.id}: MISSING (${studio.buildScript})`);
    }

    studioSummaries.push(entry);
  }

  // 3. Visual QA via Playwright
  let qaReport = null;
  if (!opts.skipQa) {
    const qaArgs = [path.join(__dirname, 'visual_qa.py'), '--registry', opts.registry, '--allow-missing'];
    if (opts.studios.length > 0) {
      qaArgs.push('--studio', opts.studios.join(','));
    }
    const qaRes = runSubcommand('python3', qaArgs, __dirname, 240000);
    if (qaRes.stdout.trim()) {
      qaRes.stdout
        .trim()
        .split('\n')
        .forEach((line) => console.log(line));
    }
    if (qaRes.stderr.trim()) {
      console.error(qaRes.stderr.trim());
    }
    if (fs.existsSync(orch.qaReportFile)) {
      try {
        qaReport = JSON.parse(fs.readFileSync(orch.qaReportFile, 'utf8'));
      } catch {
        qaReport = null;
      }
    }
    if (qaReport?.studios) {
      for (const s of studioSummaries) {
        const qaEntry = qaReport.studios.find((q) => q.id === s.id);
        if (qaEntry) {
          s.qa = {
            status: qaEntry.status,
            passed: Boolean(qaEntry.passed),
            fps: qaEntry.desktop?.framePacing?.fps ?? null,
            externalRequests: qaEntry.errors?.externalRequests?.length ?? 0,
            pageErrors: qaEntry.errors?.pageErrors?.length ?? 0,
            consoleErrors: qaEntry.errors?.consoleErrors?.length ?? 0,
            durationMs: qaEntry.durationMs ?? 0,
          };
        }
      }
    }
  }

  // 4. Refresh milestones & dispatch queue across full fleet
  const { milestoneReports, dispatchQueue } = buildDispatchQueue(registry.studios || [], expectedMilestones);
  let totalMilestonesDone = 0;
  let totalMilestonesCount = 0;
  for (const s of registry.studios || []) {
    const mr = milestoneReports[s.id];
    totalMilestonesDone += mr.done;
    totalMilestonesCount += Math.max(mr.total, expectedMilestones);
  }

  // Evaluate overall cycle health
  const presentStudios = studioSummaries.filter((s) => s.present);
  const failedStudios = studioSummaries.filter(
    (s) =>
      s.tests.status === 'failed' ||
      s.build.status === 'failed' ||
      (!opts.skipQa && s.qa.status === 'failed'),
  );
  const fullyGreenStudios = studioSummaries.filter(
    (s) =>
      s.tests.status === 'passed' &&
      (s.build.status === 'passed' || s.build.status === 'prebuilt') &&
      (opts.skipQa || s.qa.status === 'passed'),
  );
  const allPresentGreen = presentStudios.length > 0 && failedStudios.length === 0 && fullyGreenStudios.length === presentStudios.length;
  const fullFleetGreen = fullyGreenStudios.length === studios.length && studios.length > 0;

  // Update quota counters & backoff state machine
  const cycleDurationMs = Date.now() - cycleStartMs;
  if (!opts.dryRun) {
    state.rolling5hWindow.runsInWindow += 1;
    state.weeklyBudget.runsThisWeek += 1;
  }

  if (failedStudios.length > 0) {
    state.backoff.consecutiveFailures += 1;
    const base = state.backoff.baseDelaySec || 60;
    const maxDelay = state.backoff.maxDelaySec || 3600;
    const delaySec = Math.min(maxDelay, base * Math.pow(2, state.backoff.consecutiveFailures - 1));
    state.backoff.currentDelaySec = delaySec;
    state.backoff.cooldownUntilIso = nowIso(new Date(Date.now() + delaySec * 1000));
    state.backoff.lastReason = `Failed studios: ${failedStudios.map((s) => s.id).join(', ')}`;
    state.mode = 'BACKOFF';
  } else {
    state.backoff.consecutiveFailures = 0;
    state.backoff.currentDelaySec = 0;
    state.backoff.cooldownUntilIso = null;
    state.backoff.lastReason = null;
    state.mode = dispatchQueue.length === 0 && totalMilestonesDone > 0 ? 'IDLE_ALL_DONE' : 'READY';
  }

  state.dispatchQueue = dispatchQueue;
  state.resumeContract.nextTarget = dispatchQueue[0] || null;
  state.updatedAt = nowIso();
  state.lastRun = {
    timestamp: state.updatedAt,
    durationMs: cycleDurationMs,
    studiosEvaluated: studios.length,
    studiosPresent: presentStudios.length,
    studiosGreen: fullyGreenStudios.length,
    studiosFailed: failedStudios.length,
    fullFleetGreen,
    milestonesDone: totalMilestonesDone,
    milestonesTotal: totalMilestonesCount,
    gitCheckpoint: null,
    studios: studioSummaries.map((s) => ({
      id: s.id,
      tests: s.tests,
      build: s.build,
      qa: s.qa,
      milestones: {
        done: s.milestones.done,
        inProgress: s.milestones.inProgress,
        queued: s.milestones.queued,
        total: s.milestones.total,
        percentComplete: s.milestones.percentComplete,
      },
    })),
  };

  saveState(orch.schedulerStateFile, state);

  // 5. Append structured telemetry record
  const telemetryRecord = {
    timestamp: state.updatedAt,
    pid: process.pid,
    mode: state.mode,
    durationMs: cycleDurationMs,
    studiosPresent: presentStudios.length,
    studiosGreen: fullyGreenStudios.length,
    studiosFailed: failedStudios.length,
    fullFleetGreen,
    milestonesDone: totalMilestonesDone,
    milestonesTotal: totalMilestonesCount,
    rolling5hRuns: state.rolling5hWindow.runsInWindow,
    weeklyRuns: state.weeklyBudget.runsThisWeek,
    studios: studioSummaries.map((s) => ({
      id: s.id,
      testStatus: s.tests.status,
      testsPassed: s.tests.passed,
      testsTotal: s.tests.total,
      testDurationMs: s.tests.durationMs,
      buildStatus: s.build.status,
      bundleSizeBytes: s.build.bundleSizeBytes,
      qaStatus: s.qa.status,
      qaFps: s.qa.fps,
      qaErrors: s.qa.pageErrors + s.qa.consoleErrors + s.qa.externalRequests,
      milestonesDone: s.milestones.done,
    })),
  };
  appendTelemetry(orch.telemetryFile, telemetryRecord);

  // 6. Rebuild Mission Control HTML dashboard
  if (!opts.skipDashboard) {
    const dashRes = runSubcommand(
      'node',
      [path.join(__dirname, 'build_dashboard.mjs'), '--registry', opts.registry],
      __dirname,
      60000,
    );
    if (dashRes.stdout.trim()) console.log(dashRes.stdout.trim());
    if (!dashRes.ok) {
      console.error(`[scheduler] Dashboard build warning: ${dashRes.stderr.trim()}`);
    }
  }

  // 7. Git checkpoint if all present studios pass every gate
  let gitResult = { attempted: false, committed: false, reason: 'skipped' };
  if (!opts.skipGit && allPresentGreen && fullyGreenStudios.length > 0) {
    const label = `${fullyGreenStudios.length}/${studios.length} studios green — tests+build+qa [M${totalMilestonesDone}/${totalMilestonesCount}]`;
    gitResult = maybeCommitCheckpoint(registry.repoRoot, label, opts.dryRun);
    state.lastRun.gitCheckpoint = gitResult;
    saveState(orch.schedulerStateFile, state);
    console.log(
      `[scheduler] Git checkpoint: ${gitResult.committed ? `COMMITTED ${gitResult.sha}` : gitResult.reason}`,
    );
  } else if (!opts.skipGit && failedStudios.length > 0) {
    console.log(`[scheduler] Git checkpoint withheld: ${failedStudios.length} studio(s) failed gates.`);
  }

  console.log(
    `[scheduler] Cycle finished in ${cycleDurationMs}ms | green=${fullyGreenStudios.length}/${studios.length} | milestones=${totalMilestonesDone}/${totalMilestonesCount} | mode=${state.mode}`,
  );

  if (failedStudios.length > 0) {
    process.exitCode = 1;
  }
}

main();

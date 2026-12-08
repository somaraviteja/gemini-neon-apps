import fs from 'node:fs';

/**
 * Normalizes any reasonable MILESTONES.json schema into a uniform list of
 * milestone objects so scheduler.mjs and build_dashboard.mjs stay resilient
 * across independent studio builders.
 */
export function normalizeStatus(rawStatus, item = {}) {
  if (typeof item.completed === 'boolean') {
    if (item.completed) return 'done';
  }
  if (typeof item.done === 'boolean') {
    if (item.done) return 'done';
  }
  const s = String(rawStatus ?? '').trim().toLowerCase();
  if (['done', 'complete', 'completed', 'passed', 'verified', 'shipped', 'green'].includes(s)) {
    return 'done';
  }
  if (['in_progress', 'in-progress', 'active', 'wip', 'running', 'started'].includes(s)) {
    return 'in_progress';
  }
  return 'queued';
}

function parseMilestoneOrder(id, fallbackIdx) {
  const m = String(id ?? '').match(/(\d+)/);
  return m ? Number.parseInt(m[1], 10) : fallbackIdx + 1;
}

function normalizeEntry(entry, idx, defaultStatus = 'queued', defaultPhase = null) {
  if (typeof entry === 'string') {
    const match = entry.match(/^(M\d+)\s*[:\-–]?\s*(.*)$/i);
    const id = match ? match[1].toUpperCase() : `M${idx + 1}`;
    const title = match && match[2] ? match[2].trim() : entry.trim();
    return {
      id,
      order: parseMilestoneOrder(id, idx),
      title,
      description: '',
      phase: defaultPhase || (parseMilestoneOrder(id, idx) <= 8 ? 'v1' : 'v2-v3'),
      status: defaultStatus,
      priority: parseMilestoneOrder(id, idx),
    };
  }
  if (!entry || typeof entry !== 'object') {
    return null;
  }
  const id = String(entry.id ?? entry.code ?? entry.key ?? `M${idx + 1}`).trim();
  const order = parseMilestoneOrder(id, idx);
  const title = String(entry.title ?? entry.name ?? entry.goal ?? entry.summary ?? id).trim();
  const description = String(entry.description ?? entry.details ?? entry.acceptance ?? entry.notes ?? '').trim();
  const phase = String(entry.phase ?? entry.version ?? entry.tier ?? defaultPhase ?? (order <= 8 ? 'v1' : 'v2-v3')).trim();
  const status = normalizeStatus(entry.status ?? entry.state ?? defaultStatus, entry);
  const priority = Number.isFinite(Number(entry.priority)) ? Number(entry.priority) : order;
  return { id, order, title, description, phase, status, priority };
}

export function loadStudioMilestones(milestonesPath, expectedTotal = 20) {
  if (!milestonesPath || !fs.existsSync(milestonesPath)) {
    return {
      exists: false,
      parseError: null,
      total: 0,
      expectedTotal,
      done: 0,
      inProgress: 0,
      queued: 0,
      percentComplete: 0,
      items: [],
      nextMilestone: null,
    };
  }

  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(milestonesPath, 'utf8'));
  } catch (err) {
    return {
      exists: true,
      parseError: String(err.message || err),
      total: 0,
      expectedTotal,
      done: 0,
      inProgress: 0,
      queued: 0,
      percentComplete: 0,
      items: [],
      nextMilestone: null,
    };
  }

  const items = [];
  if (Array.isArray(raw)) {
    raw.forEach((e, i) => {
      const n = normalizeEntry(e, i);
      if (n) items.push(n);
    });
  } else if (raw && typeof raw === 'object') {
    if (Array.isArray(raw.milestones)) {
      raw.milestones.forEach((e, i) => {
        const n = normalizeEntry(e, i);
        if (n) items.push(n);
      });
    } else if (Array.isArray(raw.items)) {
      raw.items.forEach((e, i) => {
        const n = normalizeEntry(e, i);
        if (n) items.push(n);
      });
    } else if (Array.isArray(raw.phases)) {
      let runningIdx = 0;
      for (const phase of raw.phases) {
        const phaseName = phase.name || phase.id || phase.version || null;
        const list = Array.isArray(phase.milestones) ? phase.milestones : [];
        for (const e of list) {
          const n = normalizeEntry(e, runningIdx++, 'queued', phaseName);
          if (n) items.push(n);
        }
      }
    } else {
      let runningIdx = 0;
      const bucketDefs = [
        ['completed', 'done', 'v1'],
        ['done', 'done', 'v1'],
        ['v1', 'done', 'v1'],
        ['in_progress', 'in_progress', 'v2'],
        ['inProgress', 'in_progress', 'v2'],
        ['queued', 'queued', 'v2-v3'],
        ['backlog', 'queued', 'v2-v3'],
        ['upcoming', 'queued', 'v2-v3'],
        ['v2', 'queued', 'v2'],
        ['v3', 'queued', 'v3'],
      ];
      for (const [key, defaultStatus, defaultPhase] of bucketDefs) {
        if (Array.isArray(raw[key])) {
          for (const e of raw[key]) {
            const n = normalizeEntry(e, runningIdx++, defaultStatus, defaultPhase);
            if (n) items.push(n);
          }
        }
      }
    }
  }

  items.sort((a, b) => a.order - b.order);

  const done = items.filter((m) => m.status === 'done').length;
  const inProgress = items.filter((m) => m.status === 'in_progress').length;
  const queued = items.filter((m) => m.status === 'queued').length;
  const denom = Math.max(items.length, expectedTotal, 1);
  const nextMilestone =
    items.find((m) => m.status === 'in_progress') ||
    items.find((m) => m.status === 'queued') ||
    null;

  return {
    exists: true,
    parseError: null,
    total: items.length,
    expectedTotal,
    done,
    inProgress,
    queued,
    percentComplete: Math.round((done / denom) * 1000) / 10,
    items,
    nextMilestone,
  };
}

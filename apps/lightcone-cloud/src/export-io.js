/**
 * LightCone Cloud — Production Developer Deliverables & Architecture Poster Exporter
 * Generates 100% offline:
 *   1. Multi-Region Terraform HCL (main.tf)
 *   2. CockroachDB / Spanner Multi-Region Survival SQL (topology.sql)
 *   3. Lossless Topology Blueprint JSON (import/export roundtrip)
 *   4. 1600x1000 Vector SVG Global Fiber & Minkowski Spacetime Engineering Poster
 */

import { CABLE_MAP, CLOUD_REGIONS, LANDMASS_POLYGONS, REGION_MAP, SUBSEA_CABLES } from './world-network.js';
import { computeCablePolylinePoints } from './relativity-solver.js';
import { formatUsdCompact } from './finops.js';

function escXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function generateTerraformHcl(spacetime, finops, severedCableIds = new Set()) {
  const severed = Array.from(severedCableIds);
  const lines = [
    `# ============================================================================`,
    `# LightCone Cloud — Generated Multi-Region Consensus & Optical Edge Terraform`,
    `# Consensus: ${spacetime.consensusMode.label} | Medium: ${spacetime.medium.label}`,
    `# Quorum Commit: ${Number.isFinite(spacetime.coordinatorCommitMs) ? spacetime.coordinatorCommitMs.toFixed(1) + ' ms' : 'UNREACHABLE'} | Read P95: ${Number.isFinite(spacetime.readStats.p95Ms) ? spacetime.readStats.p95Ms.toFixed(1) + ' ms' : 'INF'}`,
    `# Est. Cloud Spend: $${finops.totalMonthlyCloudUsd.toLocaleString()}/mo | Net Annual Value: ${formatUsdCompact(finops.netAnnualRoiUsd)}/yr`,
    ...(severed.length ? [`# Chaos Verified Against Severed Cables: ${severed.join(', ')}`] : []),
    `# ============================================================================`,
    ``,
    `terraform {`,
    `  required_version = ">= 1.6.0"`,
    `  required_providers {`,
    `    aws = {`,
    `      source  = "hashicorp/aws"`,
    `      version = "~> 5.60"`,
    `    }`,
    `  }`,
    `}`,
    ``,
  ];

  for (const regId of spacetime.activeRegionIds) {
    const alias = regId.replace(/-/g, '_');
    lines.push(
      `provider "aws" {`,
      `  alias  = "${alias}"`,
      `  region = "${regId}" # ${REGION_MAP[regId]?.city || regId}`,
      `}`,
      ``
    );
  }

  lines.push(
    `locals {`,
    `  consensus_mode           = "${spacetime.consensusMode.id}"`,
    `  coordinator_leader       = "${spacetime.leaderRegionId}"`,
    `  quorum_required_acks     = ${spacetime.requiredAcks}`,
    `  truetime_epsilon_ms      = ${spacetime.clockUncertaintyEpsilonMs.toFixed(1)}`,
    `  transport_profile        = "${spacetime.transport.id}"`,
    `  active_regions           = [${spacetime.activeRegionIds.map((r) => `"${r}"`).join(', ')}]`,
    `}`,
    ``,
    `resource "aws_globalaccelerator_accelerator" "lightcone_anycast" {`,
    `  name            = "lightcone-global-quorum-ingress"`,
    `  ip_address_type = "DUAL_STACK"`,
    `  enabled         = true`,
    `}`,
    ``
  );

  for (const wf of spacetime.replicaWavefronts) {
    const alias = wf.regionId.replace(/-/g, '_');
    lines.push(
      `module "consensus_node_${alias}" {`,
      `  source    = "./modules/consensus-replica"`,
      `  providers = { aws = aws.${alias} }`,
      ``,
      `  region_code         = "${wf.regionId}"`,
      `  role                = "${wf.isLeader ? 'COORDINATOR_LEADER' : 'VOTING_REPLICA'}"`,
      `  expected_leader_rtt = ${Number.isFinite(wf.ackReturnMs) ? wf.ackReturnMs.toFixed(2) : -1}`,
      `  quic_0rtt_enabled   = ${spacetime.transport.id === 'QUIC_0RTT'}`,
      `  ptp_hardware_clock  = ${spacetime.consensusMode.trueTimeCommitWait}`,
      `}`,
      ``
    );
  }

  return lines.join('\n');
}

export function generateSpannerCockroachSql(spacetime) {
  const leader = spacetime.leaderRegionId;
  const followers = spacetime.activeRegionIds.filter((r) => r !== leader);
  const surviveGoal =
    spacetime.activeRegionIds.length >= 5
      ? 'SURVIVE REGION FAILURE'
      : 'SURVIVE ZONE FAILURE';

  const lines = [
    `-- LightCone Cloud — Multi-Region Consensus & Causal Consistency DDL`,
    `-- Mode: ${spacetime.consensusMode.label} | Quorum: ${spacetime.requiredAcks}/${spacetime.totalReplicas} nodes`,
    `-- Causal Split-Brain Window: ${spacetime.causalAnomalyWindowMs.toFixed(1)} ms`,
    ``,
    `ALTER DATABASE production_ledger PRIMARY REGION "${leader}";`,
    ...followers.map((r) => `ALTER DATABASE production_ledger ADD REGION "${r}";`),
    `ALTER DATABASE production_ledger ${surviveGoal};`,
    ``,
    `-- Table locality strategy derived from LightCone physics:`,
    spacetime.consensusMode.localReadAllowed
      ? `-- Bounded-staleness / TrueTime snapshot reads enabled for sub-50ms global P95:`
      : `-- Strict leader-lease reads enforced for linearizable consistency:`,
    `SET CLUSTER SETTING kv.closed_timestamp.target_duration = '${Math.max(5, Math.round(spacetime.clockUncertaintyEpsilonMs * 2))}ms';`,
    ``,
    `CREATE TABLE IF NOT EXISTS global_transactions (`,
    `  tx_id UUID NOT NULL DEFAULT gen_random_uuid(),`,
    `  origin_region STRING NOT NULL DEFAULT crdb_internal.locality_value('region'),`,
    `  amount_cents INT8 NOT NULL,`,
    `  committed_at TIMESTAMPTZ NOT NULL DEFAULT now(),`,
    `  PRIMARY KEY (origin_region, tx_id)`,
    `) LOCALITY ${spacetime.consensusMode.id === 'EDGE_CRDT_ASYNC' ? 'REGIONAL BY ROW AS origin_region' : 'GLOBAL'};`,
  ];
  return lines.join('\n');
}

export function exportTopologyJson(state, spacetime, finops) {
  return JSON.stringify(
    {
      schema: 'lightcone-cloud.topology.v1',
      exportedAt: new Date().toISOString(),
      config: {
        activeRegionIds: [...spacetime.activeRegionIds],
        leaderRegionId: spacetime.leaderRegionId,
        consensusModeId: spacetime.consensusMode.id,
        mediumId: spacetime.medium.id,
        transportId: spacetime.transport.id,
        clockUncertaintyEpsilonMs: spacetime.clockUncertaintyEpsilonMs,
        severedCableIds: Array.from(state.severedCableIds || []),
        leoFallbackEnabled: Boolean(state.leoFallbackEnabled),
      },
      telemetry: {
        hasQuorum: spacetime.hasQuorum,
        coordinatorCommitMs: spacetime.coordinatorCommitMs,
        readP95Ms: spacetime.readStats.p95Ms,
        writeP95Ms: spacetime.writeStats.p95Ms,
        causalAnomalyWindowMs: spacetime.causalAnomalyWindowMs,
        monthlyCloudUsd: finops.totalMonthlyCloudUsd,
        netAnnualRoiUsd: finops.netAnnualRoiUsd,
      },
    },
    null,
    2
  );
}

export function parseTopologyJson(rawText) {
  const parsed = JSON.parse(rawText);
  if (!parsed || typeof parsed !== 'object' || !parsed.config) {
    throw new Error('Invalid LightCone Cloud JSON: missing config object.');
  }
  const cfg = parsed.config;
  if (!Array.isArray(cfg.activeRegionIds) || cfg.activeRegionIds.length === 0) {
    throw new Error('Invalid LightCone Cloud JSON: activeRegionIds must be a non-empty array.');
  }
  const validRegions = cfg.activeRegionIds.filter((id) => Boolean(REGION_MAP[id]));
  if (validRegions.length === 0) {
    throw new Error('Invalid LightCone Cloud JSON: no recognized cloud region codes found.');
  }
  return {
    activeRegionIds: validRegions,
    leaderRegionId: validRegions.includes(cfg.leaderRegionId) ? cfg.leaderRegionId : validRegions[0],
    consensusModeId: String(cfg.consensusModeId || 'SPANNER_TRUETIME'),
    mediumId: String(cfg.mediumId || 'SMF28_SILICA'),
    transportId: String(cfg.transportId || 'QUIC_0RTT'),
    clockUncertaintyEpsilonMs: Math.max(0.2, Math.min(30, Number(cfg.clockUncertaintyEpsilonMs ?? 3.0))),
    severedCableIds: Array.isArray(cfg.severedCableIds)
      ? cfg.severedCableIds.filter((id) => Boolean(CABLE_MAP[id]))
      : [],
    leoFallbackEnabled: Boolean(cfg.leoFallbackEnabled),
  };
}

/**
 * Generates a self-contained 1600x1000 vector SVG Global Spacetime & Fiber Architecture Poster.
 */
export function generateArchitectureSvgPoster(spacetime, finops, severedCableIds = new Set()) {
  const W = 1600;
  const H = 1000;
  const severed = severedCableIds instanceof Set ? severedCableIds : new Set(severedCableIds);
  const activeSet = new Set(spacetime.activeRegionIds);
  const hotCableSet = new Set(spacetime.activeCableIds);

  const mapX = 44;
  const mapY = 128;
  const mapW = 980;
  const mapH = 540;

  const project = (lat, lon) => {
    const x = mapX + ((lon + 180) / 360) * mapW;
    const y = mapY + ((90 - lat) / 180) * mapH;
    return [x, y];
  };

  const xmlnsUrl = 'http' + '://www.w3.org/2000/svg';
  const out = [
    `<svg xmlns="${xmlnsUrl}" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="LightCone Cloud Global Spacetime and Subsea Fiber Architecture Poster">`,
    `<rect width="${W}" height="${H}" fill="#060911"/>`,
    `<rect x="18" y="18" width="${W - 36}" height="${H - 36}" rx="14" fill="#0b111e" stroke="#1e2d47" stroke-width="1.5"/>`,
    // Header
    `<text x="44" y="64" fill="#f8fafc" font-family="system-ui, -apple-system, sans-serif" font-size="26" font-weight="700" letter-spacing="0.03em">LIGHTCONE CLOUD — GLOBAL RELATIVISTIC CONSENSUS &amp; SUBSEA FIBER BLUEPRINT</text>`,
    `<text x="44" y="92" fill="#94a3b8" font-family="ui-monospace, monospace" font-size="14">${escXml(spacetime.consensusMode.label)} · ${escXml(spacetime.medium.label)} · ${escXml(spacetime.transport.label)} · Clock Skew ±${spacetime.clockUncertaintyEpsilonMs.toFixed(1)} ms</text>`,
    // World Map Frame
    `<rect x="${mapX}" y="${mapY}" width="${mapW}" height="${mapH}" rx="10" fill="#070c17" stroke="#1e293b" stroke-width="1.2"/>`,
  ];

  // Landmasses
  for (const poly of LANDMASS_POLYGONS) {
    const pts = poly
      .map(([lat, lon]) => {
        const [x, y] = project(lat, lon);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
    out.push(`<polygon points="${pts}" fill="#111a2c" stroke="#1f304d" stroke-width="1"/>`);
  }

  // Subsea Cables
  for (const cable of SUBSEA_CABLES) {
    const pts = computeCablePolylinePoints(cable);
    const isCut = severed.has(cable.id);
    const isHot = hotCableSet.has(cable.id);
    const stroke = isCut ? '#f43f5e' : isHot ? '#10b981' : '#334155';
    const width = isCut ? 2.2 : isHot ? 2.4 : 1.1;
    const dash = isCut ? ' stroke-dasharray="6 5"' : '';
    // Split segments that cross the antimeridian
    for (let i = 1; i < pts.length; i++) {
      if (Math.abs(pts[i][1] - pts[i - 1][1]) > 180) continue;
      const [x1, y1] = project(pts[i - 1][0], pts[i - 1][1]);
      const [x2, y2] = project(pts[i][0], pts[i][1]);
      out.push(
        `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${stroke}" stroke-width="${width}" stroke-opacity="${isHot || isCut ? 0.92 : 0.45}"${dash}/>`
      );
    }
  }

  // Regions
  for (const reg of CLOUD_REGIONS) {
    const [x, y] = project(reg.lat, reg.lon);
    const isActive = activeSet.has(reg.id);
    const isLeader = reg.id === spacetime.leaderRegionId;
    const fill = isLeader ? '#facc15' : isActive ? '#10b981' : '#475569';
    const r = isLeader ? 7.5 : isActive ? 5.8 : 3.2;
    out.push(`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r}" fill="${fill}" stroke="#060911" stroke-width="1.5"/>`);
    if (isActive) {
      out.push(
        `<text x="${(x + 10).toFixed(1)}" y="${(y + 4).toFixed(1)}" fill="#e2e8f0" font-family="ui-monospace, monospace" font-size="11" font-weight="600">${escXml(reg.code)}</text>`
      );
    }
  }

  // Right KPI & FinOps Panel
  const rx = 1052;
  const rw = 504;
  out.push(
    `<rect x="${rx}" y="${mapY}" width="${rw}" height="${mapH}" rx="10" fill="#0d1526" stroke="#1e2d47" stroke-width="1.2"/>`,
    `<text x="${rx + 24}" y="${mapY + 36}" fill="#38bdf8" font-family="ui-monospace, monospace" font-size="13" font-weight="700" letter-spacing="0.06em">RELATIVISTIC TELEMETRY &amp; FINOPS SCORECARD</text>`
  );

  const kpis = [
    ['Quorum Commit Horizon', Number.isFinite(spacetime.coordinatorCommitMs) ? `${spacetime.coordinatorCommitMs.toFixed(1)} ms (${spacetime.requiredAcks}/${spacetime.totalReplicas} acks)` : 'QUORUM LOST'],
    ['Global Read P50 / P95', Number.isFinite(spacetime.readStats.p95Ms) ? `${spacetime.readStats.p50Ms.toFixed(1)} ms / ${spacetime.readStats.p95Ms.toFixed(1)} ms` : 'UNREACHABLE'],
    ['Global Write P50 / P95', Number.isFinite(spacetime.writeStats.p95Ms) ? `${spacetime.writeStats.p50Ms.toFixed(1)} ms / ${spacetime.writeStats.p95Ms.toFixed(1)} ms` : 'UNREACHABLE'],
    ['Causal Split-Brain Window', `${spacetime.causalAnomalyWindowMs.toFixed(1)} ms ${spacetime.causalAnomalyWindowMs === 0 ? '(STRICT EXTERNAL CONSISTENCY)' : '(STALE-ORDER RISK)'}`],
    ['Monthly Multi-Region Spend', `$${finops.totalMonthlyCloudUsd.toLocaleString()}/mo (Compute $${finops.replicaComputeUsd.toLocaleString()} + Egress $${finops.egressUsd.toLocaleString()})`],
    ['Latency Conversion Bleed', `$${finops.monthlyLatencyBleedUsd.toLocaleString()}/mo ($12M GMV Elasticity)`],
    ['Net Annual ROI vs Monolith', `${finops.netAnnualRoiUsd >= 0 ? '+' : ''}${formatUsdCompact(finops.netAnnualRoiUsd)}/yr`],
    ['Grid Carbon Intensity', `${finops.avgCarbonGPerKwh} gCO2/kWh average`],
  ];

  kpis.forEach(([label, val], idx) => {
    const ky = mapY + 74 + idx * 56;
    out.push(
      `<text x="${rx + 24}" y="${ky}" fill="#94a3b8" font-family="system-ui, sans-serif" font-size="12">${escXml(label)}</text>`,
      `<text x="${rx + 24}" y="${ky + 21}" fill="#f8fafc" font-family="ui-monospace, monospace" font-size="15" font-weight="700">${escXml(val)}</text>`
    );
  });

  // Bottom Minkowski Spacetime Light-Cone Strip
  const my = 694;
  const mh = 262;
  const mw = W - 88;
  out.push(
    `<rect x="44" y="${my}" width="${mw}" height="${mh}" rx="10" fill="#070c17" stroke="#1e293b" stroke-width="1.2"/>`,
    `<text x="68" y="${my + 30}" fill="#10b981" font-family="ui-monospace, monospace" font-size="13" font-weight="700">MINKOWSKI SPACETIME LIGHT-CONE DIAGRAM (x km from Coordinator ${escXml(spacetime.leaderRegionId)} vs Time t ms)</text>`
  );

  const mk = spacetime.minkowskiEvents;
  const cx = 44 + mw * 0.5;
  const plotTop = my + 52;
  const plotBot = my + mh - 28;
  const plotH = plotBot - plotTop;
  const xScale = (mw * 0.44) / Math.max(1, mk.maxAbsXKm);
  const yOfT = (t) => plotBot - Math.min(1, Math.max(0, t / mk.maxTimeMs)) * plotH;

  // Light cone boundary from (cx, plotBot) expanding upward
  const coneReachX = spacetime.medium.velocityKmPerMs * mk.maxTimeMs * xScale;
  out.push(
    `<polygon points="${cx.toFixed(1)},${plotBot} ${(cx - Math.min(mw * 0.45, coneReachX)).toFixed(1)},${plotTop} ${(cx + Math.min(mw * 0.45, coneReachX)).toFixed(1)},${plotTop}" fill="#10b981" fill-opacity="0.08" stroke="#10b981" stroke-opacity="0.45" stroke-width="1.2"/>`
  );

  for (const wl of mk.worldlines) {
    const wx = cx + wl.xKm * xScale;
    const color = wl.isLeader ? '#facc15' : wl.inQuorum ? '#38bdf8' : '#64748b';
    out.push(
      `<line x1="${wx.toFixed(1)}" y1="${plotBot}" x2="${wx.toFixed(1)}" y2="${plotTop}" stroke="${color}" stroke-width="1.4" stroke-dasharray="3 3"/>`,
      `<text x="${wx.toFixed(1)}" y="${plotBot + 16}" text-anchor="middle" fill="${color}" font-family="ui-monospace, monospace" font-size="11">${escXml(wl.regionId)}</text>`
    );
    if (wl.reachable && !wl.isLeader && Number.isFinite(wl.tArriveMs)) {
      const ya = yOfT(wl.tArriveMs);
      const yr = yOfT(wl.tAckLeaderMs);
      out.push(
        `<line x1="${cx.toFixed(1)}" y1="${plotBot}" x2="${wx.toFixed(1)}" y2="${ya.toFixed(1)}" stroke="#10b981" stroke-width="1.8"/>`,
        `<line x1="${wx.toFixed(1)}" y1="${ya.toFixed(1)}" x2="${cx.toFixed(1)}" y2="${yr.toFixed(1)}" stroke="#38bdf8" stroke-width="1.6"/>`
      );
    }
  }

  if (Number.isFinite(mk.commitTimeMs)) {
    const yc = yOfT(mk.commitTimeMs);
    out.push(
      `<line x1="68" y1="${yc.toFixed(1)}" x2="${44 + mw - 24}" y2="${yc.toFixed(1)}" stroke="#facc15" stroke-width="1.8" stroke-dasharray="8 4"/>`,
      `<text x="76" y="${(yc - 6).toFixed(1)}" fill="#facc15" font-family="ui-monospace, monospace" font-size="12" font-weight="700">QUORUM COMMIT HORIZON t = ${mk.commitTimeMs.toFixed(1)} ms</text>`
    );
  }

  out.push(`</svg>`);
  return out.join('\n');
}

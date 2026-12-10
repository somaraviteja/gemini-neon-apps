/**
 * Cascade Reactor (GCP Edition) — Interactive 10-Step "How to Use" Spotlight & Pointer Tour
 *
 * Highlights real UI controls, buttons, sidebars, and configuration cards one by one
 * (Step 1 of 10 .. Step 10 of 10) with a spotlight cutout, directional pointer arrow,
 * clickable progress dots, and Previous / Next / Finish controls.
 */

export const GUIDE_TOUR_STEPS = [
  {
    step: 1,
    id: 'templates-blank',
    categoryTag: 'Quick Start',
    title: 'Pick from 10 GCP Architectures — or Build From Scratch',
    body: 'Use the template dropdown or click "⊞ All 10" to launch production Google Cloud blueprints (Cloud Run + SQL, Multi-Region Spanner, Vertex AI RAG, IoT Lakehouse, Zero-Trust IAP), or click "+ Blank" to start on a clean empty canvas.',
    tip: 'Every template starts pumping live user traffic the instant it loads.',
    targetSelector: '.template-picker-wrap',
    preferredSide: 'bottom',
    uiMode: { paletteMode: 'shapes', selectSampleNode: false },
  },
  {
    step: 2,
    id: 'lucid-vision-import',
    categoryTag: 'Diagram Vision I/O',
    title: 'Upload or Paste a Lucidchart Screenshot, PDF, or SVG',
    body: 'Click "📷 Import" (or press Ctrl/Cmd+V anywhere) to drop in an existing Lucidchart PNG, JPEG, WebP, Vector PDF, or SVG diagram. It detects GCP regions, service cards, and wires locally in your browser.',
    tip: 'Inside the modal you can also test 1-click sample PNG & Vector PDF diagrams.',
    targetSelector: '#btn-import-vision',
    preferredSide: 'bottom',
    uiMode: { paletteMode: 'shapes', selectSampleNode: false },
  },
  {
    step: 3,
    id: 'gcp-shapes-palette',
    categoryTag: '38 GCP Shapes',
    title: 'Drag, Hot-Swap & Wire Google Cloud Services',
    body: 'Drag any of the 38 official Google Cloud icons onto the canvas, or add resizable "+ Region" VPC containers (us-central1, europe-west1). Drop an icon onto an existing node to replace it in place, or drop onto a wire to splice it inline.',
    tip: 'Drag any side port ● (or Shift+Drag a card) to connect two services with a live wire.',
    targetSelector: '#shapes-controls',
    groupSelector: '#left-palette',
    preferredSide: 'right',
    uiMode: { paletteMode: 'shapes', selectSampleNode: false },
  },
  {
    step: 4,
    id: 'live-canvas-failover',
    categoryTag: 'Live Digital Twin',
    title: 'Real-Time Traffic Flow & Regional Outage Failover',
    body: 'Animated packets stream from End Users through Load Balancers, Compute, Cache, and Databases at 60 FPS. Click "⚡ Outage" on any GCP Region VPC box header to simulate a regional blackout and verify live failover.',
    tip: 'Scroll to zoom, drag empty space to pan, or press Delete to remove any selected node or wire.',
    targetSelector: '@canvas-center',
    preferredSide: 'bottom',
    uiMode: { paletteMode: 'shapes', selectSampleNode: false },
  },
  {
    step: 5,
    id: 'per-service-sku-inspector',
    categoryTag: 'Per-Icon SKUs',
    title: 'Configure Real Machine Types, DB Tiers & HA Modes',
    body: 'Clicking any icon on the canvas opens its dedicated GCP SKU Inspector here — change Compute Engine machine types (e2-micro → c3-standard-44), switch Cloud SQL from Zonal to Regional HA, add Read Replicas, or toggle PgBouncer & CMEK.',
    tip: 'Every SKU or instance slider change updates throughput, P99 latency, and $/mo cost immediately.',
    targetSelector: '#insp-sku-card',
    preferredSide: 'left',
    uiMode: { paletteMode: 'shapes', selectSampleNode: true },
  },
  {
    step: 6,
    id: 'traffic-load-simulation',
    categoryTag: 'Load & Retries',
    title: 'Pump Traffic Spikes, Flush Caches & Test Retry Storms',
    body: 'Deselecting nodes brings back Global Traffic Controls. Drag the Load Multiplier up to 3.4×, trigger a "2.6× Spike", "Flush Cache" to test cold database stampedes, or tune Client Timeout and Retries.',
    tip: 'Switch Traffic Pattern to Diurnal Sine Wave or Periodic Flash-Sale Bursts for dynamic load.',
    targetSelector: '#live-traffic-card',
    preferredSide: 'left',
    uiMode: { paletteMode: 'shapes', selectSampleNode: false },
  },
  {
    step: 7,
    id: 'chaos-fault-injection',
    categoryTag: '24 Chaos Faults',
    title: 'Inject or Drag GCP-Aware Chaos Faults ("⚡ Chaos")',
    body: 'Switch the left sidebar to "⚡ Chaos" to access 24 fault-injection scenarios across Network, Compute, Traffic, Data, App, and AI — including DB Crash, Connection Pool Exhaustion, Network Partition, Spot Preemption, and Vertex AI 429.',
    tip: 'Click "Inject" or drag a chaos card directly onto a specific node or connector wire.',
    targetSelector: '#chaos-controls',
    groupSelector: '#left-palette',
    preferredSide: 'right',
    uiMode: { paletteMode: 'chaos', selectSampleNode: false },
  },
  {
    step: 8,
    id: 'six-diagnostic-lenses',
    categoryTag: '6 Telemetry Lenses',
    title: 'Switch Canvas Lenses: RPS · Latency · Data · Security · AI · $/mo',
    body: 'Use the floating bottom toolbar to inspect your architecture through 6 lenses: live RPS, hop Latency, Data bandwidth (MB/s & 30d TB/mo storage), Zero-Trust Security & IAM blast radius, GenAI tok/s & GSU/TPU break-even, or $/mo cost.',
    tip: 'You can also auto-align the diagram ("Layout") or switch Orthogonal vs. Curved wires.',
    targetSelector: '#canvas-toolbar',
    preferredSide: 'top',
    uiMode: { paletteMode: 'shapes', selectSampleNode: false },
  },
  {
    step: 9,
    id: 'kpis-bill-security',
    categoryTag: 'FinOps & Compliance',
    title: 'Monitor Live SLOs, Itemized GCP Bill & Zero-Trust Compliance',
    body: 'Watch end-to-end Traffic, SLO Goodput %, P99 Latency, and Monthly Cost react in real time. Click "Cost $/mo ▾" to open the line-by-line SKU bill, or use "🛡 Harden Security" in the right panel for GDPR, PCI-DSS & HIPAA checks.',
    tip: 'Green SLO (>= 96%) and P99 (< 130 ms) indicate a healthy production architecture.',
    targetSelector: '.kpi-strip',
    preferredSide: 'bottom',
    uiMode: { paletteMode: 'shapes', selectSampleNode: false },
  },
  {
    step: 10,
    id: 'optimize-labs-terraform',
    categoryTag: 'Optimize & Ship',
    title: '1-Click Optimize, 2.5D Isometric View, Labs & Terraform Export',
    body: 'Click "✦ Optimize" to auto-remediate bottlenecks and active chaos faults, toggle "2.5D" isometric perspective, test yourself in 5 scored "Labs", or click "Terraform" to export production hashicorp/google main.tf, SVG diagrams, and share links.',
    tip: 'Click "? Guide" in the top bar anytime you want to replay this walkthrough.',
    targetSelector: '#btn-export',
    groupSelector: '.top-actions',
    preferredSide: 'bottom',
    uiMode: { paletteMode: 'shapes', selectSampleNode: false },
  },
];

const GT_PAD = 6;
const GT_GAP = 14;
const GT_EDGE_MARGIN = 12;

function _gtClamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

/**
 * Pure deterministic layout solver computing spotlight box, popover card coordinates,
 * and exact directional pointer arrow position so the coachmark never overflows the viewport.
 */
export function computeGuidePopoverPlacement(
  targetRect,
  cardSize = { width: 344, height: 228 },
  viewport = { width: 1280, height: 800 },
  preferredSide = 'bottom'
) {
  const vw = Math.max(320, Number(viewport.width || 1280));
  const vh = Math.max(240, Number(viewport.height || 800));
  const cw = Math.min(vw - GT_EDGE_MARGIN * 2, Math.max(240, Number(cardSize.width || 344)));
  const ch = Math.max(150, Number(cardSize.height || 228));

  const spotLeft = _gtClamp(Number(targetRect.left || 0) - GT_PAD, 4, vw - 24);
  const spotTop = _gtClamp(Number(targetRect.top || 0) - GT_PAD, 4, vh - 24);
  const spotRight = _gtClamp(
    Number(targetRect.left || 0) + Number(targetRect.width || 80) + GT_PAD,
    spotLeft + 20,
    vw - 4
  );
  const spotBottom = _gtClamp(
    Number(targetRect.top || 0) + Number(targetRect.height || 36) + GT_PAD,
    spotTop + 20,
    vh - 4
  );

  const spotlight = {
    left: Math.round(spotLeft),
    top: Math.round(spotTop),
    width: Math.round(spotRight - spotLeft),
    height: Math.round(spotBottom - spotTop),
  };

  const cx = spotlight.left + spotlight.width * 0.5;
  const cy = spotlight.top + spotlight.height * 0.5;

  const room = {
    bottom: vh - (spotlight.top + spotlight.height) - GT_GAP - GT_EDGE_MARGIN,
    top: spotlight.top - GT_GAP - GT_EDGE_MARGIN,
    right: vw - (spotlight.left + spotlight.width) - GT_GAP - GT_EDGE_MARGIN,
    left: spotlight.left - GT_GAP - GT_EDGE_MARGIN,
  };

  let side = preferredSide || 'bottom';
  const fits = (s) => {
    if (s === 'bottom' || s === 'top') return room[s] >= ch;
    return room[s] >= cw;
  };

  if (!fits(side)) {
    const opposite = { bottom: 'top', top: 'bottom', left: 'right', right: 'left' }[side] || 'bottom';
    if (fits(opposite)) {
      side = opposite;
    } else {
      const candidates = ['bottom', 'right', 'left', 'top'];
      candidates.sort((a, b) => {
        const deficitA = (a === 'bottom' || a === 'top' ? ch : cw) - room[a];
        const deficitB = (b === 'bottom' || b === 'top' ? ch : cw) - room[b];
        return deficitA - deficitB;
      });
      side = candidates[0];
    }
  }

  let cardLeft = 0;
  let cardTop = 0;

  if (side === 'bottom') {
    cardLeft = _gtClamp(cx - cw * 0.5, GT_EDGE_MARGIN, vw - cw - GT_EDGE_MARGIN);
    cardTop = _gtClamp(
      spotlight.top + spotlight.height + GT_GAP,
      GT_EDGE_MARGIN,
      vh - ch - GT_EDGE_MARGIN
    );
  } else if (side === 'top') {
    cardLeft = _gtClamp(cx - cw * 0.5, GT_EDGE_MARGIN, vw - cw - GT_EDGE_MARGIN);
    cardTop = _gtClamp(spotlight.top - GT_GAP - ch, GT_EDGE_MARGIN, vh - ch - GT_EDGE_MARGIN);
  } else if (side === 'right') {
    cardLeft = _gtClamp(
      spotlight.left + spotlight.width + GT_GAP,
      GT_EDGE_MARGIN,
      vw - cw - GT_EDGE_MARGIN
    );
    cardTop = _gtClamp(cy - ch * 0.35, GT_EDGE_MARGIN, vh - ch - GT_EDGE_MARGIN);
  } else {
    // 'left'
    cardLeft = _gtClamp(spotlight.left - GT_GAP - cw, GT_EDGE_MARGIN, vw - cw - GT_EDGE_MARGIN);
    cardTop = _gtClamp(cy - ch * 0.35, GT_EDGE_MARGIN, vh - ch - GT_EDGE_MARGIN);
  }

  cardLeft = Math.round(cardLeft);
  cardTop = Math.round(cardTop);

  // Arrow sits on the edge of the popover facing the spotlight target
  const arrowSide =
    side === 'bottom' ? 'top' : side === 'top' ? 'bottom' : side === 'right' ? 'left' : 'right';
  const arrowOffsetPx =
    arrowSide === 'top' || arrowSide === 'bottom'
      ? Math.round(_gtClamp(cx - cardLeft, 22, cw - 22))
      : Math.round(_gtClamp(cy - cardTop, 22, ch - 22));

  // Pulsing pointer beacon anchored on the spotlight border closest to the popover
  const beaconX =
    side === 'right'
      ? spotlight.left + spotlight.width
      : side === 'left'
        ? spotlight.left
        : Math.round(cx);
  const beaconY =
    side === 'bottom'
      ? spotlight.top + spotlight.height
      : side === 'top'
        ? spotlight.top
        : Math.round(cy);

  return {
    spotlight,
    side,
    cardLeft,
    cardTop,
    cardWidth: cw,
    arrowSide,
    arrowOffsetPx,
    beaconX,
    beaconY,
  };
}

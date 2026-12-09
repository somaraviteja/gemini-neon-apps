/**
 * Cascade Reactor (GCP & Lucidchart Edition) — Google Cloud Regions, Andromeda Fiber Backbone RTT,
 * Cross-Region Data Transfer Egress Pricing, Lucidchart Zone Palettes & Traffic Wave Profiles
 */

export const GCP_REGIONS = {
  global: {
    id: 'global',
    code: 'global',
    name: 'Global Anycast Edge',
    shortLabel: 'Global Edge',
    continent: 'GLOBAL',
    lat: 38.0,
    lon: -35.0,
    priceMult: 1.0,
    carbonFreePct: 82,
    borderColor: '#1a73e8',
    fillColor: '#eef4ff',
  },
  'us-central1': {
    id: 'us-central1',
    code: 'us-central1',
    name: 'Iowa (us-central1)',
    shortLabel: 'us-central1 · Iowa',
    continent: 'NA',
    lat: 41.26,
    lon: -95.86,
    priceMult: 1.0,
    carbonFreePct: 93,
    borderColor: '#4285f4',
    fillColor: '#f0f6ff',
  },
  'us-east1': {
    id: 'us-east1',
    code: 'us-east1',
    name: 'S. Carolina (us-east1)',
    shortLabel: 'us-east1 · S. Carolina',
    continent: 'NA',
    lat: 33.2,
    lon: -80.01,
    priceMult: 1.0,
    carbonFreePct: 64,
    borderColor: '#4285f4',
    fillColor: '#f0f6ff',
  },
  'us-east4': {
    id: 'us-east4',
    code: 'us-east4',
    name: 'N. Virginia (us-east4)',
    shortLabel: 'us-east4 · N. Virginia',
    continent: 'NA',
    lat: 39.04,
    lon: -77.49,
    priceMult: 1.06,
    carbonFreePct: 58,
    borderColor: '#4285f4',
    fillColor: '#f0f6ff',
  },
  'us-west1': {
    id: 'us-west1',
    code: 'us-west1',
    name: 'Oregon (us-west1)',
    shortLabel: 'us-west1 · Oregon',
    continent: 'NA',
    lat: 45.6,
    lon: -121.18,
    priceMult: 1.0,
    carbonFreePct: 96,
    borderColor: '#34a853',
    fillColor: '#eef9f1',
  },
  'southamerica-east1': {
    id: 'southamerica-east1',
    code: 'southamerica-east1',
    name: 'São Paulo (southamerica-east1)',
    shortLabel: 'southamerica-east1 · São Paulo',
    continent: 'LATAM',
    lat: -23.55,
    lon: -46.63,
    priceMult: 1.38,
    carbonFreePct: 91,
    borderColor: '#f9ab00',
    fillColor: '#fef9e7',
  },
  'europe-west1': {
    id: 'europe-west1',
    code: 'europe-west1',
    name: 'Belgium (europe-west1)',
    shortLabel: 'europe-west1 · Belgium',
    continent: 'EU',
    lat: 50.45,
    lon: 3.82,
    priceMult: 1.08,
    carbonFreePct: 86,
    borderColor: '#34a853',
    fillColor: '#eef9f1',
  },
  'europe-west3': {
    id: 'europe-west3',
    code: 'europe-west3',
    name: 'Frankfurt (europe-west3)',
    shortLabel: 'europe-west3 · Frankfurt',
    continent: 'EU',
    lat: 50.11,
    lon: 8.68,
    priceMult: 1.15,
    carbonFreePct: 72,
    borderColor: '#34a853',
    fillColor: '#eef9f1',
  },
  'europe-west4': {
    id: 'europe-west4',
    code: 'europe-west4',
    name: 'Netherlands (europe-west4)',
    shortLabel: 'europe-west4 · Netherlands',
    continent: 'EU',
    lat: 53.44,
    lon: 6.84,
    priceMult: 1.08,
    carbonFreePct: 79,
    borderColor: '#34a853',
    fillColor: '#eef9f1',
  },
  'me-central1': {
    id: 'me-central1',
    code: 'me-central1',
    name: 'Doha (me-central1)',
    shortLabel: 'me-central1 · Doha',
    continent: 'MEA',
    lat: 25.29,
    lon: 51.53,
    priceMult: 1.24,
    carbonFreePct: 45,
    borderColor: '#f9ab00',
    fillColor: '#fef9e7',
  },
  'asia-south1': {
    id: 'asia-south1',
    code: 'asia-south1',
    name: 'Mumbai (asia-south1)',
    shortLabel: 'asia-south1 · Mumbai',
    continent: 'APAC',
    lat: 19.08,
    lon: 72.88,
    priceMult: 1.12,
    carbonFreePct: 48,
    borderColor: '#f9ab00',
    fillColor: '#fef9e7',
  },
  'asia-southeast1': {
    id: 'asia-southeast1',
    code: 'asia-southeast1',
    name: 'Singapore (asia-southeast1)',
    shortLabel: 'asia-southeast1 · Singapore',
    continent: 'APAC',
    lat: 1.35,
    lon: 103.82,
    priceMult: 1.16,
    carbonFreePct: 52,
    borderColor: '#f9ab00',
    fillColor: '#fef9e7',
  },
  'asia-northeast1': {
    id: 'asia-northeast1',
    code: 'asia-northeast1',
    name: 'Tokyo (asia-northeast1)',
    shortLabel: 'asia-northeast1 · Tokyo',
    continent: 'APAC',
    lat: 35.68,
    lon: 139.65,
    priceMult: 1.18,
    carbonFreePct: 56,
    borderColor: '#f9ab00',
    fillColor: '#fef9e7',
  },
  'australia-southeast1': {
    id: 'australia-southeast1',
    code: 'australia-southeast1',
    name: 'Sydney (australia-southeast1)',
    shortLabel: 'australia-southeast1 · Sydney',
    continent: 'APAC',
    lat: -33.87,
    lon: 151.21,
    priceMult: 1.26,
    carbonFreePct: 62,
    borderColor: '#f9ab00',
    fillColor: '#fef9e7',
  },
  'on-prem': {
    id: 'on-prem',
    code: 'on-prem',
    name: 'Hybrid On-Premises DC',
    shortLabel: 'On-Premises Data Center',
    continent: 'NA',
    lat: 37.39,
    lon: -122.08,
    priceMult: 0.9,
    carbonFreePct: 50,
    borderColor: '#5f6368',
    fillColor: '#f1f3f4',
  },
};

export const GCP_REGION_LIST = Object.values(GCP_REGIONS);

const GCP_DEG2RAD = Math.PI / 180;

/**
 * Computes realistic Google Cloud Andromeda private fiber backbone one-way & RTT latency (ms)
 * and inter-region data transfer egress cost ($/GB) between any two GCP regions.
 */
export function computeGcpLinkMetrics(regionA = 'us-central1', regionB = 'us-central1') {
  if (!regionA || !regionB || regionA === regionB) {
    return {
      isCrossRegion: false,
      oneWayMs: 0.45,
      rttMs: 0.9,
      egressPerGbUsd: 0.0,
      distanceKm: 0,
    };
  }

  if (regionA === 'global' || regionB === 'global') {
    return {
      isCrossRegion: false,
      oneWayMs: 5.5,
      rttMs: 11.0,
      egressPerGbUsd: 0.01,
      distanceKm: 650,
    };
  }

  const a = GCP_REGIONS[regionA] || GCP_REGIONS['us-central1'];
  const b = GCP_REGIONS[regionB] || GCP_REGIONS['us-central1'];

  const dLat = (b.lat - a.lat) * GCP_DEG2RAD;
  const dLon = (b.lon - a.lon) * GCP_DEG2RAD;
  const h =
    Math.sin(dLat * 0.5) ** 2 +
    Math.cos(a.lat * GCP_DEG2RAD) * Math.cos(b.lat * GCP_DEG2RAD) * Math.sin(dLon * 0.5) ** 2;
  const arcKm = 6371 * 2 * Math.atan2(Math.sqrt(Math.min(1, h)), Math.sqrt(Math.max(0, 1 - h)));

  const fiberKm = arcKm * 1.24;
  const oneWayMs = Math.max(2.0, fiberKm / 204.0 + 1.8);
  const rttMs = oneWayMs * 2;

  let egressPerGbUsd = 0.02;
  if (a.continent !== b.continent) {
    egressPerGbUsd =
      a.continent === 'LATAM' || b.continent === 'LATAM' || regionA.includes('australia') || regionB.includes('australia')
        ? 0.12
        : 0.08;
  } else if (a.continent === 'APAC') {
    egressPerGbUsd = 0.05;
  }

  return {
    isCrossRegion: true,
    oneWayMs: Number(oneWayMs.toFixed(1)),
    rttMs: Number(rttMs.toFixed(1)),
    egressPerGbUsd,
    distanceKm: Math.round(fiberKm),
  };
}

export const TRAFFIC_WAVE_MODES = {
  STEADY: {
    id: 'STEADY',
    label: 'Steady Production Traffic',
    evalFactor: () => 1.0,
  },
  DIURNAL_SINE: {
    id: 'DIURNAL_SINE',
    label: 'Diurnal Sine Wave (0.7×–1.6×)',
    evalFactor: (tSec) => 1.15 + 0.45 * Math.sin(tSec * 0.85),
  },
  FLASH_SPIKE: {
    id: 'FLASH_SPIKE',
    label: 'Periodic Flash Sale Spikes (2.8×)',
    evalFactor: (tSec) => {
      const phase = tSec % 10;
      return phase < 3.2 ? 2.8 : 0.95;
    },
  },
};

export const RESILIENCE_POLICIES = {
  SINGLEFLIGHT: {
    id: 'SINGLEFLIGHT',
    label: 'Singleflight Request Coalescing',
    shortLabel: 'Singleflight',
    icon: 'SF',
    color: '#1e8e3e',
    description: 'Deduplicates concurrent identical cache-miss / hot-key bursts into 1 upstream query.',
  },
  JITTER_BUDGET: {
    id: 'JITTER_BUDGET',
    label: '15% Retry Budget + Jitter',
    shortLabel: 'Retry Budget',
    icon: 'RB',
    color: '#1a73e8',
    description: 'Caps retries at ≤ 15% of active requests with exponential decorrelated jitter.',
  },
  CODEL_SHED: {
    id: 'CODEL_SHED',
    label: 'CoDel + LIFO Load Shedding',
    shortLabel: 'Load Shed',
    icon: 'LS',
    color: '#f29900',
    description: 'Drops stale queued requests early with fast HTTP 429s before DB/GPU pools lock up.',
  },
  CIRCUIT_BREAKER: {
    id: 'CIRCUIT_BREAKER',
    label: 'Outlier Circuit Breaker',
    shortLabel: 'Circuit Breaker',
    icon: 'CB',
    color: '#d93025',
    description: 'Ejects failing/slow downstream targets when error rate exceeds 25% so healthy paths stay fast.',
  },
};

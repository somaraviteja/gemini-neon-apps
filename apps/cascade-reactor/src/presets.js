/**
 * Cascade Reactor (GCP & Lucidchart Edition) — 10 Google Cloud Reference Architecture Templates
 * + Blank Canvas (11 total entries in GCP_TEMPLATES)
 *
 * Covers diverse real-world workloads:
 *  1. Serverless Web & E-Commerce (Cloud Run + Memorystore + Cloud SQL)
 *  2. Global Active-Active SaaS (Cloud CDN + XLB + Multi-Region GKE + Spanner)
 *  3. Edge Security & L7 DDoS Scrubbing (Cloud Armor + GKE + AlloyDB)
 *  4. Enterprise GenAI & RAG Agent Platform (Apigee + Cloud Run + Vertex AI Gemini + Pub/Sub + BigQuery)
 *  5. Real-Time IoT Streaming Lakehouse (IoT Fleet + Regional NLB + Pub/Sub + Dataflow + BigQuery + Bigtable + GCS)
 *  6. Event-Driven FinTech Payment & Webhook Saga (Cloud Armor + Apigee + Cloud Run + AlloyDB + Cloud Tasks + Functions + 3rd-Party API + Secrets)
 *  7. Hybrid Cloud On-Premises to GCP Interconnect (On-Prem DC + Dedicated Interconnect + Cloud NAT + Compute MIG + Memorystore)
 *  8. Ultra-Low-Latency AdTech / Gaming RTB Engine (Global LB + C3 High-CPU Compute MIG + Valkey 16GB + Bigtable SSD + Dataproc)
 *  9. Zero-Trust Enterprise Workforce & HSM Vault (IAP + App Engine + Workflows + Firestore + Cloud KMS + Cloud Ops)
 * 10. SRE Incident Lab: Metastable Cloud SQL Retry Storm (Compute Engine MIG + Bottlenecked Cloud SQL)
 *  +  Blank Lucidchart GCP Canvas
 */

export const GCP_TEMPLATES = [
  {
    id: 'gcp-global-web',
    name: 'Serverless Web App (Cloud Run + Cloud SQL)',
    shortName: '1. Cloud Run + SQL Web',
    category: 'Web & Serverless',
    flowSummary: 'End Users → Global LB → Cloud Run → Memorystore → Cloud SQL',
    description:
      'Production e-commerce web stack in us-central1. Test scale-to-zero cold-starts on Cloud Run, adjust Memorystore hit ratio, or upgrade Cloud SQL tiers & Regional HA.',
    loadMultiplier: 1.0,
    waveMode: 'STEADY',
    maxClientRetries: 3,
    clientTimeoutMs: 500,
    regions: [
      { id: 'reg_usc1', regionCode: 'us-central1', title: 'us-central1 · Iowa VPC', x: 375, y: 155, width: 690, height: 350, failed: false },
    ],
    nodes: [
      { id: 'users', serviceId: 'end-users-web', label: 'Global Web Users', x: 115, y: 330, pumpRps: 2100 },
      { id: 'xlb', serviceId: 'cloud-load-balancing', label: 'Global External LB', x: 300, y: 330 },
      { id: 'run', serviceId: 'cloud-run', label: 'Checkout Cloud Run', x: 505, y: 330, region: 'us-central1', skuId: 'cr-1c-2g', minUnits: 0, maxUnits: 24, units: 5 },
      { id: 'redis', serviceId: 'memorystore-redis', label: 'Memorystore HA', x: 725, y: 250, region: 'us-central1', skuId: 'redis-ha-5gb', units: 1, hitRate: 0.85 },
      { id: 'sql', serviceId: 'cloud-sql', label: 'Cloud SQL Postgres', x: 940, y: 330, region: 'us-central1', skuId: 'db-custom-4-16384', units: 2, maxUnits: 4 },
    ],
    edges: [
      { id: 'e1', from: 'users', to: 'xlb' },
      { id: 'e2', from: 'xlb', to: 'run' },
      { id: 'e3', from: 'run', to: 'redis' },
      { id: 'e4', from: 'redis', to: 'sql' },
    ],
  },

  {
    id: 'gcp-multiregion-spanner',
    name: 'Multi-Region Active-Active GKE + Cloud Spanner',
    shortName: '2. Multi-Region Spanner',
    category: 'Global High Availability',
    flowSummary: 'Users → Cloud CDN → Global LB → GKE (US + EU) → Spanner Multi-Region',
    description:
      '99.999% availability active-active GKE clusters across us-central1 (Iowa) and europe-west1 (Belgium) backed by Multi-Region Cloud Spanner. Click ⚡ Outage on Iowa to test instant failover!',
    loadMultiplier: 1.15,
    waveMode: 'STEADY',
    maxClientRetries: 3,
    clientTimeoutMs: 520,
    regions: [
      { id: 'reg_na', regionCode: 'us-central1', title: 'us-central1 · Iowa', x: 395, y: 115, width: 325, height: 215, failed: false },
      { id: 'reg_eu', regionCode: 'europe-west1', title: 'europe-west1 · Belgium', x: 395, y: 370, width: 325, height: 215, failed: false },
    ],
    nodes: [
      { id: 'users', serviceId: 'end-users-web', label: 'Global SaaS Users', x: 105, y: 345, pumpRps: 3400 },
      { id: 'cdn', serviceId: 'cloud-cdn', label: 'Cloud CDN Edge', x: 265, y: 250, hitRate: 0.65 },
      { id: 'xlb', serviceId: 'cloud-load-balancing', label: 'Global Anycast XLB', x: 265, y: 430 },
      { id: 'gke_us', serviceId: 'gke-autopilot', label: 'GKE Iowa Pods', x: 555, y: 225, region: 'us-central1', skuId: 'gke-pod-2c', units: 3, maxUnits: 16 },
      { id: 'gke_eu', serviceId: 'gke-autopilot', label: 'GKE Belgium Pods', x: 555, y: 475, region: 'europe-west1', skuId: 'gke-pod-2c', units: 3, maxUnits: 16 },
      { id: 'spanner', serviceId: 'cloud-spanner', label: 'Cloud Spanner Global', x: 890, y: 345, skuId: 'spanner-1000pu', units: 3, maxUnits: 16 },
    ],
    edges: [
      { id: 'e1', from: 'users', to: 'cdn' },
      { id: 'e2', from: 'cdn', to: 'xlb' },
      { id: 'e3', from: 'xlb', to: 'gke_us', weight: 0.5 },
      { id: 'e4', from: 'xlb', to: 'gke_eu', weight: 0.5 },
      { id: 'e5', from: 'gke_us', to: 'spanner' },
      { id: 'e6', from: 'gke_eu', to: 'spanner' },
    ],
  },

  {
    id: 'gcp-ddos-edge',
    name: 'L7 DDoS Attack on Unshielded GKE + AlloyDB',
    shortName: '3. DDoS Edge Defense ⚡',
    category: 'Security & Edge',
    flowSummary: 'Shoppers + 5.5k RPS Botnet → Global LB → GKE → AlloyDB',
    description:
      'A 5,500 RPS credential-stuffing botnet is overwhelming GKE in us-east4! Drag Cloud Armor from Security onto the red attack wire (or click ✦ Optimize) to scrub 99.6% of attack traffic.',
    loadMultiplier: 1.0,
    waveMode: 'STEADY',
    maxClientRetries: 3,
    clientTimeoutMs: 450,
    regions: [
      { id: 'reg_use4', regionCode: 'us-east4', title: 'us-east4 · N. Virginia', x: 430, y: 165, width: 560, height: 330, failed: false },
    ],
    nodes: [
      { id: 'clean_u', serviceId: 'end-users-web', label: 'Legit Shoppers', x: 115, y: 235, pumpRps: 2000 },
      { id: 'botnet', serviceId: 'ddos-botnet', label: 'L7 DDoS Botnet', x: 115, y: 425, pumpRps: 5500 },
      { id: 'xlb', serviceId: 'cloud-load-balancing', label: 'Global External LB', x: 305, y: 330 },
      { id: 'gke', serviceId: 'gke-autopilot', label: 'Storefront GKE', x: 565, y: 330, region: 'us-east4', units: 3, maxUnits: 6 },
      { id: 'alloy', serviceId: 'alloydb', label: 'AlloyDB Primary', x: 845, y: 330, region: 'us-east4', units: 2 },
    ],
    edges: [
      { id: 'e1', from: 'clean_u', to: 'xlb' },
      { id: 'e2', from: 'botnet', to: 'xlb' },
      { id: 'e3', from: 'xlb', to: 'gke' },
      { id: 'e4', from: 'gke', to: 'alloy' },
    ],
  },

  {
    id: 'gcp-vertex-rag',
    name: 'Enterprise GenAI & RAG Platform (Vertex AI + BigQuery)',
    shortName: '4. Vertex AI RAG Copilot',
    category: 'AI & LLM Agents',
    flowSummary: 'Users → Apigee → Cloud Run → Vector Cache → Vertex AI Gemini + Pub/Sub → BQ',
    description:
      'Production GenAI RAG architecture in us-west1: Apigee enforces token quotas, Memorystore caches semantic embeddings, Vertex AI serves Gemini, and Pub/Sub streams eval logs to BigQuery.',
    loadMultiplier: 1.05,
    waveMode: 'DIURNAL_SINE',
    maxClientRetries: 2,
    clientTimeoutMs: 650,
    regions: [
      { id: 'reg_usw1', regionCode: 'us-west1', title: 'us-west1 · Oregon AI Region', x: 365, y: 130, width: 700, height: 425, failed: false },
    ],
    nodes: [
      { id: 'u', serviceId: 'end-users-web', label: 'AI Copilot Users', x: 105, y: 330, pumpRps: 680 },
      { id: 'apigee', serviceId: 'apigee-gateway', label: 'Apigee AI Gateway', x: 270, y: 330, region: 'us-west1', units: 2 },
      { id: 'run', serviceId: 'cloud-run', label: 'RAG Orchestrator', x: 480, y: 330, region: 'us-west1', skuId: 'cr-2c-4g', minUnits: 2, maxUnits: 20, units: 3 },
      { id: 'cache', serviceId: 'memorystore-redis', label: 'Semantic Vector Cache', x: 705, y: 220, region: 'us-west1', hitRate: 0.62 },
      { id: 'vertex', serviceId: 'vertex-ai', label: 'Vertex AI Gemini', x: 925, y: 220, region: 'us-west1', skuId: 'gemini-flash', units: 3, maxUnits: 12 },
      { id: 'pubsub', serviceId: 'pubsub', label: 'Telemetry Pub/Sub', x: 705, y: 445 },
      { id: 'bq', serviceId: 'bigquery', label: 'BigQuery Eval Sink', x: 925, y: 445, region: 'us-west1' },
    ],
    edges: [
      { id: 'e1', from: 'u', to: 'apigee' },
      { id: 'e2', from: 'apigee', to: 'run' },
      { id: 'e3', from: 'run', to: 'cache' },
      { id: 'e4', from: 'cache', to: 'vertex' },
      { id: 'e5', from: 'run', to: 'pubsub', weight: 0.6 },
      { id: 'e6', from: 'pubsub', to: 'bq' },
    ],
  },

  {
    id: 'gcp-iot-lakehouse',
    name: 'Real-Time IoT Streaming Lakehouse (Pub/Sub + Dataflow + BQ)',
    shortName: '5. IoT Streaming Lakehouse',
    category: 'Data & Streaming',
    flowSummary: 'IoT Fleet → Regional NLB → Pub/Sub → Dataflow → BigQuery + Bigtable + GCS',
    description:
      'High-volume device telemetry pipeline (4,800 msg/s MQTT/HTTPS): Pub/Sub decouples bursty sensor fleets while Dataflow Apache Beam enriches and fans out to BigQuery, Bigtable, and Cloud Storage.',
    loadMultiplier: 1.0,
    waveMode: 'STEADY',
    maxClientRetries: 2,
    clientTimeoutMs: 600,
    regions: [
      { id: 'reg_iot', regionCode: 'us-central1', title: 'us-central1 · Streaming Data Platform', x: 250, y: 115, width: 830, height: 460, failed: false },
    ],
    nodes: [
      { id: 'iot', serviceId: 'iot-telemetry', label: 'Connected IoT Fleet', x: 100, y: 340, pumpRps: 4800, skuId: 'payload-4kb' },
      { id: 'nlb', serviceId: 'regional-nlb', label: 'MQTT Regional NLB', x: 345, y: 340, region: 'us-central1', units: 2 },
      { id: 'ps', serviceId: 'pubsub', label: 'Ingest Pub/Sub Bus', x: 545, y: 340 },
      { id: 'df', serviceId: 'dataflow', label: 'Dataflow Beam ETL', x: 745, y: 340, region: 'us-central1', skuId: 'n2-standard-8', units: 3, maxUnits: 16 },
      { id: 'bt', serviceId: 'bigtable', label: 'Bigtable Digital Twin', x: 965, y: 195, region: 'us-central1', skuId: 'nosql-prod', units: 2 },
      { id: 'bq', serviceId: 'bigquery', label: 'BigQuery Lakehouse', x: 965, y: 340, region: 'us-central1', skuId: 'bq-enterprise-200', units: 2 },
      { id: 'gcs', serviceId: 'cloud-storage', label: 'GCS Parquet Archive', x: 965, y: 485, region: 'us-central1', units: 1 },
    ],
    edges: [
      { id: 'e1', from: 'iot', to: 'nlb' },
      { id: 'e2', from: 'nlb', to: 'ps' },
      { id: 'e3', from: 'ps', to: 'df' },
      { id: 'e4', from: 'df', to: 'bt', weight: 0.45 },
      { id: 'e5', from: 'df', to: 'bq', weight: 0.85 },
      { id: 'e6', from: 'df', to: 'gcs', weight: 0.5 },
    ],
  },

  {
    id: 'gcp-fintech-saga',
    name: 'Event-Driven FinTech Checkout & Webhook Saga',
    shortName: '6. FinTech Payment Saga',
    category: 'FinTech & Integration',
    flowSummary: 'Clients → Armor → Apigee → Cloud Run → AlloyDB + Cloud Tasks → Functions → Stripe API',
    description:
      'Resilient payment architecture in us-east4: synchronous ledger writes commit to AlloyDB HA while Cloud Tasks rate-limits outbound 3rd-party payment webhooks so partner quotas never stall checkouts.',
    loadMultiplier: 1.0,
    waveMode: 'STEADY',
    maxClientRetries: 3,
    clientTimeoutMs: 500,
    regions: [
      { id: 'reg_fin', regionCode: 'us-east4', title: 'us-east4 · PCI-DSS FinTech VPC', x: 350, y: 120, width: 740, height: 445, failed: false },
    ],
    nodes: [
      { id: 'u', serviceId: 'end-users-web', label: 'Checkout Clients', x: 95, y: 330, pumpRps: 1850 },
      { id: 'armor', serviceId: 'cloud-armor', label: 'Cloud Armor WAF', x: 255, y: 330, skuId: 'armor-enterprise' },
      { id: 'apigee', serviceId: 'apigee-gateway', label: 'Apigee FinTech GW', x: 445, y: 330, region: 'us-east4', units: 2 },
      { id: 'order', serviceId: 'cloud-run', label: 'Order Ledger API', x: 650, y: 330, region: 'us-east4', skuId: 'cr-2c-4g', minUnits: 3, maxUnits: 24, units: 4 },
      { id: 'alloy', serviceId: 'alloydb', label: 'AlloyDB Ledger HA', x: 880, y: 205, region: 'us-east4', skuId: 'alloy-4c-32g', units: 2 },
      { id: 'tasks', serviceId: 'cloud-tasks', label: 'Webhook Cloud Tasks', x: 855, y: 445, region: 'us-east4', units: 1 },
      { id: 'fn', serviceId: 'cloud-functions', label: 'Settlement Function', x: 1000, y: 445, region: 'us-east4', skuId: 'cr-1c-2g', minUnits: 2, maxUnits: 20, units: 3 },
      { id: 'stripe', serviceId: 'external-webhook', label: '3rd-Party Payment API', x: 1195, y: 445, region: 'us-east4', skuId: 'ext-ent-2500', critical: false, policies: ['CIRCUIT_BREAKER'] },
    ],
    edges: [
      { id: 'e1', from: 'u', to: 'armor' },
      { id: 'e2', from: 'armor', to: 'apigee' },
      { id: 'e3', from: 'apigee', to: 'order' },
      { id: 'e4', from: 'order', to: 'alloy' },
      { id: 'e5', from: 'order', to: 'tasks', weight: 0.45 },
      { id: 'e6', from: 'tasks', to: 'fn' },
      { id: 'e7', from: 'fn', to: 'stripe' },
    ],
  },

  {
    id: 'gcp-hybrid-interconnect',
    name: 'Hybrid Cloud On-Premises to GCP Dedicated Interconnect',
    shortName: '7. Hybrid Interconnect',
    category: 'Hybrid & Enterprise',
    flowSummary: 'Enterprise Users → On-Prem Interconnect → Cloud NAT → Compute MIG → Valkey → On-Prem Core DB',
    description:
      'Hybrid enterprise architecture bridging an On-Premises Data Center to GCP us-east4 via Dedicated Interconnect. Drag Cloud SQL/Spanner onto the Legacy On-Prem DB and move it into us-east4 to model a full cloud migration!',
    loadMultiplier: 1.0,
    waveMode: 'STEADY',
    maxClientRetries: 2,
    clientTimeoutMs: 550,
    regions: [
      { id: 'reg_onprem', regionCode: 'on-prem', title: 'On-Premises Corporate DC', x: 190, y: 145, width: 310, height: 390, failed: false },
      { id: 'reg_gcp_va', regionCode: 'us-east4', title: 'us-east4 · GCP Landing Zone VPC', x: 560, y: 145, width: 510, height: 390, failed: false },
    ],
    nodes: [
      { id: 'corp_u', serviceId: 'end-users-web', label: 'Enterprise Workforce', x: 80, y: 265, pumpRps: 1600 },
      { id: 'ic', serviceId: 'cloud-interconnect', label: 'Dedicated Interconnect', x: 345, y: 265, region: 'on-prem', units: 1 },
      { id: 'nat', serviceId: 'cloud-nat', label: 'Cloud Router & NAT', x: 665, y: 265, region: 'us-east4', units: 1 },
      { id: 'mig', serviceId: 'compute-engine', label: 'ERP Compute MIG', x: 895, y: 265, region: 'us-east4', skuId: 'n2-standard-8', units: 2, maxUnits: 12 },
      { id: 'valkey', serviceId: 'memorystore-redis', label: 'Valkey Cache 16GB', x: 895, y: 435, region: 'us-east4', skuId: 'valkey-16gb', hitRate: 0.84 },
      { id: 'legacy_db', serviceId: 'cloud-sql', label: 'Legacy On-Prem Oracle/PG', x: 345, y: 435, region: 'on-prem', skuId: 'db-custom-4-16384', units: 2 },
    ],
    edges: [
      { id: 'e1', from: 'corp_u', to: 'ic' },
      { id: 'e2', from: 'ic', to: 'nat' },
      { id: 'e3', from: 'nat', to: 'mig' },
      { id: 'e4', from: 'mig', to: 'valkey' },
      { id: 'e5', from: 'valkey', to: 'legacy_db' },
    ],
  },

  {
    id: 'gcp-adtech-bigtable',
    name: 'Low-Latency AdTech / Gaming Real-Time Bidding (C3 + Bigtable)',
    shortName: '8. AdTech RTB + Bigtable',
    category: 'High-Throughput Systems',
    flowSummary: '6.2k RPS Bid Stream → Global LB → C3 High-CPU MIG → Valkey 16GB → Bigtable + Dataproc',
    description:
      'Sub-30ms high-throughput APAC bidding engine in asia-southeast1 (Singapore) powered by 16-vCPU Gen4 Xeon C3 VMs, Memorystore Valkey 16GB, and Cloud Bigtable SSD clusters.',
    loadMultiplier: 1.0,
    waveMode: 'STEADY',
    maxClientRetries: 1,
    clientTimeoutMs: 250,
    regions: [
      { id: 'reg_sg', regionCode: 'asia-southeast1', title: 'asia-southeast1 · Singapore Low-Latency VPC', x: 380, y: 130, width: 695, height: 420, failed: false },
    ],
    nodes: [
      { id: 'rtb', serviceId: 'viral-flash-crowd', label: 'RTB Bid Stream', x: 105, y: 330, pumpRps: 6200, skuId: 'payload-4kb' },
      { id: 'xlb', serviceId: 'cloud-load-balancing', label: 'Anycast HTTP/3 XLB', x: 275, y: 330, config: { protocol: 'HTTP3_QUIC' } },
      { id: 'c3_mig', serviceId: 'compute-engine', label: 'Bidder C3 High-CPU', x: 495, y: 330, region: 'asia-southeast1', skuId: 'c3-highcpu-16', minUnits: 3, maxUnits: 16, units: 3 },
      { id: 'valkey', serviceId: 'memorystore-redis', label: 'Feature Cache 16GB', x: 725, y: 230, region: 'asia-southeast1', skuId: 'valkey-16gb', hitRate: 0.78 },
      { id: 'bt', serviceId: 'bigtable', label: 'User Profile Bigtable', x: 950, y: 230, region: 'asia-southeast1', skuId: 'nosql-prod', units: 2 },
      { id: 'ps', serviceId: 'pubsub', label: 'Win-Log Pub/Sub', x: 725, y: 445 },
      { id: 'spark', serviceId: 'dataproc', label: 'Dataproc Spark CTR', x: 950, y: 445, region: 'asia-southeast1', skuId: 'n2-standard-8', units: 3 },
    ],
    edges: [
      { id: 'e1', from: 'rtb', to: 'xlb' },
      { id: 'e2', from: 'xlb', to: 'c3_mig' },
      { id: 'e3', from: 'c3_mig', to: 'valkey' },
      { id: 'e4', from: 'valkey', to: 'bt' },
      { id: 'e5', from: 'c3_mig', to: 'ps', weight: 0.4 },
      { id: 'e6', from: 'ps', to: 'spark' },
    ],
  },

  {
    id: 'gcp-zerotrust-iap',
    name: 'Zero-Trust BeyondCorp Workforce App & HSM Vault (EU Sovereign)',
    shortName: '9. Zero-Trust IAP + KMS',
    category: 'Security & Compliance',
    flowSummary: 'Employees → Cloud IAP → App Engine → Workflows → Firestore + Cloud KMS + Cloud Ops',
    description:
      'GDPR-compliant internal enterprise application in europe-west3 (Frankfurt): BeyondCorp Identity-Aware Proxy gates access without VPNs, Cloud KMS provides FIPS 140-2 L3 HSM encryption, and Cloud Ops captures audit trails.',
    loadMultiplier: 1.0,
    waveMode: 'STEADY',
    maxClientRetries: 2,
    clientTimeoutMs: 500,
    regions: [
      { id: 'reg_fra', regionCode: 'europe-west3', title: 'europe-west3 · Frankfurt Sovereign VPC', x: 380, y: 135, width: 690, height: 410, failed: false },
    ],
    nodes: [
      { id: 'staff', serviceId: 'end-users-web', label: 'Remote Workforce', x: 105, y: 330, pumpRps: 950 },
      { id: 'iap', serviceId: 'cloud-iap', label: 'BeyondCorp Cloud IAP', x: 275, y: 330 },
      { id: 'gae', serviceId: 'app-engine', label: 'Internal Admin Portal', x: 490, y: 330, region: 'europe-west3', skuId: 'cr-2c-4g', minUnits: 2, units: 3 },
      { id: 'wf', serviceId: 'workflows', label: 'Approval Workflows', x: 715, y: 240, region: 'europe-west3', units: 2 },
      { id: 'fs', serviceId: 'firestore', label: 'Firestore Records', x: 945, y: 205, region: 'europe-west3', units: 2 },
      { id: 'kms', serviceId: 'cloud-kms', label: 'Cloud KMS (HSM)', x: 945, y: 335, region: 'europe-west3', units: 1 },
      { id: 'ops', serviceId: 'cloud-monitoring', label: 'Cloud Audit & Ops', x: 715, y: 445 },
    ],
    edges: [
      { id: 'e1', from: 'staff', to: 'iap' },
      { id: 'e2', from: 'iap', to: 'gae' },
      { id: 'e3', from: 'gae', to: 'wf' },
      { id: 'e4', from: 'wf', to: 'fs' },
      { id: 'e5', from: 'wf', to: 'kms', weight: 0.5 },
      { id: 'e6', from: 'gae', to: 'ops', weight: 0.5 },
    ],
  },

  {
    id: 'gcp-sql-retry-trap',
    name: 'SRE Incident Lab: Metastable Cloud SQL Retry-Storm Trap',
    shortName: '10. SQL Retry Trap 🔥',
    category: 'SRE Chaos Lab',
    flowSummary: 'Mobile Users → Global LB → Compute Engine MIG → Bottlenecked Cloud SQL',
    preTrapMeltdown: true,
    description:
      'Traffic returned to 1.0× normal, yet Cloud SQL max_connections + client retries lock the cluster in meltdown! Click Cloud SQL to upgrade its tier / enable PgBouncer + Read Replicas, or replace it with Cloud Spanner.',
    loadMultiplier: 1.0,
    waveMode: 'STEADY',
    maxClientRetries: 4,
    clientTimeoutMs: 380,
    regions: [
      { id: 'reg_c1', regionCode: 'us-central1', title: 'us-central1 · Production VPC', x: 375, y: 170, width: 610, height: 310, failed: false },
    ],
    nodes: [
      { id: 'u', serviceId: 'end-users-web', label: 'Mobile App Users', x: 120, y: 325, pumpRps: 1650 },
      { id: 'xlb', serviceId: 'cloud-load-balancing', label: 'Global External LB', x: 290, y: 325 },
      { id: 'mig', serviceId: 'compute-engine', label: 'Compute Engine MIG', x: 530, y: 325, region: 'us-central1', skuId: 'e2-standard-4', units: 3, maxUnits: 8 },
      { id: 'sql', serviceId: 'cloud-sql', label: 'Bottlenecked Cloud SQL', x: 830, y: 325, region: 'us-central1', skuId: 'db-custom-4-16384', units: 2, maxUnits: 2 },
    ],
    edges: [
      { id: 'e1', from: 'u', to: 'xlb' },
      { id: 'e2', from: 'xlb', to: 'mig' },
      { id: 'e3', from: 'mig', to: 'sql' },
    ],
  },

  {
    id: 'blank-canvas',
    name: 'Blank Lucidchart GCP Canvas',
    shortName: '+ Blank Canvas',
    category: 'Custom Scratchpad',
    flowSummary: 'Empty GCP canvas ready for freeform drag-and-drop architecture design',
    description:
      'Start from scratch: drag Google Cloud icons from the left library, configure real Compute Engine / Cloud SQL / Vertex AI machine types, and wire ports live.',
    loadMultiplier: 1.0,
    waveMode: 'STEADY',
    maxClientRetries: 3,
    clientTimeoutMs: 500,
    regions: [
      { id: 'reg_blank', regionCode: 'us-central1', title: 'us-central1 · Drop GCP Services Here', x: 330, y: 165, width: 640, height: 360, failed: false },
    ],
    nodes: [],
    edges: [],
  },
];

export function getGcpTemplateById(id) {
  return GCP_TEMPLATES.find((t) => t.id === id) || GCP_TEMPLATES[0];
}

/**
 * Cascade Reactor (GCP Edition) — Zero-Trust Security Posture, IAM Blast-Radius & Compliance Analyzer
 *
 * Evaluates unshielded public/DDoS ingress, CMEK/HSM encryption & Secret Manager vaulting,
 * VPC Service Controls (VPC-SC) exfiltration risk, GDPR/EU data sovereignty & residency,
 * PCI-DSS v4.0 / HIPAA technical safeguards, IAM lateral blast radius, and one-click hardening.
 */

import { GCP_REGIONS } from './constants.js';
import { GCP_SERVICE_MAP } from './gcp-catalog.js';
import {
  addArchitectureNode,
  connectArchitectureNodes,
  spliceServiceOntoEdge,
} from './diagram-state.js';
import { evaluateActiveChaosEffects } from './chaos-engine.js';

export const COMPLIANCE_PROFILES = {
  GENERAL: {
    id: 'GENERAL',
    label: 'Zero-Trust Cloud Baseline',
    shortLabel: 'Zero-Trust',
    framework: 'NIST SP 800-207 / BeyondCorp',
    description:
      'Enforces edge WAF/IAP/API-Gateway ingress shielding, CMEK encryption at rest, Secret Manager vaulting, and VPC-SC exfiltration guards.',
    requiresEuResidency: false,
    requiresWaf: false,
    requiresHsmKms: true,
    requiresAuditLogging: false,
    requiresRegionalHaDb: false,
    requiredControls: ['INGRESS_SHIELD', 'CMEK_KMS', 'VPC_SC_PERIMETER', 'SECRET_VAULT'],
  },
  GDPR_EU: {
    id: 'GDPR_EU',
    label: 'GDPR & EU Data Sovereignty',
    shortLabel: 'GDPR (EU)',
    framework: 'EU GDPR Art. 25, 32 & 44-49',
    description:
      'Prohibits cross-border data transfers from EU regions into non-EU storage, analytics, or AI sinks and requires EU-resident data stores.',
    requiresEuResidency: true,
    requiresWaf: false,
    requiresHsmKms: true,
    requiresAuditLogging: true,
    requiresRegionalHaDb: false,
    requiredControls: ['EU_DATA_RESIDENCY', 'CROSS_BORDER_GUARD', 'CMEK_KMS', 'INGRESS_SHIELD'],
  },
  PCI_DSS: {
    id: 'PCI_DSS',
    label: 'PCI-DSS v4.0 Cardholder Environment',
    shortLabel: 'PCI-DSS 4.0',
    framework: 'PCI-DSS v4.0 Req 1, 3, 6 & 10',
    description:
      'Mandates Cloud Armor OWASP WAF, Cloud KMS FIPS 140-2 L3 HSM keys, Cloud Audit Logging, VPC-SC perimeter isolation, and Regional HA relational DBs.',
    requiresEuResidency: false,
    requiresWaf: true,
    requiresHsmKms: true,
    requiresAuditLogging: true,
    requiresRegionalHaDb: true,
    requiredControls: ['CLOUD_ARMOR_WAF', 'HSM_KMS', 'AUDIT_LOGGING', 'REGIONAL_HA_DB', 'VPC_SC_PERIMETER'],
  },
  HIPAA: {
    id: 'HIPAA',
    label: 'HIPAA / HITECH Protected Health Info (ePHI)',
    shortLabel: 'HIPAA ePHI',
    framework: '45 CFR 164.312 Technical Safeguards',
    description:
      'Mandates Cloud Armor WAF, Cloud KMS HSM envelope encryption, immutable Cloud Audit Logs, VPC-SC isolation, and Regional HA for ePHI databases.',
    requiresEuResidency: false,
    requiresWaf: true,
    requiresHsmKms: true,
    requiresAuditLogging: true,
    requiresRegionalHaDb: true,
    requiredControls: ['CLOUD_ARMOR_WAF', 'HSM_KMS', 'AUDIT_LOGGING', 'REGIONAL_HA_DB', 'VPC_SC_PERIMETER'],
  },
};

const SEC_EXTERNAL_SOURCES = new Set([
  'end-users-web',
  'viral-flash-crowd',
  'iot-telemetry',
  'ddos-botnet',
]);

const SEC_INGRESS_SHIELDS = new Set([
  'cloud-armor',
  'cloud-iap',
  'apigee-gateway',
]);

const SEC_IAM_GATES = new Set([
  'cloud-iap',
  'apigee-gateway',
]);

const SEC_SENSITIVE_DATA_STORES = new Set([
  'cloud-sql',
  'alloydb',
  'cloud-spanner',
  'bigquery',
  'cloud-storage',
  'firestore',
  'bigtable',
  'vertex-ai',
]);

const SEC_SECRET_STORES = new Set([
  'secret-manager',
  'cloud-kms',
]);

const SEC_COMPUTE_API_SERVICES = new Set([
  'cloud-run',
  'gke-autopilot',
  'compute-engine',
  'cloud-functions',
  'app-engine',
  'workflows',
  'apigee-gateway',
  'dataflow',
  'dataproc',
  'gke-tpu-vllm',
]);

const SEC_PROTECTED_WORKLOADS = new Set([
  'cloud-run',
  'gke-autopilot',
  'compute-engine',
  'cloud-functions',
  'app-engine',
  'workflows',
  'dataflow',
  'dataproc',
  'bigquery',
  'vertex-ai',
  'gke-tpu-vllm',
  'cloud-sql',
  'alloydb',
  'cloud-spanner',
  'firestore',
  'bigtable',
  'cloud-storage',
  'memorystore-redis',
  'secret-manager',
  'cloud-kms',
]);

const SEC_RESIDENCY_TARGET_SERVICES = new Set([
  'cloud-sql',
  'alloydb',
  'cloud-spanner',
  'bigquery',
  'cloud-storage',
  'firestore',
  'bigtable',
  'memorystore-redis',
  'dataflow',
  'dataproc',
  'vertex-ai',
  'gke-tpu-vllm',
  'external-webhook',
]);

const SEC_RELATIONAL_DBS = new Set([
  'cloud-sql',
  'alloydb',
]);

const SEC_EXPLICIT_EU_REGIONS = new Set([
  'europe-west1',
  'europe-west3',
  'europe-west4',
]);

const SEC_STATUS_PRIORITY = {
  shielded: 0,
  unencrypted: 1,
  exposed: 2,
  violation: 3,
};

const SEC_EDGE_FLAG_PRIORITY = {
  ok: 0,
  'unshielded-ingress': 1,
  'exfiltration-risk': 2,
  'residency-violation': 3,
};

function _secIsEuRegion(regionCode) {
  if (!regionCode || regionCode === 'global') return false;
  if (SEC_EXPLICIT_EU_REGIONS.has(regionCode)) return true;
  if (GCP_REGIONS[regionCode]?.continent === 'EU') return true;
  return regionCode.startsWith('europe-');
}

function _secIsExternalSource(node) {
  if (!node) return false;
  if (SEC_EXTERNAL_SOURCES.has(node.serviceId)) return true;
  const beh = GCP_SERVICE_MAP[node.serviceId]?.behavior;
  return beh === 'SOURCE_CLEAN' || beh === 'SOURCE_DDOS';
}

function _secIsDdosSource(node) {
  if (!node) return false;
  if (node.serviceId === 'ddos-botnet') return true;
  return GCP_SERVICE_MAP[node.serviceId]?.behavior === 'SOURCE_DDOS';
}

function _secIsIngressShield(node) {
  if (!node) return false;
  if (SEC_INGRESS_SHIELDS.has(node.serviceId)) return true;
  return GCP_SERVICE_MAP[node.serviceId]?.behavior === 'WAF_SHIELD';
}

function _secIsProtectedWorkload(node) {
  if (!node) return false;
  if (node.serviceId === 'cloud-monitoring' || node.serviceId === 'external-webhook') return false;
  if (SEC_PROTECTED_WORKLOADS.has(node.serviceId)) return true;
  const beh = GCP_SERVICE_MAP[node.serviceId]?.behavior;
  return (
    beh === 'SERVERLESS' ||
    beh === 'CONTAINER_K8S' ||
    beh === 'VM_MIG' ||
    beh === 'RELATIONAL_DB' ||
    beh === 'GLOBAL_DB' ||
    beh === 'ANALYTICS_SINK' ||
    beh === 'AI_ACCELERATOR' ||
    beh === 'MEM_CACHE'
  );
}

function _secIsRelationalDbRegionalHa(node) {
  if (!node) return true;
  if (node.serviceId === 'cloud-sql') {
    return node.config?.haMode === 'REGIONAL';
  }
  if (node.serviceId === 'alloydb') {
    const units = Number(node.currentUnits ?? node.minUnits ?? 2);
    return units >= 2 && node.config?.haMode !== 'ZONAL';
  }
  return true;
}

function _secUpgradeNodeStatus(statusMap, nodeId, nextStatus) {
  const curr = statusMap.get(nodeId) || 'shielded';
  if ((SEC_STATUS_PRIORITY[nextStatus] ?? 0) > (SEC_STATUS_PRIORITY[curr] ?? 0)) {
    statusMap.set(nodeId, nextStatus);
  }
}

function _secUpgradeEdgeFlag(flagMap, edgeId, nextFlag) {
  const curr = flagMap.get(edgeId) || 'ok';
  if ((SEC_EDGE_FLAG_PRIORITY[nextFlag] ?? 0) > (SEC_EDGE_FLAG_PRIORITY[curr] ?? 0)) {
    flagMap.set(edgeId, nextFlag);
  }
}

function _secScoreToGrade(score) {
  if (score >= 90) return 'A';
  if (score >= 80) return 'B';
  if (score >= 70) return 'C';
  if (score >= 60) return 'D';
  return 'F';
}

function _secBlastScoreToRiskLevel(score) {
  if (score >= 70) return 'CRITICAL';
  if (score >= 45) return 'HIGH';
  if (score >= 20) return 'MEDIUM';
  return 'LOW';
}

/**
 * Computes unshielded directed exposure from a single external traffic source node.
 */
function _secTraceSourceExposure(arch, nodeMap, srcNode, isShieldFn) {
  const visited = new Set([srcNode.id]);
  const queue = [srcNode.id];

  while (queue.length > 0) {
    const currId = queue.shift();
    for (const edge of arch.edges) {
      if (edge.from !== currId) continue;
      const dst = nodeMap.get(edge.to);
      if (!dst || visited.has(dst.id)) continue;
      if (isShieldFn(dst)) continue;
      visited.add(dst.id);
      queue.push(dst.id);
    }
  }

  const exposedWorkloadIds = [];
  for (const id of visited) {
    if (id === srcNode.id) continue;
    const n = nodeMap.get(id);
    if (_secIsProtectedWorkload(n)) {
      exposedWorkloadIds.push(id);
    }
  }

  if (exposedWorkloadIds.length === 0) {
    return {
      isExposed: false,
      exposedWorkloadIds: [],
      onPathNodeIds: new Set(),
      ingressEdgeIds: [],
    };
  }

  const onPathNodeIds = new Set(exposedWorkloadIds);
  const revQueue = [...exposedWorkloadIds];
  while (revQueue.length > 0) {
    const currId = revQueue.shift();
    for (const edge of arch.edges) {
      if (edge.to === currId && visited.has(edge.from) && !onPathNodeIds.has(edge.from)) {
        onPathNodeIds.add(edge.from);
        revQueue.push(edge.from);
      }
    }
  }

  const ingressEdgeIds = [];
  for (const edge of arch.edges) {
    if (!onPathNodeIds.has(edge.from) || !onPathNodeIds.has(edge.to)) continue;
    const fromNode = nodeMap.get(edge.from);
    const toNode = nodeMap.get(edge.to);
    if (!fromNode || !toNode || isShieldFn(toNode)) continue;
    if (!_secIsProtectedWorkload(fromNode)) {
      ingressEdgeIds.push(edge.id);
    }
  }

  return {
    isExposed: true,
    exposedWorkloadIds,
    onPathNodeIds,
    ingressEdgeIds,
  };
}

/**
 * Propagates EU-originating data lineage across global/non-EU pass-through brokers & LBs
 * so both direct EU->non-EU edges and EU->Pub/Sub->non-EU sink edges are caught.
 */
function _secComputeEuDataCarriers(arch, nodeMap) {
  const euCarriers = new Set();
  const queue = [];

  for (const node of arch.nodes) {
    if (_secIsEuRegion(node.region)) {
      euCarriers.add(node.id);
      queue.push(node.id);
    }
  }

  while (queue.length > 0) {
    const currId = queue.shift();
    for (const edge of arch.edges) {
      if (edge.from !== currId) continue;
      const dst = nodeMap.get(edge.to);
      if (!dst || euCarriers.has(dst.id)) continue;
      if (_secIsEuRegion(dst.region)) {
        euCarriers.add(dst.id);
        queue.push(dst.id);
      } else if (!SEC_RESIDENCY_TARGET_SERVICES.has(dst.serviceId) && dst.serviceId !== 'cloud-monitoring') {
        euCarriers.add(dst.id);
        queue.push(dst.id);
      }
    }
  }

  return euCarriers;
}

function _secClampToRegionBox(arch, regionCode, fallbackX, fallbackY) {
  const box = (arch.regions || []).find((r) => r.regionCode === regionCode);
  if (!box) {
    return { x: Math.round(fallbackX), y: Math.round(fallbackY) };
  }
  const padX = 70;
  const padY = 55;
  const minX = box.x + padX;
  const maxX = Math.max(minX, box.x + box.width - padX);
  const minY = box.y + padY;
  const maxY = Math.max(minY, box.y + box.height - padY);
  return {
    x: Math.round(Math.min(maxX, Math.max(minX, fallbackX))),
    y: Math.round(Math.min(maxY, Math.max(minY, fallbackY))),
  };
}

/**
 * Computes IAM / Workload Identity lateral blast radius from `startNodeId`,
 * assuming a compromised service account without strict least-privilege isolation
 * unless gated by `cloud-iap`, `apigee-gateway`, or `node.config?.vpcScPerimeter === true`.
 */
export function computeIamBlastRadius(arch, startNodeId) {
  if (!arch || !Array.isArray(arch.nodes)) {
    return {
      originNodeId: startNodeId || null,
      reachableDataStores: [],
      reachableSecrets: [],
      externalEgressTargets: [],
      blastRadiusNodeIds: [],
      blastScore: 0,
      riskLevel: 'LOW',
    };
  }

  const nodeMap = new Map(arch.nodes.map((n) => [n.id, n]));
  const originNode = nodeMap.get(startNodeId);
  if (!originNode) {
    return {
      originNodeId: startNodeId || null,
      reachableDataStores: [],
      reachableSecrets: [],
      externalEgressTargets: [],
      blastRadiusNodeIds: [],
      blastScore: 0,
      riskLevel: 'LOW',
    };
  }

  const visited = new Set([originNode.id]);
  const queue = [originNode.id];

  while (queue.length > 0) {
    const currId = queue.shift();
    const currNode = nodeMap.get(currId);
    const currInPerimeter = currNode?.config?.vpcScPerimeter === true;

    for (const edge of arch.edges || []) {
      if (edge.from !== currId) continue;
      const nextNode = nodeMap.get(edge.to);
      if (!nextNode || visited.has(nextNode.id)) continue;

      // Zero-Trust gates & VPC-SC perimeters block unauthorized lateral movement & egress
      if (SEC_IAM_GATES.has(nextNode.serviceId)) continue;
      if (nextNode.config?.vpcScPerimeter === true) continue;
      if (currInPerimeter && nextNode.serviceId === 'external-webhook') continue;

      visited.add(nextNode.id);
      queue.push(nextNode.id);
    }
  }

  const blastRadiusNodeIds = Array.from(visited);
  const reachableDataStores = [];
  const reachableSecrets = [];
  const externalEgressTargets = [];

  for (const id of blastRadiusNodeIds) {
    if (id === originNode.id && _secIsExternalSource(originNode)) continue;
    const n = nodeMap.get(id);
    if (!n) continue;
    if (SEC_SENSITIVE_DATA_STORES.has(n.serviceId)) {
      reachableDataStores.push(id);
    }
    if (SEC_SECRET_STORES.has(n.serviceId)) {
      reachableSecrets.push(id);
    }
    if (n.serviceId === 'external-webhook') {
      externalEgressTargets.push(id);
    }
  }

  const downstreamHops = Math.max(0, blastRadiusNodeIds.length - 1);
  let rawScore =
    downstreamHops * 8 +
    reachableDataStores.length * 38 +
    reachableSecrets.length * 25 +
    externalEgressTargets.length * 22;

  if (
    (reachableDataStores.length > 0 || reachableSecrets.length > 0) &&
    externalEgressTargets.length > 0
  ) {
    rawScore += 20;
  }

  if (_secIsExternalSource(originNode) && downstreamHops > 0) {
    rawScore += 15;
  }

  const blastScore = Math.max(0, Math.min(100, Math.round(rawScore)));
  const riskLevel = _secBlastScoreToRiskLevel(blastScore);

  return {
    originNodeId: originNode.id,
    reachableDataStores,
    reachableSecrets,
    externalEgressTargets,
    blastRadiusNodeIds,
    blastScore,
    riskLevel,
  };
}

/**
 * Evaluates full Zero-Trust security posture & compliance controls on `arch`,
 * annotating `node.securityStatus`, `edge.securityFlag`, and `arch.securityTelemetry`.
 */
export function evaluateSecurityPosture(arch, complianceMode = 'GENERAL') {
  const activeMode = COMPLIANCE_PROFILES[complianceMode] ? complianceMode : 'GENERAL';
  const profile = COMPLIANCE_PROFILES[activeMode];

  if (!arch || !Array.isArray(arch.nodes)) {
    return {
      complianceMode: activeMode,
      complianceLabel: profile.label,
      securityScore: 100,
      grade: 'A',
      findings: [],
    };
  }

  const nodes = arch.nodes;
  const edges = arch.edges || [];
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const statusMap = new Map(nodes.map((n) => [n.id, 'shielded']));
  const edgeFlagMap = new Map(edges.map((e) => [e.id, 'ok']));

  const findings = [];
  let totalPenalty = 0;
  let findingSeq = 0;
  const pushFinding = (finding, penalty) => {
    findingSeq += 1;
    findings.push({
      id: finding.id || `sec_f_${findingSeq}`,
      severity: finding.severity,
      category: finding.category,
      title: finding.title,
      detail: finding.detail,
      nodeId: finding.nodeId ?? null,
      edgeId: finding.edgeId ?? null,
      remediation: finding.remediation,
    });
    totalPenalty += penalty;
  };

  if (nodes.length === 0) {
    const emptyTelemetry = {
      complianceMode: activeMode,
      complianceLabel: profile.label,
      securityScore: 100,
      grade: 'A',
      findings: [],
      criticalCount: 0,
      highCount: 0,
      mediumCount: 0,
      lowCount: 0,
      shieldedNodesCount: 0,
      exposedNodesCount: 0,
      unencryptedNodesCount: 0,
      violationNodesCount: 0,
      flaggedEdgesCount: 0,
      hasWafShield: false,
      hasZeroTrustIngress: true,
      hasKmsEncryption: true,
      hasAuditLogging: false,
      hasSecretManager: false,
      hasVpcScIsolation: true,
    };
    arch.securityTelemetry = emptyTelemetry;
    return emptyTelemetry;
  }

  const externalSources = nodes.filter(_secIsExternalSource);
  const ddosSources = nodes.filter(_secIsDdosSource);
  const sensitiveStores = nodes.filter((n) => SEC_SENSITIVE_DATA_STORES.has(n.serviceId));
  const computeApiNodes = nodes.filter((n) => SEC_COMPUTE_API_SERVICES.has(n.serviceId));
  const webhookNodes = nodes.filter((n) => n.serviceId === 'external-webhook');
  const relationalDbs = nodes.filter((n) => SEC_RELATIONAL_DBS.has(n.serviceId));

  const hasCloudArmor = nodes.some((n) => n.serviceId === 'cloud-armor');
  const hasCloudKms = nodes.some((n) => n.serviceId === 'cloud-kms');
  const hasSecretManager = nodes.some((n) => n.serviceId === 'secret-manager');
  const hasCloudMonitoring = nodes.some((n) => n.serviceId === 'cloud-monitoring');
  const hasCloudNat = nodes.some((n) => n.serviceId === 'cloud-nat');

  // --------------------------------------------------------------------------
  // 1. Unshielded Public Ingress & Volumetric DDoS Scrubbing
  // --------------------------------------------------------------------------
  let unshieldedSourceCount = 0;
  for (const src of externalSources) {
    const trace = _secTraceSourceExposure(arch, nodeMap, src, _secIsIngressShield);
    if (!trace.isExposed) continue;

    unshieldedSourceCount += 1;
    if (_secIsDdosSource(src)) {
      _secUpgradeNodeStatus(statusMap, src.id, 'exposed');
    }
    for (const id of trace.onPathNodeIds) {
      if (id !== src.id) {
        _secUpgradeNodeStatus(statusMap, id, 'exposed');
      }
    }
    for (const edgeId of trace.ingressEdgeIds) {
      _secUpgradeEdgeFlag(edgeFlagMap, edgeId, 'unshielded-ingress');
    }

    const firstEdgeId =
      trace.ingressEdgeIds[0] ||
      edges.find((e) => e.from === src.id)?.id ||
      null;
    const firstTarget = nodeMap.get(trace.exposedWorkloadIds[0]);
    const ingressPenalty = unshieldedSourceCount === 1 ? 20 : unshieldedSourceCount <= 3 ? 8 : 0;

    pushFinding(
      {
        id: `sec_unshielded_ingress_${src.id}`,
        severity: _secIsDdosSource(src) ? 'CRITICAL' : 'HIGH',
        category: 'UNSHIELDED_INGRESS',
        title: `Unshielded Public Ingress from ${src.label}`,
        detail: `External traffic from ${src.label} reaches ${firstTarget?.label || 'backend workloads'} without passing through Cloud Armor, Cloud IAP, or Apigee.`,
        nodeId: firstTarget?.id || src.id,
        edgeId: firstEdgeId,
        remediation:
          'Splice Cloud Armor WAF, BeyondCorp Cloud IAP, or Apigee API Gateway onto the external ingress wire.',
      },
      ingressPenalty
    );
  }

  // Extra DDoS Botnet penalty when ddos-botnet is present without Cloud Armor WAF scrubbing
  for (const ddosSrc of ddosSources) {
    const armorTrace = _secTraceSourceExposure(
      arch,
      nodeMap,
      ddosSrc,
      (n) => n.serviceId === 'cloud-armor'
    );
    if (armorTrace.isExposed || !hasCloudArmor) {
      _secUpgradeNodeStatus(statusMap, ddosSrc.id, 'exposed');
      for (const id of armorTrace.onPathNodeIds) {
        _secUpgradeNodeStatus(statusMap, id, 'exposed');
      }
      for (const edgeId of armorTrace.ingressEdgeIds) {
        _secUpgradeEdgeFlag(edgeFlagMap, edgeId, 'unshielded-ingress');
      }
      const ddosEdgeId =
        armorTrace.ingressEdgeIds[0] ||
        edges.find((e) => e.from === ddosSrc.id)?.id ||
        null;

      pushFinding(
        {
          id: `sec_ddos_no_armor_${ddosSrc.id}`,
          severity: 'CRITICAL',
          category: 'DDOS_EXPOSURE',
          title: `Active L7 DDoS Botnet (${ddosSrc.label}) Without Cloud Armor Scrubbing`,
          detail: `${ddosSrc.label} (${Math.round(ddosSrc.pumpRps || 0)} RPS) can flood backend compute and databases because Google Cloud Armor adaptive L7 scrubbing is absent on its path.`,
          nodeId: ddosSrc.id,
          edgeId: ddosEdgeId,
          remediation:
            'Splice Google Cloud Armor Enterprise onto the DDoS ingress wire to scrub 99.6% of volumetric L7 attack traffic at Google Edge.',
        },
        30
      );
    }
  }

  // --------------------------------------------------------------------------
  // 2. CMEK / HSM Encryption & Secret Manager Credential Vaulting
  // --------------------------------------------------------------------------
  let unencryptedStoresCount = 0;
  for (const store of sensitiveStores) {
    const hasCmek = store.config?.cmekEnabled === true || hasCloudKms;
    if (!hasCmek) {
      unencryptedStoresCount += 1;
      _secUpgradeNodeStatus(statusMap, store.id, 'unencrypted');
      const cmekPenalty = unencryptedStoresCount === 1 ? 15 : unencryptedStoresCount <= 3 ? 6 : 0;

      pushFinding(
        {
          id: `sec_cmek_missing_${store.id}`,
          severity: activeMode === 'GENERAL' ? 'MEDIUM' : 'HIGH',
          category: 'ENCRYPTION_CMEK',
          title: `Missing CMEK / Cloud KMS Encryption on ${store.label}`,
          detail: `Sensitive data store ${store.label} (${store.serviceId}) uses default Google-managed keys without customer-managed Cloud KMS HSM envelope encryption.`,
          nodeId: store.id,
          edgeId: null,
          remediation:
            'Add Cloud KMS (HSM) and enable cmekEnabled: true on the data store for FIPS 140-2 Level 3 key control.',
        },
        cmekPenalty
      );
    }
  }

  if (
    computeApiNodes.length > 0 &&
    (sensitiveStores.length > 0 || webhookNodes.length > 0) &&
    !hasSecretManager
  ) {
    const firstCompute = computeApiNodes[0];
    pushFinding(
      {
        id: `sec_secret_manager_missing_${firstCompute.id}`,
        severity: 'LOW',
        category: 'SECRET_VAULTING',
        title: 'API / Compute Tier Lacks Secret Manager Vaulting',
        detail: `${firstCompute.label} connects to stateful backends or external webhooks without Secret Manager rotation and IAM-scoped secret retrieval.`,
        nodeId: firstCompute.id,
        edgeId: null,
        remediation:
          'Add Google Secret Manager so Cloud Run, GKE, and Functions fetch rotated credentials instead of plain environment variables.',
      },
      5
    );
  }

  // --------------------------------------------------------------------------
  // 3. VPC Service Controls (VPC-SC) Exfiltration Risk
  // --------------------------------------------------------------------------
  const unisolatedStores = sensitiveStores.filter((n) => n.config?.vpcScPerimeter !== true);
  const hasVpcScExfiltrationRisk =
    sensitiveStores.length > 0 &&
    webhookNodes.length > 0 &&
    !hasCloudNat &&
    unisolatedStores.length > 0;

  if (hasVpcScExfiltrationRisk) {
    for (const store of unisolatedStores) {
      _secUpgradeNodeStatus(statusMap, store.id, 'violation');
    }
    let firstExfilEdgeId = null;
    for (const wh of webhookNodes) {
      _secUpgradeNodeStatus(statusMap, wh.id, 'violation');
      for (const edge of edges) {
        if (edge.to === wh.id || edge.from === wh.id) {
          _secUpgradeEdgeFlag(edgeFlagMap, edge.id, 'exfiltration-risk');
          if (!firstExfilEdgeId) firstExfilEdgeId = edge.id;
        }
      }
    }

    pushFinding(
      {
        id: `sec_vpc_sc_exfil_${unisolatedStores[0].id}`,
        severity: 'HIGH',
        category: 'VPC_SC_EXFILTRATION',
        title: 'VPC Service Controls (VPC-SC) Data Exfiltration Risk',
        detail: `Sensitive data store ${unisolatedStores[0].label} coexists with external endpoint ${webhookNodes[0].label} without a VPC-SC perimeter or governed Cloud NAT egress.`,
        nodeId: unisolatedStores[0].id,
        edgeId: firstExfilEdgeId,
        remediation:
          'Enable VPC Service Controls perimeter isolation (vpcScPerimeter: true) on sensitive data stores or route outbound egress through Cloud NAT.',
      },
      22
    );
  }

  // --------------------------------------------------------------------------
  // 4. Data Residency & Sovereignty Violations (GDPR / EU)
  // --------------------------------------------------------------------------
  const euCarriers = _secComputeEuDataCarriers(arch, nodeMap);
  const residencyPenalizedNodeIds = new Set();
  let residencyPenaltyAccum = 0;

  for (const edge of edges) {
    const fromNode = nodeMap.get(edge.from);
    const toNode = nodeMap.get(edge.to);
    if (!fromNode || !toNode) continue;

    const fromCarriesEu = _secIsEuRegion(fromNode.region) || euCarriers.has(fromNode.id);
    const toIsNonEuTarget =
      SEC_RESIDENCY_TARGET_SERVICES.has(toNode.serviceId) && !_secIsEuRegion(toNode.region);

    if (fromCarriesEu && toIsNonEuTarget) {
      _secUpgradeEdgeFlag(edgeFlagMap, edge.id, 'residency-violation');
      _secUpgradeNodeStatus(statusMap, toNode.id, 'violation');
      residencyPenalizedNodeIds.add(toNode.id);

      const stepPenalty = residencyPenaltyAccum < 50 ? 25 : 0;
      residencyPenaltyAccum += stepPenalty;

      pushFinding(
        {
          id: `sec_eu_residency_edge_${edge.id}`,
          severity: activeMode === 'GDPR_EU' ? 'CRITICAL' : 'HIGH',
          category: 'DATA_RESIDENCY',
          title: `Cross-Border EU Data Egress (${fromNode.region} → ${toNode.region})`,
          detail: `Wire ${fromNode.label} → ${toNode.label} transfers EU-originating data into non-EU target ${toNode.label} (${toNode.region}), violating GDPR Chapter V sovereignty rules.`,
          nodeId: toNode.id,
          edgeId: edge.id,
          remediation:
            'Relocate the target storage, analytics, or AI service into an EU region (europe-west1, europe-west3, or europe-west4).',
        },
        stepPenalty
      );
    }
  }

  if (activeMode === 'GDPR_EU') {
    for (const store of sensitiveStores) {
      if (!_secIsEuRegion(store.region)) {
        _secUpgradeNodeStatus(statusMap, store.id, 'violation');
        let firstInEdgeId = null;
        for (const edge of edges) {
          if (edge.to === store.id) {
            _secUpgradeEdgeFlag(edgeFlagMap, edge.id, 'residency-violation');
            if (!firstInEdgeId) firstInEdgeId = edge.id;
          }
        }

        if (!residencyPenalizedNodeIds.has(store.id)) {
          residencyPenalizedNodeIds.add(store.id);
          const stepPenalty = residencyPenaltyAccum < 60 ? 25 : 0;
          residencyPenaltyAccum += stepPenalty;

          pushFinding(
            {
              id: `sec_gdpr_non_eu_store_${store.id}`,
              severity: 'CRITICAL',
              category: 'DATA_RESIDENCY',
              title: `GDPR Sovereignty Violation: ${store.label} Outside EU (${store.region})`,
              detail: `Under GDPR_EU compliance mode, sensitive data store ${store.label} must reside in an EU region rather than ${store.region}.`,
              nodeId: store.id,
              edgeId: firstInEdgeId,
              remediation:
                'Move the data store into an EU Sovereign region container (europe-west1, europe-west3, or europe-west4) and configure regional EU CMEK keys.',
            },
            stepPenalty
          );
        }
      }
    }
  }

  // --------------------------------------------------------------------------
  // 5. Audit Logging Baseline & PCI-DSS / HIPAA Regulatory Safeguards
  // --------------------------------------------------------------------------
  if (activeMode === 'PCI_DSS' || activeMode === 'HIPAA') {
    if (!hasCloudArmor) {
      pushFinding(
        {
          id: `sec_${activeMode.toLowerCase()}_waf_missing`,
          severity: 'HIGH',
          category: activeMode,
          title: `${profile.shortLabel}: Google Cloud Armor WAF Required`,
          detail: `${profile.label} mandates an OWASP L7 Web Application Firewall (Cloud Armor) protecting application endpoints.`,
          nodeId: computeApiNodes[0]?.id || nodes[0]?.id || null,
          edgeId: null,
          remediation: 'Add Google Cloud Armor at external ingress with preconfigured OWASP Top-10 WAF rules.',
        },
        18
      );
    }

    if (!hasCloudKms) {
      for (const store of sensitiveStores) {
        _secUpgradeNodeStatus(statusMap, store.id, 'violation');
      }
      pushFinding(
        {
          id: `sec_${activeMode.toLowerCase()}_hsm_missing`,
          severity: 'HIGH',
          category: activeMode,
          title: `${profile.shortLabel}: Cloud KMS FIPS 140-2 L3 HSM Required`,
          detail: `${profile.label} requires dedicated Hardware Security Module key management via Cloud KMS for regulated data.`,
          nodeId: sensitiveStores[0]?.id || nodes[0]?.id || null,
          edgeId: null,
          remediation: 'Provision Cloud KMS (HSM) and bind CMEK crypto keys to all regulated databases and buckets.',
        },
        16
      );
    }

    if (!hasCloudMonitoring) {
      pushFinding(
        {
          id: `sec_${activeMode.toLowerCase()}_audit_missing`,
          severity: 'HIGH',
          category: activeMode,
          title: `${profile.shortLabel}: Immutable Cloud Audit Logging Required`,
          detail: `${profile.label} requires centralized Data Access & Admin Activity audit trails in Cloud Monitoring & Logging.`,
          nodeId: computeApiNodes[0]?.id || sensitiveStores[0]?.id || null,
          edgeId: null,
          remediation: 'Add Cloud Monitoring & Logging to capture immutable Cloud Audit Logs across all services.',
        },
        14
      );
    }

    let nonHaDbCount = 0;
    for (const db of relationalDbs) {
      if (!_secIsRelationalDbRegionalHa(db)) {
        nonHaDbCount += 1;
        _secUpgradeNodeStatus(statusMap, db.id, 'violation');
        const haPenalty = nonHaDbCount <= 2 ? 15 : 0;

        pushFinding(
          {
            id: `sec_${activeMode.toLowerCase()}_ha_db_${db.id}`,
            severity: 'HIGH',
            category: activeMode,
            title: `${profile.shortLabel}: Regional HA Required on ${db.label}`,
            detail: `Relational database ${db.label} (${db.serviceId}) is running without Regional High-Availability synchronous standby failover.`,
            nodeId: db.id,
            edgeId: null,
            remediation:
              'Configure Regional HA (haMode: REGIONAL on Cloud SQL or >= 2 HA cluster units on AlloyDB) for 99.99% availability.',
          },
          haPenalty
        );
      }
    }
  } else if (sensitiveStores.length > 0 && !hasCloudMonitoring) {
    pushFinding(
      {
        id: 'sec_audit_logging_advisory',
        severity: 'LOW',
        category: 'AUDIT_LOGGING',
        title: 'Missing Cloud Monitoring & Audit Logs Sink',
        detail:
          'Sensitive data stores are active without a dedicated Cloud Monitoring & Logging sink capturing Data Access audit events.',
        nodeId: sensitiveStores[0].id,
        edgeId: null,
        remediation: 'Add Cloud Monitoring & Logging to record Cloud Audit Logs and anomaly alerts.',
      },
      4
    );
  }

  // Apply computed node statuses & edge flags onto the live architecture graph
  let shieldedNodesCount = 0;
  let exposedNodesCount = 0;
  let unencryptedNodesCount = 0;
  let violationNodesCount = 0;

  for (const node of nodes) {
    const st = statusMap.get(node.id) || 'shielded';
    node.securityStatus = st;
    if (st === 'shielded') shieldedNodesCount += 1;
    else if (st === 'exposed') exposedNodesCount += 1;
    else if (st === 'unencrypted') unencryptedNodesCount += 1;
    else if (st === 'violation') violationNodesCount += 1;
  }

  let flaggedEdgesCount = 0;
  for (const edge of edges) {
    const fl = edgeFlagMap.get(edge.id) || 'ok';
    edge.securityFlag = fl;
    if (fl !== 'ok') flaggedEdgesCount += 1;
  }

  const chaosSec = evaluateActiveChaosEffects(arch);
  if (chaosSec.securityFindings.length > 0) {
    for (const cf of chaosSec.securityFindings) {
      findings.unshift(cf);
      if (cf.nodeId) {
        const targetN = nodes.find((x) => x.id === cf.nodeId);
        if (targetN) targetN.securityStatus = 'violation';
      }
    }
    totalPenalty += chaosSec.securityScorePenalty;
  }

  let criticalCount = 0;
  let highCount = 0;
  let mediumCount = 0;
  let lowCount = 0;
  for (const f of findings) {
    if (f.severity === 'CRITICAL') criticalCount += 1;
    else if (f.severity === 'HIGH') highCount += 1;
    else if (f.severity === 'MEDIUM') mediumCount += 1;
    else lowCount += 1;
  }

  const securityScore = Math.max(0, Math.min(100, Math.round(100 - totalPenalty)));
  const grade = _secScoreToGrade(securityScore);

  const telemetry = {
    complianceMode: activeMode,
    complianceLabel: profile.label,
    securityScore,
    grade,
    findings,
    criticalCount,
    highCount,
    mediumCount,
    lowCount,
    shieldedNodesCount,
    exposedNodesCount,
    unencryptedNodesCount,
    violationNodesCount,
    flaggedEdgesCount,
    hasWafShield: hasCloudArmor,
    hasZeroTrustIngress: unshieldedSourceCount === 0,
    hasKmsEncryption:
      hasCloudKms ||
      (sensitiveStores.length > 0 && sensitiveStores.every((n) => n.config?.cmekEnabled === true)),
    hasAuditLogging: hasCloudMonitoring,
    hasSecretManager,
    hasVpcScIsolation: !hasVpcScExfiltrationRisk,
  };

  arch.securityTelemetry = telemetry;
  return telemetry;
}

/**
 * One-click Zero-Trust Security Remediator:
 *   1. Splices `cloud-armor` onto unshielded external ingress wires (consolidating sibling source wires per target).
 *   2. Adds `cloud-kms` & `cloud-monitoring` when sensitive data stores lack encryption or audit trails.
 *   3. Enables `cmekEnabled: true` & `vpcScPerimeter: true` on sensitive data stores (plus Regional HA on Cloud SQL).
 *   4. Re-evaluates `arch.securityTelemetry` and returns an array of human-readable remediation actions.
 */
export function autoHardenSecurityPosture(arch) {
  if (!arch || !Array.isArray(arch.nodes)) return [];

  const actions = [];
  const nodeMap = new Map(arch.nodes.map((n) => [n.id, n]));

  // 1. Identify unshielded external source outgoing edges (and any DDoS source lacking Cloud Armor)
  const edgesToShieldByTarget = new Map();
  for (const src of arch.nodes.filter(_secIsExternalSource)) {
    const shieldPredicate = _secIsDdosSource(src)
      ? (n) => n.serviceId === 'cloud-armor'
      : _secIsIngressShield;
    const trace = _secTraceSourceExposure(arch, nodeMap, src, shieldPredicate);
    if (!trace.isExposed) continue;

    for (const edge of arch.edges) {
      if (edge.from !== src.id) continue;
      if (!trace.onPathNodeIds.has(edge.to)) continue;
      const dst = nodeMap.get(edge.to);
      if (!dst || shieldPredicate(dst)) continue;

      if (!edgesToShieldByTarget.has(dst.id)) {
        edgesToShieldByTarget.set(dst.id, []);
      }
      edgesToShieldByTarget.get(dst.id).push(edge);
    }
  }

  for (const [dstId, targetEdges] of edgesToShieldByTarget.entries()) {
    const dst = arch.nodes.find((n) => n.id === dstId);
    if (!dst || targetEdges.length === 0) continue;

    const primaryEdge = targetEdges[0];
    const primarySrc = arch.nodes.find((n) => n.id === primaryEdge.from);
    if (!primarySrc) continue;

    const midX = Math.round((primarySrc.x + dst.x) * 0.5);
    const midY = Math.round((primarySrc.y + dst.y) * 0.5);
    const armorNode = spliceServiceOntoEdge(arch, primaryEdge.id, 'cloud-armor', midX, midY);

    if (armorNode) {
      const sourceLabels = [primarySrc.label];
      for (let i = 1; i < targetEdges.length; i++) {
        const extraEdge = arch.edges.find((e) => e.id === targetEdges[i].id);
        if (extraEdge && extraEdge.to === dst.id) {
          const extraSrc = arch.nodes.find((n) => n.id === extraEdge.from);
          if (extraSrc) sourceLabels.push(extraSrc.label);
          extraEdge.to = armorNode.id;
        }
      }
      actions.push(
        `Spliced Google Cloud Armor WAF shield onto external ingress (${sourceLabels.join(' + ')} → ${dst.label})`
      );
    }
  }

  // 2. Add Cloud KMS & Cloud Monitoring if sensitive data stores lack encryption / audit trails
  const sensitiveStores = arch.nodes.filter((n) => SEC_SENSITIVE_DATA_STORES.has(n.serviceId));
  const computeNodes = arch.nodes.filter((n) => SEC_COMPUTE_API_SERVICES.has(n.serviceId));
  const hasCloudKms = arch.nodes.some((n) => n.serviceId === 'cloud-kms');
  const hasCloudMonitoring = arch.nodes.some((n) => n.serviceId === 'cloud-monitoring');

  if (sensitiveStores.length > 0 && !hasCloudKms) {
    const primaryStore = sensitiveStores[0];
    const preferredRegion =
      primaryStore.region && primaryStore.region !== 'global'
        ? primaryStore.region
        : arch.regions?.[0]?.regionCode || 'us-central1';
    const pos = _secClampToRegionBox(arch, preferredRegion, primaryStore.x, primaryStore.y + 115);

    const kmsNode = addArchitectureNode(arch, {
      serviceId: 'cloud-kms',
      label: 'Cloud KMS (HSM)',
      region: preferredRegion,
      x: pos.x,
      y: pos.y,
      critical: false,
    });

    const anchor =
      computeNodes.find(
        (c) =>
          !arch.edges.some(
            (e) =>
              e.from === c.id &&
              GCP_SERVICE_MAP[arch.nodes.find((n) => n.id === e.to)?.serviceId]?.category === 'security'
          )
      ) ||
      computeNodes[0] ||
      primaryStore;

    if (anchor && anchor.id !== kmsNode.id) {
      connectArchitectureNodes(arch, anchor.id, kmsNode.id, { weight: 0.25 });
    }
    actions.push(`Added Cloud KMS (FIPS 140-2 L3 HSM) key ring in ${kmsNode.region}`);
  }

  if (sensitiveStores.length > 0 && !hasCloudMonitoring) {
    const anchor =
      computeNodes.find(
        (c) =>
          !arch.edges.some(
            (e) =>
              e.from === c.id &&
              GCP_SERVICE_MAP[arch.nodes.find((n) => n.id === e.to)?.serviceId]?.category === 'ai'
          )
      ) || null;

    const refNode = anchor || sensitiveStores[0];
    const opsNode = addArchitectureNode(arch, {
      serviceId: 'cloud-monitoring',
      label: 'Cloud Audit & Ops',
      x: Math.round(refNode.x),
      y: Math.round(refNode.y + 135),
      critical: false,
    });

    if (anchor && anchor.id !== opsNode.id) {
      connectArchitectureNodes(arch, anchor.id, opsNode.id, { weight: 0.25 });
    }
    actions.push('Added Cloud Monitoring & Audit Logs sink for immutable audit trails');
  }

  // 3. Enable CMEK encryption & VPC-SC perimeter isolation on all sensitive data stores
  const cmekEnabledLabels = [];
  const vpcScEnabledLabels = [];
  const haUpgradedLabels = [];

  for (const store of sensitiveStores) {
    store.config = { ...(store.config || {}) };
    if (store.config.cmekEnabled !== true) {
      store.config.cmekEnabled = true;
      cmekEnabledLabels.push(store.label);
    }
    if (store.config.vpcScPerimeter !== true) {
      store.config.vpcScPerimeter = true;
      vpcScEnabledLabels.push(store.label);
    }
    if (store.serviceId === 'cloud-sql' && store.config.haMode !== 'REGIONAL') {
      store.config.haMode = 'REGIONAL';
      haUpgradedLabels.push(store.label);
    }
  }

  if (cmekEnabledLabels.length > 0) {
    actions.push(`Enabled CMEK envelope encryption on ${cmekEnabledLabels.join(', ')}`);
  }
  if (vpcScEnabledLabels.length > 0) {
    actions.push(`Enabled VPC Service Controls (VPC-SC) perimeter on ${vpcScEnabledLabels.join(', ')}`);
  }
  if (haUpgradedLabels.length > 0) {
    actions.push(`Upgraded Cloud SQL Regional HA failover on ${haUpgradedLabels.join(', ')}`);
  }

  const prevMode = arch.securityTelemetry?.complianceMode || 'GENERAL';
  evaluateSecurityPosture(arch, prevMode);

  return actions;
}

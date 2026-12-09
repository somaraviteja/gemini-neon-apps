import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createArchitectureFromSpec,
  addArchitectureNode,
  connectArchitectureNodes,
  setNodeSkuOrConfig,
} from '../src/diagram-state.js';
import { stepGcpPhysics } from '../src/hydro-solver.js';
import { getGcpTemplateById } from '../src/presets.js';
import {
  COMPLIANCE_PROFILES,
  computeIamBlastRadius,
  evaluateSecurityPosture,
  autoHardenSecurityPosture,
} from '../src/security-posture.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SRC_DIR = path.resolve(__dirname, '../src');

test('1. COMPLIANCE_PROFILES exposes GENERAL, GDPR_EU, PCI_DSS & HIPAA metadata and blank-canvas scores 100 (A)', () => {
  for (const key of ['GENERAL', 'GDPR_EU', 'PCI_DSS', 'HIPAA']) {
    assert.ok(COMPLIANCE_PROFILES[key], `Missing compliance profile ${key}`);
    assert.equal(COMPLIANCE_PROFILES[key].id, key);
    assert.ok(COMPLIANCE_PROFILES[key].label.length > 5);
    assert.ok(Array.isArray(COMPLIANCE_PROFILES[key].requiredControls));
  }
  assert.equal(COMPLIANCE_PROFILES.GDPR_EU.requiresEuResidency, true);
  assert.equal(COMPLIANCE_PROFILES.PCI_DSS.requiresWaf, true);
  assert.equal(COMPLIANCE_PROFILES.PCI_DSS.requiresRegionalHaDb, true);
  assert.equal(COMPLIANCE_PROFILES.HIPAA.requiresHsmKms, true);

  const blank = createArchitectureFromSpec(getGcpTemplateById('blank-canvas'));
  const res = evaluateSecurityPosture(blank, 'GENERAL');
  assert.equal(res.securityScore, 100);
  assert.equal(res.grade, 'A');
  assert.equal(res.findings.length, 0);
  assert.strictEqual(blank.securityTelemetry, res);
});

test('2. gcp-zerotrust-iap achieves Grade A (>= 90) while gcp-ddos-edge flags CRITICAL exposure (Grade F)', () => {
  const zeroTrust = createArchitectureFromSpec(getGcpTemplateById('gcp-zerotrust-iap'));
  const ztRes = evaluateSecurityPosture(zeroTrust, 'GENERAL');

  assert.ok(ztRes.securityScore >= 90, `Expected gcp-zerotrust-iap >= 90, got ${ztRes.securityScore}`);
  assert.equal(ztRes.grade, 'A');
  assert.equal(ztRes.criticalCount, 0);
  assert.equal(ztRes.highCount, 0);
  assert.ok(zeroTrust.nodes.every((n) => n.securityStatus === 'shielded'));
  assert.ok(zeroTrust.edges.every((e) => e.securityFlag === 'ok'));

  // EU Sovereign Frankfurt preset also passes GDPR_EU with Grade A
  const ztGdpr = evaluateSecurityPosture(zeroTrust, 'GDPR_EU');
  assert.ok(ztGdpr.securityScore >= 90, `Expected gcp-zerotrust-iap GDPR_EU >= 90, got ${ztGdpr.securityScore}`);
  assert.equal(ztGdpr.grade, 'A');

  const ddosArch = createArchitectureFromSpec(getGcpTemplateById('gcp-ddos-edge'));
  const ddosRes = evaluateSecurityPosture(ddosArch, 'GENERAL');

  assert.ok(ddosRes.securityScore <= 35, `Expected gcp-ddos-edge <= 35, got ${ddosRes.securityScore}`);
  assert.equal(ddosRes.grade, 'F');
  assert.ok(ddosRes.criticalCount >= 1);
  assert.ok(ddosRes.findings.some((f) => f.category === 'DDOS_EXPOSURE' && f.severity === 'CRITICAL'));
  assert.ok(ddosRes.findings.some((f) => f.category === 'UNSHIELDED_INGRESS'));

  const gkeNode = ddosArch.nodes.find((n) => n.id === 'gke');
  const botnetEdge = ddosArch.edges.find((e) => e.from === 'botnet');
  assert.equal(gkeNode.securityStatus, 'exposed');
  assert.equal(botnetEdge.securityFlag, 'unshielded-ingress');
});

test('3. Detects EU-to-US cross-border GDPR data residency violations on edges and non-EU stores under GDPR_EU', () => {
  const arch = createArchitectureFromSpec({
    regions: [
      { id: 'r_eu', regionCode: 'europe-west3', x: 100, y: 100, width: 320, height: 240 },
      { id: 'r_us', regionCode: 'us-central1', x: 520, y: 100, width: 320, height: 240 },
    ],
    nodes: [
      { id: 'u', serviceId: 'end-users-web', x: 40, y: 220 },
      { id: 'iap', serviceId: 'cloud-iap', x: 140, y: 220 },
      { id: 'eu_run', serviceId: 'cloud-run', x: 260, y: 220, region: 'europe-west3' },
      { id: 'us_bq', serviceId: 'bigquery', x: 660, y: 220, region: 'us-central1', config: { cmekEnabled: true } },
    ],
    edges: [
      { id: 'e_u_iap', from: 'u', to: 'iap' },
      { id: 'e_iap_run', from: 'iap', to: 'eu_run' },
      { id: 'e_eu_to_us', from: 'eu_run', to: 'us_bq' },
    ],
  });

  const generalRes = evaluateSecurityPosture(arch, 'GENERAL');
  const crossEdge = arch.edges.find((e) => e.id === 'e_eu_to_us');
  const bqNode = arch.nodes.find((n) => n.id === 'us_bq');

  assert.equal(crossEdge.securityFlag, 'residency-violation');
  assert.equal(bqNode.securityStatus, 'violation');
  assert.ok(
    generalRes.findings.some(
      (f) => f.category === 'DATA_RESIDENCY' && f.edgeId === 'e_eu_to_us' && f.nodeId === 'us_bq'
    )
  );

  // Also test US-only architecture evaluated under strict GDPR_EU mode
  const usWeb = createArchitectureFromSpec(getGcpTemplateById('gcp-global-web'));
  const gdprRes = evaluateSecurityPosture(usWeb, 'GDPR_EU');
  const usSql = usWeb.nodes.find((n) => n.id === 'sql');
  assert.equal(usSql.securityStatus, 'violation');
  assert.ok(
    gdprRes.findings.some(
      (f) => f.category === 'DATA_RESIDENCY' && f.severity === 'CRITICAL' && f.nodeId === 'sql'
    )
  );
});

test('4. Checks CMEK / Cloud KMS encryption on sensitive data stores and Secret Manager vaulting on compute', () => {
  const rag = createArchitectureFromSpec(getGcpTemplateById('gcp-vertex-rag'));
  const before = evaluateSecurityPosture(rag, 'GENERAL');

  const vertexNode = rag.nodes.find((n) => n.id === 'vertex');
  const bqNode = rag.nodes.find((n) => n.id === 'bq');
  assert.equal(vertexNode.securityStatus, 'unencrypted');
  assert.equal(bqNode.securityStatus, 'unencrypted');
  assert.ok(before.findings.some((f) => f.category === 'ENCRYPTION_CMEK' && f.nodeId === 'vertex'));
  assert.ok(before.findings.some((f) => f.category === 'SECRET_VAULTING'));

  // Enable cmekEnabled on Vertex AI only -> BQ remains unencrypted
  setNodeSkuOrConfig(rag, 'vertex', { config: { cmekEnabled: true } });
  evaluateSecurityPosture(rag, 'GENERAL');
  assert.equal(vertexNode.securityStatus, 'shielded');
  assert.equal(bqNode.securityStatus, 'unencrypted');

  // Add Cloud KMS, Secret Manager, and Cloud Monitoring -> perfect 100 score
  const kms = addArchitectureNode(rag, { serviceId: 'cloud-kms', region: 'us-west1', x: 920, y: 340 });
  const sm = addArchitectureNode(rag, { serviceId: 'secret-manager', x: 480, y: 470 });
  const ops = addArchitectureNode(rag, { serviceId: 'cloud-monitoring', x: 700, y: 540 });
  connectArchitectureNodes(rag, 'run', kms.id, { weight: 0.2 });
  connectArchitectureNodes(rag, 'run', sm.id, { weight: 0.2 });
  connectArchitectureNodes(rag, 'run', ops.id, { weight: 0.2 });

  const after = evaluateSecurityPosture(rag, 'GENERAL');
  assert.equal(after.securityScore, 100);
  assert.equal(after.grade, 'A');
  assert.equal(bqNode.securityStatus, 'shielded');
});

test('5. Flags VPC Service Controls (VPC-SC) exfiltration risk when sensitive DB coexists with external-webhook', () => {
  const fintech = createArchitectureFromSpec(getGcpTemplateById('gcp-fintech-saga'));
  const before = evaluateSecurityPosture(fintech, 'GENERAL');

  const alloy = fintech.nodes.find((n) => n.id === 'alloy');
  const stripe = fintech.nodes.find((n) => n.id === 'stripe');
  const webhookEdge = fintech.edges.find((e) => e.to === 'stripe');

  assert.equal(alloy.securityStatus, 'violation');
  assert.equal(stripe.securityStatus, 'violation');
  assert.equal(webhookEdge.securityFlag, 'exfiltration-risk');
  assert.ok(before.findings.some((f) => f.category === 'VPC_SC_EXFILTRATION' && f.severity === 'HIGH'));

  // Isolate AlloyDB inside a VPC-SC perimeter
  setNodeSkuOrConfig(fintech, 'alloy', { config: { vpcScPerimeter: true, cmekEnabled: true } });
  const after = evaluateSecurityPosture(fintech, 'GENERAL');

  assert.equal(webhookEdge.securityFlag, 'ok');
  assert.equal(alloy.securityStatus, 'shielded');
  assert.equal(stripe.securityStatus, 'shielded');
  assert.ok(!after.findings.some((f) => f.category === 'VPC_SC_EXFILTRATION'));
});

test('6. computeIamBlastRadius models lateral workload-identity reachability and IAP / Apigee / VPC-SC gates', () => {
  // 1. BeyondCorp IAP gates external attacker/user node
  const zt = createArchitectureFromSpec(getGcpTemplateById('gcp-zerotrust-iap'));
  const fromStaff = computeIamBlastRadius(zt, 'staff');
  assert.equal(fromStaff.originNodeId, 'staff');
  assert.deepEqual(fromStaff.reachableDataStores, []);
  assert.deepEqual(fromStaff.reachableSecrets, []);
  assert.equal(fromStaff.blastScore, 0);
  assert.equal(fromStaff.riskLevel, 'LOW');

  // 2. Compromised internal App Engine SA without VPC-SC reaches Firestore & Cloud KMS
  const fromGae = computeIamBlastRadius(zt, 'gae');
  assert.ok(fromGae.reachableDataStores.includes('fs'));
  assert.ok(fromGae.reachableSecrets.includes('kms'));
  assert.ok(fromGae.blastScore >= 70);
  assert.equal(fromGae.riskLevel, 'CRITICAL');

  // 3. Compromised FinTech Order API reaches both AlloyDB and 3rd-party Stripe egress target
  const fintech = createArchitectureFromSpec(getGcpTemplateById('gcp-fintech-saga'));
  const fromOrderBefore = computeIamBlastRadius(fintech, 'order');
  assert.deepEqual(fromOrderBefore.reachableDataStores, ['alloy']);
  assert.deepEqual(fromOrderBefore.externalEgressTargets, ['stripe']);
  assert.equal(fromOrderBefore.riskLevel, 'CRITICAL');

  // Enabling VPC-SC perimeter on AlloyDB blocks lateral reachability into AlloyDB
  setNodeSkuOrConfig(fintech, 'alloy', { config: { vpcScPerimeter: true } });
  const fromOrderAfter = computeIamBlastRadius(fintech, 'order');
  assert.deepEqual(fromOrderAfter.reachableDataStores, []);
  assert.ok(fromOrderAfter.blastScore < fromOrderBefore.blastScore);

  // 4. Apigee API Gateway also blocks unauthenticated upstream traversal
  const fromCheckoutClient = computeIamBlastRadius(fintech, 'armor');
  assert.deepEqual(fromCheckoutClient.reachableDataStores, []);
  assert.equal(fromCheckoutClient.riskLevel, 'LOW');
});

test('7. PCI-DSS and HIPAA compliance modes enforce Cloud Armor WAF, Cloud KMS HSM, Audit Logs & Regional HA DBs', () => {
  const web = createArchitectureFromSpec(getGcpTemplateById('gcp-global-web'));
  const pciBefore = evaluateSecurityPosture(web, 'PCI_DSS');

  assert.equal(pciBefore.grade, 'F');
  const pciTitles = pciBefore.findings.filter((f) => f.category === 'PCI_DSS').map((f) => f.title);
  assert.equal(pciTitles.length, 4, `Expected all 4 PCI_DSS safeguards flagged, got: ${pciTitles.join(' | ')}`);

  const sqlNode = web.nodes.find((n) => n.id === 'sql');
  assert.equal(sqlNode.securityStatus, 'violation');

  // HIPAA enforces the same technical safeguards on relational ePHI databases
  const hipaaBefore = evaluateSecurityPosture(web, 'HIPAA');
  assert.equal(hipaaBefore.findings.filter((f) => f.category === 'HIPAA').length, 4);
});

test('8. autoHardenSecurityPosture remediates gcp-ddos-edge, gcp-global-web & gcp-fintech-saga to score >= 90 (Grade A)', () => {
  for (const presetId of ['gcp-ddos-edge', 'gcp-global-web', 'gcp-fintech-saga']) {
    const arch = createArchitectureFromSpec(getGcpTemplateById(presetId));
    const before = evaluateSecurityPosture(arch, 'GENERAL');
    assert.ok(before.securityScore < 65, `Expected pre-hardened ${presetId} < 65, got ${before.securityScore}`);

    const actions = autoHardenSecurityPosture(arch);
    assert.ok(actions.length >= 3, `Expected >= 3 remediation actions on ${presetId}, got ${actions.length}`);

    assert.ok(arch.nodes.some((n) => n.serviceId === 'cloud-armor'));
    assert.ok(arch.nodes.some((n) => n.serviceId === 'cloud-kms'));
    assert.ok(arch.nodes.some((n) => n.serviceId === 'cloud-monitoring'));

    const generalAfter = evaluateSecurityPosture(arch, 'GENERAL');
    assert.ok(
      generalAfter.securityScore >= 90,
      `Expected hardened ${presetId} GENERAL >= 90, got ${generalAfter.securityScore}`
    );
    assert.equal(generalAfter.grade, 'A');
    assert.equal(generalAfter.criticalCount, 0);
    assert.equal(generalAfter.highCount, 0);

    const pciAfter = evaluateSecurityPosture(arch, 'PCI_DSS');
    assert.ok(
      pciAfter.securityScore >= 90,
      `Expected hardened ${presetId} PCI_DSS >= 90, got ${pciAfter.securityScore}`
    );
    assert.equal(pciAfter.grade, 'A');

    // Verify idempotency on second invocation
    const nodeCountAfterFirst = arch.nodes.length;
    const secondActions = autoHardenSecurityPosture(arch);
    assert.equal(secondActions.length, 0);
    assert.equal(arch.nodes.length, nodeCountAfterFirst);
  }
});

test('9. Hardened gcp-ddos-edge integrates cleanly with stepGcpPhysics to scrub volumetric L7 botnet traffic', () => {
  const ddosArch = createArchitectureFromSpec(getGcpTemplateById('gcp-ddos-edge'));
  autoHardenSecurityPosture(ddosArch);

  for (let i = 0; i < 120; i++) {
    stepGcpPhysics(ddosArch, 0.05);
  }

  assert.ok(
    ddosArch.telemetry.blockedDdosRps > 5000,
    `Expected > 5000 RPS DDoS scrubbed by spliced Cloud Armor, got ${ddosArch.telemetry.blockedDdosRps}`
  );
  assert.ok(
    ddosArch.telemetry.goodputPct >= 95,
    `Expected >= 95% clean goodput after hardening, got ${ddosArch.telemetry.goodputPct}`
  );
});

test('10. security-posture.js obeys single-file bundler constraints (zero external URLs, SEC_/_sec scoping, flat-scope compile)', () => {
  const secPath = path.join(SRC_DIR, 'security-posture.js');
  const raw = fs.readFileSync(secPath, 'utf8');

  // 1. Zero literal http:// or https:// strings anywhere in file (including comments)
  const urlMatches = raw.match(/https?:\/\/[^\s"'<>]+/gi);
  assert.equal(urlMatches, null, `Forbidden external URLs found: ${urlMatches}`);

  // 2. Verify all non-exported top-level const/let/var/function declarations use SEC_ or _sec prefix
  const topLevelDeclRegex = /^(const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/gm;
  let match;
  while ((match = topLevelDeclRegex.exec(raw)) !== null) {
    const ident = match[2];
    assert.ok(
      ident.startsWith('SEC_') || ident.startsWith('_sec'),
      `Private top-level identifier "${ident}" must start with SEC_ or _sec`
    );
  }

  // 3. Verify flat-scope concatenation with core modules compiles under new Function()
  const stripModuleSyntax = (code, filename) => {
    let out = code.replace(/^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"];\s*$/gm, '');
    out = out.replace(/^\s*export\s*\{[^}]*\};\s*$/gm, '');
    out = out.replace(/^export\s+(?=(const|let|var|function|class)\b)/gm, '');
    return `// ===== ${filename} =====\n${out.trim()}\n`;
  };

  const modulesToCheck = [
    'constants.js',
    'gcp-catalog.js',
    'diagram-state.js',
    'hydro-solver.js',
    'finops-roi.js',
    'presets.js',
    'security-posture.js',
  ];
  const combined = modulesToCheck
    .map((f) => stripModuleSyntax(fs.readFileSync(path.join(SRC_DIR, f), 'utf8'), f))
    .join('\n');
  const wrapped = `(() => {\n'use strict';\n\n${combined}\n})();\n`;

  assert.doesNotThrow(() => new Function(wrapped));
});

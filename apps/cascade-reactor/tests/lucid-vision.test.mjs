import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

import { GCP_REGIONS } from '../src/constants.js';
import { GCP_SERVICE_MAP } from '../src/gcp-catalog.js';
import { createArchitectureFromSpec } from '../src/diagram-state.js';
import { stepGcpPhysics } from '../src/hydro-solver.js';
import { evaluateGcpFinOps } from '../src/finops-roi.js';
import { generateGcpDiagramSvg } from '../src/compose-io.js';
import { getGcpTemplateById } from '../src/presets.js';

import {
  matchTextToGcpServiceId,
  matchTextToGcpRegionCode,
  parseLucidPdfBytes,
  parseLucidSvgText,
  analyzeRasterDiagramImageData,
  generateSampleLucidRasterImageData,
  generateSampleLucidPdfBytes,
  importLucidDiagramFile,
} from '../src/lucid-vision-importer.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function settlePhysics(arch, seconds = 4.0, dt = 0.05) {
  const steps = Math.round(seconds / dt);
  for (let i = 0; i < steps; i++) {
    stepGcpPhysics(arch, dt);
  }
  return arch.telemetry;
}

test('1. matchTextToGcpServiceId maps 44+ real Lucidchart GCP labels & synonyms to exact GCP_SERVICE_MAP IDs', () => {
  const cases = [
    ['Cloud Run', 'cloud-run'],
    ['GKE', 'gke-autopilot'],
    ['Kubernetes', 'gke-autopilot'],
    ['Compute Engine', 'compute-engine'],
    ['VM', 'compute-engine'],
    ['MIG', 'compute-engine'],
    ['Global Load Balancer', 'cloud-load-balancing'],
    ['ALB/XLB', 'cloud-load-balancing'],
    ['Regional NLB', 'regional-nlb'],
    ['Cloud CDN', 'cloud-cdn'],
    ['Cloud Armor', 'cloud-armor'],
    ['WAF', 'cloud-armor'],
    ['IAP', 'cloud-iap'],
    ['Apigee', 'apigee-gateway'],
    ['API Gateway', 'apigee-gateway'],
    ['Cloud DNS', 'cloud-dns'],
    ['Memorystore', 'memorystore-redis'],
    ['Redis', 'memorystore-redis'],
    ['Valkey', 'memorystore-redis'],
    ['Pub/Sub', 'pubsub'],
    ['Kafka', 'pubsub'],
    ['Cloud Tasks', 'cloud-tasks'],
    ['Eventarc', 'eventarc'],
    ['Cloud Workflows', 'workflows'],
    ['Cloud SQL', 'cloud-sql'],
    ['PostgreSQL', 'cloud-sql'],
    ['MySQL', 'cloud-sql'],
    ['AlloyDB', 'alloydb'],
    ['Cloud Spanner', 'cloud-spanner'],
    ['Firestore', 'firestore'],
    ['Bigtable', 'bigtable'],
    ['Cloud Storage', 'cloud-storage'],
    ['GCS', 'cloud-storage'],
    ['S3/Bucket', 'cloud-storage'],
    ['BigQuery', 'bigquery'],
    ['Dataflow', 'dataflow'],
    ['Dataproc', 'dataproc'],
    ['Vertex AI', 'vertex-ai'],
    ['Gemini', 'vertex-ai'],
    ['TPU', 'gke-tpu-vllm'],
    ['GPU', 'gke-tpu-vllm'],
    ['KMS', 'cloud-kms'],
    ['Secret Manager', 'secret-manager'],
    ['Users', 'end-users-web'],
    ['Clients', 'end-users-web'],
    ['Mobile', 'end-users-web'],
    ['IoT', 'iot-telemetry'],
    ['Interconnect', 'cloud-interconnect'],
    ['Cloud NAT', 'cloud-nat'],
    ['Cloud Run Functions', 'cloud-functions'],
    ['App Engine', 'app-engine'],
  ];

  for (const [label, expectedId] of cases) {
    const actual = matchTextToGcpServiceId(label);
    assert.ok(GCP_SERVICE_MAP[expectedId], `Catalog must contain ${expectedId}`);
    assert.equal(actual, expectedId, `Expected "${label}" -> "${expectedId}", got "${actual}"`);
  }

  // Noise / pure telemetry strings must return null
  assert.equal(matchTextToGcpServiceId('2400 RPS'), null);
  assert.equal(matchTextToGcpServiceId('14.2 ms'), null);
  assert.equal(matchTextToGcpServiceId(''), null);
});

test('2. matchTextToGcpRegionCode maps 16+ GCP region codes, cities & hybrid DC labels to exact GCP_REGIONS keys', () => {
  const regionCases = [
    ['us-central1', 'us-central1'],
    ['Iowa', 'us-central1'],
    ['europe-west1', 'europe-west1'],
    ['Belgium', 'europe-west1'],
    ['Frankfurt', 'europe-west3'],
    ['europe-west3', 'europe-west3'],
    ['Netherlands', 'europe-west4'],
    ['Singapore', 'asia-southeast1'],
    ['asia-southeast1', 'asia-southeast1'],
    ['Virginia', 'us-east4'],
    ['N. Virginia (us-east4)', 'us-east4'],
    ['S. Carolina', 'us-east1'],
    ['Oregon', 'us-west1'],
    ['Tokyo', 'asia-northeast1'],
    ['Sydney', 'australia-southeast1'],
    ['Mumbai', 'asia-south1'],
    ['Doha', 'me-central1'],
    ['São Paulo', 'southamerica-east1'],
    ['On-Prem', 'on-prem'],
    ['On-Premises Data Center', 'on-prem'],
  ];

  for (const [label, expectedCode] of regionCases) {
    const actual = matchTextToGcpRegionCode(label);
    assert.ok(GCP_REGIONS[expectedCode], `GCP_REGIONS must contain ${expectedCode}`);
    assert.equal(actual, expectedCode, `Expected "${label}" -> "${expectedCode}", got "${actual}"`);
  }

  assert.equal(matchTextToGcpRegionCode('Checkout Microservice'), null);
});

test('3. generateSampleLucidPdfBytes() -> parseLucidPdfBytes() reconstructs regions, >= 6 GCP nodes, and wires into a live RPS-pumping arch', async () => {
  const pdfBytes = generateSampleLucidPdfBytes();
  assert.ok(pdfBytes instanceof Uint8Array);
  assert.ok(pdfBytes.length > 400);
  assert.equal(String.fromCharCode(pdfBytes[0], pdfBytes[1], pdfBytes[2], pdfBytes[3]), '%PDF');

  const report = await parseLucidPdfBytes(pdfBytes);
  assert.equal(report.sourceFormat, 'pdf');
  assert.equal(report.embeddedJpegBytes, null);
  assert.ok(report.confidence >= 0.85);

  assert.equal(report.detectedRegions.length, 2);
  const regCodes = report.detectedRegions.map((r) => r.regionCode).sort();
  assert.deepEqual(regCodes, ['europe-west1', 'us-central1']);

  assert.ok(report.detectedNodes.length >= 6, `Expected >= 6 nodes, got ${report.detectedNodes.length}`);
  const serviceIds = new Set(report.detectedNodes.map((n) => n.serviceId));
  assert.ok(serviceIds.has('end-users-web'));
  assert.ok(serviceIds.has('cloud-armor'));
  assert.ok(serviceIds.has('cloud-load-balancing'));
  assert.ok(serviceIds.has('cloud-run'));
  assert.ok(serviceIds.has('gke-autopilot'));
  assert.ok(serviceIds.has('cloud-spanner'));

  // All 6 vector connectors should be directly extracted from PDF `m`/`l` paths (not inferred)
  assert.ok(report.detectedEdges.length >= 6);
  assert.ok(report.detectedEdges.every((e) => e.inferred === false));

  // Verify live architecture physics pumps real traffic end-to-end
  const arch = createArchitectureFromSpec(report.spec);
  const runNode = arch.nodes.find((n) => n.serviceId === 'cloud-run');
  const gkeNode = arch.nodes.find((n) => n.serviceId === 'gke-autopilot');
  assert.equal(runNode.region, 'us-central1');
  assert.equal(gkeNode.region, 'europe-west1');

  const telemetry = settlePhysics(arch, 4.0);
  assert.ok(telemetry.cleanDemandRps >= 1500, `Expected live demand >= 1500 RPS, got ${telemetry.cleanDemandRps}`);
  assert.ok(telemetry.goodputRps >= 1200, `Expected live goodput >= 1200 RPS, got ${telemetry.goodputRps}`);
  const spannerNode = arch.nodes.find((n) => n.serviceId === 'cloud-spanner');
  assert.ok(spannerNode.cleanInflowRps > 800, `Expected Spanner inflow > 800 RPS, got ${spannerNode.cleanInflowRps}`);
});

test('4. parseLucidPdfBytes() decompresses /FlateDecode zlib and raw-deflate streams + UTF-16BE hex strings', async () => {
  // Build a content stream using Tm coordinates AND UTF-16BE hex string <FEFF...> + 2-byte glyph <00xx...>
  const toUtf16Hex = (s, withBom = true) => {
    let hex = withBom ? 'FEFF' : '';
    for (let i = 0; i < s.length; i++) {
      hex += s.charCodeAt(i).toString(16).padStart(4, '0').toUpperCase();
    }
    return `<${hex}>`;
  };

  const content = [
    '0.91 0.95 0.99 rg 220 120 520 320 re B',
    `BT /F1 13 Tf 1 0 0 1 240 410 Tm ${toUtf16Hex('Oregon (us-west1)', true)} Tj ET`,
    '1 1 1 rg 40 240 120 60 re B',
    'BT /F1 12 Tf 1 0 0 1 55 268 Tm (Mobile Clients) Tj ET',
    '1 1 1 rg 260 240 130 60 re B',
    `BT /F1 12 Tf 1 0 0 1 275 268 Tm ${toUtf16Hex('Apigee Gateway', false)} Tj ET`,
    '1 1 1 rg 430 240 130 60 re B',
    'BT /F1 12 Tf 1 0 0 1 445 268 Tm (Vertex AI Gemini) Tj ET',
    '1 1 1 rg 600 240 120 60 re B',
    'BT /F1 12 Tf 1 0 0 1 618 268 Tm (BigQuery) Tj ET',
    '160 270 m 260 270 l S',
    '390 270 m 430 270 l S',
    '560 270 m 600 270 l S',
  ].join('\n');

  for (const mode of ['zlib', 'raw']) {
    const compressed =
      mode === 'zlib'
        ? zlib.deflateSync(Buffer.from(content, 'latin1'))
        : zlib.deflateRawSync(Buffer.from(content, 'latin1'));

    const header = Buffer.from(
      `%PDF-1.4\n1 0 obj\n<< /Type /Page /MediaBox [0 0 840 540] >>\nendobj\n2 0 obj\n<< /Filter /FlateDecode /Length ${compressed.length} >>\nstream\r\n`,
      'latin1'
    );
    const footer = Buffer.from('\r\nendstream\nendobj\n%%EOF\n', 'latin1');
    const pdfBuf = new Uint8Array(Buffer.concat([header, compressed, footer]));

    const report = await parseLucidPdfBytes(pdfBuf);
    assert.equal(report.detectedRegions.length, 1, `Mode ${mode} should find 1 region`);
    assert.equal(report.detectedRegions[0].regionCode, 'us-west1');
    assert.equal(report.detectedNodes.length, 4, `Mode ${mode} should find 4 nodes`);
    const ids = report.detectedNodes.map((n) => n.serviceId);
    assert.deepEqual(ids, ['end-users-web', 'apigee-gateway', 'vertex-ai', 'bigquery']);
    assert.equal(report.detectedEdges.length, 3);
  }
});

test('5. parseLucidPdfBytes() extracts embedded /DCTDecode JPEG bytes & importLucidDiagramFile falls back to raster CV', async () => {
  const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
  const head = Buffer.from(
    `%PDF-1.4\n1 0 obj\n<< /Type /XObject /Subtype /Image /Width 960 /Height 560 /Filter /DCTDecode /Length ${fakeJpeg.length} >>\nstream\n`,
    'latin1'
  );
  const tail = Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1');
  const imageOnlyPdf = new Uint8Array(Buffer.concat([head, Buffer.from(fakeJpeg), tail]));

  const pdfReport = await parseLucidPdfBytes(imageOnlyPdf);
  assert.equal(pdfReport.detectedNodes.length, 0);
  assert.ok(pdfReport.embeddedJpegBytes instanceof Uint8Array);
  assert.equal(pdfReport.embeddedJpegBytes[0], 0xff);
  assert.equal(pdfReport.embeddedJpegBytes[1], 0xd8);
  assert.equal(pdfReport.embeddedJpegBytes.length, fakeJpeg.length);

  // Verify importLucidDiagramFile routes embeddedJpegBytes into decodeImageBytes -> analyzeRasterDiagramImageData
  const pdfBlob = new Blob([imageOnlyPdf], { type: 'application/pdf' });
  const { arch, report } = await importLucidDiagramFile(pdfBlob, {
    filename: 'scanned-lucid.pdf',
    decodeImageBytes: async (jpegBytes) => {
      assert.equal(jpegBytes[0], 0xff);
      return generateSampleLucidRasterImageData('web-ha');
    },
  });
  assert.equal(report.sourceFormat, 'pdf');
  assert.ok(arch.nodes.length >= 6);
  assert.ok(arch.regions.length >= 2);
});

test('6. parseLucidSvgText() parses Lucidchart / draw.io grouped <g transform> SVG with <rect>, <tspan>, <line> & <path>', () => {
  const xmlns = 'http' + '://www.w3.org/2000/svg';
  const lucidSvg = `<?xml version="1.0" encoding="UTF-8"?>
  <svg xmlns="${xmlns}" viewBox="0 0 1100 620">
    <g transform="translate(360, 80)">
      <rect x="0" y="0" width="660" height="440" fill="#eef9f1" stroke="#34a853" stroke-dasharray="6 4"/>
      <text x="18" y="28"><tspan>Frankfurt (europe-west3)</tspan></text>
    </g>
    <g transform="translate(60, 260)">
      <rect x="0" y="0" width="130" height="64" fill="#ffffff" stroke="#5f6368"/>
      <text x="16" y="36">IoT</text>
    </g>
    <g transform="translate(220, 260)">
      <rect x="0" y="0" width="120" height="64" fill="#ffffff" stroke="#4285f4"/>
      <text x="14" y="36">Pub/Sub</text>
    </g>
    <g transform="translate(420, 260)">
      <rect x="0" y="0" width="140" height="64" fill="#ffffff" stroke="#34a853"/>
      <text x="16" y="36"><tspan x="16" dy="0">Cloud</tspan><tspan x="16" dy="16">Dataflow</tspan></text>
    </g>
    <g transform="translate(640, 160)">
      <rect x="0" y="0" width="140" height="64" fill="#ffffff" stroke="#34a853"/>
      <text x="18" y="36">BigQuery</text>
    </g>
    <g transform="translate(640, 360)">
      <rect x="0" y="0" width="140" height="64" fill="#ffffff" stroke="#4285f4"/>
      <text x="18" y="36">S3/Bucket</text>
    </g>
    <line x1="190" y1="292" x2="220" y2="292" stroke="#1a73e8" stroke-width="2"/>
    <path d="M 340 292 L 420 292" stroke="#1a73e8" fill="none"/>
    <path d="M 560 282 L 600 282 L 600 192 L 640 192" stroke="#1a73e8" fill="none"/>
    <path d="M 560 302 L 600 302 L 600 392 L 640 392" stroke="#1a73e8" fill="none"/>
  </svg>`;

  const report = parseLucidSvgText(lucidSvg);
  assert.equal(report.sourceFormat, 'svg');
  assert.equal(report.detectedRegions.length, 1);
  assert.equal(report.detectedRegions[0].regionCode, 'europe-west3');

  assert.equal(report.detectedNodes.length, 5);
  const svcSet = new Set(report.detectedNodes.map((n) => n.serviceId));
  assert.ok(svcSet.has('iot-telemetry'));
  assert.ok(svcSet.has('pubsub'));
  assert.ok(svcSet.has('dataflow'));
  assert.ok(svcSet.has('bigquery'));
  assert.ok(svcSet.has('cloud-storage'));
  assert.equal(report.detectedEdges.length, 4);

  const arch = createArchitectureFromSpec(report.spec);
  const tel = settlePhysics(arch, 3.0);
  assert.ok(tel.cleanDemandRps > 2000);
  assert.ok(tel.goodputRps > 1500);
});

test('7. parseLucidSvgText() round-trips Cascade Reactor exported generateGcpDiagramSvg() without banner/telemetry noise', () => {
  const tpl = getGcpTemplateById('gcp-global-web');
  const origArch = createArchitectureFromSpec(tpl);
  settlePhysics(origArch, 2.0);
  const finops = evaluateGcpFinOps(origArch);
  const exportedSvg = generateGcpDiagramSvg(origArch, finops);

  const reimported = parseLucidSvgText(exportedSvg);
  assert.equal(reimported.detectedRegions.length, 1);
  assert.equal(reimported.detectedRegions[0].regionCode, 'us-central1');
  assert.equal(reimported.detectedNodes.length, origArch.nodes.length);
  assert.equal(reimported.detectedEdges.length, origArch.edges.length);
});

test('8. generateSampleLucidRasterImageData("web-ha") -> analyzeRasterDiagramImageData() detects pastel regions, >= 6 GCP boxes & pixel-traced wires', () => {
  const imgData = generateSampleLucidRasterImageData('web-ha');
  assert.equal(imgData.width, 960);
  assert.equal(imgData.height, 560);
  assert.equal(imgData.data.length, 960 * 560 * 4);

  const report = analyzeRasterDiagramImageData(imgData);
  assert.equal(report.sourceFormat, 'raster');
  assert.ok(report.confidence >= 0.85);

  // Must detect both pastel blue (us-central1) and pastel green (europe-west1) swimlanes
  assert.equal(report.detectedRegions.length, 2);
  const regionCodes = report.detectedRegions.map((r) => r.regionCode).sort();
  assert.deepEqual(regionCodes, ['europe-west1', 'us-central1']);

  // Must detect all 7 distinct card boxes without merging wire-connected cards
  assert.equal(report.detectedNodes.length, 7);
  const detectedServices = new Set(report.detectedNodes.map((n) => n.serviceId));
  assert.ok(detectedServices.has('end-users-web'), 'Should classify leftmost dark/slate source');
  assert.ok(detectedServices.has('cloud-armor'), 'Should classify red ingress WAF shield');
  assert.ok(detectedServices.has('cloud-load-balancing'), 'Should classify fan-out entry LB hub');
  assert.ok(detectedServices.has('cloud-run'), 'Should classify US compute card');
  assert.ok(detectedServices.has('gke-autopilot'), 'Should classify EU compute card');
  assert.ok(detectedServices.has('cloud-spanner'), 'Should classify multi-region right-tier DB');
  assert.ok(detectedServices.has('bigquery'), 'Should classify green right-tier analytics sink');

  // Verify world-space coordinate mapping bounds (`x: 100..1020`, `y: 140..520` envelope)
  for (const n of report.detectedNodes) {
    assert.ok(n.x >= 95 && n.x <= 1030, `Node x=${n.x} out of world bounds`);
    assert.ok(n.y >= 130 && n.y <= 535, `Node y=${n.y} out of world bounds`);
  }

  // Verify pixel-walk wire tracer found real non-inferred connector edges across T-junctions & region borders
  const tracedOnly = report.detectedEdges.filter((e) => !e.inferred);
  assert.ok(tracedOnly.length >= 6, `Expected >= 6 pixel-traced wires, got ${tracedOnly.length}`);

  // Verify reconstructed spec produces a live playable architecture pumping real RPS
  const arch = createArchitectureFromSpec(report.spec);
  const tel = settlePhysics(arch, 4.0);
  assert.ok(tel.cleanDemandRps >= 1500);
  assert.ok(tel.goodputRps >= 1200);
});

test('9. analyzeRasterDiagramImageData() classifies GenAI RAG amber swimlane + Vertex AI yellow card & supports Dark-Mode screenshots', () => {
  const ragImg = generateSampleLucidRasterImageData('genai-rag');
  const ragReport = analyzeRasterDiagramImageData(ragImg, { filenameHint: 'vertex-rag-pipeline.png' });

  assert.equal(ragReport.detectedRegions.length, 1);
  assert.equal(ragReport.detectedRegions[0].regionCode, 'asia-southeast1');
  assert.equal(ragReport.detectedNodes.length, 7);
  const ragServices = new Set(ragReport.detectedNodes.map((n) => n.serviceId));
  assert.ok(ragServices.has('vertex-ai'), 'Yellow/amber icon must classify as vertex-ai');
  assert.ok(ragServices.has('bigquery'), 'Green right-tier icon must classify as bigquery');
  assert.ok(ragServices.has('memorystore-redis') || ragServices.has('pubsub'));

  // Test Dark-Mode canvas (`#16181D` perimeter background) with 4 colored boxes + bright connector lines
  const W = 640;
  const H = 360;
  const darkData = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    darkData[i * 4] = 22;
    darkData[i * 4 + 1] = 24;
    darkData[i * 4 + 2] = 29;
    darkData[i * 4 + 3] = 255;
  }
  const fillBox = (x0, y0, w, h, [r, g, b]) => {
    for (let y = y0; y < y0 + h; y++) {
      for (let x = x0; x < x0 + w; x++) {
        const o = (y * W + x) * 4;
        darkData[o] = r;
        darkData[o + 1] = g;
        darkData[o + 2] = b;
      }
    }
  };
  fillBox(40, 150, 76, 50, [66, 133, 244]);   // Source / Entry
  fillBox(190, 150, 76, 50, [234, 67, 53]);   // Cloud Armor (Red)
  fillBox(350, 150, 76, 50, [66, 133, 244]);  // Cloud Run (Blue)
  fillBox(510, 150, 76, 50, [249, 171, 0]);   // Vertex AI (Amber)
  fillBox(116, 174, 74, 3, [140, 180, 255]);
  fillBox(266, 174, 84, 3, [140, 180, 255]);
  fillBox(426, 174, 84, 3, [140, 180, 255]);

  const darkReport = analyzeRasterDiagramImageData({ width: W, height: H, data: darkData });
  assert.equal(darkReport.detectedNodes.length, 4);
  assert.equal(darkReport.detectedEdges.filter((e) => !e.inferred).length, 3);
  const darkSvcs = new Set(darkReport.detectedNodes.map((n) => n.serviceId));
  assert.ok(darkSvcs.has('cloud-armor'));
  assert.ok(darkSvcs.has('vertex-ai'));
});

test('10. importLucidDiagramFile() dispatches PDF Blob, SVG Blob, PNG with tEXt metadata & direct ImageData', async () => {
  // 1. PDF Blob
  const pdfBlob = new Blob([generateSampleLucidPdfBytes()], { type: 'application/pdf' });
  const pdfRes = await importLucidDiagramFile(pdfBlob);
  assert.equal(pdfRes.report.sourceFormat, 'pdf');
  assert.ok(pdfRes.arch.nodes.length >= 6);

  // 2. SVG Blob
  const xmlns = 'http' + '://www.w3.org/2000/svg';
  const miniSvg = `<svg xmlns="${xmlns}" viewBox="0 0 800 400">
    <rect x="50" y="160" width="120" height="60" fill="#fff" stroke="#333"/>
    <text x="65" y="195">Users</text>
    <rect x="280" y="160" width="120" height="60" fill="#fff" stroke="#333"/>
    <text x="295" y="195">Cloud Run</text>
    <rect x="520" y="160" width="120" height="60" fill="#fff" stroke="#333"/>
    <text x="535" y="195">AlloyDB</text>
    <line x1="170" y1="190" x2="280" y2="190" stroke="#1a73e8"/>
    <line x1="400" y1="190" x2="520" y2="190" stroke="#1a73e8"/>
  </svg>`;
  const svgBlob = new Blob([miniSvg], { type: 'image/svg+xml' });
  const svgRes = await importLucidDiagramFile(svgBlob);
  assert.equal(svgRes.report.sourceFormat, 'svg');
  assert.deepEqual(
    svgRes.arch.nodes.map((n) => n.serviceId),
    ['end-users-web', 'cloud-run', 'alloydb']
  );

  // 3. PNG bytes carrying a PNG `tEXt` chunk with explicit Lucidchart service labels
  const pngSig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const textPayload = Buffer.from('Comment\0Users, IAP, Cloud Run, Cloud Run, AlloyDB, Cloud Spanner, BigQuery', 'latin1');
  const chunkHeader = Buffer.alloc(8);
  chunkHeader.writeUInt32BE(textPayload.length, 0);
  chunkHeader.write('tEXt', 4, 'ascii');
  const crcDummy = Buffer.alloc(4);
  const iend = Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
  const fakePngWithMeta = new Uint8Array(Buffer.concat([Buffer.from(pngSig), chunkHeader, textPayload, crcDummy, iend]));

  const pngBlob = new Blob([fakePngWithMeta], { type: 'image/png' });
  const pngRes = await importLucidDiagramFile(pngBlob, {
    filename: 'zero-trust.png',
    decodeImageBytes: async () => generateSampleLucidRasterImageData('web-ha'),
  });
  assert.equal(pngRes.report.sourceFormat, 'raster');
  assert.ok(pngRes.arch.nodes.some((n) => n.serviceId === 'cloud-iap'), 'PNG tEXt metadata hint should map IAP');
  assert.ok(pngRes.arch.nodes.some((n) => n.serviceId === 'alloydb'), 'PNG tEXt metadata hint should map AlloyDB');
});

test('11. Bundler safety: lucid-vision-importer.js has zero external URLs and compiles cleanly in flat build.mjs scope', () => {
  const srcDir = path.join(__dirname, '..', 'src');
  const importerCode = fs.readFileSync(path.join(srcDir, 'lucid-vision-importer.js'), 'utf8');

  // Constraint 2: ZERO literal http:// or https:// strings anywhere in file (including comments)
  const urlMatches = importerCode.match(/https?:\/\/[^\s"'<>]+/g);
  assert.equal(urlMatches, null, `Forbidden external URL string found: ${urlMatches}`);

  // Constraint 1: Exact `build.mjs` stripModuleSyntax concatenation across core modules + lucid-vision-importer.js
  const stripModuleSyntax = (code, filename) => {
    let out = code.replace(/^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"];\s*$/gm, '');
    out = out.replace(/^\s*export\s*\{[^}]*\};\s*$/gm, '');
    out = out.replace(/^export\s+(?=(const|let|var|function|class)\b)/gm, '');
    return `// ===== ${filename} =====\n${out.trim()}\n`;
  };

  const filesToBundle = [
    'constants.js',
    'gcp-catalog.js',
    'diagram-state.js',
    'hydro-solver.js',
    'finops-roi.js',
    'presets.js',
    'challenges.js',
    'sonification.js',
    'compose-io.js',
    'lucid-vision-importer.js',
    'renderer.js',
  ];

  const combined = filesToBundle
    .map((f) => stripModuleSyntax(fs.readFileSync(path.join(srcDir, f), 'utf8'), f))
    .join('\n');
  const bundledJs = `(() => {\n'use strict';\n\n${combined}\n})();\n`;

  // Must compile with zero SyntaxError or duplicate `const`/`function`/`class` collisions!
  // eslint-disable-next-line no-new-func
  assert.doesNotThrow(() => new Function(bundledJs));
});

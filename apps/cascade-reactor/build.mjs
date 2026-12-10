#!/usr/bin/env node
/**
 * Zero-dependency single-file bundler for Cascade Reactor (GCP Edition).
 * Produces 100% offline, self-contained HTML bundles at:
 *   apps/cascade-reactor/dist/index.html
 *   apps/cascade-reactor/dist/cascade-reactor.html
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const SRC_DIR = path.join(__dirname, 'src');
const DIST_DIR = path.join(__dirname, 'dist');

const MODULE_ORDER = [
  'constants.js',
  'gcp-catalog.js',
  'diagram-state.js',
  'chaos-engine.js',
  'hydro-solver.js',
  'finops-roi.js',
  'data-volume-engine.js',
  'security-posture.js',
  'genai-token-engine.js',
  'lucid-vision-importer.js',
  'presets.js',
  'challenges.js',
  'sonification.js',
  'compose-io.js',
  'guide-tour.js',
  'renderer.js',
  'app.js',
];

function stripModuleSyntax(code, filename) {
  let out = code.replace(/^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"];\s*$/gm, '');
  out = out.replace(/^\s*export\s*\{[^}]*\};\s*$/gm, '');
  out = out.replace(/^export\s+(?=(async\s+function|const|let|var|function|class)\b)/gm, '');
  return `// ===== ${filename} =====\n${out.trim()}\n`;
}

function build() {
  fs.mkdirSync(DIST_DIR, { recursive: true });

  const htmlTemplate = fs.readFileSync(path.join(SRC_DIR, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(SRC_DIR, 'styles.css'), 'utf8');

  const bundledModules = MODULE_ORDER.map((file) => {
    const raw = fs.readFileSync(path.join(SRC_DIR, file), 'utf8');
    return stripModuleSyntax(raw, file);
  }).join('\n');

  const bundledJs = `(() => {\n'use strict';\n\n${bundledModules}\n})();\n`;

  try {
    // eslint-disable-next-line no-new-func
    new Function(bundledJs);
  } catch (err) {
    console.error('[cascade-reactor build] Bundled JS syntax check failed:', err);
    process.exit(1);
  }

  const outputHtml = htmlTemplate
    .replace(
      /<link\s+rel="stylesheet"\s+href="\.\/styles\.css"\s*\/?>/,
      () => `<style>\n${css}\n  </style>`
    )
    .replace(
      /<script\s+type="module"\s+src="\.\/app\.js"><\/script>/,
      () => `<script>\n${bundledJs}  </script>`
    );

  const externalMatches = outputHtml.match(/https?:\/\/[^\s"'<>]+/g);
  if (externalMatches && externalMatches.length > 0) {
    console.error('[cascade-reactor build] External URLs found in offline bundle:', externalMatches);
    process.exit(1);
  }

  const outIndex = path.join(DIST_DIR, 'index.html');
  const outNamed = path.join(DIST_DIR, 'cascade-reactor.html');
  fs.writeFileSync(outIndex, outputHtml, 'utf8');
  fs.writeFileSync(outNamed, outputHtml, 'utf8');

  const sizeKb = (Buffer.byteLength(outputHtml, 'utf8') / 1024).toFixed(1);
  console.log(`[cascade-reactor build] Success: ${outIndex} (${sizeKb} KB, 0 external requests)`);
}

build();

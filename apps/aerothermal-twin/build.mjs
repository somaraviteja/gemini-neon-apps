#!/usr/bin/env node
/**
 * Zero-dependency single-file bundler for AeroThermal Twin.
 * Produces a 100% offline, self-contained HTML application at:
 *   /home/antigravity/studios/aerothermal-twin/dist/aerothermal-twin.html
 * Runs cleanly via both file:// and HTTP with ZERO external requests.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const SRC_DIR = path.join(__dirname, 'src');
const DIST_DIR = path.join(__dirname, 'dist');
const OUT_FILE = path.join(DIST_DIR, 'aerothermal-twin.html');

const MODULE_ORDER = [
  'constants.js',
  'solar.js',
  'humidity.js',
  'plumes.js',
  'airquality.js',
  'lbm-webgl.js',
  'lbm.js',
  'presets.js',
  'routing.js',
  'economics.js',
  'challenges.js',
  'diurnal.js',
  'blueprint-io.js',
  'slice.js',
  'renderer.js',
  'poster-export.js',
  'app.js',
];

function stripModuleSyntax(code, filename) {
  // Remove multi-line and single-line local ES import statements
  let out = code.replace(/^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"];\s*$/gm, '');
  // Strip leading `export ` keyword on declarations
  out = out.replace(/^export\s+(?=(const|let|var|function|class)\b)/gm, '');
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

  // Syntax-verify bundled JS before emitting HTML
  try {
    // eslint-disable-next-line no-new-func
    new Function(bundledJs);
  } catch (err) {
    console.error('[build] Bundled JS syntax verification failed:', err);
    process.exit(1);
  }

  let outputHtml = htmlTemplate
    .replace(
      /<link\s+rel="stylesheet"\s+href="\.\/styles\.css"\s*\/?>/,
      () => `<style>\n${css}\n  </style>`
    )
    .replace(
      /<script\s+type="module"\s+src="\.\/app\.js"><\/script>/,
      () => `<script>\n${bundledJs}  </script>`
    );

  // Guard against accidental external network URLs
  const externalMatches = outputHtml.match(/https?:\/\/[^\s"'<>]+/g);
  if (externalMatches && externalMatches.length > 0) {
    console.error('[build] Error: external URLs found in offline bundle:', externalMatches);
    process.exit(1);
  }

  fs.writeFileSync(OUT_FILE, outputHtml, 'utf8');
  const sizeKb = (Buffer.byteLength(outputHtml, 'utf8') / 1024).toFixed(1);
  console.log(`[build] Success: ${OUT_FILE} (${sizeKb} KB, 0 external requests)`);
}

build();

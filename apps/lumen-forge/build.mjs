#!/usr/bin/env node
/**
 * LumenForge Offline Single-File Bundler
 *
 * Bundles index.html, styles.css, and all src/*.js ES modules into a single
 * self-contained HTML file at dist/lumen-forge.html with ZERO external requests.
 * Runs cleanly over file:// or any HTTP server.
 */

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const MODULE_ORDER = [
  'src/sellmeier.js',
  'src/coatings.js',
  'src/diffractive.js',
  'src/grin.js',
  'src/raytracer.js',
  'src/sensor.js',
  'src/skew-raytracer.js',
  'src/seidel.js',
  'src/diffraction-fft.js',
  'src/optimizer.js',
  'src/tolerance.js',
  'src/presets.js',
  'src/prescription-io.js',
  'src/caustics-webgl.js',
  'src/camera-sim.js',
  'src/renderer.js',
  'src/app.js',
];

function stripModuleSyntax(code, fileLabel) {
  // Remove local ES import lines (single or multi-line)
  let out = code.replace(/^\s*import\s+[\s\S]*?from\s+['"]\.\/[^'"]+['"];?\s*$/gm, '');
  // Convert exported declarations into local declarations
  out = out.replace(/^\s*export\s+(?=(const|let|var|function|class)\s)/gm, '');
  out = out.replace(/^\s*export\s+default\s+/gm, '');
  return `\n/* ═══ ${fileLabel} ═══ */\n${out.trim()}\n`;
}

function build() {
  const htmlPath = path.join(__dirname, 'index.html');
  const cssPath = path.join(__dirname, 'styles.css');
  const outDir = path.join(__dirname, 'dist');
  const outPath = path.join(outDir, 'lumen-forge.html');

  const html = fs.readFileSync(htmlPath, 'utf8');
  const css = fs.readFileSync(cssPath, 'utf8');

  const bundledParts = [];
  for (const rel of MODULE_ORDER) {
    const abs = path.join(__dirname, rel);
    const src = fs.readFileSync(abs, 'utf8');
    bundledParts.push(stripModuleSyntax(src, rel));
  }

  const combinedJS = `(() => {\n"use strict";\n${bundledParts.join('\n')}\n})();\n`;

  // Syntax-verify the bundled JavaScript before emitting HTML
  try {
    new vm.Script(combinedJS, { filename: 'lumen-forge.bundle.js' });
  } catch (err) {
    console.error('[build] Bundled JS syntax error:', err);
    process.exit(1);
  }

  // Inline CSS and JS into index.html
  let outputHtml = html
    .replace(
      /<link\s+rel="stylesheet"\s+href="\.\/styles\.css"\s*\/?>/,
      `<style>\n${css}\n  </style>`
    )
    .replace(
      /<script\s+type="module"\s+src="\.\/src\/app\.js"\s*><\/script>/,
      `<script>\n${combinedJS.replace(/<\/script>/gi, '<\\/script>')}\n  </script>`
    );

  // Verify zero external network references (http:// or https://)
  const externalMatches = outputHtml.match(/https?:\/\/[^\s"'<>]+/gi);
  if (externalMatches && externalMatches.length > 0) {
    console.error('[build] External URL detected in offline bundle:', externalMatches);
    process.exit(1);
  }

  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(outPath, outputHtml, 'utf8');

  const sizeKB = (Buffer.byteLength(outputHtml, 'utf8') / 1024).toFixed(1);
  console.log(`[build] OK -> ${outPath} (${sizeKB} KB, 0 external URLs)`);
}

build();

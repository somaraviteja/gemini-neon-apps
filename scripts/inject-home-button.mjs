#!/usr/bin/env node
/**
 * Injects a native-styled, zero-overflow "Home" button into a standalone
 * single-file app bundle so visitors can return to the main landing page (../).
 * Auto-hides when embedded inside an iframe (e.g., /showcase/), and auto-compacts
 * to an icon-only Home button if a dense topbar would otherwise clip any controls.
 */
import fs from 'node:fs';

const [,, srcPath, outPath] = process.argv;
if (!srcPath || !outPath) {
  console.error('Usage: node inject-home-button.mjs <src.html> <out.html>');
  process.exit(1);
}

const MARKER_START = '<!-- __SUITE_HOME_BTN_START__ -->';
const MARKER_END = '<!-- __SUITE_HOME_BTN_END__ -->';

const snippet = `${MARKER_START}
<style id="suite-home-btn-style">
  .suite-home-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    height: 28px;
    padding: 0 9px;
    margin-right: 4px;
    border-radius: 7px;
    border: 1px solid rgba(148, 163, 184, 0.28);
    background: rgba(15, 23, 42, 0.78);
    color: #e2e8f0;
    font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif;
    font-size: 11.5px;
    font-weight: 600;
    line-height: 1;
    letter-spacing: 0.01em;
    text-decoration: none;
    white-space: nowrap;
    flex-shrink: 0;
    cursor: pointer;
    transition: background-color 150ms ease, border-color 150ms ease, color 150ms ease, transform 120ms ease;
    box-sizing: border-box;
    z-index: 20;
  }
  .suite-home-btn:hover {
    background: rgba(56, 189, 248, 0.16);
    border-color: rgba(56, 189, 248, 0.65);
    color: #ffffff;
  }
  .suite-home-btn:active {
    transform: translateY(1px);
  }
  .suite-home-btn:focus-visible {
    outline: 2px solid #38bdf8;
    outline-offset: 2px;
  }
  .suite-home-btn svg {
    width: 13px;
    height: 13px;
    flex-shrink: 0;
    display: block;
  }
  .suite-home-btn.suite-home-btn--compact {
    padding: 0 7px;
    margin-right: 2px;
    gap: 0;
  }
  .suite-home-btn.suite-home-btn--compact .suite-home-label {
    display: none;
  }
  header.suite-home-tight {
    gap: 6px !important;
    padding-inline: 8px !important;
  }
  header.suite-home-tight .brand {
    gap: 5px !important;
  }
  header.suite-home-tight .preset-pills {
    gap: 3px !important;
  }
  header.suite-home-tight .preset-pills button,
  header.suite-home-tight .preset-pills .pill {
    padding-left: 5px !important;
    padding-right: 5px !important;
  }
  .suite-home-btn--floating {
    position: fixed;
    top: 10px;
    left: 10px;
    z-index: 9999;
    backdrop-filter: blur(10px);
    -webkit-backdrop-filter: blur(10px);
  }
  @media (max-width: 1380px) {
    .suite-home-btn {
      padding: 0 7px;
      margin-right: 2px;
      gap: 0;
    }
    .suite-home-btn .suite-home-label {
      display: none;
    }
  }
</style>
<script>
(() => {
  try {
    if (window.self !== window.top) return;
  } catch {
    return;
  }
  function fitHomeButton(link, header) {
    if (!header) return;
    link.classList.remove('suite-home-btn--compact');
    header.classList.remove('suite-home-tight');
    const checkOverflow = () => {
      if (header.scrollWidth > header.clientWidth + 1) return true;
      const strips = header.querySelectorAll('nav, .preset-pills, .preset-strip, .preset-bar, .topbar-right, .top-actions, .kpi-strip');
      for (const el of strips) {
        if (el.scrollWidth > el.clientWidth + 1) return true;
      }
      return false;
    };
    if (checkOverflow()) {
      link.classList.add('suite-home-btn--compact');
      if (checkOverflow()) {
        header.classList.add('suite-home-tight');
      }
    }
  }
  function mountHomeButton() {
    if (document.querySelector('.suite-home-btn')) return;
    const link = document.createElement('a');
    link.className = 'suite-home-btn';
    link.href = '../';
    link.title = 'Back to Gemini Neon Apps Home';
    link.setAttribute('aria-label', 'Back to Gemini Neon Apps Home');
    link.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<path d="M3 10.5L12 3l9 7.5"/>' +
        '<path d="M5 9.5V20a1 1 0 0 0 1 1h4.5v-6h3v6H18a1 1 0 0 0 1-1V9.5"/>' +
      '</svg>' +
      '<span class="suite-home-label">Home</span>';

    const header = document.querySelector('header');
    const brand = document.querySelector('header .brand');
    if (brand) {
      brand.insertBefore(link, brand.firstChild);
    } else if (header) {
      header.insertBefore(link, header.firstChild);
    } else {
      link.classList.add('suite-home-btn--floating');
      document.body.appendChild(link);
      return;
    }

    const refit = () => fitHomeButton(link, header);
    requestAnimationFrame(() => {
      refit();
      setTimeout(refit, 150);
    });
    window.addEventListener('resize', refit, { passive: true });
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountHomeButton, { once: true });
  } else {
    mountHomeButton();
  }
})();
</script>
${MARKER_END}`;

let html = fs.readFileSync(srcPath, 'utf8');
const startIdx = html.indexOf(MARKER_START);
const endIdx = html.indexOf(MARKER_END);
if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
  html = html.slice(0, startIdx) + html.slice(endIdx + MARKER_END.length);
}

const bodyCloseIdx = html.lastIndexOf('</body>');
if (bodyCloseIdx === -1) {
  html = `${html}\n${snippet}\n`;
} else {
  html = `${html.slice(0, bodyCloseIdx)}\n${snippet}\n${html.slice(bodyCloseIdx)}`;
}

fs.writeFileSync(outPath, html, 'utf8');

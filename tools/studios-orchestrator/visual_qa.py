#!/usr/bin/env python3
"""
Automated Headless Visual QA Harness for Antigravity Simulation Studios.

Uses Playwright + Chromium (/usr/bin/google-chrome) to verify each studio's
self-contained dist/*.html bundle:
  1. 100% offline integrity (blocks & fails on ANY external network request).
  2. Zero uncaught pageerror or console.error messages.
  3. Live animation frame pacing (rAF FPS & frame delta percentiles).
  4. Primary <canvas> non-trivial pixel rendering check via Pillow image stats
     (works for both Canvas2D and WebGL2 compositor output).
  5. Interactive preset & control click-through check with zero crashes.
  6. Desktop (1440x900) initial + preset2 PNG screenshots, plus Mobile (390x844)
     layout/runtime check.
  7. Structured JSON report at reports/qa_report.json.
"""

from __future__ import annotations

import argparse
import io
import json
import math
import os
import statistics
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from PIL import Image, ImageChops, ImageStat
from playwright.sync_api import sync_playwright

DEFAULT_REGISTRY = "/home/antigravity/studios/orchestrator/registry.json"
ALLOWED_URL_SCHEMES = ("file://", "data:", "blob:", "about:")

CHROME_LAUNCH_ARGS = [
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--use-gl=angle",
    "--use-angle=swiftshader",
    "--enable-webgl",
    "--ignore-gpu-blocklist",
    "--autoplay-policy=no-user-gesture-required",
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
]


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def is_external_url(url: str) -> bool:
    if not url:
        return False
    lowered = url.strip().lower()
    return not lowered.startswith(ALLOWED_URL_SCHEMES)


def analyze_image_bytes(png_bytes: bytes) -> dict[str, Any]:
    """Analyze rendered PNG pixels to guarantee non-blank, non-single-color output."""
    img = Image.open(io.BytesIO(png_bytes)).convert("RGB")
    width, height = img.size

    # Downsample slightly for fast, deterministic color diversity analysis
    sample = img.copy()
    sample.thumbnail((320, 200))

    stat = ImageStat.Stat(sample)
    gray = sample.convert("L")
    gray_stat = ImageStat.Stat(gray)

    luma_mean = float(gray_stat.mean[0])
    luma_stddev = float(gray_stat.stddev[0])
    rgb_stddev_avg = float(sum(stat.stddev) / 3.0)

    # Quantize to 5-bit per channel so subtle gradients register cleanly without noise
    if hasattr(sample, "get_flattened_data"):
        pixels = list(sample.get_flattened_data())
    else:
        pixels = list(sample.getdata())
    total_px = max(len(pixels), 1)
    quantized = {(r >> 3, g >> 3, b >> 3) for (r, g, b) in pixels}
    unique_quantized_colors = len(quantized)

    # Compute fraction of pixels differing meaningfully from the dominant/corner background color
    bg = pixels[0]
    non_bg = sum(
        1
        for (r, g, b) in pixels
        if abs(r - bg[0]) + abs(g - bg[1]) + abs(b - bg[2]) > 18
    )
    non_bg_ratio = non_bg / total_px

    # Compute fraction of pixels above very dark floor (luma > 18)
    lit_px = sum(1 for (r, g, b) in pixels if (0.299 * r + 0.587 * g + 0.114 * b) > 18.0)
    lit_ratio = lit_px / total_px

    return {
        "width": width,
        "height": height,
        "lumaMean": round(luma_mean, 2),
        "lumaStddev": round(luma_stddev, 2),
        "rgbStddevAvg": round(rgb_stddev_avg, 2),
        "uniqueQuantizedColors": unique_quantized_colors,
        "nonBgRatio": round(non_bg_ratio, 4),
        "litPixelRatio": round(lit_ratio, 4),
    }


def compute_image_diff_mean(path_a: Path, path_b: Path) -> float | None:
    if not path_a.exists() or not path_b.exists():
        return None
    try:
        im_a = Image.open(path_a).convert("RGB").resize((360, 225))
        im_b = Image.open(path_b).convert("RGB").resize((360, 225))
        diff = ImageChops.difference(im_a, im_b)
        stat = ImageStat.Stat(diff)
        return round(float(sum(stat.mean) / 3.0), 3)
    except Exception:
        return None


def measure_frame_pacing(page: Any, probe_ms: int = 650) -> dict[str, Any]:
    """Measure live requestAnimationFrame pacing over probe_ms milliseconds."""
    js = """
    async (probeMs) => {
      return await new Promise((resolve) => {
        const timestamps = [];
        const start = performance.now();
        function step(ts) {
          timestamps.push(ts);
          if (ts - start >= probeMs || timestamps.length >= 120) {
            resolve(timestamps);
            return;
          }
          requestAnimationFrame(step);
        }
        requestAnimationFrame(step);
      });
    }
    """
    try:
        stamps = page.evaluate(js, probe_ms)
    except Exception as exc:
        return {"error": str(exc), "frames": 0, "fps": 0.0}

    if not stamps or len(stamps) < 2:
        return {"frames": len(stamps) if stamps else 0, "fps": 0.0, "avgFrameMs": None, "p95FrameMs": None}

    deltas = [stamps[i] - stamps[i - 1] for i in range(1, len(stamps)) if stamps[i] > stamps[i - 1]]
    if not deltas:
        return {"frames": len(stamps), "fps": 0.0, "avgFrameMs": None, "p95FrameMs": None}

    total_sec = (stamps[-1] - stamps[0]) / 1000.0
    fps = (len(deltas) / total_sec) if total_sec > 0 else 0.0
    sorted_deltas = sorted(deltas)
    p95_idx = min(len(sorted_deltas) - 1, max(0, int(math.ceil(0.95 * len(sorted_deltas))) - 1))

    return {
        "frames": len(deltas),
        "fps": round(fps, 1),
        "avgFrameMs": round(statistics.mean(deltas), 2),
        "p95FrameMs": round(sorted_deltas[p95_idx], 2),
        "maxFrameMs": round(max(deltas), 2),
    }


def locate_primary_canvas(page: Any) -> dict[str, Any] | None:
    """Find the largest visible <canvas> element and return its metadata + CSS selector handle."""
    js = """
    () => {
      const canvases = Array.from(document.querySelectorAll('canvas'));
      let best = null;
      let bestArea = 0;
      canvases.forEach((c, idx) => {
        const rect = c.getBoundingClientRect();
        const style = window.getComputedStyle(c);
        if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity || '1') <= 0) {
          return;
        }
        const area = rect.width * rect.height;
        if (area > bestArea && rect.width >= 60 && rect.height >= 60) {
          bestArea = area;
          best = {
            index: idx,
            id: c.id || null,
            className: c.className || null,
            x: Math.max(0, Math.round(rect.left)),
            y: Math.max(0, Math.round(rect.top)),
            domWidth: c.width,
            domHeight: c.height,
            clientWidth: Math.round(rect.width),
            clientHeight: Math.round(rect.height),
            totalCanvases: canvases.length
          };
        }
      });
      return best;
    }
    """
    return page.evaluate(js)


def discover_and_activate_presets(
    page: Any,
    studio_qa_cfg: dict[str, Any],
    preset2_path: Path,
    preset_settle_ms: int,
) -> dict[str, Any]:
    """
    Discover preset controls (buttons or <select>) using resilient heuristics,
    switch to Preset #2, capture preset2 screenshot, and click additional
    interactive toggles/presets to ensure zero crashes on interaction.
    """
    preset_keywords = [k.lower() for k in studio_qa_cfg.get("presetKeywords", [])]
    control_keywords = [k.lower() for k in studio_qa_cfg.get("controlKeywords", [])]

    discover_js = """
    ({ presetKeywords, controlKeywords }) => {
      const isVisible = (el) => {
        if (!el || el.disabled) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width < 8 || rect.height < 8) return false;
        const style = window.getComputedStyle(el);
        return style.display !== 'none' && style.visibility !== 'hidden' && parseFloat(style.opacity || '1') > 0;
      };
      const labelOf = (el) => (
        (el.innerText || el.textContent || el.getAttribute('aria-label') || el.getAttribute('title') || el.id || '')
          .replace(/\\s+/g, ' ').trim()
      );
      const isActive = (el) => {
        const cls = (el.className || '').toString().toLowerCase();
        return (
          cls.includes('active') ||
          cls.includes('selected') ||
          el.getAttribute('aria-pressed') === 'true' ||
          el.getAttribute('aria-selected') === 'true' ||
          el.dataset?.active === 'true'
        );
      };
      const avoidWords = ['reset', 'clear', 'delete', 'remove', 'export', 'download', 'close', 'help', 'mute'];

      // Tag candidate elements with temporary data attributes so Playwright can click them reliably
      let counter = 0;
      const tag = (el) => {
        const id = 'qa-el-' + (counter++);
        el.setAttribute('data-qa-target', id);
        return id;
      };

      const presetButtons = [];
      const seen = new Set();

      const addPreset = (el, reason) => {
        if (seen.has(el) || !isVisible(el)) return;
        const lbl = labelOf(el);
        if (!lbl || lbl.length > 80) return;
        const lower = lbl.toLowerCase();
        if (avoidWords.some((w) => lower === w)) return;
        seen.add(el);
        presetButtons.push({
          qaId: tag(el),
          label: lbl,
          active: isActive(el),
          reason
        });
      };

      // Strategy 1: Explicit data attributes
      document.querySelectorAll('[data-preset], [data-scene], [data-archetype], [data-hall], [data-lens], [data-city]').forEach((el) => {
        if (el.tagName === 'BUTTON' || el.getAttribute('role') === 'button' || el.tagName === 'DIV' || el.tagName === 'LI') {
          addPreset(el, 'data-attr');
        }
      });

      // Strategy 2: Buttons inside preset-named containers
      if (presetButtons.length < 2) {
        document.querySelectorAll('button').forEach((btn) => {
          const parentChain = [btn, btn.parentElement, btn.parentElement?.parentElement]
            .filter(Boolean)
            .map((e) => ((e.id || '') + ' ' + (e.className || '')).toLowerCase())
            .join(' ');
          if (/preset|scene|archetype|hall|lens|city|scenario/.test(parentChain)) {
            addPreset(btn, 'preset-container');
          }
        });
      }

      // Strategy 3: Buttons matching studio-specific preset keywords
      if (presetButtons.length < 2 && presetKeywords.length > 0) {
        document.querySelectorAll('button').forEach((btn) => {
          const lower = labelOf(btn).toLowerCase();
          if (presetKeywords.some((kw) => lower.includes(kw))) {
            addPreset(btn, 'keyword-match');
          }
        });
      }

      // Strategy 4: <select> dropdown for presets
      const presetSelects = [];
      document.querySelectorAll('select').forEach((sel) => {
        if (!isVisible(sel) || sel.options.length < 2) return;
        const meta = ((sel.id || '') + ' ' + (sel.name || '') + ' ' + (sel.className || '') + ' ' + (sel.getAttribute('aria-label') || '')).toLowerCase();
        const optTexts = Array.from(sel.options).map((o) => (o.textContent || '').trim());
        const keywordMatch = presetKeywords.some((kw) => optTexts.some((t) => t.toLowerCase().includes(kw)));
        presetSelects.push({
          qaId: tag(sel),
          meta,
          selectedIndex: sel.selectedIndex,
          options: optTexts.map((t, i) => ({ index: i, value: sel.options[i].value, label: t })),
          priority: (/preset|scene|archetype|hall|lens|city/.test(meta) || keywordMatch) ? 1 : 2
        });
      });
      presetSelects.sort((a, b) => a.priority - b.priority);

      // Interactive non-preset control buttons (split compare, toggles, tools)
      const controlButtons = [];
      document.querySelectorAll('button').forEach((btn) => {
        if (seen.has(btn) || !isVisible(btn)) return;
        const lbl = labelOf(btn);
        if (!lbl || lbl.length > 60) return;
        const lower = lbl.toLowerCase();
        if (avoidWords.some((w) => lower.includes(w))) return;
        const score = controlKeywords.some((kw) => lower.includes(kw)) ? 1 : 2;
        controlButtons.push({ qaId: tag(btn), label: lbl, score });
      });
      controlButtons.sort((a, b) => a.score - b.score);

      return {
        presetButtons,
        presetSelects,
        controlButtons: controlButtons.slice(0, 8)
      };
    }
    """

    found = page.evaluate(
        discover_js,
        {"presetKeywords": preset_keywords, "controlKeywords": control_keywords},
    )

    interactions: list[dict[str, Any]] = []
    preset2_selected: str | None = None
    preset2_captured = False

    # Choose Preset #2: prefer the first non-active preset button, or index 1
    preset_buttons = found.get("presetButtons", [])
    preset_selects = found.get("presetSelects", [])
    control_buttons = found.get("controlButtons", [])

    def resilient_click(qa_id: str, timeout_ms: int = 3000) -> None:
        loc = page.locator(f'[data-qa-target="{qa_id}"]').first
        try:
            loc.click(timeout=timeout_ms, force=True, no_wait_after=True)
        except Exception:
            page.evaluate(
                "(id) => { const el = document.querySelector(`[data-qa-target=\"${id}\"]`); if (el) el.click(); }",
                qa_id,
            )

    if len(preset_buttons) >= 2:
        non_active = [b for b in preset_buttons if not b.get("active")]
        target_p2 = non_active[0] if non_active else preset_buttons[1]
        try:
            resilient_click(target_p2["qaId"], timeout_ms=3000)
            page.wait_for_timeout(preset_settle_ms)
            page.screenshot(path=str(preset2_path), full_page=False)
            preset2_captured = True
            preset2_selected = target_p2["label"]
            interactions.append({"type": "preset_button", "label": target_p2["label"], "ok": True})
        except Exception as exc:
            interactions.append({"type": "preset_button", "label": target_p2["label"], "ok": False, "error": str(exc)})

        # Click up to 2 more presets to stress-test scene switching stability
        extras = [b for b in preset_buttons if b["qaId"] != target_p2["qaId"]][:2]
        for btn in extras:
            try:
                resilient_click(btn["qaId"], timeout_ms=2500)
                page.wait_for_timeout(350)
                interactions.append({"type": "preset_button", "label": btn["label"], "ok": True})
            except Exception as exc:
                interactions.append({"type": "preset_button", "label": btn["label"], "ok": False, "error": str(exc)})

    elif preset_selects:
        sel = preset_selects[0]
        opts = sel["options"]
        next_idx = 1 if sel["selectedIndex"] == 0 and len(opts) > 1 else 0
        target_opt = opts[next_idx]
        try:
            page.locator(f'[data-qa-target="{sel["qaId"]}"]').first.select_option(index=next_idx, timeout=3000, force=True)
            page.wait_for_timeout(preset_settle_ms)
            page.screenshot(path=str(preset2_path), full_page=False)
            preset2_captured = True
            preset2_selected = target_opt["label"]
            interactions.append({"type": "preset_select", "label": target_opt["label"], "ok": True})
        except Exception as exc:
            interactions.append({"type": "preset_select", "label": target_opt["label"], "ok": False, "error": str(exc)})

        if len(opts) > 2:
            third_idx = 2 if next_idx != 2 else 0
            try:
                page.locator(f'[data-qa-target="{sel["qaId"]}"]').first.select_option(index=third_idx, timeout=2500, force=True)
                page.wait_for_timeout(350)
                interactions.append({"type": "preset_select", "label": opts[third_idx]["label"], "ok": True})
            except Exception as exc:
                interactions.append({"type": "preset_select", "label": opts[third_idx]["label"], "ok": False, "error": str(exc)})

    # Exercise up to 3 general interactive controls (split compare, overlays, modes)
    for ctrl in control_buttons[:3]:
        try:
            resilient_click(ctrl["qaId"], timeout_ms=2500)
            page.wait_for_timeout(250)
            interactions.append({"type": "control_button", "label": ctrl["label"], "ok": True})
            # If we had no explicit presets, capture preset2 after first meaningful control toggle
            if not preset2_captured:
                page.wait_for_timeout(450)
                page.screenshot(path=str(preset2_path), full_page=False)
                preset2_captured = True
                preset2_selected = ctrl["label"]
        except Exception as exc:
            interactions.append({"type": "control_button", "label": ctrl["label"], "ok": False, "error": str(exc)})

    # Last-resort fallback: if no presets or buttons worked, capture screenshot so report path exists
    if not preset2_captured:
        page.wait_for_timeout(300)
        page.screenshot(path=str(preset2_path), full_page=False)
        preset2_captured = True
        preset2_selected = "fallback-post-settle"

    return {
        "presetButtonsFound": len(preset_buttons),
        "presetSelectsFound": len(preset_selects),
        "preset2Selected": preset2_selected,
        "preset2Captured": preset2_captured,
        "interactions": interactions,
    }


def run_studio_qa(
    browser: Any,
    studio: dict[str, Any],
    defaults: dict[str, Any],
    screenshots_dir: Path,
    settle_ms: int,
) -> dict[str, Any]:
    studio_id = studio["id"]
    dist_html = Path(studio["distHtml"])
    started = time.monotonic()

    result: dict[str, Any] = {
        "id": studio_id,
        "name": studio.get("name", studio_id),
        "distHtml": str(dist_html),
        "timestamp": utc_now_iso(),
        "status": "pending",
        "passed": False,
        "bundleSizeBytes": 0,
        "gates": {},
        "desktop": {},
        "mobile": {},
        "screenshots": {},
        "errors": {
            "pageErrors": [],
            "consoleErrors": [],
            "externalRequests": [],
            "qaWarnings": [],
        },
        "durationMs": 0,
    }

    if not dist_html.exists():
        result["status"] = "missing"
        result["errors"]["qaWarnings"].append(f"Bundle not found: {dist_html}")
        result["durationMs"] = int((time.monotonic() - started) * 1000)
        return result

    result["bundleSizeBytes"] = dist_html.stat().st_size
    file_url = dist_html.resolve().as_uri()

    desktop_vp = defaults.get("desktopViewport", {"width": 1440, "height": 900})
    mobile_vp = defaults.get("mobileViewport", {"width": 390, "height": 844})
    preset_settle_ms = int(defaults.get("presetSettleMs", 950))
    frame_probe_ms = int(defaults.get("frameProbeMs", 650))
    min_stddev = float(defaults.get("minCanvasLumaStddev", 3.0))
    min_colors = int(defaults.get("minCanvasUniqueColors", 8))
    min_non_bg = float(defaults.get("minCanvasNonUniformRatio", 0.02))

    desktop_png = screenshots_dir / f"{studio_id}-desktop.png"
    preset2_png = screenshots_dir / f"{studio_id}-preset2.png"
    mobile_png = screenshots_dir / f"{studio_id}-mobile.png"

    page_errors: list[str] = []
    console_errors: list[str] = []
    external_requests: list[dict[str, str]] = []

    def attach_guards(page: Any, phase: str) -> None:
        def on_pageerror(err: Any) -> None:
            page_errors.append(f"[{phase}] {err}")

        def on_console(msg: Any) -> None:
            if msg.type == "error":
                console_errors.append(f"[{phase}] {msg.text}")

        def on_route(route: Any) -> None:
            req_url = route.request.url
            if is_external_url(req_url):
                external_requests.append(
                    {"phase": phase, "url": req_url, "resourceType": route.request.resource_type}
                )
                route.abort("blockedbyclient")
            else:
                route.continue_()

        page.on("pageerror", on_pageerror)
        page.on("console", on_console)
        page.route("**/*", on_route)

    # ---- 1. DESKTOP (1440x900) ----
    desktop_ctx = browser.new_context(viewport=desktop_vp, device_scale_factor=1)
    desktop_page = desktop_ctx.new_page()
    attach_guards(desktop_page, "desktop")

    try:
        desktop_page.goto(file_url, wait_until="domcontentloaded", timeout=15000)
        desktop_page.wait_for_timeout(settle_ms)

        frame_metrics = measure_frame_pacing(desktop_page, probe_ms=frame_probe_ms)
        canvas_meta = locate_primary_canvas(desktop_page)

        desktop_page.screenshot(path=str(desktop_png), full_page=False)
        full_page_bytes = desktop_png.read_bytes()
        full_page_stats = analyze_image_bytes(full_page_bytes)

        def crop_canvas_bytes(png_bytes: bytes, meta: dict[str, Any]) -> bytes:
            im = Image.open(io.BytesIO(png_bytes))
            x0 = max(0, min(im.width - 1, int(meta.get("x", 0))))
            y0 = max(0, min(im.height - 1, int(meta.get("y", 0))))
            x1 = max(x0 + 1, min(im.width, x0 + int(meta.get("clientWidth", im.width))))
            y1 = max(y0 + 1, min(im.height, y0 + int(meta.get("clientHeight", im.height))))
            cropped = im.crop((x0, y0, x1, y1))
            buf = io.BytesIO()
            cropped.save(buf, format="PNG")
            return buf.getvalue()

        canvas_stats: dict[str, Any] | None = None
        canvas_non_trivial = False
        if canvas_meta is not None:
            canvas_png_bytes = crop_canvas_bytes(full_page_bytes, canvas_meta)
            canvas_stats = analyze_image_bytes(canvas_png_bytes)
            canvas_non_trivial = (
                canvas_stats["lumaStddev"] >= min_stddev
                and canvas_stats["uniqueQuantizedColors"] >= min_colors
                and canvas_stats["nonBgRatio"] >= min_non_bg
            )

        interaction_report = discover_and_activate_presets(
            desktop_page,
            studio.get("qa", {}),
            preset2_png,
            preset_settle_ms=preset_settle_ms,
        )

        # Verify canvas is still rendering cleanly after interactions
        post_canvas_non_trivial = canvas_non_trivial
        post_stats = None
        if canvas_meta is not None:
            try:
                post_full_bytes = desktop_page.screenshot(full_page=False)
                post_bytes = crop_canvas_bytes(post_full_bytes, canvas_meta)
                post_stats = analyze_image_bytes(post_bytes)
                post_canvas_non_trivial = (
                    post_stats["lumaStddev"] >= min_stddev
                    and post_stats["uniqueQuantizedColors"] >= min_colors
                )
            except Exception as exc:
                result["errors"]["qaWarnings"].append(f"Post-interaction canvas check failed: {exc}")

        visual_diff = compute_image_diff_mean(desktop_png, preset2_png)

        result["desktop"] = {
            "viewport": desktop_vp,
            "title": desktop_page.title(),
            "framePacing": frame_metrics,
            "canvas": canvas_meta,
            "canvasPixelStats": canvas_stats,
            "postInteractionCanvasStats": post_stats,
            "canvasNonTrivial": canvas_non_trivial,
            "postInteractionCanvasNonTrivial": post_canvas_non_trivial,
            "fullPagePixelStats": full_page_stats,
            "interactions": interaction_report,
            "presetVisualDiffMean": visual_diff,
        }
        result["screenshots"]["desktop"] = str(desktop_png)
        result["screenshots"]["preset2"] = str(preset2_png)
    except Exception as exc:
        page_errors.append(f"[desktop-harness] {exc}")
    finally:
        desktop_ctx.close()

    # ---- 2. MOBILE (390x844) ----
    mobile_ctx = browser.new_context(
        viewport=mobile_vp,
        device_scale_factor=2,
        is_mobile=True,
        has_touch=True,
    )
    mobile_page = mobile_ctx.new_page()
    attach_guards(mobile_page, "mobile")

    try:
        mobile_page.goto(file_url, wait_until="domcontentloaded", timeout=15000)
        mobile_page.wait_for_timeout(1000)

        mobile_canvas = locate_primary_canvas(mobile_page)
        overflow_info = mobile_page.evaluate(
            """() => ({
              innerWidth: window.innerWidth,
              scrollWidth: document.documentElement.scrollWidth,
              scrollHeight: document.documentElement.scrollHeight
            })"""
        )
        mobile_page.screenshot(path=str(mobile_png), full_page=False)
        mobile_stats = analyze_image_bytes(mobile_png.read_bytes())

        result["mobile"] = {
            "viewport": mobile_vp,
            "canvasPresent": mobile_canvas is not None,
            "canvas": mobile_canvas,
            "overflow": overflow_info,
            "horizontalOverflowPx": max(0, overflow_info["scrollWidth"] - overflow_info["innerWidth"]),
            "pixelStats": mobile_stats,
        }
        result["screenshots"]["mobile"] = str(mobile_png)
    except Exception as exc:
        page_errors.append(f"[mobile-harness] {exc}")
    finally:
        mobile_ctx.close()

    # ---- 3. EVALUATE GATES ----
    result["errors"]["pageErrors"] = page_errors
    result["errors"]["consoleErrors"] = console_errors
    result["errors"]["externalRequests"] = external_requests

    gates = {
        "bundleExists": True,
        "zeroPageErrors": len(page_errors) == 0,
        "zeroConsoleErrors": len(console_errors) == 0,
        "zeroExternalRequests": len(external_requests) == 0,
        "primaryCanvasPresent": result["desktop"].get("canvas") is not None,
        "canvasNonTrivialPixels": bool(result["desktop"].get("canvasNonTrivial")),
        "postInteractionHealthy": bool(result["desktop"].get("postInteractionCanvasNonTrivial")),
        "mobileRendersCleanly": bool(result["mobile"].get("canvasPresent")),
    }
    result["gates"] = gates
    result["passed"] = all(gates.values())
    result["status"] = "passed" if result["passed"] else "failed"
    result["durationMs"] = int((time.monotonic() - started) * 1000)
    return result


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Headless Playwright Visual QA Harness")
    parser.add_argument("--registry", default=DEFAULT_REGISTRY, help="Path to registry.json")
    parser.add_argument(
        "--studio",
        action="append",
        default=[],
        help="Optional studio id(s) to run (repeatable or comma-separated)",
    )
    parser.add_argument("--output", default=None, help="Override qa_report.json output path")
    parser.add_argument("--settle-ms", type=int, default=None, help="Animation settle time in ms")
    parser.add_argument(
        "--allow-missing",
        action="store_true",
        help="Do not fail overall exit code when a studio bundle has not been built yet",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    registry_path = Path(args.registry)
    if not registry_path.exists():
        print(f"[visual_qa] ERROR: registry not found at {registry_path}", file=sys.stderr)
        return 2

    registry = json.loads(registry_path.read_text(encoding="utf-8"))
    orch = registry["orchestrator"]
    defaults = registry.get("defaults", {})

    screenshots_dir = Path(orch["screenshotsDir"])
    screenshots_dir.mkdir(parents=True, exist_ok=True)
    output_path = Path(args.output or orch["qaReportFile"])
    output_path.parent.mkdir(parents=True, exist_ok=True)

    settle_ms = args.settle_ms if args.settle_ms is not None else int(defaults.get("settleMs", 1500))

    requested_studios: set[str] = set()
    for item in args.studio:
        for part in item.split(","):
            part = part.strip()
            if part:
                requested_studios.add(part)

    studios = registry.get("studios", [])
    if requested_studios:
        studios = [s for s in studios if s["id"] in requested_studios]
        if not studios:
            print(f"[visual_qa] ERROR: no matching studios for {sorted(requested_studios)}", file=sys.stderr)
            return 2

    chrome_path = defaults.get("chromeExecutable", "/usr/bin/google-chrome")
    launch_kwargs: dict[str, Any] = {
        "headless": True,
        "args": CHROME_LAUNCH_ARGS,
    }
    if chrome_path and os.path.exists(chrome_path):
        launch_kwargs["executable_path"] = chrome_path

    started_all = time.monotonic()
    studio_results: list[dict[str, Any]] = []

    with sync_playwright() as p:
        browser = p.chromium.launch(**launch_kwargs)
        try:
            for studio in studios:
                print(f"[visual_qa] Checking {studio['id']} ({studio['distHtml']}) ...")
                res = run_studio_qa(browser, studio, defaults, screenshots_dir, settle_ms)
                studio_results.append(res)
                fps = res.get("desktop", {}).get("framePacing", {}).get("fps")
                status = res["status"].upper()
                print(
                    f"[visual_qa]   -> {studio['id']}: {status} "
                    f"(pageErrors={len(res['errors']['pageErrors'])}, "
                    f"consoleErrors={len(res['errors']['consoleErrors'])}, "
                    f"externalReqs={len(res['errors']['externalRequests'])}, "
                    f"fps={fps}, {res['durationMs']}ms)"
                )
        finally:
            browser.close()

    passed_count = sum(1 for r in studio_results if r["status"] == "passed")
    failed_count = sum(1 for r in studio_results if r["status"] == "failed")
    missing_count = sum(1 for r in studio_results if r["status"] == "missing")

    all_passed = (failed_count == 0) and (missing_count == 0 or args.allow_missing)
    report = {
        "generatedAt": utc_now_iso(),
        "registry": str(registry_path),
        "chromeExecutable": launch_kwargs.get("executable_path", "playwright-bundled"),
        "summary": {
            "total": len(studio_results),
            "passed": passed_count,
            "failed": failed_count,
            "missing": missing_count,
            "allPassed": failed_count == 0 and missing_count == 0,
            "durationMs": int((time.monotonic() - started_all) * 1000),
        },
        "studios": studio_results,
    }

    output_path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(f"[visual_qa] Report written to {output_path}")
    return 0 if all_passed else 1


if __name__ == "__main__":
    raise SystemExit(main())

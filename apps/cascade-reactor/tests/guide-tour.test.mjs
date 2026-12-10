import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  GUIDE_TOUR_STEPS,
  computeGuidePopoverPlacement,
} from '../src/guide-tour.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

test('GUIDE_TOUR_STEPS defines a complete 10-step walkthrough with unique IDs and pointers', () => {
  assert.equal(GUIDE_TOUR_STEPS.length, 10);
  const seenIds = new Set();
  GUIDE_TOUR_STEPS.forEach((s, idx) => {
    assert.equal(s.step, idx + 1);
    assert.ok(!seenIds.has(s.id), `Duplicate step id ${s.id}`);
    seenIds.add(s.id);
    assert.ok(s.title.length >= 12);
    assert.ok(s.body.length >= 40);
    assert.ok(s.tip.length >= 12);
    assert.ok(['top', 'bottom', 'left', 'right'].includes(s.preferredSide));
    assert.ok(s.targetSelector && s.targetSelector.length >= 2);
  });
});

test('computeGuidePopoverPlacement keeps popover inside viewport and aligns directional pointer arrow', () => {
  const vp = { width: 1280, height: 800 };
  const card = { width: 344, height: 228 };

  // 1. Top-right corner button (#btn-export at x=1205..1269, y=12..41)
  const topRight = computeGuidePopoverPlacement(
    { left: 1205, top: 12, width: 64, height: 29 },
    card,
    vp,
    'bottom'
  );
  assert.equal(topRight.side, 'bottom');
  assert.equal(topRight.arrowSide, 'top');
  assert.ok(topRight.cardLeft + topRight.cardWidth <= 1268, 'Card must not overflow right edge');
  assert.ok(topRight.arrowOffsetPx > topRight.cardWidth * 0.7, 'Arrow must shift right toward top-right button');

  // 2. Left sidebar (#shapes-controls at x=12..236, y=90..205)
  const leftBar = computeGuidePopoverPlacement(
    { left: 12, top: 90, width: 224, height: 115 },
    card,
    vp,
    'right'
  );
  assert.equal(leftBar.side, 'right');
  assert.equal(leftBar.arrowSide, 'left');
  assert.ok(leftBar.cardLeft >= leftBar.spotlight.left + leftBar.spotlight.width);

  // 3. Right inspector (#insp-sku-card at x=966..1268, y=180..480)
  const rightBar = computeGuidePopoverPlacement(
    { left: 966, top: 180, width: 302, height: 300 },
    card,
    vp,
    'left'
  );
  assert.equal(rightBar.side, 'left');
  assert.equal(rightBar.arrowSide, 'right');
  assert.ok(rightBar.cardLeft + rightBar.cardWidth <= rightBar.spotlight.left);

  // 4. Bottom toolbar (#canvas-toolbar at x=286..916, y=750..786)
  const botBar = computeGuidePopoverPlacement(
    { left: 286, top: 750, width: 630, height: 36 },
    card,
    vp,
    'top'
  );
  assert.equal(botBar.side, 'top');
  assert.equal(botBar.arrowSide, 'bottom');
  assert.ok(botBar.cardTop + card.height <= botBar.spotlight.top);
});

test('computeGuidePopoverPlacement flips cleanly when preferredSide lacks room and guide-tour.js is 100% offline', () => {
  // Target near bottom of screen asking for 'bottom' should flip to 'top'
  const flipped = computeGuidePopoverPlacement(
    { left: 500, top: 735, width: 140, height: 40 },
    { width: 344, height: 220 },
    { width: 1280, height: 800 },
    'bottom'
  );
  assert.equal(flipped.side, 'top');
  assert.equal(flipped.arrowSide, 'bottom');

  const raw = fs.readFileSync(path.join(__dirname, '../src/guide-tour.js'), 'utf8');
  assert.equal(/https?:\/\//.test(raw), false, 'guide-tour.js must contain zero external URLs');
});

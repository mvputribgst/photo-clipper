import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeBoxIoU,
  computeCropFeedbackAnalysis,
  maxEdgeErrorPct,
} from './cropFeedback';

function makeSyntheticRgba(width: number, height: number): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      if (y < Math.round(height * 0.18) || y >= Math.round(height * 0.82)) {
        // Pure dark UI bars (#0B0C0E)
        data[idx] = 11;
        data[idx + 1] = 12;
        data[idx + 2] = 14;
        data[idx + 3] = 255;
      } else {
        // Colorful textured photo in middle (18%..82%)
        data[idx] = (80 + ((x * 5 + y * 3) % 140)) & 255;
        data[idx + 1] = (90 + ((x * 2 + y * 7) % 130)) & 255;
        data[idx + 2] = (60 + ((x * 9 + y * 4) % 120)) & 255;
        data[idx + 3] = 255;
      }
    }
  }
  return data;
}

test('computeCropFeedbackAnalysis detects vertical shift (top UI leaked + bottom photo cut) and profiles changed strips', () => {
  const width = 200;
  const height = 400;
  const rgba = makeSyntheticRgba(width, height);

  // Extension crop was shifted up by 3%: top=0.15 (includes 3% dark UI), bottom=0.79 (cuts 3% of photo)
  const extensionBox = { x: 0, y: 0.15, width: 1, height: 0.64 };
  // User fixed it to exact photo bounds: top=0.18, bottom=0.82
  const userBox = { x: 0, y: 0.18, width: 1, height: 0.64 };

  const report = computeCropFeedbackAnalysis({
    extensionBox,
    userBox,
    origRgba: rgba,
    origWidth: width,
    origHeight: height,
    stageTrace: {
      rawDetectionBox: { x: 0, y: 0.15, width: 1, height: 0.64 },
      afterPreSnapBox: { x: 0, y: 0.15, width: 1, height: 0.64 },
      finalTargetBox: { x: 0, y: 0.15, width: 1, height: 0.64 },
      pass1ActualBox: { x: 0, y: 0.15, width: 1, height: 0.64 },
    },
    userTags: ['vertical_shift', 'ui_leaked_top', 'photo_cut_bottom'],
    userNote: 'Atas masih ada hitam, bawah sedikit kepotong',
    context: {
      fileName: 'Screenshot_20261220_Instagram.png',
      platform: 'instagram',
      engine: 'local',
    },
  });

  assert.equal(report.deltas.topPct, 3);
  assert.equal(report.deltas.bottomPct, -3);
  assert.equal(report.deltas.centerShiftYPct, 3);
  assert.equal(report.deltas.topPx, 12);
  assert.equal(report.deltas.bottomPx, -12);
  assert.ok(report.patterns.includes('vertical_shift_down'));
  assert.ok(report.patterns.includes('ui_leaked_top'));
  assert.ok(report.patterns.includes('photo_cut_bottom'));
  assert.equal(report.stageBlame.culprit, 'initial_detection');

  // Forensics on changed strips: top removed strip should be dark flat UI, bottom restored strip should be textured colorful photo
  assert.equal(report.changedStripStats.length, 2);
  const topStrip = report.changedStripStats.find((s) => s.edge === 'top');
  const bottomStrip = report.changedStripStats.find((s) => s.edge === 'bottom');
  assert.ok(topStrip && bottomStrip);
  assert.equal(topStrip.action, 'user_removed_ui');
  assert.ok(topStrip.meanLuma < 20, `expected dark UI luma < 20, got ${topStrip.meanLuma}`);
  assert.ok(topStrip.lumaStd < 2, `expected flat UI std < 2, got ${topStrip.lumaStd}`);

  assert.ok(topStrip.meanGradient < 1, `expected flat UI gradient < 1, got ${topStrip.meanGradient}`);
  assert.equal(bottomStrip.action, 'user_restored_photo');
  assert.ok(bottomStrip.meanLuma > 100, `expected bright photo luma > 100, got ${bottomStrip.meanLuma}`);
  assert.ok(bottomStrip.meanGradient > 5, `expected textured photo gradient > 5, got ${bottomStrip.meanGradient}`);
  assert.ok(report.summary.includes('pergeseran vertikal'));
});

test('computeCropFeedbackAnalysis pinpoints pass2_verification when raw & pass1 were accurate but pass2 broke the crop', () => {
  const userBox = { x: 0, y: 0.14, width: 1, height: 0.64 };
  const report = computeCropFeedbackAnalysis({
    extensionBox: { x: 0, y: 0.18, width: 1, height: 0.60 },
    userBox,
    stageTrace: {
      rawDetectionBox: { x: 0, y: 0.142, width: 1, height: 0.638 },
      afterPreSnapBox: { x: 0, y: 0.14, width: 1, height: 0.64 },
      pass1ActualBox: { x: 0, y: 0.141, width: 1, height: 0.639 },
      pass2ActualBox: { x: 0, y: 0.18, width: 1, height: 0.60 },
    },
  });

  assert.equal(report.stageBlame.culprit, 'pass2_verification');
  assert.ok(report.stageBlame.reason.includes('Pass 2'));
});

test('computeCropFeedbackAnalysis pinpoints drag_calibration when target was accurate but pass1 drag missed', () => {
  const userBox = { x: 0, y: 0.14, width: 1, height: 0.64 };
  const report = computeCropFeedbackAnalysis({
    extensionBox: { x: 0, y: 0.11, width: 1, height: 0.67 },
    userBox,
    stageTrace: {
      rawDetectionBox: { x: 0, y: 0.14, width: 1, height: 0.64 },
      afterPreSnapBox: { x: 0, y: 0.14, width: 1, height: 0.64 },
      finalTargetBox: { x: 0, y: 0.14, width: 1, height: 0.64 },
      pass1ActualBox: { x: 0, y: 0.11, width: 1, height: 0.67 },
    },
  });

  assert.equal(report.stageBlame.culprit, 'drag_calibration');
});

test('computeBoxIoU and maxEdgeErrorPct behave accurately on identical and shifted boxes', () => {
  const box = { x: 0.1, y: 0.2, width: 0.8, height: 0.5 };
  assert.equal(computeBoxIoU(box, box), 1);
  assert.equal(maxEdgeErrorPct(box, box), 0);

  const reportSame = computeCropFeedbackAnalysis({ extensionBox: box, userBox: box });
  assert.equal(reportSame.stageBlame.culprit, 'minimal_change');
  assert.ok(reportSame.patterns.includes('minimal_change'));
});

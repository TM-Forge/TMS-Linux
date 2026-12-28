import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('preview column stays fixed while stream overview and controls scroll', () => {
  const html = fs.readFileSync('web/index.html', 'utf8');
  const css = fs.readFileSync('web/css/style.css', 'utf8');
  const app = fs.readFileSync('web/js/app.js', 'utf8');
  const stageStart = html.indexOf('<section class="stage-column"');
  const controlsStart = html.indexOf('<aside class="controls-column"');
  const overview = html.indexOf('id="streamOverview"');
  assert.ok(stageStart > 0 && controlsStart > stageStart && overview > controlsStart,
    'stream overview belongs to the scrolling controls column, not the preview column');
  assert.match(css, /\.stage-column\{[^}]*overflow:hidden\}/);
  assert.match(css, /\.controls-column\{[^}]*overflow-y:auto\}/);
  assert.match(css, /\.preview-panel\{[^}]*max-width:calc\(\(100dvh - 216px\) \* 16 \/ 9\)/);
  assert.match(app, /stageColumnEl\?\.addEventListener\('wheel'/);
});

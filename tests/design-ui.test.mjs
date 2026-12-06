/** Critical UX regression checks that run in Arch CI without a browser binary. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const main = read('src/main.ts');
const theme = read('src/design-system.css');
const icons = read('src/ui-icons.ts');
assert.match(main, /data-tone=.{0,50}presentation\.tone/, 'theme not applied to workspace');
assert.match(main, /localStorage\.setItem\("omniget:focus"/, 'compact nav mode not persisted');
assert.match(main, /sampleTransferPulse\(\)/, 'transfer pulse not connected to job events');
assert.match(main, /id="transfer-pulse-bars"/, 'live chart missing');
assert.match(theme, /prefers-reduced-motion:reduce/, 'reduced motion support missing');
assert.match(theme, /focus-visible/, 'accessible focus treatments missing');
assert.match(icons, /aria-hidden="true"/, 'icons must be hidden from screenreaders');
for (const ext of ['chromium','firefox']) {
 const html = read(`extensions/${ext}/popup.html`);
 const js = read(`extensions/${ext}/popup.js`);
 const css = read(`extensions/${ext}/ui.css`);
 for (const id of ['copySelected','openLens','doctor','results','batch','sort','search','filters']) assert.ok(html.includes(`id="${id}"`), `${ext} missing ${id}`);
 assert.match(js, /clipboard\.writeText\(urls\.join/, `${ext} multi-copy not wired`);
 assert.match(js, /new Set\(\[\.\.\.state\.selected\]\.filter/, `${ext} selection reset on scan`);
 assert.match(js, /results'\)\.scrollTop = scrollTop/, `${ext} scroll position lost`);
 assert.doesNotMatch(js, /\.innerHTML\s*=/, `${ext} unsafe popup DOM`);
 assert.match(css, /body\.popup:not\(\.standalone-lens\).*height:600px/, `${ext} popup height not bounded`);
 assert.match(css, /prefers-reduced-motion:reduce/, `${ext} motion alternatives missing`);
}
for (const type of ['popup.js','popup.html','ui.css','content.js']) assert.equal(read(`extensions/firefox/${type}`),read(`extensions/chromium/${type}`), `${type} extension parity`);
console.log('Design UI integration PASS: theme, focus, telemetry, accessible motion, popup actions, parity');

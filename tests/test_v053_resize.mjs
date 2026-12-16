import assert from 'node:assert/strict';
import fs from 'node:fs';
const calls=[];
let allowed=true, failure=null;
globalThis.localStorage={getItem:()=>null,setItem:()=>{}};
globalThis.window={__TAURI__:{core:{invoke:async(cmd,args)=>{calls.push([cmd,args]);assert.equal(cmd,'prepare_resize');return allowed;}},window:{getCurrentWindow:()=>({startResizeDragging:async direction=>{calls.push(['native-resize',direction]);if(failure)throw failure;}})}}};
const {backend}=await import('../web/backend.js');
for(const [edge,direction] of Object.entries({n:'North',s:'South',e:'East',w:'West',nw:'NorthWest',ne:'NorthEast',sw:'SouthWest',se:'SouthEast'})){
 calls.length=0;await backend.startResize(edge);assert.deepEqual(calls,[['prepare_resize',{}],['native-resize',direction]]);
}
for(const edge of ['','left','constructor','__proto__']){calls.length=0;await assert.rejects(backend.startResize(edge),/Invalid resize edge/);assert.equal(calls.length,0);}
allowed=false;calls.length=0;await backend.startResize('w');assert.deepEqual(calls,[['prepare_resize',{}]]);
allowed=true;failure=Error('Compositor denied resize');await assert.rejects(backend.startResize('n'),/Compositor denied resize/);
const capability=JSON.parse(fs.readFileSync(new URL('../src-tauri/capabilities/main-resize.json',import.meta.url)));
assert.deepEqual(capability.windows,['main']);assert.deepEqual(capability.permissions,['core:window:allow-start-resize-dragging']);
const config=JSON.parse(fs.readFileSync(new URL('../src-tauri/tauri.conf.json',import.meta.url)));assert.equal(config.app.withGlobalTauri,true);assert.equal(config.app.windows[0].resizable,true);
console.log('PASS 8 resize directions, invalid edges, fullscreen guard, failure propagation, main-only permission');

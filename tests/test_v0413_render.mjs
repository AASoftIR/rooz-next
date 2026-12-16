/** Regression against the old O(routines × checklist/history) render path. */
import assert from 'node:assert/strict';
globalThis.localStorage={getItem:()=>null,setItem:()=>{}};
globalThis.window={};
const {renderRoutineResults}=await import('../web/views.js');

const routines=Array.from({length:130},(_,i)=>({
 id:i+1,title:`Routine ${i}`,details:'A useful long-term schedule',category:'Work',
 schedule_kind:'daily',weekdays_mask:127,interval_days:1,month_day:1,start_date:'2020-01-01',
 due_time:'',remind_before:0,enabled:true,created_at:0,updated_at:i,completion_count:i,rule_json:'{}'
}));
const routine_items=routines.flatMap(r=>Array.from({length:14},(_,i)=>({
 id:r.id*100+i,routine_id:r.id,title:`Step ${i}`,details:'Notes about this step',
 position:i,required:true,weekdays_mask:127,depth:0,linked_routine_id:null
})));
const routine_item_completions=Array.from({length:15000},(_,i)=>({
 id:i+1,item_id:routine_items[i%routine_items.length].id,
 occurrence_date:`2026-11-${String((i%20)+1).padStart(2,'0')}`,completed_at:0
}));
const routine_completions=Array.from({length:6000},(_,i)=>({
 id:i+1,routine_id:routines[i%routines.length].id,
 occurrence_date:`2026-11-${String((i%20)+1).padStart(2,'0')}`,completed_at:0
}));
const snapshot={tasks:[],notes:[],routines,routine_items,routine_item_completions,routine_completions,focus_sessions:[],settings:{}};
const state={routineSearch:'',routineFilter:'all',language:'en'};
const began=performance.now();
const html=renderRoutineResults(snapshot,state,'2026-11-23');
const elapsed=performance.now()-began;
assert.equal((html.match(/class="routine-card liquid-surface/g)||[]).length,routines.length);
assert.match(html,/Step 0/);
assert.ok(elapsed<6000,`routine cards took ${Math.round(elapsed)}ms with large history`);
console.log(`PASS v0.4.13 indexed routine rendering (130 templates, 1,820 steps, 21,000 check-ins) in ${Math.round(elapsed)}ms`);

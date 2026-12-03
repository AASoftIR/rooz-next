import assert from 'node:assert/strict';

const values=new Map();
globalThis.localStorage={getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value)};
globalThis.window={};
const {backend}=await import('../web/backend.js');
const {serializeExport,parseImport}=await import('../web/transfer.js');
const base={id:0,title:'Plan this',details:'',due_date:'2026-11-23',due_time:'',category:'Work',done:false,priority:1,recurrence:'none',remind_before:0,position:0,alerted_for:'',snooze_until:0};
const a=await backend.saveTask(base);
const b=await backend.saveTask({...base,title:'Other'});
const fixed=await backend.saveTask({...base,title:'Meeting',due_time:'10:00'});

assert.throws(()=>backend.applyDayPlan('2026-11-23',[{id:a.id,due_time:'10:30'},{id:fixed.id,due_time:'12:00'}]),/stale/);
assert.equal((await backend.bootstrap()).tasks.find(t=>t.id===a.id).due_time,'','batch must be atomic');
const moved=await backend.applyDayPlan('2026-11-23',[{id:a.id,due_time:'10:30'},{id:b.id,due_time:'11:30'}]);
assert.equal(moved.length,2);
assert.throws(()=>backend.applyDayPlan('2026-11-23',[{id:a.id,due_time:'11:00'}]),/stale/);

const start=Math.floor(Date.now()/1000)-25*60;
const saved=await backend.logFocusSession(a.id,start,25*60);
assert.equal(saved.task_id,a.id);
assert.equal((await backend.bootstrap()).focus_sessions[0].duration_seconds,1500);
assert.throws(()=>backend.logFocusSession(null,start,12),/Invalid/);
assert.throws(()=>backend.logFocusSession(999999,start,1500),/no longer exists/);

const current=await backend.bootstrap();
assert.match(serializeExport(current,'focus-csv').content,/"25","Plan this"/);
assert.match(serializeExport(current,'markdown').content,/## Focus sessions/);
const portable=serializeExport(current,'json').content;
assert.equal(parseImport(portable,'Rooz.json').focus_sessions.length,1);
const oldBackup={...current};delete oldBackup.focus_sessions;
assert.deepEqual(parseImport(JSON.stringify(oldBackup),'old-0.4.12.json').focus_sessions,[]);

await backend.deleteTask(a.id);
assert.equal((await backend.bootstrap()).focus_sessions[0].task_id,null,'Deleting a task retains its focus history');

console.log('PASS v0.4.13 preview atomic plan, focus persistence, import compatibility and exports');

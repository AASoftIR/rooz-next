import assert from 'node:assert/strict';
import {proposeDay,estimatedMinutes,taskDateCounts,minutes} from '../web/autoplan.js';
import {focusInsight} from '../web/focus_ledger.js';

const date='2026-11-23';
const task=(id,title,changes={})=>({
  id,title,details:'',due_date:date,due_time:'',category:'Personal',done:false,
  priority:0,recurrence:'none',remind_before:0,position:id,alerted_for:'',snooze_until:0,...changes
});
const routine={id:1,title:'Stretch',details:'',category:'Personal',schedule_kind:'daily',
 weekdays_mask:127,interval_days:1,month_day:1,start_date:'2026-01-01',due_time:'11:00',
 remind_before:0,enabled:true,created_at:0,updated_at:0,completion_count:0,rule_json:'{}'};
const tasks=[
 task(1,'Fixed meeting',{due_time:'09:30'}),
 task(2,'Top priority',{due_date:'2026-11-21',priority:2,details:'Project research @45m'}),
 task(3,'Middle priority',{priority:1}),
 task(4,'Regular task'),
 task(5,'Recurring',{recurrence:'daily'}),
 task(6,'Already done',{done:true}),
 task(7,'Tomorrow task',{due_date:'2026-11-24'})
];
const snapshot={tasks,routines:[routine],notes:[],routine_completions:[],routine_items:[],routine_item_completions:[],focus_sessions:[],settings:{}};
assert.equal(estimatedMinutes(tasks[1]),45);
assert.equal(minutes('23:59'),1439);
assert.equal(minutes('24:00'),null);
assert.equal(taskDateCounts(tasks).get(date),5);
const plan=proposeDay(snapshot,date,{start:'09:00',end:'13:00',limit:8});
assert.deepEqual(plan.blocks.map(x=>x.taskId),[2,3,4]);
assert.equal(plan.blocks[0].wasOverdue,true);
assert.equal(plan.busyCount,2);
assert.equal(plan.considered,3);
assert.equal(plan.blocks.every(x=>!['09:30','11:00'].includes(x.at)),true);
for(const block of plan.blocks){
 const begin=minutes(block.at),finish=begin+block.minutes;
 assert.ok(finish<=13*60);
 assert.ok(!(begin<10*60&&finish>9*60+30),'fixed meeting must not overlap');
 assert.ok(!(begin<11*60+30&&finish>11*60),'routine must not overlap');
}
assert.throws(()=>proposeDay(snapshot,date,{start:'12:00',end:'12:30'}),/at least one hour/);
const crowded=proposeDay(snapshot,date,{start:'09:00',end:'10:00',limit:8});
assert.ok(crowded.overflow.length>0);
assert.equal(proposeDay(snapshot,date,{start:'09:00',end:'13:00',nowMinutes:12*60}).blocks.every(x=>minutes(x.at)>=12*60),true);

const at=(day,hour)=>Math.floor(new Date(`${day}T${hour}:00:00`).getTime()/1000);
const sessions=[
 {id:1,task_id:2,started_at:at('2026-11-20','10'),completed_at:at('2026-11-20','11'),duration_seconds:1500},
 {id:2,task_id:null,started_at:at('2026-11-21','10'),completed_at:at('2026-11-21','11'),duration_seconds:900},
 {id:3,task_id:2,started_at:at('2026-11-22','10'),completed_at:at('2026-11-22','11'),duration_seconds:2700}
];
const insight=focusInsight(sessions,new Date('2026-11-23T09:00:00'));
assert.equal(insight.todayMinutes,0);
assert.equal(insight.weekMinutes,85);
assert.equal(insight.allMinutes,85);
assert.equal(insight.streak,3,'streak survives an unfinished current day');
assert.equal(insight.week.length,7);
console.log('PASS v0.4.13 offline scheduling, collision protection, calendar count, focus ledger');

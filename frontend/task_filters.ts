import type {Task} from './backend.js';
export type TaskStatus='all'|'open'|'done';
export type TaskSort='manual'|'time'|'priority';
export function normalizeTaskSearch(value:string):string{return value.normalize('NFKC').toLowerCase().replace(/[يى]/g,'ی').replace(/ك/g,'ک').replace(/[\u064B-\u065F\u0670\u200C\u200D]/g,'').replace(/[۰-۹]/g,c=>String(c.charCodeAt(0)-1776)).replace(/[٠-٩]/g,c=>String(c.charCodeAt(0)-1632)).trim();}
export function selectTasks(tasks:readonly Task[],query='',status:TaskStatus='all',sort:TaskSort='manual',category='All'):Task[]{
 const terms=normalizeTaskSearch(query).split(/\s+/).filter(Boolean);
 return tasks.filter(t=>(category==='All'||t.category===category)&&(status==='all'||t.done===(status==='done'))&&(!terms.length||terms.every(term=>normalizeTaskSearch(`${t.title} ${t.details} ${t.category} ${t.due_time}`).includes(term)))).sort((a,b)=>Number(a.done)-Number(b.done)||(sort==='priority'?b.priority-a.priority:sort==='time'?(a.due_time||'99:99').localeCompare(b.due_time||'99:99'):0)||a.position-b.position||a.id-b.id);
}
export function taskDragAllowed(query='',status:TaskStatus='all',sort:TaskSort='manual',category='All'):boolean{return !query.trim()&&status==='all'&&sort==='manual'&&category==='All';}

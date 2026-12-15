/** Session aggregation is local, tiny, and independent of the UI renderer. */
import type {FocusSession} from './backend.js';

const dayKey=(date:Date)=>`${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
export type FocusInsight={todayMinutes:number;weekMinutes:number;allMinutes:number;streak:number;week:{date:string;minutes:number}[]};

export function focusInsight(sessions:FocusSession[],now=new Date()):FocusInsight{
 const totals=new Map<string,number>();
 let all=0;
 for(const session of sessions){
  if(session.duration_seconds<60||session.completed_at*1000>now.getTime()+60_000)continue;
  const day=dayKey(new Date(session.completed_at*1000));
  const value=session.duration_seconds/60;
  totals.set(day,(totals.get(day)||0)+value);all+=value;
 }
 const week=Array.from({length:7},(_,i)=>{const d=new Date(now);d.setHours(12,0,0,0);d.setDate(d.getDate()-6+i);const date=dayKey(d);return {date,minutes:Math.round(totals.get(date)||0)};});
 let d=new Date(now);d.setHours(12,0,0,0);
 // An unfinished current day does not reset yesterday's streak.
 if(!(totals.get(dayKey(d))||0))d.setDate(d.getDate()-1);
 let streak=0;
 while((totals.get(dayKey(d))||0)>0&&streak<10000){streak++;d.setDate(d.getDate()-1);}
 return {todayMinutes:Math.round(totals.get(dayKey(now))||0),weekMinutes:Math.round(week.reduce((s,w)=>s+w.minutes,0)),allMinutes:Math.round(all),streak,week};
}

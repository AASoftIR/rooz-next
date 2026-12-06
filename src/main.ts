import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open, save } from "@tauri-apps/plugin-dialog";
import "./styles.css";
import "./design-system.css";
import { uiIcon } from "./ui-icons";
import { importProxyProfiles, type ProxyProfile } from "./proxy-import";

type Job = {
  id:string; kind:string; title:string; source_url:string; output_path:string; status:string;
  progress:number; downloaded_bytes:number; total_bytes:number; speed_bps:number; eta_seconds:number;
  priority:number; list_id?:string|null; batch_id?:string|null; metadata:any; error?:string|null;
  created_at:number; updated_at:number; completed_at?:number|null;
};
type SmartCategoryRule={name:string;extensions:string[];domains:string[];subdir:string};
type CaptureRule={name:string;enabled:boolean;host_pattern:string;extension_pattern:string;min_bytes:number;action:string};
type Settings = {
  download_dir:string; max_active_jobs:number; max_jobs_per_host:number; http_connections:number; http_chunk_mib:number;
  proxy_url:string; proxy_enabled:boolean; auto_start_queue:boolean; bridge_port:number; bridge_token:string;
  youtube_concurrent_fragments:number; youtube_cookie_mode:string; youtube_cookies_browser:string;
  youtube_cookies_file:string; youtube_inspect_limit:number; telegram_default_interval:number;
  browser_offer_window:boolean;browser_discovery_enabled:boolean;browser_media_min_bytes:number;
  smart_categories_enabled:boolean;categories:SmartCategoryRule[];capture_rules:CaptureRule[];
  bandwidth_mode:string;bandwidth_limit_kbps:number;duplicate_policy:string;auto_extract_archives:boolean;verify_checksums:boolean;
  web_lab_browser:string;web_lab_timeout_seconds:number;
};
type DList={id:string;name:string;color:string;created_at:number};
type TgAccount={id:string;label:string;api_id:number;api_hash:string;phone:string;session_path:string;created_at:number;last_used_at:number};
type TgChat={id:number;title:string;username?:string|null;unread_count:number;pinned:boolean;archived:boolean;is_user:boolean;is_group:boolean;is_channel:boolean;date?:string|null};
type TgMessage={id:number;date?:string|null;text:string;sender_id:number;sender_name:string;out:boolean;media_type?:string|null;media_name?:string|null;media_size:number;peer_title:string;reply_to:number;paid_stars?:number;paid_available?:number;paid_locked?:number};
type YTEntry={id:string;title:string;url:string;webpage_url:string;duration?:number|null;uploader?:string|null;thumbnail?:string|null;entry_type:string};
type YTResult={title:string;source_type:string;webpage_url:string;thumbnail?:string|null;entries:YTEntry[];cookie_source?:string|null;truncated:boolean};
type SocialResult={platform:string;title:string;uploader:string;thumbnail:string;url:string;entries:{title:string;url:string;thumbnail:string}[];duration?:number|null;extractor:string};
type Automation={id:string;name:string;enabled:boolean;account_id:string;peer_id:number;peer_title:string;interval_seconds:number;media_types:string[];caption_regex?:string|null;output_dir:string;list_id?:string|null;auto_start:boolean;last_message_id:number;last_run_at:number;created_at:number};
type Schedule={id:string;name:string;enabled:boolean;list_id:string;run_at:number;repeat_mode:string;final_action:string;wake_before_seconds:number;last_run_at:number;created_at:number};
type BrowserCapture={id:string;url:string;filename:string;referrer:string;cookies:string;user_agent:string;content_type:string;size:number;page_url:string;page_title:string;status:string;created_at:number;job_id?:string|null;error?:string|null};
type LibraryItem={id:string;job_id:string;title:string;source:string;kind:string;path:string;size:number;completed_at:number;exists:boolean;metadata:any};

type BrowserResource={id:string;url:string;page_url:string;page_title:string;tab_id:number;kind:string;mime:string;filename:string;size:number;source:string;referrer:string;cookies:string;user_agent:string;created_at:number;last_seen_at:number};
type PageAnalyzeResult={title:string;final_url:string;mode:string;browser?:string|null;resources:Array<Omit<BrowserResource,"id"|"created_at"|"last_seen_at">>;notes:string[]};
type DownloadDiagnosis={ok:boolean;requested_url:string;final_url:string;filename:string;size:number;range_support:boolean;content_type:string;etag?:string|null;last_modified?:string|null;proxy_enabled:boolean;proxy_url:string;suggested_connections:number;elapsed_ms:number;engine:string};
type GrabberProject={id:string;name:string;url:string;settings:any;created_at:number;last_run_at:number};
type TelegramReplyRule={id:string;name:string;enabled:boolean;account_id:string;peer_id:number;peer_title:string;only_private:boolean;match_mode:string;pattern:string;response_text:string;download_media:boolean;interval_seconds:number;cooldown_seconds:number;cursor:any;last_run_at:number;created_at:number};
type ToolStatus={name:string;available:boolean;path?:string|null;version?:string|null};

type Drafts={
  globalUrl:string; quickBatch:string; youtubeUrl:string; socialUrl:string; youtubeSearch:string; telegramLinks:string;
  telegramSearch:string; telegramMediaSearch:string; telegramGlobalSearch:string; mediaInput:string; mediaOutput:string;
  grabberUrl:string;grabberQuery:string;grabberInclude:string;grabberExclude:string;
  doctorUrl:string;doctorMirrors:string;doctorChecksum:string;
};

const NAV = [
  ["home","◈","Overview"],["queue","⇩","Queue"],["library","▦","Library"],["browser","◎","Web / IDM"],["youtube","▶","YouTube"],["social","◉","Social Studio"],
  ["telegram","✦","Telegram"],["automations","⌁","Automations"],["insights","◫","Insights"],["network","◈","Proxy Core"],["tools","◇","Media Lab"],
  ["history","↺","History"],["settings","⚙","Settings"]
] as const;

const app = document.querySelector<HTMLDivElement>("#app")!;
const presentation = { focus: localStorage.getItem("omniget:focus") === "1", tone: localStorage.getItem("omniget:tone") === "iris" ? "iris" : "mint" };
const transferPulse = Array<number>(28).fill(0);
let lastPulseSample = 0;
const jobIndex = new Map<string,number>();
let badgeRefreshTimer:ReturnType<typeof setTimeout>|null=null;
function rebuildJobIndex(){jobIndex.clear();state.jobs.forEach((job,index)=>jobIndex.set(job.id,index));}
function scheduleBadgeRefresh(){if(badgeRefreshTimer!==null)return;badgeRefreshTimer=setTimeout(()=>{badgeRefreshTimer=null;updateBadges();},400);}
let refreshQueueView:(()=>void)|null=null;
let addedJobsRefreshTimer:ReturnType<typeof setTimeout>|null=null;
function scheduleAddedJobsRefresh(){
  if(addedJobsRefreshTimer!==null)return;
  addedJobsRefreshTimer=setTimeout(()=>{addedJobsRefreshTimer=null;
    if(state.page==="queue")refreshQueueView?.();else if(state.page==="telegram"){const q=document.getElementById("tg-queue-list");if(q){q.innerHTML=jobTable(state.jobs.filter(j=>j.kind==="telegram").slice(0,14),false);bindJobRows();}sampleTransferPulse(true);}else if(["home","youtube","social","insights"].includes(state.page))void renderPage();
  },220);
}
function toggleAccent() {
  presentation.tone = presentation.tone === "mint" ? "iris" : "mint";
  localStorage.setItem("omniget:tone", presentation.tone);
  document.querySelector(".app-shell")?.setAttribute("data-tone", presentation.tone);
  const btn = document.querySelector<HTMLButtonElement>("#accent-toggle");
  if (btn) btn.setAttribute("aria-label", `Accent: ${presentation.tone}. Switch color palette`);
}
function toggleFocusMode() {
  presentation.focus = !presentation.focus;
  localStorage.setItem("omniget:focus", presentation.focus ? "1" : "0");
  document.querySelector(".app-shell")?.classList.toggle("is-focus", presentation.focus);
  const btn = document.querySelector<HTMLButtonElement>("#layout-toggle");
  if (btn) { btn.setAttribute("aria-pressed", String(presentation.focus)); btn.title = presentation.focus ? "Expand navigation" : "Compact navigation"; btn.setAttribute("aria-label", btn.title); }
}
function sampleTransferPulse(force = false) {
  const now = Date.now();
  if (!force && now - lastPulseSample < 1300) return;
  lastPulseSample = now;
  const bps = state.jobs.filter(j => j.status === "downloading").reduce((total,j) => total + Math.max(0, j.speed_bps || 0), 0);
  transferPulse.shift(); transferPulse.push(bps);
  const bars = document.querySelectorAll<HTMLElement>("#transfer-pulse-bars .pulse-bar");
  if (bars.length) {
    const max = Math.max(1, ...transferPulse);
    bars.forEach((bar,i) => { bar.style.height = `${Math.max(5, Math.round(100 * transferPulse[i] / max))}%`; bar.dataset.active = transferPulse[i] ? "1" : "0"; });
  }
  const label = document.querySelector<HTMLElement>("#transfer-pulse-rate");
  if (label) label.textContent = fmtSpeed(bps);
  const chart = document.querySelector<HTMLElement>("#transfer-pulse-bars");
  if (chart) chart.setAttribute("aria-label", `Recent transfer rates. Current total ${fmtSpeed(bps)}. Peak ${fmtSpeed(Math.max(...transferPulse))}.`);
  updateQueueHealth();
  if(state.page==="telegram"){
    const jobs=state.jobs.filter(j=>j.kind==="telegram"),active=jobs.filter(j=>j.status==="downloading");
    for(const [id,value] of [["tg-active-count",String(active.length)],["tg-active-rate",fmtSpeed(active.reduce((a,j)=>a+j.speed_bps,0))],["tg-completed-volume",fmtBytes(jobs.filter(j=>j.status==="completed").reduce((a,j)=>a+j.downloaded_bytes,0))]]){const e=document.getElementById(id);if(e)e.textContent=value;}
  }
}

let rememberDrafts=localStorage.getItem("omniget:remember-drafts")==="1";
const DEFAULT_DRAFTS:Drafts={globalUrl:"",quickBatch:"",youtubeUrl:"",socialUrl:"",youtubeSearch:"",telegramLinks:"",telegramSearch:"",telegramMediaSearch:"",telegramGlobalSearch:"",mediaInput:"",mediaOutput:"",grabberUrl:"",grabberQuery:"",grabberInclude:"",grabberExclude:"",doctorUrl:"",doctorMirrors:"",doctorChecksum:""};
function loadDrafts():Drafts{try{if(!rememberDrafts){localStorage.removeItem("omniget:drafts");return {...DEFAULT_DRAFTS};}return {...DEFAULT_DRAFTS,...JSON.parse(localStorage.getItem("omniget:drafts")||"{}")};}catch{return {...DEFAULT_DRAFTS};}}
let draftSaveTimer:ReturnType<typeof setTimeout>|null=null;
function saveDrafts(){if(draftSaveTimer!==null)clearTimeout(draftSaveTimer);if(!rememberDrafts)return;draftSaveTimer=setTimeout(()=>{draftSaveTimer=null;if(rememberDrafts)try{localStorage.setItem("omniget:drafts",JSON.stringify(state.drafts));}catch{}},250);}
const queueLens={query:"",status:"",list:"",kind:"",limit:120};

const state = {
  page: localStorage.getItem("omniget:page") || "home",
  jobs: [] as Job[], lists: [] as DList[], settings: null as Settings|null, selected: new Set<string>(),
  accounts: [] as TgAccount[], activeAccount: "", tgSection: "downloads" as "downloads"|"chats"|"search"|"accounts",
  chats: [] as TgChat[], activeChat: null as TgChat|null, messages: [] as TgMessage[],
  mediaItems: [] as TgMessage[], mediaSelected: new Set<number>(), mediaOffset:0,
  yt: null as YTResult|null, ytSelected: new Set<string>(), ytFilter:"all", ytFormat:"bestvideo*+bestaudio/best",
  ytAudio:false, ytAudioFormat:"mp3", ytSubs:false, ytSponsor:false, ytDir:"", ytList:"",
  ytArchive:true, ytSplitChapters:false, ytWriteDescription:false, ytWriteThumbnail:false, ytWriteInfo:false, ytSubtitleFormat:"best", ytContainer:"mkv", ytClipStart:"", ytClipEnd:"", ytSubtitleLanguages:"en.*,fa.*,fr.*",
  social:null as SocialResult|null, socialAudio:false, socialDir:"", socialList:"", socialCookie:"",
  automations: [] as Automation[], schedules: [] as Schedule[], drafts: loadDrafts(),
  cookieCandidates: [] as string[], browserCaptures: [] as BrowserCapture[],
  captureOfferQueue: [] as BrowserCapture[], captureDialogActive:false,
  browserSection:"radar" as "radar"|"doctor"|"grabber"|"captures"|"pair", browserResources:[] as BrowserResource[], browserSelected:new Set<string>(), downloadDiagnosis:null as DownloadDiagnosis|null, grabberResult:null as PageAnalyzeResult|null, grabberSelected:new Set<string>(), grabberProjects:[] as GrabberProject[],
  tgGlobalResults:[] as any[], replyRules:[] as TelegramReplyRule[],
};

function el<T extends HTMLElement=HTMLElement>(id:string):T{return document.getElementById(id) as T;}
function esc(v:unknown):string{return String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]??c));}
function fmtBytes(n:number){if(!n||n<0)return "0 B";const units=["B","KB","MB","GB","TB"];let i=0,x=n;while(x>=1024&&i<units.length-1){x/=1024;i++;}return `${x>=10||i===0?x.toFixed(0):x.toFixed(1)} ${units[i]}`;}
function fmtSpeed(n:number){return n>0?`${fmtBytes(n)}/s`:"—";}
function fmtEta(n:number){if(!n||n<0)return "—";const h=Math.floor(n/3600),m=Math.floor((n%3600)/60),s=n%60;return h?`${h}h ${m}m`:m?`${m}m ${s}s`:`${s}s`;}
function fmtDate(ts?:number|null){return ts?new Date(ts*1000).toLocaleString():"—";}
function fmtDuration(sec?:number|null){if(!sec)return "";const h=Math.floor(sec/3600),m=Math.floor((sec%3600)/60),s=Math.floor(sec%60);return h?`${h}:${String(m).padStart(2,"0")}:${String(s).padStart(2,"0")}`:`${m}:${String(s).padStart(2,"0")}`;}
function kindIcon(k:string){return uiIcon(k==="youtube"?"youtube":k==="telegram"?"telegram":"queue",18);}
function statusClass(s:string){return `status status-${["queued","starting","downloading","paused","failed","completed","cancelled"].includes(s)?s:"unknown"}`;}
function relPath(p:string){return p.length>62?`…${p.slice(-60)}`:p;}
function selectedListOptions(value:string|null|undefined=""){return `<option value="">No list</option>${state.lists.map(l=>`<option value="${esc(l.id)}" ${l.id===value?"selected":""}>${esc(l.name)}</option>`).join("")}`;}
function accountOptions(){return state.accounts.map(a=>`<option value="${esc(a.id)}" ${a.id===state.activeAccount?"selected":""}>${esc(a.label)}</option>`).join("");}
function cookieCandidateLabel(spec:string){
  const [browser,...rest]=spec.split(":");
  const profile=rest.join(":");
  const pretty=browser.charAt(0).toUpperCase()+browser.slice(1);
  if(!profile)return pretty;
  const bits=profile.split("/").filter(Boolean);
  return `${pretty} — ${bits[bits.length-1]||profile}`;
}

function humanError(raw:string){
  if(/Configured proxy refused|Explicit proxy .*enabled but/i.test(raw))return "The explicit proxy is unavailable. Start the local proxy, or disable it when using a normal system/TUN VPN.";
  if(/sign in to confirm|not a bot/i.test(raw))return "YouTube asked for authentication. OmniGet will use your browser cookies when Auto cookies is enabled.";
  if(/timed out|stalled for/i.test(raw))return "The remote server stopped responding. Check the route, retry, or run Web / IDM → Download Doctor.";
  if(/HTTP 401|Authentication is required/i.test(raw))return "This download needs authentication. Capture it from the browser so OmniGet receives its cookies and referrer.";
  if(/HTTP 403|server refused/i.test(raw))return "The server rejected the request. The URL may be temporary or require browser cookies/referrer; recapture it with the extension.";
  if(/HTTP 429|rate-limit/i.test(raw))return "The server is rate-limiting the download. Retry later or reduce HTTP connections.";
  if(/All .* download source\(s\) failed/i.test(raw))return "Every configured source/mirror failed. Open details or use Download Doctor to see the exact network reason.";
  if(/connection refused|connect error/i.test(raw))return "The connection was refused. If an explicit proxy is enabled, verify that it is actually listening.";
  return raw.split("\n")[0]||raw;
}
function toast(message:string,type:"ok"|"error"|"info"="info",detail=""){
  const root=document.querySelector<HTMLElement>("#toasts")||document.body.appendChild(Object.assign(document.createElement("div"),{id:"toasts"}));
  const node=document.createElement("div");node.className=`toast ${type}`;
  node.innerHTML=`<div class="toast-icon">${type==="ok"?"✓":type==="error"?"!":"i"}</div><div><b>${type==="error"?"Something failed":type==="ok"?"Done":"OmniGet"}</b><span>${esc(message)}</span>${detail?`<details><summary>Technical details</summary><pre>${esc(detail)}</pre></details>`:""}</div>`;
  root.appendChild(node);setTimeout(()=>node.remove(),type==="error"?11000:4500);
}
async function call<T>(cmd:string,args:Record<string,unknown>={}):Promise<T>{
  try{return await invoke<T>(cmd,args);}catch(e:unknown){const raw=typeof e==="string"?e:e instanceof Error?e.message:String(e);toast(humanError(raw),"error",raw);throw e;}
}

function shell(){
  app.innerHTML=`<div class="app-shell ${presentation.focus?"is-focus":""}" data-tone="${presentation.tone}">
    <aside class="sidebar">
      <div class="brand"><div class="brand-mark" aria-hidden="true"><span class="brand-glyph">O</span><span class="brand-satellite"></span></div><div><strong>OmniGet</strong><small>DOWNLOAD WORKSPACE</small></div></div>
      <nav>${NAV.map(([id,icon,label])=>`<button data-nav="${id}" class="nav-item ${state.page===id?"active":""}"><span class="nav-icon">${uiIcon(id)}</span><span>${label}</span><i data-badge="${id}"></i></button>`).join("")}</nav>
      <div class="sidebar-foot"><div class="engine-line"><span class="health-dot"></span><span>Local-first engine</span></div><small>v0.14.1 · Telegram Search Recovery</small></div>
    </aside>
    <main class="main">
      <header class="topbar"><div class="topbar-identity"><span class="topbar-eyebrow">WORKSPACE / <b>${esc(NAV.find(n=>n[0]===state.page)?.[2]||"Overview")}</b></span></div><div class="command-wrap"><span>${uiIcon("search",18)}</span><input id="global-add" value="${esc(state.drafts.globalUrl)}" placeholder="Paste a URL to download or analyze…" aria-label="Quick-add URL"><button id="global-add-btn" class="primary small">${uiIcon("arrow",16)} Add</button></div><button id="command-trigger" class="command-trigger" title="Search commands and downloads (Ctrl/⌘ K)" aria-label="Open command center">${uiIcon("search",16)}<span>Commands</span><kbd>⌘ K</kbd></button><button id="accent-toggle" class="icon-btn accent-toggle" aria-label="Accent: ${presentation.tone}. Switch color palette" title="Switch accent" >${uiIcon("spark",19)}</button><button id="layout-toggle" class="icon-btn focus-toggle" aria-label="${presentation.focus?"Expand navigation":"Compact navigation"}" aria-pressed="${presentation.focus}" title="${presentation.focus?"Expand navigation":"Compact navigation"}">${uiIcon("focus",19)}</button><button id="refresh-page" class="icon-btn" aria-label="Refresh page" title="Refresh">${uiIcon("refresh",19)}</button></header>
      <section id="view" class="view"></section>
    </main>
  </div><div id="modal-root"></div><div id="toasts"></div>`;
  document.querySelectorAll<HTMLElement>("[data-nav]").forEach(n=>n.onclick=()=>go(n.dataset.nav||"home"));
  const g=el<HTMLInputElement>("global-add");g.oninput=()=>{state.drafts.globalUrl=g.value;saveDrafts();};g.onkeydown=e=>{if(e.key==="Enter")void globalAdd();};
  g.onpaste=e=>{
    const lines=(e.clipboardData?.getData("text/plain")||"").split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
    if(lines.length<2||lines.length>100||!lines.every(line=>safeHttpUrl(line)))return;
    // A single-line field would silently concatenate pasted URLs. Offer the
    // complete list in Quick Batch without losing a previously written draft.
    e.preventDefault();state.drafts.quickBatch=[state.drafts.quickBatch.trim(),...lines].filter(Boolean).join("\n");
    state.drafts.globalUrl="";saveDrafts();void go("home").then(()=>{el<HTMLTextAreaElement>("quick-batch")?.focus();toast(`${lines.length} links prepared in Quick Batch. Review and add when ready.`,"ok");});
  };
  el("global-add-btn").onclick=()=>void globalAdd();el("command-trigger").onclick=showCommandPalette;el("refresh-page").onclick=()=>void renderPage(true);el("layout-toggle").onclick=toggleFocusMode;el("accent-toggle").onclick=toggleAccent;updateBadges();
}
async function go(page:string){state.page=page;localStorage.setItem("omniget:page",page);shell();await renderPage();}

async function bootstrap(){
  const captureId=new URLSearchParams(location.search).get("capture");
  if(captureId){await renderStandaloneCapture(captureId);return;}
  shell();
  const [settings,lists,accounts,cookies]=await Promise.all([
    call<Settings>("get_settings"),call<DList[]>("list_download_lists"),call<TgAccount[]>("telegram_accounts"),call<string[]>("youtube_cookie_candidates")
  ]);
  state.settings=settings;state.lists=lists;state.accounts=accounts;state.cookieCandidates=cookies;
  if(accounts[0])state.activeAccount=accounts[0].id;
  await refreshJobs();
  await listen<Job>("job-update",e=>upsertJob(e.payload));
  // A 100-item browser batch can emit 100 events in a single tick. Coalesce
  // expensive view rebuilds instead of wiping selection/focus 100 times.
  await listen<Job>("job-added",e=>{upsertJob(e.payload);scheduleAddedJobsRefresh();});
  await listen<string>("automation-error",e=>{recordAutomationActivity("Error",String(e.payload));toast("Telegram automation error","error",String(e.payload));});
  await listen<any>("telegram-auto-reply",e=>recordAutomationActivity("Processed",`${e.payload.rule||"Rule"} · ${e.payload.peer_title||e.payload.peer_id} · message ${e.payload.message_id}`));
  await listen<BrowserCapture>("browser-capture-offer",e=>queueBrowserOffer(e.payload));
  await listen<any>("browser-focus",e=>{const u=String(e.payload?.page_url||"");if(u){state.drafts.grabberUrl=u;saveDrafts();}state.page="browser";state.browserSection=u?"grabber":"radar";localStorage.setItem("omniget:page","browser");shell();void renderBrowser();});
  await listen<any>("browser-resources",e=>{
    if(Array.isArray(e.payload)){
      const merged=new Map<string,BrowserResource>();
      for(const r of [...e.payload,...state.browserResources]){
        const key=`${r.page_url||""}|${r.url}`;
        const old=merged.get(key);
        if(!old||Number(r.size||0)>Number(old.size||0))merged.set(key,r);
      }
      state.browserResources=[...merged.values()].slice(0,1000);
    }
    // Do not replace the entire desktop view for every single browser request:
    // that loses selection/search/focus and can freeze pages with many segments.
    if(state.page==="browser"&&state.browserSection==="radar")scheduleRadarVisualRefresh();
  });
  await listen<any>("browser-heartbeat",()=>{const n=document.querySelector<HTMLElement>("#browser-bridge-health");if(n){n.textContent="Extension connected";n.classList.add("ok");}});
  await listen<any>("browser-bridge-listening",()=>{if(state.page==="browser")void renderBrowser();});
  installShortcuts();
  await renderPage();
}

async function renderStandaloneCapture(id:string){
  document.documentElement.classList.add("capture-document");
  const [settings,lists,capture]=await Promise.all([call<Settings>("get_settings"),call<DList[]>("list_download_lists"),call<BrowserCapture|null>("browser_get_capture",{id})]);
  state.settings=settings;state.lists=lists;
  if(!capture){app.innerHTML=`<div class="capture-window-shell">${empty("!","Capture expired","The browser request is no longer waiting for a decision.")}</div>`;return;}
  const filename=capture.filename||"Browser download";
  app.innerHTML=`<main class="capture-window-shell"><div class="capture-titlebar"><div class="capture-app-icon">⇩</div><div><span>OmniGet Web Capture</span><h1>Download File Info</h1></div><span class="focus-badge">Browser paused</span></div>
  <section class="capture-preview"><div class="capture-file-icon">${kindIcon("http")}</div><div><b>${esc(filename)}</b><small>${esc(capture.content_type||"HTTP download")} ${capture.size>0?`· ${fmtBytes(capture.size)}`:""}</small><p>${esc(capture.page_title||capture.page_url||capture.url)}</p></div></section>
  <div class="capture-fields"><label>File name<input id="stand-cap-name" value="${esc(filename)}"></label><label>Source URL<input value="${esc(capture.url)}" readonly></label><label>Save folder<div class="input-action"><input id="stand-cap-dir" value="${esc(settings.download_dir)}"><button id="stand-cap-browse">Choose…</button></div></label><label>Download list<select id="stand-cap-list">${selectedListOptions()}</select></label><label class="check"><input id="stand-cap-start" type="checkbox" checked> Start immediately</label></div>
  <div class="capture-options"><span>${capture.cookies?"✓ Cookies captured":"○ No cookie header"}</span><span>${capture.referrer?"✓ Referrer captured":"○ No referrer"}</span><span>✓ Resume + segmented/media engine</span><span>✓ Smart category routing</span></div>
  <footer class="capture-footer">${capture.page_url?`<button id="stand-cap-source">Source page</button>`:""}<button id="stand-cap-browser">Keep in browser</button><span class="spacer"></span><button id="stand-cap-later">Add paused</button><button id="stand-cap-go" class="primary">Download now</button></footer></main><div id="toasts"></div>`;
  el("stand-cap-browse").onclick=async()=>{const p=await open({directory:true});if(typeof p==="string")el<HTMLInputElement>("stand-cap-dir").value=p;};
  const resolve=async(accept:boolean,start:boolean)=>{await call("browser_resolve_capture",{id,accept,outputDir:accept?el<HTMLInputElement>("stand-cap-dir").value:null,listId:accept?(el<HTMLSelectElement>("stand-cap-list").value||null):null,startImmediately:start,filename:accept?el<HTMLInputElement>("stand-cap-name").value:null});await call("close_capture_window",{id});};
  if(capture.page_url)el("stand-cap-source").onclick=()=>void call("open_path",{path:capture.page_url});
  el("stand-cap-browser").onclick=()=>void resolve(false,false);el("stand-cap-later").onclick=()=>void resolve(true,false);el("stand-cap-go").onclick=()=>void resolve(true,el<HTMLInputElement>("stand-cap-start").checked);
  window.addEventListener("keydown",e=>{if(e.key==="Escape")void resolve(false,false);if((e.ctrlKey||e.metaKey)&&e.key==="Enter")void resolve(true,true);});
}

function installShortcuts(){
  window.addEventListener("keydown",e=>{const mod=e.ctrlKey||e.metaKey;if(!mod)return;const key=e.key.toLowerCase();if(key==="l"){e.preventDefault();el<HTMLInputElement>("global-add")?.focus();el<HTMLInputElement>("global-add")?.select();}else if(key==="k"){e.preventDefault();showCommandPalette();}else if(key==="1"){e.preventDefault();void go("browser");}else if(key==="2"){e.preventDefault();void go("youtube");}else if(key==="3"){e.preventDefault();void go("telegram");}else if(key==="j"){e.preventDefault();void go("queue");}else if(key==="\\"){e.preventDefault();toggleFocusMode();}});
}
function showCommandPalette(){
  if(document.querySelector("#cmd-query"))return;
  type Command={name:string;description:string;group:string;run:()=>void|Promise<void>};
  const actions:Command[]=[
    ...NAV.map(([id,,label])=>({name:`Open ${label}`,description:`Switch to ${label} workspace`,group:"Workspace",run:()=>go(id)})),
    {name:"Analyze a web page",description:"Open Smart Page Grabber",group:"Tools",run:()=>{state.browserSection="grabber";return go("browser");}},
    {name:"Find browser media",description:"Show browser Media Radar",group:"Tools",run:()=>{state.browserSection="radar";return go("browser");}},
    {name:"Search Telegram",description:"Search channels, chats and messages",group:"Tools",run:()=>{state.tgSection="search";return go("telegram");}},
    {name:"Retry failed downloads",description:`${state.jobs.filter(j=>j.status==="failed").length} failed jobs`,group:"Queue actions",run:()=>runRecovery("failed")},
    {name:"Resume paused downloads",description:`${state.jobs.filter(j=>j.status==="paused").length} paused jobs`,group:"Queue actions",run:()=>runRecovery("paused")},
    {name:"Switch color accent",description:"Mint / iris · saved locally",group:"Appearance",run:toggleAccent},
    {name:"Toggle compact navigation",description:"Show more space for downloads",group:"Appearance",run:toggleFocusMode},
    ...state.jobs.filter(j=>["failed","paused","downloading","queued"].includes(j.status)).slice(0,10).map(j=>({name:j.title,description:`${j.status} · ${j.kind}`,group:"Recent jobs",run:async()=>{await go("queue");const q=el<HTMLInputElement>("job-search");q.value=j.title;q.dispatchEvent(new Event("input"));}}))
  ];
  modal(`<div class="command-palette" role="dialog" aria-label="OmniGet command center"><div class="command-prompt"><span>⌘</span><input id="cmd-query" role="combobox" aria-controls="cmd-results" aria-expanded="true" aria-autocomplete="list" autocomplete="off" placeholder="Search commands, downloads, or paste a link…"><kbd>ESC</kbd></div><div class="command-hint">Navigate, recover downloads, or paste a URL. ↑ ↓ to move · Enter to run</div><div id="cmd-results" role="listbox" aria-label="Commands"></div></div>`,"Close",()=>closeModal(),false);
  const q=el<HTMLInputElement>("cmd-query"),root=el("cmd-results");let active=0;let visible:number[]=[];let urlAction=false;
  const isUrl=(raw:string)=>{try{const u=new URL(raw);return ["http:","https:"].includes(u.protocol);}catch{return false;}};
  const draw=()=>{
    const query=q.value.trim(),needle=query.toLowerCase();
    visible=actions.map((_,i)=>i).filter(i=>!needle||`${actions[i].name} ${actions[i].description} ${actions[i].group}`.toLowerCase().includes(needle)).slice(0,32);
    urlAction=isUrl(query);active=Math.min(active,Math.max(0,visible.length+(urlAction?1:0)-1));
    const buttons=[...(urlAction?[`<button role="option" data-command-url="1" class="command-result" aria-selected="false"><span class="command-avatar">↗</span><span><b>Route this URL to the right downloader</b><small>${esc(query.slice(0,110))}</small></span><kbd>↵</kbd></button>`]:[]),...visible.map(i=>`<button role="option" data-cmd="${i}" class="command-result" aria-selected="false"><span class="command-avatar">${actions[i].group==="Recent jobs"?"⇩":actions[i].group==="Workspace"?"◈":"✦"}</span><span><b>${esc(actions[i].name)}</b><small>${esc(actions[i].group)} · ${esc(actions[i].description)}</small></span><kbd>↵</kbd></button>`)];
    root.innerHTML=buttons.join("")||`<p class="command-empty">No results. Try a workspace name or paste a valid URL.</p>`;
    root.querySelectorAll<HTMLButtonElement>("button").forEach((button,i)=>{button.onclick=()=>execute(i);button.setAttribute("aria-selected",String(i===active));});
  };
  const execute=(index:number)=>{
    if(urlAction&&index===0){state.drafts.globalUrl=q.value.trim();saveDrafts();closeModal();void globalAdd();return;}
    const action=actions[visible[index-(urlAction?1:0)]];if(!action)return;closeModal();void action.run();
  };
  q.oninput=()=>{active=0;draw();};
  q.onkeydown=e=>{
    if(e.key==="Escape"){e.preventDefault();closeModal();}
    else if(e.key==="ArrowDown"||e.key==="ArrowUp"){
      e.preventDefault();const n=visible.length+(urlAction?1:0);if(!n)return;active=(active+(e.key==="ArrowDown"?1:n-1))%n;
      root.querySelectorAll<HTMLButtonElement>("button").forEach((b,i)=>b.setAttribute("aria-selected",String(i===active)));
      root.querySelectorAll<HTMLButtonElement>("button")[active]?.scrollIntoView({block:"nearest"});
    }else if(e.key==="Enter"){e.preventDefault();execute(active);}
  };
  draw();requestAnimationFrame(()=>q.focus());
}

async function runRecovery(status:"failed"|"paused"){
  const ids=state.jobs.filter(j=>j.status===status).map(j=>j.id);
  if(!ids.length){toast(`No ${status} downloads to recover`,"info");return;}
  await call("batch_job_action",{ids,action:status==="failed"?"retry":"resume"});
  await refreshJobs();toast(`${ids.length} ${status} download(s) submitted to the scheduler`,"ok");
  if(state.page==="home"||state.page==="queue")await renderPage();
}

const dirtyJobRows=new Map<string,Job>();
let jobFrame=0;
function upsertJob(job:Job){const i=jobIndex.get(job.id);const previous=i===undefined?null:state.jobs[i];if(i!==undefined)state.jobs[i]=job;else{state.jobs.unshift(job);rebuildJobIndex();}if(previous&&previous.status!==job.status&&state.page==="queue")scheduleAddedJobsRefresh();scheduleBadgeRefresh();dirtyJobRows.set(job.id,job);if(!jobFrame)jobFrame=requestAnimationFrame(()=>{jobFrame=0;for(const latest of dirtyJobRows.values())softJobUpdate(latest);dirtyJobRows.clear();sampleTransferPulse();});}
function softJobUpdate(job:Job){
  const row=document.querySelector<HTMLElement>(`[data-job="${CSS.escape(job.id)}"]`);if(!row)return;
  const status=row.querySelector<HTMLElement>(".job-status");if(status){status.className=`job-status ${statusClass(job.status)}`;status.textContent=job.status;}
  const p=row.querySelector<HTMLElement>(".progress-fill");const progressBox=p?.parentElement;if(progressBox)progressBox.classList.toggle("indeterminate",job.status==="starting");if(p)p.style.width=`${job.status==="starting"?34:Math.max(0,Math.min(100,job.progress))}%`;
  const pct=row.querySelector<HTMLElement>(".job-pct");if(pct)pct.textContent=job.status==="starting"?"Preparing / authenticating…":`${job.progress.toFixed(1)}%`;
  const speed=row.querySelector<HTMLElement>(".job-speed");if(speed)speed.textContent=fmtSpeed(job.speed_bps);
  const eta=row.querySelector<HTMLElement>(".job-eta");if(eta)eta.textContent=fmtEta(job.eta_seconds);
  let errorBox=row.querySelector<HTMLElement>(".job-error");
  if(job.error){
    const html=`⚠ ${esc(humanError(job.error))}<button data-job-error="${esc(job.id)}">details</button>`;
    if(errorBox)errorBox.innerHTML=html;else{row.insertAdjacentHTML("beforeend",`<div class="job-error">${html}</div>`);errorBox=row.querySelector<HTMLElement>(".job-error");}
    const details=errorBox?.querySelector<HTMLElement>("[data-job-error]");if(details)details.onclick=e=>{e.stopPropagation();modal(`<h2>Download error</h2><p>${esc(job.title)}</p><pre class="error-pre">${esc(job.error||"")}</pre>`,"Close",()=>closeModal(),false);};
  }else errorBox?.remove();
}
async function refreshJobs(){state.jobs=await call<Job[]>("list_jobs",{status:null,listId:null,limit:800,offset:0});rebuildJobIndex();updateBadges();}
function updateBadges(){
  const q=state.jobs.filter(j=>["queued","starting","downloading","paused"].includes(j.status)).length;
  const h=state.jobs.filter(j=>["completed","failed","cancelled"].includes(j.status)).length;
  for(const [id,v] of Object.entries({queue:q,history:h})) { const n=document.querySelector<HTMLElement>(`[data-badge="${id}"]`);if(n)n.textContent=v?String(v):""; }
}

function safeHttpUrl(raw:string):boolean{try{const u=new URL(raw);return ["http:","https:"].includes(u.protocol)&&!u.username&&!u.password;}catch{return false;}}
async function globalAdd(){
  const raw=state.drafts.globalUrl.trim();if(!raw)return;
  if(!safeHttpUrl(raw)){toast("Enter a full HTTP(S) URL to download","error");return;}
  const url=new URL(raw),host=url.hostname.toLowerCase();
  if(["t.me","telegram.me","www.telegram.me"].includes(host)){state.drafts.telegramLinks=url.href;saveDrafts();state.tgSection="downloads";await go("telegram");return;}
  if(host==="youtu.be"||host==="youtube.com"||host.endsWith(".youtube.com")){state.drafts.youtubeUrl=url.href;saveDrafts();await go("youtube");return;}
  if(socialPlatform(url.href)){state.drafts.socialUrl=url.href;state.social=null;saveDrafts();await go("social");return;}
  await call<Job>("enqueue_url",{request:{url:url.href,title:null,output_dir:null,list_id:null,headers:null}});state.drafts.globalUrl="";saveDrafts();shell();toast("Added to the unified queue","ok");
}

async function renderPage(force=false){if(force)await refreshJobs();switch(state.page){
  case"home":return renderHome();case"queue":return renderQueue();case"library":return renderLibrary();case"youtube":return renderYouTube();case"social":return renderSocial();case"telegram":return renderTelegram();case"automations":return renderAutomations();case"insights":return renderInsights();case"network":return renderNetwork();case"tools":return renderTools();case"browser":return renderBrowser();case"history":return renderHistory();case"settings":return renderSettings();default:return renderHome();
}}
function pageHead(title:string,sub:string,actions=""){return `<div class="page-head"><div><h1>${title}</h1><p>${sub}</p></div><div class="page-actions">${actions}</div></div>`;}
function empty(icon:string,title:string,text:string){return `<div class="empty"><div class="empty-icon">${icon}</div><h3>${title}</h3><p>${text}</p></div>`;}
function stat(label:string,value:string|number,icon:string){return `<div class="stat-card"><div class="stat-icon">${icon}</div><div><small>${label}</small><strong>${value}</strong></div></div>`;}
function tabs(items:[string,string][],active:string,prefix:string){return `<div class="tabs">${items.map(([id,label])=>`<button data-tab="${prefix}:${id}" class="${active===id?"active":""}">${label}</button>`).join("")}</div>`;}

async function renderHome(){
  const stats=await call<any>("get_dashboard");const active=state.jobs.filter(j=>["starting","downloading","queued"].includes(j.status)).slice(0,6);
  const failed=state.jobs.filter(j=>j.status==="failed"),paused=state.jobs.filter(j=>j.status==="paused");
  const recoveryTip=failed.some(j=>/HTTP 429|rate.limit/i.test(j.error||""))?"Some servers are rate-limiting requests. Space out retries or lower HTTP connections in Settings.":
    failed.some(j=>/HTTP 40[13]|authentication|forbidden/i.test(j.error||""))?"Some links need a fresh authenticated browser capture. Open Media Radar and capture the source again.":
    failed.some(j=>/proxy|connection refused/i.test(j.error||""))?"Check the configured proxy or connection before retrying these downloads.":
    failed.some(j=>/timeout|stalled|network/i.test(j.error||""))?"A network connection stalled. Try Download Doctor to inspect range support before retrying.":
    failed.length?"Inspect the first failure and retry only when its source becomes available.":"Everything looks healthy. Paused downloads can be resumed without losing their place.";
  el("view").innerHTML=`${pageHead("Download cockpit","Three specialized engines, one queue, one library.")}
  <div class="stats-grid">${stat("Queued",stats.queued,"⌛")}${stat("Active",stats.active,"⚡")}${stat("Completed",stats.completed,"✓")}${stat("Downloaded",fmtBytes(stats.downloaded_bytes),"◉")}${stat("Live speed",fmtSpeed(stats.active_speed_bps),"⇧")}</div>
  <section class="transfer-pulse" aria-label="Recent transfer activity"><div class="pulse-description"><span class="eyebrow">LIVE TELEMETRY</span><div class="pulse-title">Transfer pulse <span class="pulse-online"><i></i> Local engine</span></div><p>Lightweight, in-memory throughput sampling. No analytics or external calls.</p></div><div class="pulse-readout"><strong id="transfer-pulse-rate">${fmtSpeed(stats.active_speed_bps)}</strong><span>Aggregate speed · recent samples</span></div><div class="pulse-bars" id="transfer-pulse-bars" role="img" aria-label="Recent transfer throughput">${transferPulse.map((v,i)=>`<i class="pulse-bar" data-active="${v>0?1:0}" style="height:5%" aria-hidden="true"></i>`).join("")}</div></section>
  <section class="recovery-center" aria-label="Smart queue recovery"><div class="recovery-signal"><span class="recovery-orb">${failed.length?"!":"✓"}</span><div><span class="eyebrow">SMART QUEUE CONTROL</span><h2>${failed.length?`${failed.length} download(s) need attention`:"Your queue is under control"}</h2><p>${esc(recoveryTip)}</p></div></div><div class="recovery-actions"><span class="recovery-count"><b>${paused.length}</b><small>Paused</small></span><button id="recover-paused" ${paused.length?"":"disabled"}>Resume paused</button><button id="recover-failed" class="${failed.length?"recovery-urgent":""}" ${failed.length?"":"disabled"}>Retry failed (${failed.length})</button><button id="recovery-doctor" title="Inspect troublesome URLs with Download Doctor">Diagnose ↗</button></div></section>
  <div class="home-grid"><section class="panel"><div class="section-head"><div><h2>Quick batch</h2><p>One URL per line. Web and YouTube routes are detected automatically.</p></div><span class="chip">smart routing</span></div>
    <textarea id="quick-batch" rows="7" placeholder="https://example.com/file.iso\nhttps://youtube.com/watch?v=…">${esc(state.drafts.quickBatch)}</textarea>
    <div class="row"><select id="quick-list">${selectedListOptions()}</select><button id="quick-folder">Choose folder</button><span id="quick-dir" class="path-label">${esc(state.settings?.download_dir||"")}</span><button id="quick-add" class="primary">Add batch</button></div>
  </section><section class="panel"><div class="section-head"><div><h2>Source engines</h2><p>Deep workflows stay source-aware.</p></div></div>
    <button class="engine-card" data-jump="queue"><b>⇩ Accelerated web</b><span>Range workers · resume manifests · browser interception</span></button>
    <button class="engine-card" data-jump="youtube"><b>▶ YouTube Studio</b><span>Cookies · channels · playlists · Shorts · quality presets</span></button>
    <button class="engine-card" data-jump="telegram"><b>✦ Telegram Vault</b><span>Private chats · media browser · bot sessions · automations</span></button>
    <button class="engine-card" data-jump="social"><b>◉ Social Studio</b><span>Instagram reels/posts · X/Twitter status videos · metadata preview</span></button>
    <button class="engine-card" data-jump="insights"><b>◫ Intelligence</b><span>Success trends · source mix · failure advice · local metrics</span></button>
  </section></div>
  <section class="panel running-panel"><div class="section-head"><div><h2>Running now</h2><p>Live progress without blocking navigation.</p></div><button class="link-btn" data-jump="queue">Open full queue →</button></div>${active.length?jobTable(active,false):empty("⇩","Nothing active","Your next download will appear here.")}</section>`;
  const batch=el<HTMLTextAreaElement>("quick-batch");batch.oninput=()=>{state.drafts.quickBatch=batch.value;saveDrafts();};
  let folder:string|null=null;el("quick-folder").onclick=async()=>{const p=await open({directory:true});if(typeof p==="string"){folder=p;el("quick-dir").textContent=relPath(p);}};
  el("quick-add").onclick=async()=>{const urls=batch.value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);if(!urls.length)return;await call<Job[]>("enqueue_batch",{urls,outputDir:folder,listId:(el<HTMLSelectElement>("quick-list").value||null)});batch.value="";state.drafts.quickBatch="";saveDrafts();toast(`${urls.length} link(s) added`,`ok`);};
  el("recover-paused").onclick=()=>void runRecovery("paused");el("recover-failed").onclick=()=>void runRecovery("failed");
  el("recovery-doctor").onclick=()=>{state.browserSection="doctor";void go("browser");};
  bindJumps();bindJobRows();sampleTransferPulse(true);
}

function socialPlatform(raw:string):string|null{
  try {const u=new URL(raw),h=u.hostname.toLowerCase(),parts=u.pathname.split("/").filter(Boolean);
    if(!["http:","https:"].includes(u.protocol)||u.username||u.password)return null;
    if(["instagram.com","www.instagram.com","m.instagram.com"].includes(h)&&parts.length>=2&&["p","reel","reels","tv","stories"].includes(parts[0]))return "Instagram";
    if(["x.com","www.x.com","twitter.com","www.twitter.com","mobile.twitter.com"].includes(h)&&parts.length>=3&&parts[1]==="status"&&/^\d+$/.test(parts[2]))return "X / Twitter";
  }catch{}return null;
}

async function renderSocial(){
  const result=state.social;
  const socialJobs=state.jobs.filter(j=>j.kind==="media" && Boolean(socialPlatform(j.source_url))).slice(0,12);
  el("view").innerHTML=`${pageHead("Social Studio","Inspect public Instagram reels/posts and X/Twitter statuses using yt-dlp. Private or restricted posts may need your own browser cookies.",`<button data-jump="network">Proxy route</button>`)}
  <div class="social-workspace"><section class="panel social-console"><span class="eyebrow">SOCIAL MEDIA EXTRACTOR</span><h2>Link in. Media out.</h2><div class="social-platforms"><span>◎ INSTAGRAM</span><span>𝕏 TWITTER / X</span><span>◈ Local yt-dlp</span></div>
  <label>Post, reel, story or tweet URL</label><div class="url-line"><input id="social-url" value="${esc(state.drafts.socialUrl)}" placeholder="https://www.instagram.com/reel/… or https://x.com/user/status/…"><button id="social-inspect" class="primary">Inspect post</button></div>
  <p class="muted">Site support changes over time. This extractor uses yt-dlp; DRM and inaccessible private media are not bypassed.</p>
  ${result?`<div class="social-preview">${safeHttpUrl(result.thumbnail)?`<img src="${esc(result.thumbnail)}" alt="Media thumbnail" referrerpolicy="no-referrer" loading="lazy">`:"<div class=\"social-preview-empty\">▶</div>"}<div><span class="chip">${esc(result.platform)}</span><h3>${esc(result.title)}</h3><p>${esc(result.uploader||"Unknown creator")}</p><small>${result.entries.length} item(s) · ${esc(result.extractor||"yt-dlp")} ${result.duration?`· ${fmtDuration(result.duration)}`:""}</small></div></div>
  <div class="social-strip">${result.entries.slice(0,8).map(item=>`<div>${safeHttpUrl(item.thumbnail)?`<img src="${esc(item.thumbnail)}" alt="Preview" loading="lazy" referrerpolicy="no-referrer">`:"<span>▶</span>"}<small>${esc(item.title)}</small></div>`).join("")}</div>
  <div class="social-controls"><label>Authentication<select id="social-cookie"><option value="">Public / no cookies</option>${state.cookieCandidates.map(spec=>`<option value="${esc(`browser:${spec}`)}" ${state.socialCookie===`browser:${spec}`?"selected":""}>${esc(cookieCandidateLabel(spec))}</option>`).join("")}</select></label><label>Download list<select id="social-list">${selectedListOptions(state.socialList)}</select></label><label>Save folder<div class="input-action"><input id="social-dir" value="${esc(state.socialDir||state.settings?.download_dir||"")}"><button id="social-folder">…</button></div></label></div>
  <label class="check"><input id="social-audio" type="checkbox" ${state.socialAudio?"checked":""}> Extract audio only (MP3, requires ffmpeg)</label>
  <button id="social-queue" class="primary social-main-action">⇩ Queue original post · ${result.entries.length} item(s) detected</button>`:empty("◎","Paste a social post","Inspect to preview title, creator, poster and detected items before you queue the source URL.")}</section>
  <section class="panel social-sidebar"><h2>Media intelligence</h2><p>OmniGet sends the original page to yt-dlp, so it can resolve short-lived media endpoints itself. Existing HTTP range workers are used for direct files.</p><div class="feature-list"><div><b>Post extraction</b><span>Instagram reels, posts, stories and X status URLs</span></div><div><b>Authentication control</b><span>Optional browser profile on individual jobs — no cookie content copied into the queue</span></div><div><b>Unified recovery</b><span>Pause, retry and inspect failed jobs in the queue</span></div></div><button data-jump="insights">Open source analytics →</button></section></div>
  <section class="panel"><div class="section-head"><div><h2>Recent social downloads</h2><p>Actual queued items, progress and failures.</p></div><button data-jump="queue">Full queue →</button></div>${socialJobs.length?jobTable(socialJobs,false):empty("◉","No social downloads yet","Paste a reel or status URL above.")}</section>`;
  const input=el<HTMLInputElement>("social-url");input.oninput=()=>{state.drafts.socialUrl=input.value;saveDrafts();};
  const inspect=async()=>{const url=input.value.trim();if(!socialPlatform(url)){toast("Use a valid Instagram post/reel or X/Twitter status URL","error");return;}const btn=el<HTMLButtonElement>("social-inspect");btn.disabled=true;btn.textContent="Analyzing…";try{state.social=await call<SocialResult>("social_inspect",{url});await renderSocial();}finally{if(document.body.contains(btn)){btn.disabled=false;btn.textContent="Inspect post";}}};
  el("social-inspect").onclick=()=>void inspect();input.onkeydown=e=>{if(e.key==="Enter")void inspect();};
  if(result){el<HTMLSelectElement>("social-cookie").onchange=e=>state.socialCookie=(e.target as HTMLSelectElement).value;
    el<HTMLSelectElement>("social-list").onchange=e=>state.socialList=(e.target as HTMLSelectElement).value;
    el<HTMLInputElement>("social-dir").onchange=e=>state.socialDir=(e.target as HTMLInputElement).value;
    el<HTMLInputElement>("social-audio").onchange=e=>state.socialAudio=(e.target as HTMLInputElement).checked;
    el("social-folder").onclick=async()=>{const dir=await open({directory:true});if(typeof dir==="string"){state.socialDir=dir;el<HTMLInputElement>("social-dir").value=dir;}};
    el("social-queue").onclick=async()=>{await call<Job>("enqueue_social",{request:{url:result.url,title:result.title,output_dir:el<HTMLInputElement>("social-dir").value,list_id:el<HTMLSelectElement>("social-list").value||null,audio_only:el<HTMLInputElement>("social-audio").checked,cookie_source:el<HTMLSelectElement>("social-cookie").value||null}});toast("Social media added to the queue","ok");await refreshJobs();await renderSocial();};
  }bindJumps();bindJobRows();
}

async function renderInsights(){
  const [stats,items]=await Promise.all([call<any>("get_dashboard"),call<Job[]>("list_jobs",{status:null,listId:null,limit:1000,offset:0})]);
  const done=items.filter(j=>j.status==="completed"),failed=items.filter(j=>j.status==="failed");
  const terminal=done.length+failed.length;const success=terminal?Math.round(done.length/terminal*100):0;
  const sources=new Map<string,{total:number;completed:number;failed:number;bytes:number}>();
  for(const j of items){const name=j.kind==="media"?(socialPlatform(j.source_url)||"Streams"):j.kind==="youtube"?"YouTube":j.kind==="telegram"?"Telegram":"Direct HTTP";
    const current=sources.get(name)||{total:0,completed:0,failed:0,bytes:0};current.total++;if(j.status==="completed"){current.completed++;current.bytes+=Math.max(0,j.downloaded_bytes);}if(j.status==="failed")current.failed++;sources.set(name,current);
  }
  const dayKey=(d:Date)=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
  const days=Array.from({length:14},(_,i)=>{const d=new Date();d.setHours(0,0,0,0);d.setDate(d.getDate()-13+i);return {key:dayKey(d),label:d.toLocaleDateString(undefined,{month:"short",day:"numeric"}),count:0,bytes:0};});
  const dates=new Map(days.map(d=>[d.key,d]));for(const j of done){if(!j.completed_at)continue;const key=dayKey(new Date(j.completed_at*1000));const day=dates.get(key);if(day){day.count++;day.bytes+=Math.max(0,j.downloaded_bytes);}}
  const max=Math.max(1,...days.map(d=>d.bytes));
  const suggestions:{title:string;text:string;go:string;label:string}[]=[];
  const match=(pattern:RegExp)=>failed.filter(j=>pattern.test(j.error||""));
  const auth=match(/401|403|login|cookie|sign in|forbidden|private/i);if(auth.length)suggestions.push({title:"Refresh authentication",text:`${auth.length} failure(s) may need fresh cookies, an authenticated capture or accessible source.`,go:"browser",label:"Media Radar"});
  const network=match(/proxy|connection refused|unreachable|timed out|dns/i);if(network.length)suggestions.push({title:"Inspect network routing",text:`${network.length} job(s) show proxy or connection trouble. Verify local SOCKS before retrying.`,go:"network",label:"Proxy Core"});
  const rate=match(/429|rate.?limit|too many requests/i);if(rate.length)suggestions.push({title:"Reduce server pressure",text:`${rate.length} rate-limited job(s). Lower concurrency or retry later to avoid repeated failures.`,go:"settings",label:"Performance"});
  const low=items.filter(j=>j.status==="queued").length;if(low>20)suggestions.push({title:"Organize the backlog",text:`${low} queued jobs. Group tasks into lists and use schedules to offload large batches.`,go:"automations",label:"Automation Lab"});
  if(!suggestions.length)suggestions.push({title:"Your transfer pipeline looks healthy",text:"Set up a Telegram watcher or use a scheduled list to automate your next batch.",go:"automations",label:"Automations"});
  el("view").innerHTML=`${pageHead("Download Intelligence","Local, privacy-first analytics and actionable suggestions. Trends use the most recent ${items.length} queue records.",`<button id="ins-refresh">Refresh insights</button>`)}
  <div class="insight-kpis">${stat("All-time completed",stats.completed,"✓")}${stat("Sample success rate",`${success}%`,"◈")}${stat("Sample failures",failed.length,"!")}${stat("All-time transferred",fmtBytes(stats.downloaded_bytes),"▣")}</div>
  <div class="insight-grid"><section class="panel insight-trends"><div class="section-head"><div><span class="eyebrow">14-DAY HISTORY</span><h2>Downloaded volume</h2><p>Completed bytes per day — not network estimates.</p></div><strong>${fmtBytes(days.reduce((a,d)=>a+d.bytes,0))}</strong></div><div class="insight-chart" role="img" aria-label="Last fourteen days of completed download volume">${days.map(d=>`<div class="insight-day" title="${esc(d.label)}: ${fmtBytes(d.bytes)} · ${d.count} files"><div class="insight-bar-wrap"><i style="height:${Math.max(d.bytes?5:2,Math.round(d.bytes/max*100))}%" class="${d.bytes?"has-data":""}"></i></div><small>${esc(d.label.split(" ").at(-1))}</small></div>`).join("")}</div></section>
  <section class="panel"><div class="section-head"><div><span class="eyebrow">SOURCE MIX</span><h2>Download engines</h2><p>Recent job counts and failure hotspots.</p></div></div><div class="insight-sources">${[...sources].sort((a,b)=>b[1].total-a[1].total).map(([name,s])=>`<div class="insight-source"><div><b>${esc(name)}</b><small>${s.completed} done · ${s.failed} failed · ${fmtBytes(s.bytes)}</small></div><strong>${s.total}</strong><div class="insight-track"><i style="width:${Math.round(s.total/Math.max(1,items.length)*100)}%"></i></div></div>`).join("")||empty("◫","No history yet","Downloads will be categorized here.")}</div></section></div>
  <section class="panel"><div class="section-head"><div><span class="eyebrow">ACTIONABLE ADVICE</span><h2>Suggestions from your real job history</h2></div><span class="chip">Local-only analysis</span></div><div class="insight-suggestions">${suggestions.map(s=>`<article><div class="suggestion-spark">✦</div><div><h3>${esc(s.title)}</h3><p>${esc(s.text)}</p></div><button data-jump="${s.go}">${esc(s.label)} →</button></article>`).join("")}</div></section>`;
  el("ins-refresh").onclick=()=>void renderInsights();bindJumps();
}

let coreProfiles:ProxyProfile[]=[];
let coreSelected=0;
async function renderNetwork(){
  const status=await call<{running:boolean;port:number;proxy_url:string;routed:boolean}>("proxy_core_status");
  const s=await call<Settings>("get_settings");state.settings=s;
  if(state.page!=="network")return;
  el("view").innerHTML=`${pageHead("Network Studio","Import multiple profiles, validate them with your installed Xray core and explicitly select the transfer route.")}
  <div class="network-grid"><section class="panel proxy-core-panel"><div class="section-head"><div><span class="eyebrow">OPTIONAL SECURE SIDECAR</span><h2>Xray local engine</h2><p>VLESS, VMess, Trojan, Shadowsocks and other formats supported by the installed Xray build.</p></div><span class="core-state ${status.running?"online":""}">${status.running?"● RUNNING":status.routed?"⚠ ROUTE UNAVAILABLE":"○ STOPPED"}</span></div>
  <label>Paste share links, subscription contents or full Xray JSON<textarea id="core-config" rows="8" spellcheck="false" autocomplete="off" placeholder="vless://…&#10;vmess://…&#10;trojan://…&#10;ss://…&#10;hysteria2://…"></textarea></label>
  <div class="row"><button id="core-import">Import profiles</button><button id="core-file">Read local file</button><button id="core-clear">Forget profiles</button></div><div id="core-import-feedback" class="muted" aria-live="polite"></div><div class="core-profile-list" id="core-profiles"></div>
  <p class="muted">Safety: imported inbound listeners are discarded. OmniGet binds SOCKS on <code>127.0.0.1:10819</code> only; the config is stored with owner-only permissions while running and removed on stop. Proxy credentials are never sent to telemetry.</p>
  <label class="check"><input type="checkbox" id="core-route" checked> Route new OmniGet transfers through this core (profile routing rules still apply)</label>
  <div class="row"><button id="core-start" class="primary">Validate & start</button><button id="core-stop" ${status.running?"":"disabled"}>Stop core</button><button id="core-refresh">Refresh status</button></div></section>
  <section class="panel proxy-routes"><span class="eyebrow">ROUTING CONTROL</span><h2>Active network path</h2><div class="route-diagram"><div>OmniGet downloader</div><span>↓</span><div class="${s.proxy_enabled?"route-active":""}">${s.proxy_enabled?esc(s.proxy_url):"Direct internet connection"}</div><span>↓</span><div>File source / Telegram / Media</div></div><p class="muted">Stopping or losing Xray retains the selected explicit route; restart it or explicitly choose direct downloads. An already-running v2rayN or sing-box local SOCKS proxy works too. No embedded tunnel is needed.</p><button id="net-existing">Use existing SOCKS on 10808</button><button id="net-direct">Disable explicit proxy</button><p class="muted">Profiles stay in memory only. Subscription URLs are not fetched automatically; paste the downloaded contents. Advanced protocols and unknown share fields require complete Xray JSON. Running core does not prove the upstream server is reachable.</p></section></div>`;
  const paintProfiles=()=>{el("core-profiles").innerHTML=coreProfiles.map((p,i)=>`<button class="core-profile ${i===coreSelected?'selected':''}" data-core-index="${i}"><span class="chip">${esc(p.protocol)}</span><b>${esc(p.label)}</b><span>${i===coreSelected?'Selected':'Select'}</span></button>`).join("");document.querySelectorAll<HTMLElement>("[data-core-index]").forEach(b=>b.onclick=()=>{coreSelected=Number(b.dataset.coreIndex);paintProfiles();});};
  const importInput=()=>{try{const r=importProxyProfiles(el<HTMLTextAreaElement>("core-config").value);coreProfiles=r.profiles;coreSelected=0;el<HTMLTextAreaElement>("core-config").value="";paintProfiles();el("core-import-feedback").textContent=`${r.profiles.length} profile(s) ready. ${r.errors.join(" ")}`;return true;}catch{toast("No compatible profiles. Check the format or use complete Xray JSON.","error");return false;}};
  paintProfiles();el("core-import").onclick=()=>{importInput();};el("core-clear").onclick=()=>{coreProfiles=[];coreSelected=0;el<HTMLTextAreaElement>("core-config").value="";paintProfiles();el("core-import-feedback").textContent="Forgot in-memory profiles; running core unchanged.";};
  // A browser file chooser reads only the user-selected local file; no additional filesystem RPC.
  el("core-file").onclick=()=>{const input=document.createElement("input");input.type="file";input.accept=".json,.txt,.conf";input.onchange=async()=>{const f=input.files?.[0];if(!f)return;if(f.size>256*1024){toast("Profile file is too large","error");return;}el<HTMLTextAreaElement>("core-config").value=await f.text();importInput();};input.click();};
  el("core-start").onclick=async()=>{if(el<HTMLTextAreaElement>("core-config").value.trim()&&!importInput())return;const config=coreProfiles[coreSelected]?.config;if(!config){toast("Import and select a profile first","info");return;}const button=el<HTMLButtonElement>("core-start");button.disabled=true;button.textContent="Starting…";try{await call("proxy_core_start",{config,routeDownloads:el<HTMLInputElement>("core-route").checked});state.settings=await call<Settings>("get_settings");toast("Local Xray SOCKS listener ready","ok");await renderNetwork();}finally{if(document.body.contains(button)){button.disabled=false;button.textContent="Validate & start";}}};
  el("core-stop").onclick=async()=>{await call("proxy_core_stop");state.settings=await call<Settings>("get_settings");toast("Xray core stopped","ok");await renderNetwork();};
  el("core-refresh").onclick=()=>void renderNetwork();
  el("net-existing").onclick=async()=>{const updated={...s,proxy_enabled:true,proxy_url:"socks5h://127.0.0.1:10808"};await call("save_settings",{settings:updated});state.settings=updated;await renderNetwork();};
  el("net-direct").onclick=async()=>{const updated={...s,proxy_enabled:false};await call("save_settings",{settings:updated});state.settings=updated;await renderNetwork();};
}

function jobTable(items:Job[],selectable=true){
  if(!items.length)return empty("⇩","Queue is clear","Downloads will appear here without blocking the UI.");
  return `<div class="job-table"><div class="job-head">${selectable?`<span><input id="select-all-jobs" type="checkbox"></span>`:"<span></span>"}<span>Name</span><span>Source</span><span>Status</span><span>Progress</span><span>Speed</span><span>ETA</span><span></span></div>${items.map(j=>`<div class="job-row" data-job="${esc(j.id)}" title="Double-click completed items to open them">
    <span>${selectable?`<input class="job-check" data-id="${esc(j.id)}" type="checkbox" ${state.selected.has(j.id)?"checked":""}>`:""}</span>
    <span class="job-name"><i>${kindIcon(j.kind)}</i><span><b>${esc(j.title)}</b><small>${esc(relPath(j.output_path))}</small></span></span>
    <span><em class="kind-pill">${esc(j.kind)}</em>${j.priority!==0?`<small class="priority-flag priority-${j.priority}">${j.priority===2?"Urgent":j.priority===1?"High":"Low"}</small>`:""}</span><span class="job-status ${statusClass(j.status)}">${esc(j.status)}</span>
    <span><div class="progress ${j.status==="starting"?"indeterminate":""}"><i class="progress-fill" style="width:${j.status==="starting"?"34":Math.max(0,Math.min(100,j.progress))}%"></i></div><small class="job-pct">${j.status==="starting"?"Preparing / authenticating…":`${j.progress.toFixed(1)}%`}</small></span>
    <span class="job-speed">${fmtSpeed(j.speed_bps)}</span><span class="job-eta">${fmtEta(j.eta_seconds)}</span>
    <span class="row-actions"><button class="mini" data-job-action="open" data-id="${esc(j.id)}" title="Open / start">▶</button><button class="mini" data-job-action="reveal" data-id="${esc(j.id)}" title="Show in folder">⌕</button></span>
    ${j.error?`<div class="job-error">⚠ ${esc(humanError(j.error))}<button data-job-error="${esc(j.id)}">details</button></div>`:""}
  </div>`).join("")}</div>`;
}
function bindJobRows(){
  document.querySelectorAll<HTMLInputElement>(".job-check").forEach(c=>c.onchange=()=>{if(c.checked)state.selected.add(c.dataset.id||"");else state.selected.delete(c.dataset.id||"");});
  const all=document.querySelector<HTMLInputElement>("#select-all-jobs");if(all)all.onchange=()=>{document.querySelectorAll<HTMLInputElement>(".job-check").forEach(c=>{c.checked=all.checked;const id=c.dataset.id||"";if(all.checked)state.selected.add(id);else state.selected.delete(id);});};
  document.querySelectorAll<HTMLElement>("[data-job-action]").forEach(b=>b.onclick=async e=>{e.stopPropagation();const id=b.dataset.id||"";const j=state.jobs.find(x=>x.id===id);if(!j)return;if(b.dataset.jobAction==="reveal")await call("reveal_path",{path:j.output_path});else if(j.status==="completed")await call("open_path",{path:j.output_path});else await call("resume_job",{id});});
  document.querySelectorAll<HTMLElement>("[data-job]").forEach(r=>r.ondblclick=async()=>{const j=state.jobs.find(x=>x.id===r.dataset.job);if(j?.status==="completed")await call("open_path",{path:j.output_path});});
  document.querySelectorAll<HTMLElement>("[data-job-error]").forEach(b=>b.onclick=e=>{e.stopPropagation();const j=state.jobs.find(x=>x.id===b.dataset.jobError);if(j?.error)modal(`<h2>Download error</h2><p>${esc(j.title)}</p><pre class="error-pre">${esc(j.error)}</pre>`,"Close",()=>closeModal(),false);});
}

async function renderQueue(refresh=true){
  if(refresh)await refreshJobs();
  if(state.page!=="queue")return;
  el("view").innerHTML=`${pageHead("Unified queue","HTTP, YouTube and Telegram share persistent scheduling and batch controls.",`<button id="new-list">+ New list</button><button id="start-queued" class="primary">Start queued</button>`)}
  <div class="toolbar"><input id="job-search" value="${esc(queueLens.query)}" placeholder="Search title or URL…"><select id="job-status"><option value="">All statuses</option>${["queued","starting","downloading","paused","failed","completed","cancelled"].map(s=>`<option>${s}</option>`).join("")}</select><select id="job-list"><option value="">All lists</option>${state.lists.map(l=>`<option value="${esc(l.id)}">${esc(l.name)}</option>`).join("")}</select><select id="job-kind" aria-label="Engine"><option value="">All engines</option>${["http","media","youtube","telegram"].map(k=>`<option>${k}</option>`).join("")}</select><span class="spacer"></span>${["resume","pause","retry","cancel","remove"].map(a=>`<button data-batch="${a}" class="${a==="cancel"||a==="remove"?"danger":""}">${a==="resume"?"Start/Resume":a[0].toUpperCase()+a.slice(1)}</button>`).join("")}</div>
  <div class="queue-lenses" aria-label="Queue views"><button data-queue-lens="">All downloads</button><button data-queue-lens="active">Active transfers</button><button data-queue-lens="queued">Waiting</button><button data-queue-lens="failed">Needs attention</button><button data-queue-lens="completed">Finished</button><button id="queue-reset-lens">Reset filters</button><span id="queue-match-count" class="muted"></span></div>
  <section class="queue-control-panel panel"><div class="queue-control-metric"><small>Live throughput</small><strong id="queue-throughput">—</strong></div><div class="queue-control-metric"><small>Running / limit</small><strong id="queue-running">—</strong></div><div class="queue-control-metric"><small>Waiting</small><strong id="queue-waiting">—</strong></div><div class="queue-priority-actions"><label for="queue-priority">Selected jobs priority</label><select id="queue-priority"><option value="2">Urgent</option><option value="1">High</option><option value="0" selected>Normal</option><option value="-1">Low</option></select><button id="apply-priority" class="primary">Apply priority</button></div></section>
  <section class="panel table-panel" id="queue-table"></section>`;
  updateQueueHealth();
  el("apply-priority").onclick=async()=>{const ids=[...state.selected];if(!ids.length){toast("Select queue rows to prioritize","info");return;}const priority=Number(el<HTMLSelectElement>("queue-priority").value);const changed=await call<number>("set_jobs_priority",{ids,priority});toast(`${changed} queued/paused jobs reprioritized`,changed?"ok":"info");await renderQueue();};
  let filterTimer:ReturnType<typeof setTimeout>|null=null;
  const search=el<HTMLInputElement>("job-search"),status=el<HTMLSelectElement>("job-status"),list=el<HTMLSelectElement>("job-list"),kind=el<HTMLSelectElement>("job-kind");
  if(queueLens.status==="active")status.add(new Option("Active (starting/downloading)","active"));
  status.value=queueLens.status;list.value=queueLens.list;kind.value=queueLens.kind;
  const updateLens=()=>{queueLens.query=search.value;queueLens.status=status.value;queueLens.list=list.value;queueLens.kind=kind.value;};
  const filter=()=>{if(state.page!=="queue"||!search.isConnected)return;updateLens();const q=queueLens.query.toLowerCase(),st=queueLens.status,li=queueLens.list,k=queueLens.kind;const items=state.jobs.filter(j=>(!q||(j.title+j.source_url).toLowerCase().includes(q))&&(!st||(st==="active"?["starting","downloading"].includes(j.status):j.status===st))&&(!li||j.list_id===li)&&(!k||j.kind===k));el("queue-match-count").textContent=`${items.length} matches · ${state.selected.size} selected`;document.querySelectorAll<HTMLElement>("[data-queue-lens]").forEach(b=>{const active=b.dataset.queueLens===st;b.classList.toggle("active",active);b.setAttribute("aria-pressed",String(active));});el("queue-table").innerHTML=jobTable(items.slice(0,queueLens.limit),true)+(items.length>queueLens.limit?`<div class="queue-more"><small>Showing ${queueLens.limit} of ${items.length} matches</small><button id="queue-show-more">Load 120 more</button></div>`:"");bindJobRows();const more=document.querySelector<HTMLElement>("#queue-show-more");if(more)more.onclick=()=>{queueLens.limit+=120;filter();};};
  refreshQueueView=filter;
  const resetLimit=()=>{queueLens.limit=120;filter();};
  search.oninput=()=>{updateLens();if(filterTimer)clearTimeout(filterTimer);queueLens.limit=120;filterTimer=setTimeout(filter,130);};
  status.onchange=list.onchange=kind.onchange=resetLimit;
  document.querySelectorAll<HTMLElement>("[data-queue-lens]").forEach(b=>b.onclick=()=>{if(b.dataset.queueLens==="active"&&!Array.from(status.options).some(o=>o.value==="active"))status.add(new Option("Active (starting/downloading)","active"));status.value=b.dataset.queueLens||"";resetLimit();});
  el("queue-reset-lens").onclick=()=>{search.value=status.value=list.value=kind.value="";resetLimit();};
  document.querySelectorAll<HTMLElement>("[data-batch]").forEach(b=>b.onclick=async()=>{const ids=[...state.selected].filter(Boolean);if(!ids.length){toast("Select one or more queue items first","info");return;}await call("batch_job_action",{ids,action:b.dataset.batch||""});state.selected.clear();await renderQueue();});
  el("start-queued").onclick=async()=>{const ids=state.jobs.filter(j=>["queued","paused","failed","cancelled"].includes(j.status)).map(j=>j.id);if(ids.length)await call("batch_job_action",{ids,action:"resume"});};
  el("new-list").onclick=()=>modal(`<h2>Create download list</h2><label>Name<input id="new-list-name" autofocus placeholder="Movies, Work, Archive…"></label><label>Accent<input id="new-list-color" type="color" value="#7c5cff"></label>`,"Create",async()=>{const name=el<HTMLInputElement>("new-list-name").value;const color=el<HTMLInputElement>("new-list-color").value;const l=await call<DList>("create_download_list",{name,color});state.lists.push(l);closeModal();await renderQueue();});filter();
}

function updateQueueHealth(){
  const active=state.jobs.filter(j=>j.status==="starting"||j.status==="downloading");
  const throughput=active.reduce((n,j)=>n+Math.max(0,j.speed_bps||0),0);
  const output:[string,string][]=[["queue-throughput",fmtSpeed(throughput)],["queue-running",`${active.length} / ${state.settings?.max_active_jobs||3}`],["queue-waiting",String(state.jobs.filter(j=>j.status==="queued").length)]];
  for(const [id,value] of output){const target=document.getElementById(id);if(target)target.textContent=value;}
}

async function renderLibrary(){
  const items=await call<LibraryItem[]>("list_library",{query:null,limit:250,offset:0});
  el("view").innerHTML=`${pageHead("Download library","Indexed history: opening this page never rescans your entire filesystem.")}<div class="toolbar"><input id="library-search" placeholder="Search filenames, URLs, source…"><span class="spacer"></span><span class="muted">${items.length} recent items</span></div><section class="panel library-grid" id="library-items">${libraryCards(items)}</section>`;
  let timer=0,revision=0;el<HTMLInputElement>("library-search").oninput=()=>{clearTimeout(timer);const expected=++revision;timer=window.setTimeout(async()=>{const q=el<HTMLInputElement>("library-search").value;const rows=await call<LibraryItem[]>("list_library",{query:q||null,limit:250,offset:0});if(expected!==revision||state.page!=="library")return;el("library-items").innerHTML=libraryCards(rows);bindLibrary(rows);},220);};bindLibrary(items);
}
function libraryCards(items:LibraryItem[]){return items.length?items.map(x=>`<article class="library-card" data-library="${esc(x.id)}"><div class="lib-icon">${kindIcon(x.kind)}</div><div><b>${esc(x.title)}</b><small>${esc(relPath(x.path))}</small><div class="meta-row"><span>${fmtBytes(x.size)}</span><span>${fmtDate(x.completed_at)}</span><span class="${x.exists?"ok-text":"bad-text"}">${x.exists?"On disk":"Missing"}</span></div></div><div class="card-actions"><button data-lib-open="${esc(x.id)}" ${x.exists?"":"disabled title=\"File is missing\""}>Open</button><button data-lib-reveal="${esc(x.id)}" ${x.exists?"":"disabled title=\"File is missing\""}>Folder</button><button data-lib-verify="${esc(x.id)}" ${x.exists?"":"disabled"}>Verify</button></div></article>`).join(""):empty("▦","No completed downloads","Finished files will be indexed here.");}
function bindLibrary(items:LibraryItem[]){
  // Library IDs are not job IDs. Old downloads may no longer be in the 800-row
  // live queue cache: always open the indexed file's authoritative disk path.
  const byId=new Map(items.map(item=>[item.id,item]));
  document.querySelectorAll<HTMLElement>("[data-lib-open]").forEach(b=>b.onclick=async()=>{const item=byId.get(b.dataset.libOpen||"");if(item?.exists)await call("open_path",{path:item.path});});
  document.querySelectorAll<HTMLElement>("[data-lib-reveal]").forEach(b=>b.onclick=async()=>{const item=byId.get(b.dataset.libReveal||"");if(item?.exists)await call("reveal_path",{path:item.path});});
  document.querySelectorAll<HTMLElement>("[data-lib-verify]").forEach(b=>b.onclick=()=>{const item=byId.get(b.dataset.libVerify||"");if(!item?.exists)return;
    modal(`<div class="eyebrow">FILE INTEGRITY / SHA-256</div><h2>${esc(item.title)}</h2><p class="muted">Compute the actual hash from disk, or compare it against a trusted publisher checksum. Hashing does not modify the file.</p><label>Expected SHA-256 (optional)<input id="integrity-expected" spellcheck="false" autocomplete="off" maxlength="64" value="${esc(String(item.metadata?.checksum_sha256||""))}" placeholder="64 hexadecimal characters"></label><div id="integrity-output" aria-live="polite"></div>`,"Compute checksum",async()=>{
      const expected=el<HTMLInputElement>("integrity-expected").value.trim();if(expected&&!/^[a-f0-9]{64}$/i.test(expected)){toast("Enter 64 hexadecimal characters","error");return;}
      el("integrity-output").textContent="Reading file…";
      try{const result=await call<{sha256:string;size:number;matches:boolean|null}>("verify_library_file",{id:item.job_id,expected:expected||null});const output=document.getElementById("integrity-output");if(!output)return;output.innerHTML=`<div class="integrity-result"><b class="${result.matches===false?"bad-text":result.matches===true?"ok-text":""}">${result.matches===true?"Checksum matches":result.matches===false?"Checksum mismatch — do not trust this file":"Checksum computed (no trusted reference)"}</b><small>${fmtBytes(result.size)}</small><code>${esc(result.sha256)}</code><button id="integrity-copy">Copy SHA-256</button></div>`;el("integrity-copy").onclick=async()=>{await navigator.clipboard.writeText(result.sha256);toast("Checksum copied","ok");};}catch{const output=document.getElementById("integrity-output");if(output)output.textContent="Verification failed. Check the error notification.";}
    });
  });
}

async function renderYouTube(){
  const s=state.settings!;const ytJobs=state.jobs.filter(j=>j.kind==="youtube").slice(0,12);const cookieLabel=s.youtube_cookie_mode==="auto"?`Auto cookies${state.cookieCandidates.length?` · ${state.cookieCandidates.join(", ")}`:" · no browser detected"}`:s.youtube_cookie_mode==="none"?"Cookies off":s.youtube_cookie_mode==="file"?"Cookie file":`Browser: ${s.youtube_cookies_browser||"not set"}`;
  el("view").innerHTML=`${pageHead("YouTube Studio","Inspect first, select exactly what you want, then send it to the unified queue.",`<span class="health-chip">${esc(cookieLabel)}</span>${s.proxy_enabled?`<span class="health-chip warn">Proxy: ${esc(s.proxy_url)}</span>`:""}`)}
  <section class="panel youtube-hero"><div class="url-line"><input id="yt-url" value="${esc(state.drafts.youtubeUrl)}" placeholder="Video, Shorts, playlist or channel URL"><button id="yt-inspect" class="primary">Inspect</button></div><div id="yt-work">${state.yt?youtubeResultHtml():empty("▶","Paste a YouTube URL","Your URL stays here when you switch pages. OmniGet inspects metadata before downloading anything.")}</div></section>
  <section class="panel"><div class="section-head"><div><h2>YouTube queue</h2><p>Downloads continue in the background if you leave this tab.</p></div><button class="link-btn" data-jump="queue">Open unified queue →</button></div>${jobTable(ytJobs,false)}</section>`;
  const input=el<HTMLInputElement>("yt-url");input.oninput=()=>{state.drafts.youtubeUrl=input.value;saveDrafts();};input.onkeydown=e=>{if(e.key==="Enter")void inspectYouTube();};el("yt-inspect").onclick=()=>void inspectYouTube();bindYouTubeResult();bindJumps();bindJobRows();
}
async function inspectYouTube(){
  const url=state.drafts.youtubeUrl.trim();if(!url)return;const btn=document.querySelector<HTMLButtonElement>("#yt-inspect");if(btn){btn.disabled=true;btn.textContent="Inspecting…";}try{state.yt=await call<YTResult>("youtube_inspect",{url});state.ytSelected=new Set(state.yt.entries.length===1?[state.yt.entries[0].id]:[]);await renderYouTube();}finally{if(btn){btn.disabled=false;btn.textContent="Inspect";}}
}
function youtubeResultHtml(){
  const r=state.yt!;const q=state.drafts.youtubeSearch.toLowerCase();const entries=r.entries.filter(e=>(state.ytFilter==="all"||e.entry_type===state.ytFilter)&&( !q || (e.title+(e.uploader||"")).toLowerCase().includes(q)) );
  return `<div class="yt-summary"><div>${r.thumbnail?`<img src="${esc(r.thumbnail)}" alt="">`:"<div class=\"yt-fallback\">▶</div>"}</div><div><span class="source-badge">${esc(r.source_type)}</span><h2>${esc(r.title)}</h2><p>${r.entries.length} selectable item(s)${r.truncated?" · capped for fast browsing":""}${r.cookie_source?` · authenticated with ${esc(r.cookie_source.replace("browser:",""))}`:""}</p></div></div>
  <div class="yt-toolbar">${tabs([["all","All"],["video","Videos"],["short","Shorts"],["live","Live"],["playlist","Playlists"]],state.ytFilter,"yt")}<input id="yt-search" value="${esc(state.drafts.youtubeSearch)}" placeholder="Filter loaded items…"><button id="yt-select-all">Select visible</button><button id="yt-clear">Clear</button></div>
  <div class="yt-layout"><div class="yt-grid">${entries.length?entries.map(e=>ytCard(e)).join(""):empty("⌕","No items match","Change the filter or search text.")}</div><aside class="download-drawer"><h3>Download options</h3><label>Quality / format<select id="yt-format"><option value="bestvideo*+bestaudio/best" ${state.ytFormat==="bestvideo*+bestaudio/best"?"selected":""}>Best available</option><option value="bestvideo[height<=1080]+bestaudio/best[height<=1080]" ${state.ytFormat.includes("height<=1080")?"selected":""}>Up to 1080p</option><option value="bestvideo[height<=720]+bestaudio/best[height<=720]" ${state.ytFormat.includes("height<=720")?"selected":""}>Up to 720p</option><option value="bestvideo[height<=480]+bestaudio/best[height<=480]" ${state.ytFormat.includes("height<=480")?"selected":""}>Up to 480p</option></select></label>
    <label class="check"><input id="yt-audio" type="checkbox" ${state.ytAudio?"checked":""}> Audio only</label><label>Audio format<select id="yt-audio-format"><option value="mp3" ${state.ytAudioFormat==="mp3"?"selected":""}>MP3</option><option value="m4a" ${state.ytAudioFormat==="m4a"?"selected":""}>M4A</option><option value="flac" ${state.ytAudioFormat==="flac"?"selected":""}>FLAC</option><option value="opus" ${state.ytAudioFormat==="opus"?"selected":""}>Opus</option></select></label>
    <label class="check"><input id="yt-subs" type="checkbox" ${state.ytSubs?"checked":""}> Subtitles + auto subtitles</label>
    <label>Subtitle languages<input id="yt-sublangs" value="${esc(state.ytSubtitleLanguages)}" placeholder="en.*,fa.*,fr.*" title="yt-dlp language patterns separated by commas"></label>
    <label class="check"><input id="yt-sponsor" type="checkbox" ${state.ytSponsor?"checked":""}> SponsorBlock chapter marks</label>
    <label class="check"><input id="yt-archive" type="checkbox" ${state.ytArchive?"checked":""}> Skip videos already downloaded to this folder</label>
    <label class="check"><input id="yt-chapters" type="checkbox" ${state.ytSplitChapters?"checked":""}> Save separate chapter files (video)</label>
    <label class="check"><input id="yt-description" type="checkbox" ${state.ytWriteDescription?"checked":""}> Save video description as .description</label>
    <details class="yt-advanced"><summary>Advanced export & clipping</summary>
    <label>Merge container<select id="yt-container">${["mkv","mp4","webm"].map(v=>`<option ${state.ytContainer===v?"selected":""}>${v}</option>`).join("")}</select><small>For separate video/audio streams; format compatibility depends on source codecs.</small></label>
    <label>Subtitle conversion<select id="yt-subformat">${["best","srt","vtt","ass"].map(v=>`<option ${state.ytSubtitleFormat===v?"selected":""}>${v}</option>`).join("")}</select></label>
    <label class="check"><input id="yt-thumbnail" type="checkbox" ${state.ytWriteThumbnail?"checked":""}> Save standalone cover image</label>
    <label class="check"><input id="yt-info" type="checkbox" ${state.ytWriteInfo?"checked":""}> Export metadata JSON (may contain private URLs)</label>
    <div class="form-grid"><label>Clip start (seconds)<input id="yt-clip-start" type="number" min="0" max="86400" value="${esc(state.ytClipStart)}" placeholder="optional"></label><label>Clip end (seconds)<input id="yt-clip-end" type="number" min="1" max="86400" value="${esc(state.ytClipEnd)}" placeholder="optional"></label></div><small>Disable archive and chapter splitting when clipping. Requires FFmpeg.</small></details>
    <label>Download list<select id="yt-list">${selectedListOptions(state.ytList)}</select></label><label>Folder<div class="input-action"><input id="yt-dir" value="${esc(state.ytDir||state.settings?.download_dir||"")}"><button id="yt-dir-btn">…</button></div></label>
    <div class="selection-count"><strong>${state.ytSelected.size}</strong><span>selected</span></div><button id="yt-download" class="primary wide">Add selected to queue</button></aside></div>`;
}
function ytCard(e:YTEntry){const checked=state.ytSelected.has(e.id);const playlist=e.entry_type==="playlist";return `<article class="yt-card ${checked?"selected":""}" data-yt-card="${esc(e.id)}"><div class="yt-thumb">${e.thumbnail?`<img loading="lazy" src="${esc(e.thumbnail)}" alt="">`:`<div>${playlist?"▤":"▶"}</div>`}<span>${playlist?"playlist":esc(fmtDuration(e.duration))}</span>${playlist?"":`<input class="yt-check" data-id="${esc(e.id)}" type="checkbox" ${checked?"checked":""}>`}</div><div class="yt-card-body"><b>${esc(e.title)}</b><small>${esc(e.uploader||"")}</small><div class="card-actions"><span class="source-badge">${esc(e.entry_type)}</span>${playlist?`<button class="mini primary" data-yt-open="${esc(e.webpage_url)}">Browse items</button>`:""}</div></div></article>`;}
function bindYouTubeResult(){
  if(!state.yt)return;document.querySelectorAll<HTMLElement>("[data-tab^='yt:']").forEach(b=>b.onclick=()=>{state.ytFilter=(b.dataset.tab||"yt:all").split(":")[1];const work=el("yt-work");work.innerHTML=youtubeResultHtml();bindYouTubeResult();});
  const search=document.querySelector<HTMLInputElement>("#yt-search");if(search)search.oninput=()=>{state.drafts.youtubeSearch=search.value;saveDrafts();const work=el("yt-work");work.innerHTML=youtubeResultHtml();bindYouTubeResult();};
  document.querySelectorAll<HTMLInputElement>(".yt-check").forEach(c=>c.onchange=()=>{const id=c.dataset.id||"";if(c.checked)state.ytSelected.add(id);else state.ytSelected.delete(id);const card=c.closest(".yt-card");card?.classList.toggle("selected",c.checked);const count=document.querySelector<HTMLElement>(".selection-count strong");if(count)count.textContent=String(state.ytSelected.size);});
  document.querySelectorAll<HTMLElement>("[data-yt-open]").forEach(b=>b.onclick=async e=>{e.stopPropagation();state.drafts.youtubeUrl=b.dataset.ytOpen||"";saveDrafts();state.yt=null;state.ytSelected.clear();await renderYouTube();await inspectYouTube();});
  const selectAll=document.querySelector<HTMLElement>("#yt-select-all");if(selectAll)selectAll.onclick=()=>{const q=state.drafts.youtubeSearch.toLowerCase();state.yt!.entries.filter(e=>e.entry_type!=="playlist"&&(state.ytFilter==="all"||e.entry_type===state.ytFilter)&&(!q||(e.title+(e.uploader||"")).toLowerCase().includes(q))).forEach(e=>state.ytSelected.add(e.id));el("yt-work").innerHTML=youtubeResultHtml();bindYouTubeResult();};
  const clear=document.querySelector<HTMLElement>("#yt-clear");if(clear)clear.onclick=()=>{state.ytSelected.clear();el("yt-work").innerHTML=youtubeResultHtml();bindYouTubeResult();};
  const format=document.querySelector<HTMLSelectElement>("#yt-format");if(format)format.onchange=()=>{state.ytFormat=format.value;};const audio=document.querySelector<HTMLInputElement>("#yt-audio");if(audio)audio.onchange=()=>{state.ytAudio=audio.checked;};const audioFmt=document.querySelector<HTMLSelectElement>("#yt-audio-format");if(audioFmt)audioFmt.onchange=()=>{state.ytAudioFormat=audioFmt.value;};const subs=document.querySelector<HTMLInputElement>("#yt-subs");if(subs)subs.onchange=()=>{state.ytSubs=subs.checked;};const sponsor=document.querySelector<HTMLInputElement>("#yt-sponsor");if(sponsor)sponsor.onchange=()=>{state.ytSponsor=sponsor.checked;};
  for(const [id,key] of [["yt-archive","ytArchive"],["yt-chapters","ytSplitChapters"],["yt-description","ytWriteDescription"],["yt-thumbnail","ytWriteThumbnail"],["yt-info","ytWriteInfo"]] as const){const c=document.querySelector<HTMLInputElement>(`#${id}`);if(c)c.onchange=()=>{state[key]=c.checked;};}
  for(const [id,key] of [["yt-container","ytContainer"],["yt-subformat","ytSubtitleFormat"],["yt-clip-start","ytClipStart"],["yt-clip-end","ytClipEnd"]] as const){const c=document.querySelector<HTMLInputElement|HTMLSelectElement>(`#${id}`);if(c)c.oninput=()=>{state[key]=c.value;};}
  const langs=document.querySelector<HTMLInputElement>("#yt-sublangs");if(langs)langs.oninput=()=>{state.ytSubtitleLanguages=langs.value;};const list=document.querySelector<HTMLSelectElement>("#yt-list");if(list)list.onchange=()=>{state.ytList=list.value;};const dir=document.querySelector<HTMLInputElement>("#yt-dir");if(dir)dir.oninput=()=>{state.ytDir=dir.value;};
  const dirBtn=document.querySelector<HTMLElement>("#yt-dir-btn");if(dirBtn)dirBtn.onclick=async()=>{const p=await open({directory:true});if(typeof p==="string"){el<HTMLInputElement>("yt-dir").value=p;state.ytDir=p;}};
  const dl=document.querySelector<HTMLButtonElement>("#yt-download");if(dl)dl.onclick=async()=>{
    const chosen=state.yt!.entries.filter(e=>state.ytSelected.has(e.id));if(!chosen.length){toast("Select at least one video or Short","info");return;}
    state.ytFormat=el<HTMLSelectElement>("yt-format").value;state.ytAudio=el<HTMLInputElement>("yt-audio").checked;state.ytAudioFormat=el<HTMLSelectElement>("yt-audio-format").value;state.ytSubs=el<HTMLInputElement>("yt-subs").checked;state.ytSponsor=el<HTMLInputElement>("yt-sponsor").checked;
    state.ytArchive=el<HTMLInputElement>("yt-archive").checked;state.ytSplitChapters=el<HTMLInputElement>("yt-chapters").checked;state.ytWriteDescription=el<HTMLInputElement>("yt-description").checked;state.ytSubtitleLanguages=el<HTMLInputElement>("yt-sublangs").value.trim();
    if(state.ytSubtitleLanguages.length>100 || !/^[a-zA-Z0-9_,.*-]+$/.test(state.ytSubtitleLanguages)){toast("Invalid subtitle language selector","error");return;}
    dl.disabled=true;dl.textContent=`Adding ${chosen.length}…`;
    if(state.ytClipStart!==""||state.ytClipEnd!==""){const a=Number(state.ytClipStart),b=Number(state.ytClipEnd);if(state.ytClipStart===""||state.ytClipEnd===""||!Number.isInteger(a)||!Number.isInteger(b)||a<0||b<=a||b>86400||state.ytArchive||state.ytSplitChapters){toast("Clip requires valid whole seconds; disable archive and chapter splitting","error");dl.disabled=false;return;}}
    try{const requests=chosen.map(e=>({url:e.webpage_url,title:e.title,format:state.ytFormat,output_dir:el<HTMLInputElement>("yt-dir").value,list_id:el<HTMLSelectElement>("yt-list").value||null,audio_only:state.ytAudio,audio_format:state.ytAudioFormat,subtitles:state.ytSubs,sponsorblock:state.ytSponsor,download_archive:state.ytArchive,split_chapters:state.ytSplitChapters,write_description:state.ytWriteDescription,write_thumbnail:state.ytWriteThumbnail,write_info_json:state.ytWriteInfo,merge_container:state.ytContainer,subtitle_format:state.ytSubtitleFormat,clip_start:state.ytClipStart===""?null:Number(state.ytClipStart),clip_end:state.ytClipEnd===""?null:Number(state.ytClipEnd),subtitle_languages:state.ytSubtitleLanguages,cookie_source:state.yt?.cookie_source||null}));await call<Job[]>("enqueue_youtube_batch",{requests});toast(`${chosen.length} YouTube item(s) queued`,`ok`);await refreshJobs();await renderYouTube();}finally{dl.disabled=false;}
  };
}

// Shared account catalog: network paging is separate from local filtering and DOM paging.
let chatAccount="",chatScan="",chatOffset=0,chatMore=true,chatBusy=false,chatStop=false,chatError="",chatLive=false,chatVisible=80,chatKind="all";
let searchAccount="",searchScan="",searchOffset=0,searchMore=false,searchBusy=false,searchError="",searchScope="all",searchQuery="",searchLive=false,searchVisible=60;
let tgScanSeq=0;
const newTgScan=()=>`${Date.now()}-${++tgScanSeq}`;
function resetTelegramSearchForAccount(){
  if(chatAccount!==state.activeAccount){chatAccount=state.activeAccount;chatScan=newTgScan();chatOffset=0;chatMore=true;chatBusy=false;chatStop=false;chatError="";chatLive=false;chatVisible=80;state.chats=[];}
  if(searchAccount!==state.activeAccount){searchAccount=state.activeAccount;searchScan=newTgScan();searchOffset=0;searchMore=false;searchBusy=false;searchError="";searchQuery="";searchLive=false;searchVisible=60;state.tgGlobalResults=[];}
}
function chatMatches(c:TgChat){
  const q=state.drafts.telegramSearch.trim().replace(/^@/, "").normalize("NFKC").toLocaleLowerCase();
  return (chatKind==="all"||chatKind==="archived"&&c.archived||chatKind==="unread"&&c.unread_count>0||chatKind==="user"&&c.is_user||chatKind==="group"&&c.is_group||chatKind==="channel"&&c.is_channel) && (!q||`${c.title} ${c.username||""} ${c.id}`.normalize("NFKC").toLocaleLowerCase().includes(q));
}
function chatCatalogHtml(media:boolean){
  const filtered=state.chats.filter(chatMatches), visible=filtered.slice(0,chatVisible);
  const status=chatError?`Search failed: ${chatError}`:chatBusy?`Loading account dialogs… ${state.chats.length} found so far`:chatLive?"Bot live inbox only — Telegram does not expose full bot history":chatOffset||!chatMore?`${state.chats.length} dialogs loaded · ${filtered.length} matches${chatMore?" · more may be available":" · end of catalog"}`:"Load your account dialogs to search locally.";
  return `<div class="tg-catalog-tools"><select id="tg-catalog-kind" aria-label="Chat type">${[["all","All chats"],["user","People"],["group","Groups"],["channel","Channels"],["archived","Archived"],["unread","Unread"]].map(([v,l])=>`<option value="${v}" ${v===chatKind?"selected":""}>${l}</option>`).join("")}</select><button id="tg-catalog-next" ${chatBusy||!chatMore?"disabled":""}>Next page</button><button id="tg-catalog-all" ${chatBusy||!chatMore?"disabled":""}>Load all</button><button id="tg-catalog-stop" ${!chatBusy?"disabled":""}>Stop</button><button id="tg-catalog-refresh" ${chatBusy?"disabled":""}>Refresh</button></div><p id="tg-catalog-status" role="status" class="${chatError?"tg-search-error":"muted"}">${esc(status)}</p><div class="${media?"chat-picker-list":"chat-list"} tg-catalog-list">${visible.map(c=>`<button data-catalog-chat="${c.id}" class="${state.activeChat?.id===c.id?"active":""}"><span>${c.is_channel?"▣":c.is_group?"◫":"○"}</span><div><b>${esc(c.title)}</b><small>${c.username?`@${esc(c.username)}`:""}${c.archived?" · archived":""}${c.unread_count?` · ${c.unread_count} unread`:""}</small></div></button>`).join("")||`<p class="muted">${chatBusy?"Waiting for the next page…":chatMore?"No match in loaded dialogs. Load all to search the remaining account dialogs.":"No matching accessible dialogs."}</p>`}</div>${filtered.length>chatVisible?`<button id="tg-catalog-visible">Show ${Math.min(80,filtered.length-chatVisible)} more loaded chats</button>`:""}`;
}
function paintChatCatalog(){
  if(state.page!=="telegram")return;
  const media=state.tgSection==="downloads";
  const root=document.querySelector<HTMLElement>(media?"#tg-media-browser":"#tg-chat-list");
  if(!root||media&&state.activeChat||!media&&state.tgSection!=="chats")return;
  const oldScroll=root.querySelector<HTMLElement>(".tg-catalog-list")?.scrollTop||0;
  root.innerHTML=chatCatalogHtml(media);bindChatCatalog();
  const list=root.querySelector<HTMLElement>(".tg-catalog-list");if(list)list.scrollTop=oldScroll;
}
async function loadChatCatalog(all=false,refresh=false){
  resetTelegramSearchForAccount();if(chatBusy)return;
  if(refresh){chatScan=newTgScan();chatOffset=0;chatMore=true;chatVisible=80;state.chats=[];}
  if(!chatMore){paintChatCatalog();return;}
  const account=state.activeAccount,scan=chatScan;if(!account)return;
  chatBusy=true;chatStop=false;chatError="";paintChatCatalog();
  const current=()=>chatAccount===account&&state.activeAccount===account&&chatScan===scan;
  const ids=new Set(state.chats.map(c=>c.id));
  try{do{
    const r=await call<{items:TgChat[];next_offset:number;has_more:boolean;live_only?:boolean}>("telegram_rpc",{accountId:account,method:"catalog_page",params:{scan_id:scan,offset:chatOffset,limit:60}});
    if(!current())return;
    for(const c of r.items||[]){if(!ids.has(c.id)){ids.add(c.id);state.chats.push(c);}}
    chatLive=!!r.live_only;chatMore=!!r.has_more&&r.next_offset>chatOffset;chatOffset=r.next_offset;
    paintChatCatalog();await new Promise(resolve=>setTimeout(resolve,40));
  }while(all&&chatMore&&!chatStop&&state.page==="telegram"&&current());}
  catch(e){if(current())chatError=String(e).slice(0,240)+" — Refresh to restart the catalog.";}
  finally{if(current()){chatBusy=false;paintChatCatalog();}}
}
function bindChatCatalog(){
  const kind=document.querySelector<HTMLSelectElement>("#tg-catalog-kind");if(kind)kind.onchange=()=>{chatKind=kind.value;chatVisible=80;paintChatCatalog();};
  const bind=(id:string,fn:()=>void)=>{const b=document.getElementById(id);if(b)b.onclick=fn;};
  bind("tg-catalog-next",()=>void loadChatCatalog());bind("tg-catalog-all",()=>void loadChatCatalog(true));bind("tg-catalog-refresh",()=>void loadChatCatalog(false,true));bind("tg-catalog-stop",()=>{chatStop=true;const b=document.getElementById("tg-catalog-status");if(b)b.textContent="Stopping after the current page…";});bind("tg-catalog-visible",()=>{chatVisible+=80;paintChatCatalog();});
  document.querySelectorAll<HTMLElement>("[data-catalog-chat]").forEach(b=>b.onclick=async()=>{
    const chat=state.chats.find(c=>c.id===Number(b.dataset.catalogChat));if(!chat)return;
    const account=state.activeAccount;state.activeChat=chat;
    if(state.tgSection==="downloads"){state.mediaItems=[];state.mediaOffset=0;mediaHasMore=false;mediaScanInfo="";state.mediaSelected.clear();void renderTelegram();return;}
    state.messages=[];await renderTelegram();
    try{const r=await call<any>("telegram_rpc",{accountId:account,method:"list_messages",params:{peer_id:chat.id,limit:50,offset_id:0}});if(state.activeAccount===account&&state.activeChat?.id===chat.id&&state.page==="telegram"&&state.tgSection==="chats"){state.messages=r.items||[];await renderTelegram();}}catch{/* toast already reported */}
  });
}
function bindChatQuery(inputId:string,buttonId:string){
  const input=document.querySelector<HTMLInputElement>(`#${inputId}`);const b=document.getElementById(buttonId);
  if(!input||!b)return;
  const run=()=>{state.drafts.telegramSearch=input.value;chatVisible=80;state.activeChat=null;state.mediaItems=[];state.mediaSelected.clear();paintChatCatalog();void loadChatCatalog(true);};
  let timer:ReturnType<typeof setTimeout>;input.oninput=()=>{state.drafts.telegramSearch=input.value;saveDrafts();clearTimeout(timer);timer=setTimeout(()=>{chatVisible=80;paintChatCatalog();},90);};
  input.onkeydown=e=>{if(e.key==="Enter"){e.preventDefault();run();}};b.onclick=run;
}

async function renderTelegram(){
  state.accounts=await call<TgAccount[]>("telegram_accounts");if(!state.accounts.some(a=>a.id===state.activeAccount)){state.activeAccount=state.accounts[0]?.id||"";state.activeChat=null;state.messages=[];state.mediaItems=[];}
  if(state.page!=="telegram")return;
  resetTelegramSearchForAccount();
  const allTgJobs=state.jobs.filter(j=>j.kind==="telegram");
  const tgJobs=allTgJobs.slice(0,14);
  el("view").innerHTML=`${pageHead("Telegram Vault","Browse and download media from chats your own account can already access — including private channels.",state.accounts.length?`<select id="tg-account-top">${accountOptions()}</select>`:`<button id="tg-add-top" class="primary">Add account</button>`)}
  <div class="tg-overview"><div><span class="eyebrow">TRANSFER CENTER</span><h2>Telegram workspace</h2><p class="muted">Documents resume from verified identity and aligned offsets. Photos restart on retry.</p></div><div class="tg-metric"><small>Active transfers</small><b id="tg-active-count">${allTgJobs.filter(j=>j.status==="downloading").length}</b></div><div class="tg-metric"><small>Current rate</small><b id="tg-active-rate">${fmtSpeed(allTgJobs.filter(j=>j.status==="downloading").reduce((a,j)=>a+j.speed_bps,0))}</b></div><div class="tg-metric"><small>Completed bytes · recent queue</small><b id="tg-completed-volume">${fmtBytes(allTgJobs.filter(j=>j.status==="completed").reduce((a,j)=>a+j.downloaded_bytes,0))}</b></div><button data-jump="automations">Watchers & responders →</button></div>
  ${tabs([["downloads","Media Vault"],["chats","Chats"],["search","Search all Telegram"],["accounts","Accounts & bots"]],state.tgSection,"tgsec")}
  <div id="tg-content">${telegramSectionHtml(tgJobs)}</div>`;
  document.querySelectorAll<HTMLElement>("[data-tab^='tgsec:']").forEach(b=>b.onclick=()=>{state.tgSection=(b.dataset.tab||"tgsec:downloads").split(":")[1] as typeof state.tgSection;void renderTelegram();});
  const top=document.querySelector<HTMLSelectElement>("#tg-account-top");if(top)top.onchange=()=>{state.activeAccount=top.value;state.chats=[];state.activeChat=null;state.mediaItems=[];state.messages=[];state.tgGlobalResults=[];state.mediaSelected.clear();state.mediaOffset=0;mediaHasMore=false;void renderTelegram();};
  const add=document.querySelector<HTMLElement>("#tg-add-top");if(add)add.onclick=()=>addAccountModal();bindTelegramSection();bindJobRows();bindJumps();
}
function telegramSectionHtml(tgJobs:Job[]){
  if(state.tgSection==="accounts")return accountsHtml();
  if(!state.accounts.length)return `<section class="panel">${empty("✦","Connect Telegram first","Add your own Telegram API credentials, a bot token, or an existing Telethon session. OmniGet never bypasses chat membership.")}<div class="center-actions"><button id="tg-empty-add" class="primary">Add account</button><button id="tg-empty-bot">Connect bot</button><button id="tg-empty-import">Import .session</button></div></section>`;
  if(state.tgSection==="chats")return chatsHtml();
  if(state.tgSection==="search")return telegramGlobalSearchHtml();
  return `<div class="telegram-download-grid"><section class="panel"><div class="section-head"><div><h2>Batch Telegram links</h2><p>Paste message links from public or private chats that this account can access.</p></div></div><textarea id="tg-links" rows="7" placeholder="https://t.me/channel/123\nhttps://t.me/c/123456/789">${esc(state.drafts.telegramLinks)}</textarea><div class="row"><select id="tg-link-list">${selectedListOptions()}</select><button id="tg-link-folder">Folder</button><span id="tg-link-dir" class="path-label">${esc(state.settings?.download_dir||"")}</span><button id="tg-resolve-links" class="primary">Resolve + queue</button></div></section>
  <section class="panel"><div class="section-head"><div><h2>Media browser</h2><p>Pick a chat, filter media, select many, download in one action.</p></div></div><div class="row"><input id="tg-chat-filter" value="${esc(state.drafts.telegramSearch)}" placeholder="Find a chat…"><button id="tg-load-chats">Search / load all</button><button id="tg-archive-open" class="primary">Chat archive & stories</button></div><div id="tg-media-browser">${telegramMediaBrowserHtml()}</div></section></div>
  <section class="panel"><div class="section-head"><div><h2>Telegram queue</h2><p>Downloads use the authenticated Telethon sidecar and stay resumable at queue level.</p></div><button class="link-btn" data-jump="queue">Unified queue →</button></div><div id="tg-queue-list">${jobTable(tgJobs,false)}</div></section>`;
}
let mediaType="", mediaMin=0, mediaMax=0, mediaHasMore=false, mediaScanInfo="", mediaLoading=false;
function telegramMediaBrowserHtml(){
  if(!state.activeChat)return chatCatalogHtml(true);
  return `<div class="media-browser-head"><button id="tg-back-chats">← Chats</button><div><b>${esc(state.activeChat.title)}</b><small>${state.mediaItems.length} loaded media</small></div><span class="spacer"></span><input id="tg-media-search" value="${esc(state.drafts.telegramMediaSearch)}" placeholder="Filter caption / filename"><select id="tg-media-type">${[["","All media"],["photo","Photos"],["video","Videos"],["audio","Audio"],["voice","Voice"],["file","Files"],["gif","GIFs"],["sticker","Stickers"]].map(([k,l])=>`<option value="${k}" ${mediaType===k?"selected":""}>${l}</option>`).join("")}</select><button id="tg-load-media">Load</button></div>
  <div class="tg-filter-row"><label>Min MiB<input id="tg-min" type="number" min="0" value="${mediaMin}"></label><label>Max MiB (0 = any)<input id="tg-max" type="number" min="0" value="${mediaMax}"></label><span id="tg-scan-info" class="muted">${esc(mediaScanInfo)}</span><button id="tg-watch-chat">Watch new media</button><button id="tg-archive-chat">Archive this chat</button></div>
  <div class="media-actions"><button id="tg-media-all">Select all loaded</button><button id="tg-media-clear">Clear</button><span id="tg-selected-count">${state.mediaSelected.size} selected · ${fmtBytes(state.mediaItems.filter(m=>state.mediaSelected.has(m.id)).reduce((a,m)=>a+m.media_size,0))}</span><select id="tg-media-list">${selectedListOptions()}</select><button id="tg-media-download" class="primary">Download selected</button></div>
  <div class="tg-media-grid">${state.mediaItems.length?state.mediaItems.map(m=>telegramMediaCard(m)).join(""):empty("▧","No media loaded","Choose filters and click Load.")}</div><div class="center-actions"><button id="tg-media-more" ${mediaHasMore?"":"disabled"}>Load older media</button></div>`;
}
function telegramMediaCard(m:TgMessage){const checked=state.mediaSelected.has(m.id);const previewable=["photo","video","gif","sticker"].includes(m.media_type||"");return `<article class="tg-media-card ${checked?"selected":""}" data-tg-media="${m.id}"><label><input class="tg-media-check" data-id="${m.id}" type="checkbox" ${checked?"checked":""}><span class="media-type">${esc(m.media_type||"file")}</span></label><div class="tg-preview-slot" data-preview-slot="${m.id}"></div><b>${esc(m.media_name||m.text||`Message ${m.id}`)}</b><small>${fmtBytes(m.media_size)} · ${m.date?esc(new Date(m.date).toLocaleString()):""}</small>${m.text?`<p>${esc(m.text.slice(0,180))}</p>`:""}<div class="card-actions">${previewable?`<button class="mini" data-tg-preview="${m.id}">Preview</button>`:""}<button class="mini primary" data-tg-one="${m.id}">Queue</button></div></article>`;}
type ArchiveRow={id:number;source_kind:"message"|"story";asset_index:number;state:"available"|"locked"|"protected";media_type?:string;media_name?:string;media_size:number;stars?:number;date?:string;media_id?:string};
type ArchiveQueueItem={peer_id:number;message_id:number;title:string;source_kind:string;asset_index:number;skip_existing:boolean;expected_media_id?:string};
async function queueTelegramBatch(accountId:string,items:Record<string,unknown>[],outputDir:string|null,listId:string|null){let n=0;for(let i=0;i<items.length;i+=100){const jobs=await call<Job[]>("telegram_enqueue_messages",{accountId,items:items.slice(i,i+100),outputDir,listId});n+=jobs.length;}return n;}
function archiveTelegramModal(preselected?:TgChat,postId?:number){
  const accountId=state.activeAccount; if(!accountId){toast("Connect a Telegram account first","info");return;}
  let peer:{id:number;title:string}|null=null, cursor=0, more=true, running=false, autoMode=false, stopped=false, scanned=0, rows:ArchiveRow[]=[], selection=new Set<string>(), viewLimit=100, folder:string|null=null, mode="history", locked=0, protectedCount=0, queued=0;
  const key=(r:ArchiveRow)=>`${r.source_kind}:${r.id}:${r.asset_index}`;
  let anchor:HTMLElement|null=null;const active=()=>!!anchor&&anchor.isConnected;
  modal(`<div class="archive-studio"><h2>Telegram Archive Studio</h2><p class="muted">Archive media from an accessible chat or profile without message links. Stars previews and protected items are reported, never downloaded. Stories may expire before a queued transfer begins.</p><div class="form-grid"><label>Chat ID, @username or profile URL<input id="arc-peer" value="${esc(preselected?String(preselected.id):"")}" placeholder="@channel or chat ID"></label><label>Collection<select id="arc-mode">${postId?`<option value="post" selected>Selected paid post #${postId}</option>`:""}<option value="history">Complete chat history</option><option value="active">Active profile stories</option><option value="pinned">Pinned profile stories</option></select></label><label>Destination list<select id="arc-list">${selectedListOptions()}</select></label><label>Destination<div class="input-action"><span id="arc-dir" class="path-label">${esc(state.settings?.download_dir||"Default downloads")}</span><button id="arc-folder">Choose</button></div></label></div><div class="row"><button id="arc-scan" class="primary">Scan next page</button><button id="arc-all">Scan history / collection</button><button id="arc-queue-all">Queue complete collection</button><button id="arc-stop" disabled>Stop after page</button><button id="arc-reset">Reset scan</button><button id="arc-discard">Discard reviewed batch</button></div><div id="arc-status" class="archive-status" role="status" aria-live="polite">Ready to scan</div><div class="row"><label>Media type<select id="arc-filter"><option value="">All media</option>${["video","photo","audio","voice","file","gif","sticker","locked","protected"].map(t=>`<option value="${t}">${t}</option>`).join("")}</select></label><button id="arc-select">Select available shown by filter</button><button id="arc-clear">Clear selection</button><button id="arc-copy">Copy inventory JSON</button></div><div id="arc-results" class="archive-results"></div><button id="arc-more-rows">Show more inventory rows</button><p class="muted">Review batches contain up to roughly 2,000 media items. Queue selected items and discard reviewed rows to continue, or queue the complete collection directly. Cursor stays in this dialog; reopening starts a fresh scan. No payment is initiated. Duplicate queue entries are skipped by default.</p><label class="check"><input id="arc-dedup" type="checkbox" checked> Skip existing queued/completed media</label></div>`,"Queue selected batch",async()=>{
    if(running||autoMode||!peer)return;stopped=false;const selected=rows.filter(r=>r.state==="available"&&selection.has(key(r)));if(!selected.length){toast("Select accessible media first","info");return;}
    const listId=el<HTMLSelectElement>("arc-list").value||null,skip=el<HTMLInputElement>("arc-dedup").checked;running=true;update();
    try{for(let i=0;i<selected.length;i+=100){const batch=selected.slice(i,i+100);const items:ArchiveQueueItem[]=batch.map(r=>({peer_id:peer!.id,message_id:r.id,title:`${peer!.title} · ${r.media_name||`Story ${r.id}`}`,source_kind:r.source_kind,asset_index:r.asset_index,skip_existing:skip,expected_media_id:r.media_id}));const jobs=await call<Job[]>("telegram_enqueue_messages",{accountId,items,outputDir:folder,listId});queued+=jobs.length;const done=new Set(batch.map(key));rows=rows.filter(r=>!done.has(key(r)));for(const k of done)selection.delete(k);if(!active()||stopped)break;update();}await refreshJobs();toast(`${queued} archive item(s) queued in this session`,"ok");}
    finally{running=false;if(active())update();}
  },true,()=>{stopped=true;closeModal();});
  anchor=el("arc-results");
  function visible(){const f=el<HTMLSelectElement>("arc-filter").value;return rows.filter(r=>!f||r.media_type===f||r.state===f);}
  function update(){if(!active())return;const picked=rows.filter(r=>selection.has(key(r))&&r.state==="available");el("arc-status").textContent=`${peer?.title||"No peer selected"} · ${scanned} messages/stories scanned · ${locked} locked previews · ${protectedCount} protected · ${queued} queued · ${picked.length} selected (${fmtBytes(picked.reduce((a,r)=>a+(r.media_size||0),0))})${running?" · Working…":more?" · More may be available":" · End of collection"}`;
    const filtered=visible();el("arc-results").innerHTML=filtered.slice(0,viewLimit).map(r=>`<label class="archive-row"><input type="checkbox" data-arc-key="${esc(key(r))}" ${r.state!=="available"?"disabled":""} ${selection.has(key(r))?"checked":""}><span><b>${esc(r.media_name||`${r.state==="locked"?"Stars-locked media":r.state==="protected"?"Protected media":"Media"} #${r.id}`)}</b><small>${esc(r.source_kind)} · ${esc(r.media_type||r.state)} · ${fmtBytes(r.media_size||0)}${r.stars?` · ${r.stars} Stars per post`:""}</small></span><span class="chip">${esc(r.state)}</span></label>`).join("")||'<p class="muted">No inventory rows for this filter.</p>';
    document.querySelectorAll<HTMLInputElement>("[data-arc-key]").forEach(c=>c.onchange=()=>{if(c.checked)selection.add(c.dataset.arcKey!);else selection.delete(c.dataset.arcKey!);update();});
    for(const id of ["arc-scan","arc-all","arc-queue-all","arc-reset","arc-discard","arc-peer","arc-mode","arc-folder","modal-ok"])el<HTMLButtonElement>(id).disabled=running||autoMode||(["arc-scan","arc-all"].includes(id)&&(!more||rows.length>=2000));el<HTMLButtonElement>("arc-stop").disabled=!running&&!autoMode;el<HTMLButtonElement>("arc-more-rows").disabled=filtered.length<=viewLimit;
  }
  async function scan(all:boolean):Promise<boolean>{if(running||!more)return false;running=true;if(!autoMode)stopped=false;update();try{
    if(!peer){const raw=el<HTMLInputElement>("arc-peer").value.trim();mode=el<HTMLSelectElement>("arc-mode").value;peer=await call<{id:number;title:string}>("telegram_rpc",{accountId,method:"resolve_peer",params:{peer:raw}});if(!active())return false;}
    let pages=0;do{const r=await call<{items:ArchiveRow[];scanned:number;next_offset_id:number;has_more:boolean}>("telegram_rpc",{accountId,method:mode==="history"||mode==="post"?"archive_page":"story_page",params:{peer_id:peer.id,offset_id:cursor,limit:200,mode,message_id:mode==="post"?postId:undefined}});if(!active())return false;scanned+=r.scanned;const known=new Set(rows.map(key));for(const row of r.items){if(known.has(key(row)))continue;known.add(key(row));if(row.state==="locked")locked++;if(row.state==="protected")protectedCount++;rows.push(row);if(row.state==="available")selection.add(key(row));}more=Boolean(r.has_more)&&r.next_offset_id!==cursor;cursor=r.next_offset_id;pages++;update();await new Promise(resolve=>setTimeout(resolve,40));}while(all&&more&&!stopped&&active()&&rows.length<2000&&pages<50);
    if(rows.length>=2000)toast("Review and queue this batch, then continue scanning older media.","info");
    return true;
  }catch{return false; /* call reports error; retain cursor and partial inventory */}finally{running=false;if(active())update();}}
  function reset(){if(running)return;peer=null;cursor=0;more=true;scanned=0;locked=0;protectedCount=0;rows=[];selection.clear();viewLimit=100;update();}
  el("arc-scan").onclick=()=>void scan(false);el("arc-all").onclick=()=>void scan(true);
  el("arc-discard").onclick=()=>{if(!running&&confirm("Discard this inventory batch without queueing any remaining items? The scan cursor will be retained.")){rows=[];selection.clear();viewLimit=100;update();}};
  el("arc-queue-all").onclick=async()=>{if(running||autoMode||!confirm("Queue every accessible media item from this collection? Locked and protected items will be skipped. This may create many downloads and use significant disk space."))return;
    const listId=el<HTMLSelectElement>("arc-list").value||null,skip=el<HTMLInputElement>("arc-dedup").checked;stopped=false;autoMode=true;update();
    // Reuse the reviewed page list, then queue each new page before requesting another.
    // If insertion fails, keep the outstanding page in memory for a manual retry.
    try{while(active()&&!stopped){if(!rows.length&&more&&!await scan(false))break;if(!active()||stopped)break;if(!peer||!rows.length&&!more)break;
      running=true;update();const available=rows.filter(r=>r.state==="available");
      for(let i=0;i<available.length;i+=100){const batch=available.slice(i,i+100);const items:ArchiveQueueItem[]=batch.map(r=>({peer_id:peer!.id,message_id:r.id,title:`${peer!.title} · ${r.media_name||`Media ${r.id}`}`,source_kind:r.source_kind,asset_index:r.asset_index,skip_existing:skip,expected_media_id:r.media_id}));const jobs=await call<Job[]>("telegram_enqueue_messages",{accountId,items,outputDir:folder,listId});queued+=jobs.length;const done=new Set(batch.map(key));rows=rows.filter(r=>!done.has(key(r)));for(const k of done)selection.delete(k);if(!active()||stopped)break;update();}
      running=false;if(!active()||stopped)break;rows=[];selection.clear();update();if(!more)break;await new Promise(resolve=>setTimeout(resolve,60));
    }await refreshJobs();}catch{/* error shown by call; outstanding rows remain */}finally{running=false;autoMode=false;if(active())update();}
  };el("arc-stop").onclick=()=>{stopped=true;el("arc-status").textContent="Stopping after current page…";};el("arc-reset").onclick=reset;
  el<HTMLInputElement>("arc-peer").onchange=reset;el<HTMLSelectElement>("arc-mode").onchange=reset;
  el<HTMLSelectElement>("arc-filter").onchange=()=>{viewLimit=100;update();};el("arc-select").onclick=()=>{for(const row of visible())if(row.state==="available")selection.add(key(row));update();};el("arc-clear").onclick=()=>{selection.clear();update();};el("arc-more-rows").onclick=()=>{viewLimit+=100;update();};
  el("arc-folder").onclick=async()=>{const path=await open({directory:true});if(typeof path==="string"&&active()){folder=path;el("arc-dir").textContent=relPath(path);}};
  el("arc-copy").onclick=async()=>{await navigator.clipboard.writeText(JSON.stringify({peer:peer?.title,collection:mode,scanned,locked,protected:protectedCount,items:rows.map(r=>({id:r.id,asset:r.asset_index,source:r.source_kind,state:r.state,type:r.media_type,name:r.media_name,bytes:r.media_size}))},null,2));toast("Inventory copied locally","ok");};update();
}

function globalResultsHtml(){
  const status=searchError?`Search failed: ${searchError}`:searchBusy?`Searching Telegram… ${state.tgGlobalResults.length} results so far`:searchQuery?`${state.tgGlobalResults.length} results for “${searchQuery}”${searchMore?" · more may be available":" · end of results"}${searchLive?" · bot live inbox only":""}`:"Enter a phrase or filename. All chats is the default.";
  return `<p role="status" class="${searchError?"tg-search-error":"muted"}">${esc(status)}</p><div class="global-result-list">${state.tgGlobalResults.slice(0,searchVisible).map((m:any)=>`<article><div class="result-icon">${m.media_type?"▧":"⌕"}</div><div><b>${esc(m.peer_title||"Telegram")}</b><p>${esc(m.text||m.media_name||"Media message")}</p><small>${m.date?esc(new Date(m.date).toLocaleString()):""} ${m.media_type?`· ${esc(m.media_type)} · ${fmtBytes(m.media_size||0)}`:""}${m.paid_stars?` · ${m.paid_stars} Stars · ${m.paid_available||0} accessible · ${m.paid_locked||0} locked`:""}</small></div><div>${m.media_type?`<button data-global-dl="${m.id}" data-peer="${m.peer_id}" class="primary mini">Queue media</button>`:""}${m.paid_stars?`<button data-global-archive="${m.peer_id}" data-post="${m.id}">Inspect paid media</button>`:""}<button data-global-open="${m.peer_id}">Open chat</button></div></article>`).join("")}</div>${state.tgGlobalResults.length>searchVisible?`<button id="tg-global-visible">Show more loaded results</button>`:""}<button id="tg-global-next" ${searchBusy||!searchMore?"disabled":""}>Next results page</button>`;
}
function telegramGlobalSearchHtml(){
  return `<section class="panel telegram-search-lab"><div class="section-head"><div><h2>Search across Telegram</h2><p>Search accessible messages using Telegram’s server index, or a bot's received live inbox.</p></div><span class="chip">Paged search</span></div><div class="search-command"><input id="tg-global-query" value="${esc(state.drafts.telegramGlobalSearch)}" placeholder="Filename, phrase, topic…"><select id="tg-global-scope"><option value="all" ${searchScope==="all"?"selected":""}>All chats</option><option value="saved" ${searchScope==="saved"?"selected":""}>Saved Messages</option></select><button id="tg-global-go" class="primary" ${searchBusy?"disabled":""}>Search</button></div><div id="tg-global-results">${globalResultsHtml()}</div></section>`;
}
function paintGlobalSearch(){if(state.page!=="telegram"||state.tgSection!=="search")return;const root=document.getElementById("tg-global-results");if(root){root.innerHTML=globalResultsHtml();bindTelegramGlobalSearch();}const b=document.querySelector<HTMLButtonElement>("#tg-global-go");if(b)b.disabled=searchBusy;}
async function runGlobalSearch(next=false){
  if(searchBusy)return;resetTelegramSearchForAccount();
  if(!next){const q=document.querySelector<HTMLInputElement>("#tg-global-query");if(!q?.value.trim())return;searchQuery=q.value.trim();searchScope=el<HTMLSelectElement>("tg-global-scope").value;searchScan=newTgScan();searchOffset=0;searchVisible=60;searchMore=true;state.tgGlobalResults=[];}
  if(!searchMore)return;const account=state.activeAccount,scan=searchScan;const current=()=>account===state.activeAccount&&searchAccount===account&&scan===searchScan;
  searchBusy=true;searchError="";paintGlobalSearch();
  try{const r=await call<any>("telegram_rpc",{accountId:account,method:"search_page",params:{query:searchQuery,scope:searchScope,scan_id:scan,offset:searchOffset,limit:40}});if(!current())return;const known=new Set(state.tgGlobalResults.map(m=>`${m.peer_id}:${m.id}`));for(const m of r.items||[]){const k=`${m.peer_id}:${m.id}`;if(!known.has(k)){known.add(k);state.tgGlobalResults.push(m);}}searchMore=!!r.has_more&&r.next_offset>searchOffset;searchOffset=r.next_offset;searchLive=!!r.live_only;searchVisible=Math.min(state.tgGlobalResults.length,Math.max(searchVisible,60));}
  catch(e){if(current())searchError=String(e).slice(0,240)+" — Search again to restart.";}
  finally{if(current()){searchBusy=false;paintGlobalSearch();}}
}
function bindTelegramGlobalSearch(){
  const q=el<HTMLInputElement>("tg-global-query");q.oninput=()=>{state.drafts.telegramGlobalSearch=q.value;saveDrafts();};
  el("tg-global-go").onclick=()=>void runGlobalSearch();q.onkeydown=e=>{if(e.key==="Enter")void runGlobalSearch();};
  el("tg-global-next").onclick=()=>void runGlobalSearch(true);
  const show=document.getElementById("tg-global-visible");if(show)show.onclick=()=>{searchVisible+=60;paintGlobalSearch();};
  document.querySelectorAll<HTMLElement>("[data-global-archive]").forEach(b=>b.onclick=()=>{const id=Number(b.dataset.globalArchive);const c=state.chats.find(x=>x.id===id)||{id,title:state.tgGlobalResults.find(m=>m.peer_id===id)?.peer_title||String(id),unread_count:0,pinned:false,archived:false,is_user:false,is_group:false,is_channel:false};archiveTelegramModal(c,Number(b.dataset.post));});
  document.querySelectorAll<HTMLElement>("[data-global-dl]").forEach(b=>b.onclick=async()=>{const m=state.tgGlobalResults.find((x:any)=>Number(x.id)===Number(b.dataset.globalDl)&&Number(x.peer_id)===Number(b.dataset.peer));if(!m)return;await call<Job[]>("telegram_enqueue_messages",{accountId:state.activeAccount,items:[{peer_id:Number(m.peer_id),message_id:Number(m.id),title:`${m.peer_title} · ${m.media_name||m.text||`message ${m.id}`}`}],outputDir:null,listId:null});toast("Telegram media queued","ok");});
  document.querySelectorAll<HTMLElement>("[data-global-open]").forEach(b=>b.onclick=async()=>{const account=state.activeAccount;const pid=Number(b.dataset.globalOpen);const chat=state.chats.find(c=>c.id===pid)||{id:pid,title:state.tgGlobalResults.find((x:any)=>Number(x.peer_id)===pid)?.peer_title||String(pid),unread_count:0,pinned:false,archived:false,is_user:false,is_group:false,is_channel:false,date:null};state.activeChat=chat as TgChat;const r=await call<any>("telegram_rpc",{accountId:state.activeAccount,method:"list_messages",params:{peer_id:pid,limit:60,offset_id:0}});if(state.activeAccount!==account||state.page!=="telegram")return;state.messages=r.items||[];state.tgSection="chats";await renderTelegram();});
}

function chatsHtml(){
  return `<div class="chat-layout"><section class="panel chat-list-panel"><div class="row"><input id="tg-chat-search" value="${esc(state.drafts.telegramSearch)}" placeholder="Search chats…"><button id="tg-chat-load">Search / load all</button></div><div id="tg-chat-list">${chatCatalogHtml(false)}</div></section><section class="panel chat-thread">${state.activeChat?`<div class="thread-head"><div><h2>${esc(state.activeChat.title)}</h2><small>${state.activeChat.id}</small></div><button id="tg-thread-media">Media browser</button></div><div id="tg-messages" class="messages">${messageHtml()}</div><div class="composer"><textarea id="tg-send-text" rows="2" placeholder="Message…"></textarea><button id="tg-send" class="primary">Send</button></div>`:empty("✦","Choose a chat","Browse messages, send text, or download media from the conversation.")}</section></div>`;
}
function messageHtml(){return state.messages.length?state.messages.map(m=>`<div class="message ${m.out?"out":""}"><div class="message-meta"><b>${esc(m.sender_name||"")}</b><span>${m.date?esc(new Date(m.date).toLocaleString()):""}</span></div>${m.text?`<p>${esc(m.text)}</p>`:""}${m.paid_stars?`<div class="message-media"><span>${m.paid_stars} Stars · ${m.paid_available||0} accessible · ${m.paid_locked||0} locked</span><button data-msg-paid="${m.id}">Inspect paid post</button></div>`:""}${m.media_type?`<div class="message-media"><span>${esc(m.media_type)}</span><b>${esc(m.media_name||"Media")}</b><small>${fmtBytes(m.media_size)}</small><button data-msg-dl="${m.id}">Download</button></div>`:""}</div>`).join(""):empty("…","No messages loaded","Load a chat to see recent messages.");}
function accountsHtml(){return `<div class="accounts-layout"><section class="panel"><div class="section-head"><div><h2>Connected accounts</h2><p>Each account has an independent local Telethon session.</p></div><div class="row"><button id="tg-account-bot">+ Bot account</button><button id="tg-account-add" class="primary">+ Add account</button></div></div>${state.accounts.length?`<div class="account-list">${state.accounts.map(a=>`<article><div><b>${esc(a.label)}</b><small>${esc(a.phone||"Imported session")} · last used ${fmtDate(a.last_used_at)}</small></div><div><button data-tg-activate="${esc(a.id)}" ${state.activeAccount===a.id?'disabled':''}>${state.activeAccount===a.id?'Active':'Use'}</button><button data-tg-check="${esc(a.id)}">Check</button><button data-tg-sessions="${esc(a.id)}">Identity / sessions</button><button data-tg-commands="${esc(a.id)}">Bot commands</button><button data-tg-remove="${esc(a.id)}" class="danger">Remove</button></div></article>`).join("")}</div>`:empty("✦","No Telegram accounts","Add an account with API ID/API hash, or import an existing Telethon .session.")}<button id="tg-account-import">Import existing .session</button></section><section class="panel info-panel"><h2>Bot & private-channel support</h2><p>OmniGet uses your authenticated account or bot session. If Telegram allows that identity to access a chat, OmniGet can browse and download its media. Bots have Telegram-specific permission limits.</p><h3>Performance model</h3><p>Dialogs, messages and media are loaded on demand. Downloads run in the sidecar worker instead of the WebView/UI thread.</p></section></div>`;}
function bindTelegramSection(){
  const emptyAdd=document.querySelector<HTMLElement>("#tg-empty-add");if(emptyAdd)emptyAdd.onclick=()=>addAccountModal();const emptyBot=document.querySelector<HTMLElement>("#tg-empty-bot");if(emptyBot)emptyBot.onclick=()=>addBotModal();const emptyImport=document.querySelector<HTMLElement>("#tg-empty-import");if(emptyImport)emptyImport.onclick=()=>importSessionModal();
  if(state.tgSection==="accounts"){document.querySelector<HTMLElement>("#tg-account-add")?.addEventListener("click",addAccountModal);document.querySelector<HTMLElement>("#tg-account-bot")?.addEventListener("click",addBotModal);document.querySelector<HTMLElement>("#tg-account-import")?.addEventListener("click",importSessionModal);document.querySelectorAll<HTMLElement>("[data-tg-check]").forEach(b=>b.onclick=async()=>{await call("telegram_rpc",{accountId:b.dataset.tgCheck,method:"check_connection",params:{}});toast("Telegram connection is valid","ok");});
    document.querySelectorAll<HTMLElement>("[data-tg-activate]").forEach(b=>b.onclick=async()=>{state.activeAccount=b.dataset.tgActivate||"";state.activeChat=null;state.chats=[];state.messages=[];state.tgGlobalResults=[];state.mediaItems=[];state.mediaSelected.clear();state.mediaOffset=0;mediaHasMore=false;await renderTelegram();});
    document.querySelectorAll<HTMLElement>("[data-tg-commands]").forEach(b=>b.onclick=()=>void botCommandModal(b.dataset.tgCommands||""));
    document.querySelectorAll<HTMLElement>("[data-tg-sessions]").forEach(b=>b.onclick=async()=>{
      const a=state.accounts.find(a=>a.id===b.dataset.tgSessions);if(!a)return;
      const r=await call<any>("telegram_rpc",{accountId:a.id,method:"account_overview",params:{}});
      const who=r.me||{};
      if(who.bot){modal(`<h2>Bot identity</h2><p>${esc(who.first_name||"Bot")} · ${esc(who.username||"")}</p><p class="muted">Telegram session lists are available only for user accounts. Use Bot commands to configure its menu.</p>`,"Close",()=>closeModal(),false);return;}
      modal(`<h2>Account and active sessions</h2><p>${esc([who.first_name,who.last_name].filter(Boolean).join(" "))} · ${esc(who.username?`@${who.username}`:"No username")} ${who.premium?'· Premium':''}</p><p class="muted">${Number(r.session_count)||0} Telegram sessions. Read-only, no other device is signed out.</p><div class="account-list">${(r.sessions||[]).map((x:any)=>`<article><div><b>${esc(x.device_model||"Device")}${x.current?' · THIS SESSION':''}</b><small>${esc(x.app_name||'Telegram')} ${esc(x.app_version||'')} · ${esc(x.platform||'')} · ${esc(x.country||'')}<br>Active: ${esc(x.date_active||'Unknown')}</small></div></article>`).join('')}</div>`,"Close",()=>closeModal(),false);
    });document.querySelectorAll<HTMLElement>("[data-tg-remove]").forEach(b=>b.onclick=async()=>{await call("telegram_remove_account",{accountId:b.dataset.tgRemove});if(state.activeAccount===b.dataset.tgRemove)state.activeAccount="";await renderTelegram();});return;}
  if(state.tgSection==="chats"){bindChats();return;}
  if(state.tgSection==="search"){bindTelegramGlobalSearch();return;}
  const links=document.querySelector<HTMLTextAreaElement>("#tg-links");if(links)links.oninput=()=>{state.drafts.telegramLinks=links.value;saveDrafts();};
  let folder:string|null=null;document.querySelector<HTMLElement>("#tg-link-folder")?.addEventListener("click",async()=>{const p=await open({directory:true});if(typeof p==="string"){folder=p;el("tg-link-dir").textContent=relPath(p);}});
  document.querySelector<HTMLElement>("#tg-resolve-links")?.addEventListener("click",async()=>{const urls=(links?.value||"").split(/\r?\n/).map(x=>x.trim()).filter(Boolean);if(!urls.length)return;const items:{peer_id:number;message_id:number;title:string}[]=[];for(const url of urls){try{const v=await call<any>("telegram_rpc",{accountId:state.activeAccount,method:"resolve_link",params:{url}});if(v.media_type)items.push({peer_id:v.peer_id,message_id:v.id,title:`${v.peer_title} · ${v.media_name||v.text||`message ${v.id}`}`});}catch{/* individual error already surfaced */}}if(items.length){const added=await queueTelegramBatch(state.activeAccount,items,folder,el<HTMLSelectElement>("tg-link-list").value||null);toast(`${added} Telegram media item(s) queued`,`ok`);state.drafts.telegramLinks="";saveDrafts();await refreshJobs();await renderTelegram();}});
  bindChatQuery("tg-chat-filter","tg-load-chats");bindChatCatalog();
  document.querySelector<HTMLElement>("#tg-archive-open")?.addEventListener("click",()=>archiveTelegramModal());
  bindMediaBrowser();bindJumps();
}
function bindMediaBrowser(){
  document.querySelector<HTMLElement>("#tg-archive-chat")?.addEventListener("click",()=>archiveTelegramModal(state.activeChat||undefined));
  document.querySelector<HTMLElement>("#tg-watch-chat")?.addEventListener("click",()=>void watcherModal(state.activeChat||undefined));
  document.querySelector<HTMLElement>("#tg-back-chats")?.addEventListener("click",()=>{state.activeChat=null;state.mediaItems=[];void renderTelegram();});
  const ms=document.querySelector<HTMLInputElement>("#tg-media-search");if(ms)ms.oninput=()=>{state.drafts.telegramMediaSearch=ms.value;saveDrafts();};
  document.querySelector<HTMLElement>("#tg-load-media")?.addEventListener("click",()=>void loadMedia(false));document.querySelector<HTMLElement>("#tg-media-more")?.addEventListener("click",()=>void loadMedia(true));
  document.querySelectorAll<HTMLInputElement>(".tg-media-check").forEach(c=>c.onchange=()=>{const id=Number(c.dataset.id);if(c.checked)state.mediaSelected.add(id);else state.mediaSelected.delete(id);c.closest(".tg-media-card")?.classList.toggle("selected",c.checked);el("tg-selected-count").textContent=`${state.mediaSelected.size} selected · ${fmtBytes(state.mediaItems.filter(m=>state.mediaSelected.has(m.id)).reduce((a,m)=>a+m.media_size,0))}`;});
  document.querySelectorAll<HTMLElement>("[data-tg-preview]").forEach(b=>b.onclick=async()=>{if(!state.activeChat)return;const id=Number(b.dataset.tgPreview);b.setAttribute("disabled","");b.textContent="Loading…";try{const r=await call<any>("telegram_rpc",{accountId:state.activeAccount,method:"get_media_preview",params:{peer_id:state.activeChat.id,message_id:id}});const path=String(r.path||r.file||"");const slot=document.querySelector<HTMLElement>(`[data-preview-slot="${id}"]`);if(slot&&path){const src=convertFileSrc(path);const img=document.createElement("img");img.src=src;img.alt="Telegram media preview";slot.replaceChildren(img);}}finally{b.removeAttribute("disabled");b.textContent="Preview";}});
  document.querySelector<HTMLElement>("#tg-media-all")?.addEventListener("click",()=>{state.mediaItems.forEach(m=>state.mediaSelected.add(m.id));void renderTelegram();});document.querySelector<HTMLElement>("#tg-media-clear")?.addEventListener("click",()=>{state.mediaSelected.clear();void renderTelegram();});
  document.querySelectorAll<HTMLElement>("[data-tg-one]").forEach(b=>b.onclick=async()=>{const m=state.mediaItems.find(x=>x.id===Number(b.dataset.tgOne));if(m&&state.activeChat)await queueTelegramMessages([m],state.activeChat.id);});
  document.querySelector<HTMLElement>("#tg-media-download")?.addEventListener("click",async()=>{if(!state.activeChat)return;const items=state.mediaItems.filter(m=>state.mediaSelected.has(m.id));if(!items.length){toast("Select Telegram media first","info");return;}await queueTelegramMessages(items,state.activeChat.id,el<HTMLSelectElement>("tg-media-list").value||null);});
}
async function loadMedia(append:boolean){
  if(!state.activeChat||mediaLoading)return;
  const account=state.activeAccount,peer=state.activeChat.id;
  const type=el<HTMLSelectElement>("tg-media-type").value,q=state.drafts.telegramMediaSearch;
  const min=Math.max(0,Number(el<HTMLInputElement>("tg-min").value)||0),max=Math.max(0,Number(el<HTMLInputElement>("tg-max").value)||0);
  if(max&&max<min){toast("Maximum must be greater than minimum","info");return;}
  if(append&&(type!==mediaType||min!==mediaMin||max!==mediaMax||q!==mediaQuery)){toast("Filters changed; click Load to start a new search","info");return;}
  mediaLoading=true;const btn=el<HTMLButtonElement>(append?"tg-media-more":"tg-load-media");btn.disabled=true;btn.textContent="Loading…";
  try{const r=await call<any>("telegram_rpc",{accountId:account,method:"list_media",params:{peer_id:peer,limit:60,offset_id:append?state.mediaOffset:0,media_types:type?[type]:[],query:q,min_size:Math.floor(min*1048576),max_size:Math.floor(max*1048576)}});
    if(state.page!=="telegram"||state.tgSection!=="downloads"||state.activeAccount!==account||state.activeChat?.id!==peer)return;
    mediaType=type;mediaMin=min;mediaMax=max;mediaQuery=q;mediaHasMore=Boolean(r.has_more);mediaScanInfo=`${r.scanned||0} scanned · ${r.server_filtered?'server filter':'history filter'}`;
    state.mediaOffset=r.next_offset_id||0;
    if(!append)state.mediaSelected.clear();
    const merged=new Map<number,TgMessage>((append?state.mediaItems:[]).map(m=>[m.id,m]));for(const m of (r.items||[]) as TgMessage[])merged.set(m.id,m);
    state.mediaItems=[...merged.values()].slice(-600);for(const id of state.mediaSelected)if(!state.mediaItems.some(m=>m.id===id))state.mediaSelected.delete(id);
    await renderTelegram();
  }catch(e){if(state.activeAccount===account&&state.activeChat?.id===peer){mediaScanInfo=`Media search failed: ${String(e).slice(0,160)}`;const status=document.getElementById("tg-scan-info");if(status)status.textContent=mediaScanInfo;}}finally{mediaLoading=false;if(btn.isConnected){btn.disabled=append&&!mediaHasMore;btn.textContent=append?"Load older media":"Load";}}
}
let mediaQuery="";
async function queueTelegramMessages(messages:TgMessage[],peerId:number,listId:string|null=null){const items=messages.map(m=>({peer_id:peerId,message_id:m.id,title:`${m.peer_title||state.activeChat?.title||"Telegram"} · ${m.media_name||m.text||`message ${m.id}`}`}));const added=await queueTelegramBatch(state.activeAccount,items,null,listId);toast(`${added} Telegram item(s) queued`,`ok`);await refreshJobs();}
function bindChats(){
  bindChatQuery("tg-chat-search","tg-chat-load");bindChatCatalog();
  document.querySelectorAll<HTMLElement>("[data-msg-paid]").forEach(b=>b.onclick=()=>{if(state.activeChat)archiveTelegramModal(state.activeChat,Number(b.dataset.msgPaid));});
  document.querySelectorAll<HTMLElement>("[data-msg-dl]").forEach(b=>b.onclick=async()=>{if(!state.activeChat)return;const m=state.messages.find(x=>x.id===Number(b.dataset.msgDl));if(m)await queueTelegramMessages([m],state.activeChat.id);});
  document.querySelector<HTMLElement>("#tg-send")?.addEventListener("click",async()=>{if(!state.activeChat)return;const input=el<HTMLTextAreaElement>("tg-send-text");if(!input.value.trim())return;await call("telegram_rpc",{accountId:state.activeAccount,method:"send_message",params:{peer_id:state.activeChat.id,text:input.value}});input.value="";const result=await call<any>("telegram_rpc",{accountId:state.activeAccount,method:"list_messages",params:{peer_id:state.activeChat.id,limit:50,offset_id:0}});state.messages=result.items||[];await renderTelegram();});
  document.querySelector<HTMLElement>("#tg-thread-media")?.addEventListener("click",()=>{state.tgSection="downloads";state.mediaItems=[];state.mediaSelected.clear();void renderTelegram();});
}
async function botCommandModal(accountId:string,lang=""){
 const r=await call<any>("telegram_rpc",{accountId,method:"bot_commands",params:{lang}});
 const rows=(r.commands||[]).map((c:any)=>`/${c.command} - ${c.description}`).join("\n");
 modal(`<h2>Bot Command Studio</h2><p class="muted">Edit the default command menu for this bot. This configures menu entries, not their behavior; use the existing responders for responses.</p><div class="row"><label>Language (empty = default)<input id="bc-lang" maxlength="2" value="${esc(lang)}"></label><button id="bc-load">Load language</button></div><label>One command per line: /command - description<textarea id="bc-text" rows="10">${esc(rows)}</textarea></label><p class="muted">Saving replaces the default-scope command list for the loaded language. An empty list clears it.</p>`,"Save command menu",async()=>{if(el<HTMLInputElement>("bc-lang").value.trim()!==lang)throw Error("Load the language before saving");const lines=el<HTMLTextAreaElement>("bc-text").value.split(/\r?\n/).filter(x=>x.trim());const commands=lines.map(line=>{const m=line.match(/^\/?([a-z0-9_]{1,32})\s+-\s+(.+)$/);if(!m)throw Error("Use /command - description on each line");return {command:m[1],description:m[2]};});if(!commands.length&&!confirm("Clear the command menu for this language?"))return;await call("telegram_rpc",{accountId,method:"bot_commands",params:{lang,commands}});closeModal();toast("Bot command menu saved","ok");});
 el("bc-load").onclick=()=>{const value=el<HTMLInputElement>("bc-lang").value.trim().toLowerCase();if(value&&!/^[a-z]{2}$/.test(value)){toast("Use a two-letter language code","info");return;}void botCommandModal(accountId,value);};
}

function addAccountModal(){
  modal(`<h2>Add Telegram account</h2><p class="muted">Use API ID/hash from my.telegram.org and your own phone number.</p><div class="form-grid"><label>Label<input id="a-label" placeholder="Personal"></label><label>Phone<input id="a-phone" placeholder="+98…"></label><label>API ID<input id="a-api" type="number"></label><label>API hash<input id="a-hash" type="password"></label></div>`,"Send login code",async()=>{
    const r=await call<any>("telegram_login_start",{label:el<HTMLInputElement>("a-label").value,apiId:Number(el<HTMLInputElement>("a-api").value),apiHash:el<HTMLInputElement>("a-hash").value,phone:el<HTMLInputElement>("a-phone").value});
    const id=r.account_id;
    const connected=async()=>{closeModal();state.accounts=await call("telegram_accounts");state.activeAccount=id;toast("Telegram account connected","ok");await renderTelegram();};
    if(r.result?.state==="authorized"){await connected();return;}
    const askPassword=()=>modal(`<h2>Telegram two-step verification</h2><p>Telegram requires the account password.</p><label>Password<input id="a-pass" type="password" autocomplete="off"></label>`,"Finish login",async()=>{
      const result=await call<any>("telegram_login_password",{accountId:id,password:el<HTMLInputElement>("a-pass").value});
      if(result.state!=="authorized")throw new Error("Telegram did not authorize this session");
      await connected();
    });
    modal(`<h2>Telegram login</h2><p>Enter the code Telegram sent you.</p><label>Code<input id="a-code" autofocus autocomplete="one-time-code"></label>`,"Verify code",async()=>{
      const result=await call<any>("telegram_login_code",{accountId:id,code:el<HTMLInputElement>("a-code").value});
      if(result.state==="password_needed"){askPassword();return;}
      if(result.state!=="authorized")throw new Error("Telegram did not authorize this session");
      await connected();
    });
  });
}
function importSessionModal(){modal(`<h2>Import Telethon session</h2><p class="muted">The source .session is copied; OmniGet never modifies your original.</p><div class="form-grid"><label>Label<input id="i-label" value="Imported Telegram"></label><label>Phone (optional)<input id="i-phone"></label><label>API ID<input id="i-api" type="number"></label><label>API hash<input id="i-hash" type="password"></label><label class="span-2">Session file<div class="input-action"><input id="i-path"><button id="i-browse">…</button></div></label></div>`,"Import",async()=>{await call("telegram_import_session",{label:el<HTMLInputElement>("i-label").value,apiId:Number(el<HTMLInputElement>("i-api").value),apiHash:el<HTMLInputElement>("i-hash").value,phone:el<HTMLInputElement>("i-phone").value||null,sourcePath:el<HTMLInputElement>("i-path").value});closeModal();state.accounts=await call("telegram_accounts");state.activeAccount=state.accounts.at(-1)?.id||state.activeAccount;toast("Session imported","ok");await renderTelegram();});setTimeout(()=>{const b=document.querySelector<HTMLElement>("#i-browse");if(b)b.onclick=async()=>{const p=await open({multiple:false,filters:[{name:"Telethon session",extensions:["session"]}]});if(typeof p==="string")el<HTMLInputElement>("i-path").value=p;};},0);}

function addBotModal(){
  modal(`<h2>Connect Telegram bot</h2><p class="muted">Enter your BotFather token and the API ID/hash from my.telegram.org. Only the resulting Telethon session is saved; the bot token is never stored.</p><div class="form-grid"><label>Bot label<input id="bot-label" value="My Telegram bot"></label><label>API ID<input id="bot-api" type="number"></label><label>API hash<input id="bot-hash" type="password" autocomplete="off"></label><label>Bot token<input id="bot-token" type="password" autocomplete="off" placeholder="123456789:AA…"></label></div><p class="muted">A bot only sees messages and media Telegram permits it to access. You control all watchers and reply rules.</p>`,"Connect bot",async()=>{
    const r=await call<any>("telegram_login_bot",{label:el<HTMLInputElement>("bot-label").value,apiId:Number(el<HTMLInputElement>("bot-api").value),apiHash:el<HTMLInputElement>("bot-hash").value,botToken:el<HTMLInputElement>("bot-token").value});
    if(r.result?.state!=="authorized")throw new Error("Telegram did not authorize this bot");
    el<HTMLInputElement>("bot-token").value="";closeModal();state.accounts=await call<TgAccount[]>("telegram_accounts");state.activeAccount=r.account_id;toast("Telegram bot connected","ok");await renderTelegram();
  });
}

const automationActivity:{time:number;kind:string;detail:string}[]=[];
function activityHtml(){return automationActivity.length?automationActivity.map(a=>`<div class="archive-row"><span class="chip">${esc(a.kind)}</span><span><b>${esc(a.detail.slice(0,350))}</b><small>${esc(new Date(a.time).toLocaleTimeString())}</small></span></div>`).join(""):'<p class="muted">No automation activity in this app session yet.</p>';}
function recordAutomationActivity(kind:string,detail:string){automationActivity.unshift({time:Date.now(),kind,detail});automationActivity.splice(30);const node=document.getElementById("automation-activity");if(node)node.innerHTML=activityHtml();}
async function renderAutomations(){
  [state.automations,state.schedules,state.replyRules]=await Promise.all([call<Automation[]>("telegram_automations"),call<Schedule[]>("schedules"),call<TelegramReplyRule[]>("telegram_reply_rules")]);
  el("view").innerHTML=`${pageHead("Automation Lab","Download schedules, Telegram media watchers and conditional private-message responders.",`<button id="new-reply" class="primary">+ Auto responder</button><button id="new-watcher">+ Media watcher</button><button id="new-schedule">+ Schedule</button>`)}
  <section class="panel"><div class="section-head"><div><h2>Telegram conditional responders</h2><p>When OmniGet is open, inspect only new inbound messages and respond when your rule matches. Rules can target one peer or all private chats.</p></div><span class="chip">local rules · cursor-safe</span></div>${state.replyRules.length?`<div class="rule-grid">${state.replyRules.map(r=>`<article class="automation-card"><div class="automation-icon">↩</div><div><span class="status ${r.enabled?"status-completed":"status-paused"}">${r.enabled?"enabled":"disabled"}</span><h3>${esc(r.name)}</h3><p>${r.peer_id?esc(r.peer_title):"All private chats"} · ${esc(r.match_mode)} <code>${esc(r.pattern||"any message")}</code></p><small>Last check: ${r.last_run_at?esc(fmtDate(r.last_run_at)):"Not yet"}</small><small>Reply: ${esc(r.response_text.slice(0,120))}${r.download_media?" · download matching media":""}</small></div><div class="automation-actions"><button data-reply-edit="${esc(r.id)}">Edit / test</button><button data-reply-run="${esc(r.id)}">Check now</button><button data-reply-toggle="${esc(r.id)}">${r.enabled?"Disable":"Enable"}</button><button data-reply-del="${esc(r.id)}" class="danger">Delete</button></div></article>`).join("")}</div>`:empty("↩","No auto responders","Create a local rule such as “if a private message contains price, reply with …”.")}</section><section class="panel"><div class="section-head"><div><h2>Automation activity</h2><p>Last 30 events from this session. No message bodies are stored here.</p></div><button id="clear-automation-activity">Clear</button></div><div id="automation-activity">${activityHtml()}</div></section>
  <div class="automation-grid"><section class="panel"><div class="section-head"><div><h2>Telegram media watchers</h2><p>Watch future messages for photos, video, voice, files, GIFs and stickers.</p></div></div>${state.automations.length?state.automations.map(a=>`<article class="rule-card"><div><span class="status ${a.enabled?"status-completed":"status-paused"}">${a.enabled?"enabled":"disabled"}</span><b>${esc(a.name)}</b><small>${esc(a.peer_title)} · every ${a.interval_seconds}s · ${a.media_types.join(", ")}</small></div><div><button data-rule-toggle="${esc(a.id)}">${a.enabled?"Disable":"Enable"}</button><button data-rule-run="${esc(a.id)}">Run now</button><button data-rule-del="${esc(a.id)}" class="danger">Delete</button></div></article>`).join(""):empty("⌁","No watchers","Create a watcher that queues new matching media.")}</section>
  <section class="panel"><div class="section-head"><div><h2>Download schedules</h2><p>Start a list later, optionally arm RTC wake, then suspend/hibernate/shutdown after completion.</p></div></div>${state.schedules.length?state.schedules.map(s=>`<article class="rule-card"><div><span class="status ${s.enabled?"status-completed":"status-paused"}">${s.enabled?"enabled":"done"}</span><b>${esc(s.name)}</b><small>${fmtDate(s.run_at)} · ${esc(s.repeat_mode)} · final: ${esc(s.final_action)}</small></div><div><button data-sched-del="${esc(s.id)}" class="danger">Delete</button></div></article>`).join(""):empty("◷","No schedules","Schedule any user-created download list.")}</section></div>`;
  el("new-watcher").onclick=()=>void watcherModal();el("new-schedule").onclick=()=>scheduleModal();el("new-reply").onclick=()=>void replyRuleModal();
  document.getElementById("clear-automation-activity")?.addEventListener("click",()=>{automationActivity.length=0;el("automation-activity").innerHTML=activityHtml();});
  document.querySelectorAll<HTMLElement>("[data-reply-edit]").forEach(b=>b.onclick=()=>{const r=state.replyRules.find(x=>x.id===b.dataset.replyEdit);if(r)void replyRuleModal(r);});
  document.querySelectorAll<HTMLElement>("[data-reply-run]").forEach(b=>b.onclick=async()=>{const r=state.replyRules.find(x=>x.id===b.dataset.replyRun);if(!r||!r.enabled){toast("Enable this rule first","info");return;}await call("save_telegram_reply_rule",{rule:{...r,last_run_at:0}});toast("Rule will check on next tick","info");});
  document.querySelectorAll<HTMLElement>("[data-reply-toggle]").forEach(b=>b.onclick=async()=>{const r=state.replyRules.find(x=>x.id===b.dataset.replyToggle);if(!r)return;r.enabled=!r.enabled;await call("save_telegram_reply_rule",{rule:r});await renderAutomations();});
  document.querySelectorAll<HTMLElement>("[data-reply-del]").forEach(b=>b.onclick=async()=>{await call("delete_telegram_reply_rule",{id:b.dataset.replyDel});await renderAutomations();});
  document.querySelectorAll<HTMLElement>("[data-rule-toggle]").forEach(b=>b.onclick=async()=>{const r=state.automations.find(x=>x.id===b.dataset.ruleToggle);if(!r)return;r.enabled=!r.enabled;await call("save_telegram_automation",{rule:r});await renderAutomations();});
  document.querySelectorAll<HTMLElement>("[data-rule-run]").forEach(b=>b.onclick=async()=>{const r=state.automations.find(x=>x.id===b.dataset.ruleRun);if(!r)return;r.last_run_at=0;await call("save_telegram_automation",{rule:r});toast("Watcher will run on the next automation tick.","info");});
  document.querySelectorAll<HTMLElement>("[data-rule-del]").forEach(b=>b.onclick=async()=>{await call("delete_telegram_automation",{id:b.dataset.ruleDel});await renderAutomations();});document.querySelectorAll<HTMLElement>("[data-sched-del]").forEach(b=>b.onclick=async()=>{await call("delete_schedule",{id:b.dataset.schedDel});await renderAutomations();});
}
async function replyRuleModal(existing?:TelegramReplyRule){
  if(!state.accounts.length){toast("Add a Telegram account first","info");return;}
  const account=existing?.account_id||state.activeAccount||state.accounts[0].id;
  modal(`<h2>${existing?"Edit":"Create"} Telegram auto responder</h2><p class="muted">User rules inspect new inbound messages from accessible history. Bot rules use live incoming updates after connection (no historical bot replay). Keep OmniGet running. Use a specific peer for group replies.</p><div class="form-grid"><label>Name<input id="ar-name" value="${esc(existing?.name||"Private message responder")}"></label><label>Account<select id="ar-account">${state.accounts.map(a=>`<option value="${esc(a.id)}" ${a.id===account?"selected":""}>${esc(a.label)}</option>`).join("")}</select></label><label class="span-2">Target (blank = all private chats)<input id="ar-peer" value="${existing?.peer_id||""}" placeholder="Chat ID or @username"><small>Resolve with the selected account when saving.</small></label><label>Match mode<select id="ar-mode">${["contains","equals","starts_with","ends_with","regex"].map(v=>`<option ${v===(existing?.match_mode||"contains")?"selected":""}>${v}</option>`).join("")}</select></label><label>Pattern<input id="ar-pattern" maxlength="512" value="${esc(existing?.pattern||"")}"></label><label class="span-2">Reply template<textarea id="ar-response" rows="4" maxlength="4096">${esc(existing?.response_text||"")}</textarea><small>Variables: {sender}, {message}, {chat}</small></label><label>Check interval (seconds)<input id="ar-int" type="number" min="5" value="${existing?.interval_seconds??15}"></label><label>Cooldown (seconds)<input id="ar-cool" type="number" min="0" max="3600" value="${existing?.cooldown_seconds??30}"></label></div><label class="check"><input id="ar-private" type="checkbox" ${existing?.only_private===false?"":"checked"}> Only private/user chats</label><label class="check"><input id="ar-media" type="checkbox" ${existing?.download_media?"checked":""}> Also queue accessible media</label><section class="panel"><h3>Dry-run sandbox</h3><label>Example inbound message<input id="ar-sample" value="Hello, price please"></label><button id="ar-test">Test rule without sending</button><pre id="ar-preview" class="muted" aria-live="polite"></pre></section>`,existing?"Save responder":"Create responder",async()=>{
    const accountId=el<HTMLSelectElement>("ar-account").value,raw=el<HTMLInputElement>("ar-peer").value.trim(),onlyPrivate=el<HTMLInputElement>("ar-private").checked;
    if(!raw&&!onlyPrivate)throw Error("Specify a chat for group rules");const peer=raw?await call<{id:number;title:string}>("telegram_rpc",{accountId,method:"resolve_peer",params:{peer:raw}}):{id:0,title:"All private chats"};
    const same=existing&&existing.account_id===accountId&&existing.peer_id===peer.id&&existing.only_private===onlyPrivate;
    const rule:TelegramReplyRule={id:existing?.id||"",name:el<HTMLInputElement>("ar-name").value.trim(),enabled:existing?.enabled??true,account_id:accountId,peer_id:peer.id,peer_title:peer.title,only_private:onlyPrivate,match_mode:el<HTMLSelectElement>("ar-mode").value,pattern:el<HTMLInputElement>("ar-pattern").value,response_text:el<HTMLTextAreaElement>("ar-response").value,download_media:el<HTMLInputElement>("ar-media").checked,interval_seconds:Number(el<HTMLInputElement>("ar-int").value),cooldown_seconds:Number(el<HTMLInputElement>("ar-cool").value),cursor:same?existing!.cursor:{},last_run_at:0,created_at:same?existing!.created_at:0};
    if(!rule.name||!rule.response_text.trim()&&!rule.download_media)throw Error("Enter name and reply, or enable media download");
    await call("telegram_rpc",{accountId,method:"test_reply_rule",params:{match_mode:rule.match_mode,pattern:rule.pattern,response_text:rule.response_text,text:el<HTMLInputElement>("ar-sample").value}});
    await call("save_telegram_reply_rule",{rule});closeModal();toast("Auto responder saved","ok");await renderAutomations();
  });
  el("ar-test").onclick=async()=>{try{const r=await call<{matched:boolean;response:string}>("telegram_rpc",{accountId:el<HTMLSelectElement>("ar-account").value,method:"test_reply_rule",params:{match_mode:el<HTMLSelectElement>("ar-mode").value,pattern:el<HTMLInputElement>("ar-pattern").value,response_text:el<HTMLTextAreaElement>("ar-response").value,text:el<HTMLInputElement>("ar-sample").value}});el("ar-preview").textContent=r.matched?`MATCH · would reply: ${r.response||"(media-only rule)"}`:"NO MATCH · no reply";}catch(e){el("ar-preview").textContent=String(e);}};
}

async function watcherModal(preselected?:TgChat){
  if(!state.accounts.length){toast("Add a Telegram account first","info");return;}
  const account=state.activeAccount||state.accounts[0].id;const result=preselected?{items:[preselected]}:await call<any>("telegram_rpc",{accountId:account,method:"list_chats",params:{query:"",limit:100,offset:0}});const chats:TgChat[]=result.items||[];
  modal(`<h2>Create Telegram media watcher</h2><p class="muted">The rule starts at the current newest message and only inspects future messages.</p><div class="form-grid"><label>Name<input id="w-name" value="Media watcher"></label><label>Account<select id="w-account">${state.accounts.filter(a=>a.id===account).map(a=>`<option value="${esc(a.id)}" ${a.id===account?"selected":""}>${esc(a.label)}</option>`).join("")}</select></label><label class="span-2">Chat<select id="w-chat"><option value="">Choose chat…</option>${chats.map(c=>`<option value="${c.id}" data-title="${esc(c.title)}" ${preselected?.id===c.id?"selected":""}>${esc(c.title)}</option>`).join("")}</select></label><label>Interval seconds<input id="w-int" type="number" min="10" value="${state.settings?.telegram_default_interval||30}"></label><label>Download list<select id="w-list">${selectedListOptions()}</select></label><label class="span-2">Folder<input id="w-dir" value="${esc(state.settings?.download_dir||"")}"></label><label class="span-2">Caption regex<input id="w-regex" placeholder="Optional regular expression"></label></div><fieldset><legend>Media</legend>${["photo","video","audio","voice","file","gif","sticker"].map(k=>`<label class="check inline"><input data-w-media="${k}" type="checkbox" checked> ${k}</label>`).join("")}</fieldset><label class="check"><input id="w-auto" type="checkbox" checked> Start matching downloads automatically</label>`,"Create watcher",async()=>{const peerId=Number(el<HTMLSelectElement>("w-chat").value);if(!peerId)throw new Error("Choose a chat");const peerTitle=chats.find(c=>c.id===peerId)?.title||String(peerId);const newest=await call<any>("telegram_rpc",{accountId:el<HTMLSelectElement>("w-account").value,method:"watcher_cursor",params:{peer_id:peerId}});const lastId=Number(newest.max_id||0);const rule:Automation={id:"",name:el<HTMLInputElement>("w-name").value,enabled:true,account_id:el<HTMLSelectElement>("w-account").value,peer_id:peerId,peer_title:peerTitle,interval_seconds:Number(el<HTMLInputElement>("w-int").value),media_types:[...document.querySelectorAll<HTMLInputElement>("[data-w-media]:checked")].map(x=>x.dataset.wMedia||"").filter(Boolean),caption_regex:el<HTMLInputElement>("w-regex").value||null,output_dir:el<HTMLInputElement>("w-dir").value,list_id:el<HTMLSelectElement>("w-list").value||null,auto_start:el<HTMLInputElement>("w-auto").checked,last_message_id:lastId,last_run_at:0,created_at:0};await call("save_telegram_automation",{rule});closeModal();toast("Watcher created at the current chat cursor","ok");await go("automations");});
}
function scheduleModal(){if(!state.lists.length){toast("Create a download list first","info");return;}const local=new Date(Date.now()+3600_000);const d=new Date(local.getTime()-local.getTimezoneOffset()*60000).toISOString().slice(0,16);modal(`<h2>Create download schedule</h2><div class="form-grid"><label>Name<input id="s-name" value="Scheduled downloads"></label><label>List<select id="s-list">${state.lists.map(l=>`<option value="${esc(l.id)}">${esc(l.name)}</option>`).join("")}</select></label><label>Run at<input id="s-time" type="datetime-local" value="${d}"></label><label>Repeat<select id="s-repeat"><option value="once">Once</option><option value="daily">Daily</option><option value="weekly">Weekly</option></select></label><label>After list finishes<select id="s-final"><option value="none">Do nothing</option><option value="suspend">Suspend</option><option value="hibernate">Hibernate</option><option value="shutdown">Shut down</option></select></label><label>Wake before seconds<input id="s-wake" type="number" min="0" value="0"><small>Requires RTC/firmware permission support.</small></label></div>`,"Create schedule",async()=>{const runAt=Math.floor(new Date(el<HTMLInputElement>("s-time").value).getTime()/1000);const schedule:Schedule={id:"",name:el<HTMLInputElement>("s-name").value,enabled:true,list_id:el<HTMLSelectElement>("s-list").value,run_at:runAt,repeat_mode:el<HTMLSelectElement>("s-repeat").value,final_action:el<HTMLSelectElement>("s-final").value,wake_before_seconds:Number(el<HTMLInputElement>("s-wake").value),last_run_at:0,created_at:0};await call("save_schedule",{schedule});closeModal();await renderAutomations();});}

type MediaPreset={id:string;label:string;group:string;ext:string};
async function renderTools(){
  const [tools,presets]=await Promise.all([call<ToolStatus[]>("tool_status"),call<MediaPreset[]>("media_presets")]);
  const groups=[...new Set(presets.map(p=>p.group))];
  el("view").innerHTML=`${pageHead("Media Lab","A full FFmpeg workbench: inspect, transcode, resize, clip, compose, subtitles, audio, frames and creation tools.")}
  <div class="tool-health">${tools.map(t=>`<div class="tool-pill ${t.available?"ok":"bad"}"><span>${t.available?"✓":"!"}</span><div><b>${esc(t.name)}</b><small>${esc(t.version||t.path||"Not available")}</small></div></div>`).join("")}</div>
  <div class="media-category-strip">${groups.map(g=>`<button data-media-group="${esc(g)}"><span>${mediaGroupIcon(g)}</span><b>${esc(g)}</b><small>${presets.filter(p=>p.group===g).length} tools</small></button>`).join("")}</div>
  <div class="media-layout rich"><section class="panel"><div class="section-head"><div><h2>Media inspector</h2><p>Probe streams/codecs/chapters before transforming.</p></div></div><div class="input-action"><input id="m-input" value="${esc(state.drafts.mediaInput)}" placeholder="Input media path"><button id="m-in-browse">Browse</button><button id="m-probe">Inspect</button></div><div id="m-probe-result" class="probe-result">${empty("◇","Choose a media file","FFprobe details appear here without blocking the UI.")}</div></section>
  <section class="panel media-builder"><div class="section-head"><div><h2>Transform builder</h2><p>Choose a preset, then optionally override quality/dimensions/bitrate.</p></div><span class="chip">${presets.length} workflows</span></div><label>Tool<select id="m-preset">${groups.map(g=>`<optgroup label="${esc(g)}">${presets.filter(p=>p.group===g).map(p=>`<option value="${esc(p.id)}" data-ext="${esc(p.ext)}">${esc(p.label)}</option>`).join("")}</optgroup>`).join("")}</select></label><label>Output<div class="input-action"><input id="m-output" value="${esc(state.drafts.mediaOutput)}"><button id="m-out-browse">…</button></div></label><div class="form-grid"><label>Start time<input id="m-start" placeholder="00:01:30"></label><label>End time<input id="m-end" placeholder="00:03:00"></label><label>Width<input id="m-width" type="number" placeholder="auto"></label><label>Height<input id="m-height" type="number" placeholder="auto"></label><label>FPS<input id="m-fps" type="number" step="0.01" placeholder="auto"></label><label>CRF / quality<input id="m-crf" type="number" placeholder="preset default"></label><label>Video max bitrate<input id="m-vbr" placeholder="e.g. 8M"></label><label>Audio bitrate<input id="m-abr" placeholder="192k"></label></div><label>Secondary input<div class="input-action"><input id="m-second" placeholder="Subtitle / watermark / audio / second video"><button id="m-second-browse">…</button></div></label><label>Overlay position<select id="m-position"><option value="bottom-right">Bottom right</option><option value="bottom-left">Bottom left</option><option value="top-right">Top right</option><option value="top-left">Top left</option></select></label><div class="preset-help" id="m-help"></div><button id="m-run" class="primary wide">Run media workflow</button><div id="m-result"></div></section></div>`;
  const inp=el<HTMLInputElement>("m-input"),out=el<HTMLInputElement>("m-output"),preset=el<HTMLSelectElement>("m-preset");inp.oninput=()=>{state.drafts.mediaInput=inp.value;saveDrafts();};out.oninput=()=>{state.drafts.mediaOutput=out.value;saveDrafts();};
  const autoOutput=()=>{const p=presets.find(x=>x.id===preset.value);if(!p||!inp.value)return;const base=inp.value.replace(/\.[^/.]+$/,"");out.value=`${base}.omniget.${p.id==="frames"?"%04d.":""}${p.ext}`;state.drafts.mediaOutput=out.value;saveDrafts();updateMediaHelp(preset.value);};
  el("m-in-browse").onclick=async()=>{const x=await open({multiple:false});if(typeof x==="string"){inp.value=x;state.drafts.mediaInput=x;saveDrafts();autoOutput();}};el("m-out-browse").onclick=async()=>{const x=await open({directory:false,multiple:false});if(typeof x==="string"){out.value=x;state.drafts.mediaOutput=x;saveDrafts();}};el("m-second-browse").onclick=async()=>{const x=await open({multiple:false});if(typeof x==="string")el<HTMLInputElement>("m-second").value=x;};preset.onchange=autoOutput;updateMediaHelp(preset.value);
  document.querySelectorAll<HTMLElement>("[data-media-group]").forEach(b=>b.onclick=()=>{const g=b.dataset.mediaGroup||"";const first=presets.find(p=>p.group===g);if(first){preset.value=first.id;autoOutput();preset.scrollIntoView({behavior:"smooth",block:"center"});}});
  el("m-probe").onclick=async()=>{const v=await call<any>("media_probe",{input:inp.value}),format=v.format||{},streams:Array<any>=v.streams||[],chapters:Array<any>=v.chapters||[];el("m-probe-result").innerHTML=`<div class="probe-summary"><b>${esc(format.format_long_name||format.format_name||"Media")}</b><span>${fmtDuration(Number(format.duration||0))}</span><span>${fmtBytes(Number(format.size||0))}</span><span>${streams.length} streams</span></div><div class="stream-list">${streams.map((x:any)=>`<div><span>${esc(x.codec_type)}</span><b>${esc(x.codec_long_name||x.codec_name||"")}</b><small>${x.width?`${x.width}×${x.height} · `:""}${x.r_frame_rate?`${esc(x.r_frame_rate)} fps · `:""}${x.sample_rate?`${x.sample_rate} Hz · `:""}${esc(x.channel_layout||"")}</small></div>`).join("")}</div>${chapters.length?`<div class="analysis-notes"><span>${chapters.length} chapter(s) detected</span></div>`:""}`;};
  el("m-run").onclick=async()=>{const b=el<HTMLButtonElement>("m-run");b.disabled=true;b.textContent="Processing…";try{const num=(id:string)=>{const v=el<HTMLInputElement>(id).value;return v?Number(v):null};const result=await call<string>("run_media_tool",{request:{input:inp.value,output:out.value,preset:preset.value,start:el<HTMLInputElement>("m-start").value||null,end:el<HTMLInputElement>("m-end").value||null,secondary_input:el<HTMLInputElement>("m-second").value||null,width:num("m-width"),height:num("m-height"),fps:num("m-fps"),crf:num("m-crf"),video_bitrate:el<HTMLInputElement>("m-vbr").value||null,audio_bitrate:el<HTMLInputElement>("m-abr").value||null,text:null,position:el<HTMLSelectElement>("m-position").value}});el("m-result").innerHTML=`<div class="success-box">Created <b>${esc(result)}</b><button id="m-open-result">Open</button><button id="m-folder-result">Folder</button></div>`;el("m-open-result").onclick=()=>void call("open_path",{path:result});el("m-folder-result").onclick=()=>void call("reveal_path",{path:result});}finally{b.disabled=false;b.textContent="Run media workflow";}};
}
function mediaGroupIcon(g:string){return ({Audio:"♫",Container:"▣",Encode:"◫",Resize:"↔",Edit:"✂",Create:"✦",Subtitles:"CC",Compose:"⊕"} as Record<string,string>)[g]||"◇";}
function updateMediaHelp(id:string){const h=document.querySelector<HTMLElement>("#m-help");if(!h)return;const map:Record<string,string>={"clip-copy":"Lossless and fast; cut boundaries depend on source keyframes.","clip-h264":"Re-encodes for frame-accurate cuts.","remux-mp4":"Container conversion without re-encoding when codecs are compatible.","compress-h265":"Smaller files with slower encoding and reduced legacy compatibility.","compress-av1":"High compression using SVT-AV1; CPU intensive.","normalize-audio":"Loudness normalization while copying the video stream.","burn-subtitles":"Choose a subtitle file as Secondary input.","watermark":"Choose an image as Secondary input and select overlay position.","merge-av":"Choose an audio file as Secondary input.","concat-two":"Choose a second compatible video as Secondary input.","resize-custom":"Fill Width and/or Height for a custom scale.","fps-custom":"Fill FPS for a new frame rate.","frames":"Output uses a %04d frame-number sequence automatically."};h.textContent=map[id]||"FFmpeg runs as an external process; the desktop UI remains responsive.";}

async function renderBrowser(){
  const pairing=await call<any>("browser_pairing");
  state.browserCaptures=await call<BrowserCapture[]>("browser_pending_captures");
  if(state.browserSection==="radar")state.browserResources=await call<BrowserResource[]>("browser_resources",{pageUrl:null,query:null,limit:600});
  if(state.browserSection==="grabber")state.grabberProjects=await call<GrabberProject[]>("grabber_projects");
  el("view").innerHTML=`${pageHead("Web Download Center","IDM-style interception, live media radar and a smart page grabber — separated from YouTube and Telegram workflows.",`<span id="browser-bridge-health" class="health-chip ${pairing.extension_online?"ok":""}">${!pairing.bridge_listening?"Bridge unavailable":pairing.extension_online?"Extension connected":"Waiting for extension"}</span><span class="health-chip">Bridge ${esc(pairing.url)}</span>`)}
  ${tabs([["radar","Media Radar"],["doctor","Download Doctor"],["grabber","Smart Page Grabber"],["captures","Capture history"],["pair","Extension / pairing"]],state.browserSection,"websec")}
  <div id="web-content">${browserSectionHtml(pairing)}</div>`;
  document.querySelectorAll<HTMLElement>("[data-tab^='websec:']").forEach(b=>b.onclick=()=>{state.browserSection=(b.dataset.tab||"websec:radar").split(":")[1] as typeof state.browserSection;void renderBrowser();});
  bindBrowserSection(pairing);
}
function browserSectionHtml(pairing:any){
  if(state.browserSection==="pair")return `<div class="browser-grid"><section class="panel"><div class="section-head"><div><h2>Browser extension</h2><p>Pairing is locked until you explicitly allow a new extension. Existing paired clients reconnect using their saved token.</p></div><span class="focus-badge ${pairing.extension_online?"online":""}">${pairing.extension_online?"Extension live":"Waiting for extension"}</span></div><label>Bridge<input value="${esc(pairing.url)}" readonly></label><div class="callout"><b>${pairing.bridge_listening?"✓ Bridge listening":"⚠ Bridge is not listening"}</b><p>${pairing.bridge_listening?"The local loopback server is active. Open the Media Lens popup to check the browser-side connection, or use Connection Doctor to re-pair.":"The desktop has not yet bound its local HTTP bridge. It will try ports 17991–18000 if the configured port is occupied. If this persists, check for local port conflicts."}</p></div><label>Local pairing<div class="input-action"><input value="${pairing.pairing_until>Date.now()/1000?"Approval window open":"Locked to existing clients"}" readonly><button id="copy-token" title="Manual pairing fallback">Copy pairing token</button></div></label><div class="security-actions"><button id="allow-pairing" class="primary">Allow one pairing (60s)</button><button id="revoke-pairing" class="danger">Revoke all clients</button></div><p id="pairing-notice" class="muted" aria-live="polite">Approve only while pairing your own extension. The local bridge is not a boundary against malicious programs running as your Linux user.</p><div class="feature-list"><div><b>Separate focused Download File Info window</b><span>Ask mode pauses the browser and brings a compact always-on-top OmniGet window to the foreground.</span></div><div><b>Automatic request context</b><span>URL, referrer, user agent, page title and reported size are carried where available. Browser cookies are off by default; enable forwarding in extension settings only when needed.</span></div><div><b>Local-first discovery + recovery</b><span>Media candidates survive Chromium service-worker restarts and remain visible offline. Browser cookies are only attached to explicit capture requests, not passive resource discovery.</span></div><div><b>Safe fallback</b><span>If OmniGet is unavailable or you reject the offer, Ask mode lets the browser continue.</span></div></div></section><section class="panel"><h2>Recommended browser workflow</h2><ol class="steps"><li>Install the extension from the build bundle.</li><li>Click <b>Allow one pairing</b> here, then <b>Re-pair</b> in Media Lens or Pair now in extension settings. After upgrading, old tokens must be paired again.</li><li>Use <b>Ask before takeover</b>.</li><li>Browse normally — files trigger the floating desktop window.</li><li>For streaming media, open Media Radar or use “Find downloadable content” from the extension.</li></ol><div class="callout"><b>Streaming limitation</b><p>OmniGet can discover direct media segments/manifests exposed to the browser, but does not bypass DRM or protected playback systems.</p></div></section></div>`;
  if(state.browserSection==="captures")return `<section class="panel"><div class="section-head"><div><h2>Browser capture history</h2><p>Recent normal-download takeover decisions.</p></div></div>${state.browserCaptures.length?`<div class="capture-list">${state.browserCaptures.slice(0,100).map(c=>`<article><span class="status status-${c.status==="accepted"?"completed":c.status==="rejected"?"cancelled":"queued"}">${esc(c.status)}</span><div><b>${esc(c.filename||c.url)}</b><small>${esc(c.page_title||c.page_url||c.url)}</small></div><time>${fmtDate(c.created_at)}</time></article>`).join("")}</div>`:empty("◎","No captures yet","Start a browser download after pairing the extension.")}</section>`;
  if(state.browserSection==="doctor")return downloadDoctorHtml();
  if(state.browserSection==="grabber")return smartGrabberHtml();
  return mediaRadarHtml();
}
type SpeedRound={connections:number;bytes?:number;speed_bps:number;elapsed_ms?:number;ok:boolean;error?:string};
type SpeedResult={rounds:SpeedRound[];best_connections:number;proxy_enabled:boolean;sample_bytes:number};
let speedResult:SpeedResult|null=null,speedBusy=false;
function speedLabHtml(){const r=speedResult,max=Math.max(1,...(r?.rounds.map(x=>x.speed_bps)||[]));return `<section class="panel speed-lab"><div class="section-head"><div><span class="eyebrow">PERFORMANCE LAB</span><h2>Connection benchmark</h2><p>Compare 1, 2, 4 and 8 concurrent HTTP ranges using the current network route. Up to 16 MiB of payload; no file is saved.</p></div><button id="speed-run" ${speedBusy?'disabled':''}>${speedBusy?'Testing…':'Run speed test'}</button></div>${r?`<div class="speed-bars">${r.rounds.map(x=>`<div><span>${x.connections} connection${x.connections===1?'':'s'}</span><div class="insight-track"><i style="width:${Math.round(x.speed_bps/max*100)}%"></i></div><b>${x.ok?fmtSpeed(x.speed_bps):'Failed'}</b></div>`).join('')}</div><p>Fastest measured setting: <b>${r.best_connections} connections</b> · ${r.proxy_enabled?'Explicit proxy':'Direct/system route'}</p><small class="muted">Short network-only samples; caching and server load affect results. Use Settings to change your connection count manually.</small>`:empty("◫","Ready for a measured test","Use a direct file of at least 4 MiB with byte-range support.")}</section>`;}
function downloadDoctorHtml(){
  const d=state.downloadDiagnosis;
  return `<div class="browser-grid"><section class="panel"><div class="section-head"><div><h2>Download Doctor</h2><p>Preflight a direct URL before queuing it. OmniGet checks redirects, range support, size, MIME, proxy route and the best engine.</p></div><span class="chip">new · network preflight</span></div><label>Download URL<input id="doctor-url" value="${esc(state.drafts.doctorUrl)}" placeholder="https://server.example/file.iso"></label><label>Mirror URLs <small>optional · one per line; used automatically if the primary fails</small><textarea id="doctor-mirrors" rows="5" placeholder="https://mirror1.example/file.iso&#10;https://mirror2.example/file.iso">${esc(state.drafts.doctorMirrors)}</textarea></label><label>Expected SHA-256 <small>optional integrity verification</small><input id="doctor-checksum" value="${esc(state.drafts.doctorChecksum)}" placeholder="64 hexadecimal characters"></label><div class="row"><button id="doctor-run" class="primary">Run diagnosis</button><span class="spacer"></span><select id="doctor-list">${selectedListOptions()}</select><button id="doctor-queue" ${d?"":"disabled"}>Queue with mirrors</button></div><div class="callout"><b>Why use this?</b><p>If a download stays at Starting/0%, Doctor usually tells you whether the server, proxy, authentication, redirect, or range behavior is the cause before you wait.</p></div></section><section class="panel"><div class="section-head"><div><h2>Diagnosis</h2><p>${d?`${esc(d.engine)} · ${d.elapsed_ms} ms`:`No test has been run yet.`}</p></div></div>${d?`<div class="feature-list"><div><b>${esc(d.filename||"download")}</b><span>${fmtBytes(d.size)} · ${esc(d.content_type||"unknown MIME")}</span></div><div><b>${d.range_support?"✓ Byte ranges supported":"Single-stream server"}</b><span>${d.range_support?`${d.suggested_connections} suggested parallel connection(s)`:"OmniGet will avoid unsafe segmentation."}</span></div><div><b>Final URL</b><span class="mono-wrap">${esc(d.final_url)}</span></div><div><b>${d.proxy_enabled?"Explicit proxy enabled":"System/direct network route"}</b><span>${d.proxy_enabled?esc(d.proxy_url):"Uses your normal Linux/TUN/VPN routing."}</span></div>${d.etag?`<div><b>ETag / resume identity</b><span>${esc(d.etag)}</span></div>`:""}${d.last_modified?`<div><b>Last modified</b><span>${esc(d.last_modified)}</span></div>`:""}</div>`:empty("✚","Ready to diagnose","Paste a direct HTTP(S) link and run the preflight test.")}</section></div>${speedLabHtml()}`;
}
let radarVisualTimer:ReturnType<typeof setTimeout>|null=null;
function scheduleRadarVisualRefresh(){
  if(radarVisualTimer)return;
  radarVisualTimer=setTimeout(()=>{
    radarVisualTimer=null;
    if(state.page!=="browser"||state.browserSection!=="radar")return;
    const table=document.querySelector<HTMLElement>("#radar-table");
    if(!table)return;
    const rows=state.browserResources;
    const stats=document.querySelectorAll<HTMLElement>(".lens-dash-stats strong");
    const count=(kind:string)=>rows.filter(r=>r.kind===kind).length;
    const domains=new Set(rows.map(r=>{try{return new URL(r.url).hostname}catch{return ""}}).filter(Boolean)).size;
    [rows.length,count("video"),count("manifest"),count("audio"),domains].forEach((n,i)=>{if(stats[i])stats[i].textContent=String(n);});
    const search=document.querySelector<HTMLInputElement>("#radar-search")?.value.toLowerCase()||"";
    const kind=document.querySelector<HTMLSelectElement>("#radar-kind")?.value||"high-signal";
    const visible=rows.filter(r=>(!search||`${r.filename} ${r.url} ${r.mime} ${r.page_title}`.toLowerCase().includes(search))&&(!kind||(kind==="high-signal"?["manifest","video","audio","file"].includes(r.kind):r.kind===kind)));
    table.innerHTML=resourceTable(visible,"radar");
    bindResourceChecks("radar",state.browserSelected);
  },360);
}
function mediaRadarHtml(){
  const rows=state.browserResources;
  const counts={video:0,manifest:0,audio:0,file:0};
  rows.forEach(r=>{if(r.kind in counts)counts[r.kind as keyof typeof counts]++;});
  const hostCount=new Set(rows.map(r=>{try{return new URL(r.url).hostname}catch{return ""}}).filter(Boolean)).size;
  const latest=rows.reduce((n,r)=>Math.max(n,r.last_seen_at||0),0);
  return `<section class="panel media-lens-dashboard"><div class="lens-dash-top"><div class="lens-dash-intro"><span class="eyebrow">◎ OMNIGET / LIVE INTELLIGENCE</span><h2>Media Lens <i>02</i></h2><p>Watch browser traffic become a useful download library. Real video sources, HLS/DASH streams, audio and direct files — without drowning in page assets.</p><span class="lens-recency">${latest?`Latest signal · ${esc(fmtDate(latest))}`:"Awaiting browser signal"}</span></div><div class="lens-orbit" aria-hidden="true"><span class="orbit-ring outer"></span><span class="orbit-ring inner"></span><span class="orbit-core">◎</span><span class="orbit-point a"></span><span class="orbit-point b"></span></div></div><div class="lens-dash-stats"><div><strong>${rows.length}</strong><small>Discovered</small></div><div><strong>${counts.video}</strong><small>Videos</small></div><div><strong>${counts.manifest}</strong><small>HLS / DASH</small></div><div><strong>${counts.audio}</strong><small>Audio</small></div><div><strong>${hostCount}</strong><small>Domains</small></div></div><div class="lens-dash-toolbar"><div class="lens-dash-search"><input id="radar-search" placeholder="Search the radar by filename, page, domain or MIME…"></div><select id="radar-kind" aria-label="Resource type"><option value="high-signal" selected>✦ Best candidates</option><option value="">Everything</option>${["manifest","video","audio","file","image","resource","link"].map(k=>`<option>${k}</option>`).join("")}</select><button id="radar-refresh">⟳ Refresh</button><button id="radar-select-visible">Select visible</button><button id="radar-unselect">Unselect</button><button id="radar-copy">Copy URLs</button><button id="radar-clear" class="danger">Clear history</button></div><div class="lens-dash-actions"><span>Selected resources can be downloaded together. For instant video download, use the inline control in your browser.</span><select id="radar-list">${selectedListOptions()}</select><button id="radar-download" class="primary">⇩ Download selected</button></div><div id="radar-table">${resourceTable(rows.filter(r=>["manifest","video","audio","file"].includes(r.kind)),"radar")}</div></section>`;
}
function resourceTable(rows:Array<any>,prefix:string){
  if(!rows.length)return empty("⌁","Nothing discovered yet","Keep OmniGet running and browse normally; the extension auto-pairs and feeds files/media from every frame. You can also use Find downloads on this page.");
  return `<div class="resource-table"><div class="resource-head"><span></span><span>Resource</span><span>Kind</span><span>Size</span><span>Page</span></div>${rows.map((r:any)=>`<label class="resource-row"><input type="checkbox" data-${prefix}-select="${esc(r.url)}" ${state.browserSelected.has(r.url)||state.grabberSelected.has(r.url)?"checked":""}><span class="resource-name"><b>${esc(r.filename||r.url)}</b><small>${esc(r.mime||r.url)}</small></span><span><em class="kind-pill">${esc(r.kind||"resource")}</em></span><span>${r.size>0?fmtBytes(r.size):"—"}</span><span title="${esc(r.page_url||"")}">${esc((r.page_title||r.page_url||"").slice(0,48))}</span></label>`).join("")}</div>`;
}
function smartGrabberHtml(){
  const result=state.grabberResult;
  return `<div class="grabber-layout"><section class="panel"><div class="section-head"><div><h2>Smart Page Grabber</h2><p>Static crawler + Playwright-powered browser observation. Finds downloads hidden behind dynamic rendering, lazy loading and passive “load more” controls.</p></div><span class="chip">safe browser automation</span></div><label>Page URL<input id="grab-url" value="${esc(state.drafts.grabberUrl)}" placeholder="https://example.com/resources"></label><div class="form-grid"><label>What are you looking for?<input id="grab-query" value="${esc(state.drafts.grabberQuery)}" placeholder="lecture, pdf, 1080p, episode…"></label><label>Crawl depth<select id="grab-depth"><option value="0">Current page</option><option value="1" selected>Page + direct links</option><option value="2">Two levels</option></select></label><label>Include regex<input id="grab-include" value="${esc(state.drafts.grabberInclude)}" placeholder="Optional: \\.(pdf|zip)$"></label><label>Exclude regex<input id="grab-exclude" value="${esc(state.drafts.grabberExclude)}" placeholder="ads|tracking|thumbnail"></label></div><div class="toggle-grid"><label class="check"><input id="grab-dynamic" type="checkbox" checked> Dynamic browser/network mode</label><label class="check"><input id="grab-scroll" type="checkbox" checked> Auto-scroll lazy content</label><label class="check"><input id="grab-smart" type="checkbox" checked> Expand safe “load more” controls</label><label class="check"><input id="grab-origin" type="checkbox" checked> Same-origin crawl only</label></div><div class="row"><button id="grab-save">Save project</button><span class="spacer"></span><button id="grab-run" class="primary">Analyze page</button></div><div class="grabber-projects">${state.grabberProjects.slice(0,8).map(p=>`<button data-grab-project="${esc(p.id)}" title="${esc(p.url)}"><b>${esc(p.name)}</b><small>${p.last_run_at?`last ${fmtDate(p.last_run_at)}`:"saved"}</small></button>`).join("")}</div></section><section class="panel grabber-result"><div class="section-head"><div><h2>Discovery result</h2><p>${result?`${result.resources.length} candidates · ${esc(result.mode)}${result.browser?` · ${esc(result.browser)}`:""}`:"Run an analysis to build a selectable download list."}</p></div>${result?`<button id="grab-select-best">Select media/files</button>`:""}</div>${result?`${result.notes.length?`<div class="analysis-notes">${result.notes.map(n=>`<span>${esc(n)}</span>`).join("")}</div>`:""}<div class="grabber-resources">${resourceTable(result.resources,"grab")}</div><div class="row"><span>${state.grabberSelected.size} selected</span><span class="spacer"></span><select id="grab-list">${selectedListOptions()}</select><button id="grab-download" class="primary">Queue selected</button></div>`:empty("⌕","No analysis yet","Use Dynamic mode for JavaScript-heavy pages; OmniGet falls back to static scanning automatically.")}</section></div>`;
}
function bindBrowserSection(pairing:any){
  if(state.browserSection==="pair"){el("copy-token").onclick=async()=>{await navigator.clipboard.writeText(pairing.token);toast("Pairing token copied — treat it as a password","ok");};el("allow-pairing").onclick=async()=>{await call<number>("browser_allow_pairing");el("pairing-notice").textContent="One pairing approved for 60 seconds. Open the extension and click Re-pair now.";toast("Pairing window opened for 60 seconds","ok");};el("revoke-pairing").onclick=()=>modal(`<h2>Revoke browser access?</h2><p>All saved extension tokens will stop working. Pending browser offers are cleared. Pair again to restore the connection.</p>`,"Revoke",async()=>{await call("browser_revoke_pairing");state.settings=await call<Settings>("get_settings");closeModal();await renderBrowser();toast("Previous pairing tokens revoked","ok");});return;}
  if(state.browserSection==="captures")return;
  if(state.browserSection==="doctor"){
    const u=el<HTMLInputElement>("doctor-url"),m=el<HTMLTextAreaElement>("doctor-mirrors"),c=el<HTMLInputElement>("doctor-checksum");
    u.oninput=()=>{state.drafts.doctorUrl=u.value;saveDrafts();};m.oninput=()=>{state.drafts.doctorMirrors=m.value;saveDrafts();};c.oninput=()=>{state.drafts.doctorChecksum=c.value;saveDrafts();};
    el("doctor-run").onclick=async()=>{const b=el<HTMLButtonElement>("doctor-run");const url=u.value.trim();if(!url)return;b.disabled=true;b.textContent="Diagnosing…";try{state.downloadDiagnosis=await call<DownloadDiagnosis>("diagnose_url",{url});await renderBrowser();}finally{if(document.body.contains(b)){b.disabled=false;b.textContent="Run diagnosis";}}};
    el("speed-run").onclick=async()=>{const url=u.value.trim();if(!url||speedBusy)return;speedBusy=true;speedResult=null;const b=el<HTMLButtonElement>("speed-run");b.disabled=true;b.textContent="Testing…";try{speedResult=await call<SpeedResult>("benchmark_http",{url});}finally{speedBusy=false;if(state.page==="browser"&&state.browserSection==="doctor")await renderBrowser();}};
    el("doctor-queue").onclick=async()=>{const url=state.drafts.doctorUrl.trim();if(!url)return;const mirrors=state.drafts.doctorMirrors.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);const checksum=state.drafts.doctorChecksum.trim();await call<Job>("enqueue_url",{request:{url,title:null,output_dir:null,list_id:el<HTMLSelectElement>("doctor-list").value||null,headers:null,checksum_sha256:checksum||null,mirrors:mirrors.length?mirrors:null}});toast(`Queued${mirrors.length?` with ${mirrors.length} mirror(s)`:""}`,"ok");await refreshJobs();};return;
  }
  if(state.browserSection==="radar"){
    const refresh=async()=>{state.browserResources=await call<BrowserResource[]>("browser_resources",{pageUrl:null,query:null,limit:600});await renderBrowser();};
    el("radar-refresh").onclick=()=>void refresh();el("radar-clear").onclick=async()=>{await call("browser_clear_resources",{pageUrl:null});state.browserSelected.clear();await refresh();};
    const filtered=()=>{const q=el<HTMLInputElement>("radar-search").value.toLowerCase(),k=el<HTMLSelectElement>("radar-kind").value;return state.browserResources.filter(r=>(!q||`${r.filename} ${r.url} ${r.mime} ${r.page_title}`.toLowerCase().includes(q))&&(!k||(k==="high-signal"?["manifest","video","audio","file"].includes(r.kind):r.kind===k)));};
    const apply=()=>{el("radar-table").innerHTML=resourceTable(filtered(),"radar");bindResourceChecks("radar",state.browserSelected);};el("radar-search").oninput=apply;el("radar-kind").onchange=apply;bindResourceChecks("radar",state.browserSelected);
    el("radar-select-visible").onclick=()=>{filtered().forEach(r=>state.browserSelected.add(r.url));apply();toast(`${filtered().length} visible resource(s) selected`,`ok`);};
    el("radar-unselect").onclick=()=>{state.browserSelected.clear();apply();};
    el("radar-copy").onclick=async()=>{const chosen=state.browserResources.filter(r=>state.browserSelected.has(r.url));const rows=chosen.length?chosen:filtered();await navigator.clipboard.writeText(rows.map(r=>r.url).join("\n"));toast(`Copied ${rows.length} URL(s)`,`ok`);};
    el("radar-download").onclick=async()=>{const items=state.browserResources.filter(r=>state.browserSelected.has(r.url));if(!items.length){toast("Select one or more discovered resources","info");return;}await call("enqueue_browser_resources",{items,outputDir:null,listId:el<HTMLSelectElement>("radar-list").value||null});toast(`${items.length} discovered resource(s) queued`,`ok`);};return;
  }
  const saveDraft=(id:keyof Drafts)=>{const node=el<HTMLInputElement>(id==="grabberUrl"?"grab-url":id==="grabberQuery"?"grab-query":id==="grabberInclude"?"grab-include":"grab-exclude");node.oninput=()=>{state.drafts[id]=node.value;saveDrafts();};};saveDraft("grabberUrl");saveDraft("grabberQuery");saveDraft("grabberInclude");saveDraft("grabberExclude");
  el("grab-run").onclick=async()=>{const b=el<HTMLButtonElement>("grab-run");b.disabled=true;b.textContent="Analyzing…";try{state.grabberResult=await call<PageAnalyzeResult>("web_analyze_page",{request:{url:el<HTMLInputElement>("grab-url").value,query:el<HTMLInputElement>("grab-query").value||null,include_regex:el<HTMLInputElement>("grab-include").value||null,exclude_regex:el<HTMLInputElement>("grab-exclude").value||null,max_depth:Number(el<HTMLSelectElement>("grab-depth").value),same_origin:el<HTMLInputElement>("grab-origin").checked,dynamic:el<HTMLInputElement>("grab-dynamic").checked,smart_interact:el<HTMLInputElement>("grab-smart").checked,auto_scroll:el<HTMLInputElement>("grab-scroll").checked}});state.grabberSelected.clear();await renderBrowser();}finally{if(document.body.contains(b)){b.disabled=false;b.textContent="Analyze page";}}};
  el("grab-save").onclick=()=>modal(`<h2>Save Page Grabber project</h2><label>Name<input id="gp-name" value="${esc(new URL(state.drafts.grabberUrl||"https://example.com").hostname)} resources"></label>` ,"Save",async()=>{const project:GrabberProject={id:"",name:el<HTMLInputElement>("gp-name").value,url:state.drafts.grabberUrl,settings:{query:state.drafts.grabberQuery,include_regex:state.drafts.grabberInclude,exclude_regex:state.drafts.grabberExclude},created_at:0,last_run_at:0};await call("save_grabber_project",{project});closeModal();await renderBrowser();});
  document.querySelectorAll<HTMLElement>("[data-grab-project]").forEach(b=>b.onclick=()=>{const p=state.grabberProjects.find(x=>x.id===b.dataset.grabProject);if(!p)return;state.drafts.grabberUrl=p.url;state.drafts.grabberQuery=p.settings?.query||"";state.drafts.grabberInclude=p.settings?.include_regex||"";state.drafts.grabberExclude=p.settings?.exclude_regex||"";saveDrafts();void renderBrowser();});
  if(state.grabberResult){bindResourceChecks("grab",state.grabberSelected);document.querySelector<HTMLElement>("#grab-select-best")!.onclick=()=>{state.grabberResult!.resources.forEach(r=>{if(["manifest","video","audio","file"].includes(r.kind))state.grabberSelected.add(r.url)});void renderBrowser();};el("grab-download").onclick=async()=>{const items=state.grabberResult!.resources.filter(r=>state.grabberSelected.has(r.url));if(!items.length){toast("Select discovery results first","info");return;}await call("enqueue_browser_resources",{items,outputDir:null,listId:el<HTMLSelectElement>("grab-list").value||null});toast(`${items.length} page resource(s) queued`,`ok`);};}
}
function bindResourceChecks(prefix:string,target:Set<string>){document.querySelectorAll<HTMLInputElement>(`[data-${prefix}-select]`).forEach(c=>c.onchange=()=>{const url=c.getAttribute(`data-${prefix}-select`)||"";if(c.checked)target.add(url);else target.delete(url);});}

function queueBrowserOffer(c:BrowserCapture){
  state.browserCaptures.unshift(c);
  state.captureOfferQueue.push(c);
  if(!state.captureDialogActive)showNextBrowserOffer();
}
function finishBrowserOffer(){
  closeModal();state.captureDialogActive=false;
  if(state.captureOfferQueue.length)queueMicrotask(showNextBrowserOffer);
}
function showNextBrowserOffer(){
  if(state.captureDialogActive)return;const c=state.captureOfferQueue.shift();if(!c)return;state.captureDialogActive=true;
  const sizeText=`The browser download is paused while you decide.${state.captureOfferQueue.length?` ${state.captureOfferQueue.length} more capture(s) are waiting.`:""}`;
  modal(`<div class="capture-modal-head"><div class="capture-big-icon">⇩</div><div><span class="source-badge">Browser capture</span><h2>Download File Info</h2></div></div><label>File name<input id="cap-name" value="${esc(c.filename)}"></label><label>Source<input value="${esc(c.url)}" readonly></label><label>Save to<div class="input-action"><input id="cap-dir" value="${esc(state.settings?.download_dir||"")}"><button id="cap-dir-btn">…</button></div></label><label>List<select id="cap-list">${selectedListOptions()}</select></label><label class="check"><input id="cap-start" type="checkbox" checked> Start immediately</label><p class="muted">${sizeText}</p>`,"Download with OmniGet",async()=>{await call("browser_resolve_capture",{id:c.id,accept:true,outputDir:el<HTMLInputElement>("cap-dir").value,listId:el<HTMLSelectElement>("cap-list").value||null,startImmediately:el<HTMLInputElement>("cap-start").checked,filename:el<HTMLInputElement>("cap-name").value});toast("Browser download accepted","ok");finishBrowserOffer();},true,async()=>{await call("browser_resolve_capture",{id:c.id,accept:false,outputDir:null,listId:null,startImmediately:false,filename:null});toast("Browser download returned to the browser","info");finishBrowserOffer();});
  setTimeout(()=>{document.querySelector<HTMLElement>("#cap-dir-btn")?.addEventListener("click",async()=>{const p=await open({directory:true});if(typeof p==="string")el<HTMLInputElement>("cap-dir").value=p;});},0);
}

async function renderHistory(){
  await refreshJobs();const items=state.jobs.filter(j=>["completed","failed","cancelled"].includes(j.status));
  el("view").innerHTML=`${pageHead("History","Completed, failed and cancelled jobs — exact errors stay attached to each row.",`<button id="history-export-csv">Export CSV</button><button id="history-export-json">Export JSON</button>`)}
  <section class="panel"><h2>Private, portable history</h2><p class="muted">Export up to 50,000 records with status, timestamps, bytes, source domain and categorized errors. Authentication headers, cookies, query tokens and private file paths are excluded.</p></section>
  <section class="panel table-panel" id="history-items"></section>`;
  let visible=120;
  const paint=()=>{el("history-items").innerHTML=jobTable(items.slice(0,visible),false)+(items.length>visible?`<div class="queue-more"><small>Showing ${visible} of ${items.length}</small><button id="history-more">Load 120 more</button></div>`:"");bindJobRows();const more=document.getElementById("history-more");if(more)more.onclick=()=>{visible+=120;paint();};};
  for(const format of ["csv","json"] as const){el(`history-export-${format}`).onclick=async()=>{
    const path=await save({defaultPath:`omniget-history.${format}`,filters:[{name:format.toUpperCase(),extensions:[format]}]});
    if(!path)return;
    const count=await call<number>("export_job_report",{path,format});toast(`Exported ${count} history records as ${format.toUpperCase()}`,"ok");
  };}
  paint();
}

async function renderSettings(){
  const s:Settings=state.settings??await call<Settings>("get_settings");state.settings=s;
  el("view").innerHTML=`${pageHead("Settings","Performance, routing, browser intelligence, authentication and post-processing.",`<button id="save-settings" class="primary">Save changes</button>`)}<div class="settings-grid">
  <section class="panel"><h2>Downloads</h2><label>Default folder<div class="input-action"><input id="set-dir" value="${esc(s.download_dir)}"><button id="set-dir-browse">…</button></div></label><label>Concurrent jobs<input id="set-active" type="number" min="1" max="16" value="${s.max_active_jobs}"></label><label>Duplicate URL behavior<select id="set-duplicate"><option value="ask" ${s.duplicate_policy==="ask"?"selected":""}>Allow / ask at intake</option><option value="reuse" ${s.duplicate_policy==="reuse"?"selected":""}>Reuse existing queue item</option><option value="skip" ${s.duplicate_policy==="skip"?"selected":""}>Skip completed duplicates</option></select></label><label class="check"><input id="set-auto" type="checkbox" ${s.auto_start_queue?"checked":""}> Start newly added jobs automatically</label></section>
  <section class="panel"><h2>Smart Scheduler · New</h2><p class="muted">Host-aware fairness protects websites from excessive simultaneous downloads. Queue priorities and global concurrency take effect live.</p><label>Simultaneous jobs per source host<input id="set-host-limit" type="number" min="1" max="8" value="${s.max_jobs_per_host||2}"><small>A good starting point is 2. Lower to 1 if a site returns HTTP 429.</small></label><button id="save-host-limit" class="primary">Apply live scheduler limit</button></section>
  <section class="panel performance-presets"><span class="eyebrow">TRANSFER PROFILES</span><h2>Choose how OmniGet runs</h2><p class="muted">Apply a coordinated starting profile to new downloads. Tune connections manually afterward; none of these settings promise higher server throughput.</p><div class="profile-choices"><button data-performance="quiet"><b>Quiet</b><small>1 job · 2 connections</small></button><button data-performance="balanced"><b>Balanced</b><small>3 jobs · 8 connections</small></button><button data-performance="turbo"><b>Performance</b><small>4 jobs · 16 connections</small></button></div></section>
  <section class="panel"><h2>Privacy center</h2><p class="muted">Signed URLs and browser credentials can be sensitive. Input drafts now remain in memory by default. Passive desktop discoveries are pruned periodically to seven days / about 5,000 items.</p><label class="check"><input id="remember-drafts" type="checkbox" ${rememberDrafts?"checked":""}> Remember input drafts on this device (may include signed URLs)</label><div class="security-actions"><button id="privacy-clear-drafts">Forget saved drafts</button><button id="privacy-clear-radar" class="danger">Clear desktop discovery history</button><button id="privacy-pairing">Browser access</button></div><small>Download history and Telegram sessions are separate. Private data is not encrypted at rest.</small></section>
  <section class="panel"><h2>Accelerated HTTP</h2><label>Connections per file<input id="set-connections" type="number" min="1" max="32" value="${s.http_connections}"><small>Adaptive workers reuse connections and pull new ranges as they finish.</small></label><label>Chunk size (MiB)<input id="set-chunk" type="number" min="1" max="32" value="${s.http_chunk_mib}"></label><label>Traffic mode<select id="set-band-mode"><option value="turbo" ${s.bandwidth_mode==="turbo"?"selected":""}>Turbo — no app limit</option><option value="balanced" ${s.bandwidth_mode==="balanced"?"selected":""}>Balanced — ~8 MiB/s</option><option value="quiet" ${s.bandwidth_mode==="quiet"?"selected":""}>Quiet — ~2 MiB/s</option><option value="custom" ${s.bandwidth_mode==="custom"?"selected":""}>Custom limit</option></select></label><label>Custom limit (KiB/s)<input id="set-band-limit" type="number" min="0" value="${s.bandwidth_limit_kbps}"></label></section>
  <section class="panel"><h2>Network / VPN / proxy</h2><label class="check"><input id="set-proxy-on" type="checkbox" ${s.proxy_enabled?"checked":""}> Explicitly proxy HTTP, YouTube, Telegram and Smart Browser</label><label>Proxy URL<input id="set-proxy" value="${esc(s.proxy_url)}" placeholder="socks5h://127.0.0.1:10808"></label><p class="muted">System/TUN VPNs already apply automatically. Only enable an explicit proxy when something is actually listening there.</p></section>
  <section class="panel"><div class="section-head"><div><h2>YouTube authentication</h2><p>Auto mode uses the newest local browser cookie profile on the first request.</p></div><button id="set-y-detect" class="mini">Detect profiles</button></div><label>Cookie mode<select id="set-ycookie-mode"><option value="auto" ${s.youtube_cookie_mode==="auto"?"selected":""}>Automatic browser cookies</option><option value="browser" ${s.youtube_cookie_mode==="browser"?"selected":""}>Selected browser/profile</option><option value="file" ${s.youtube_cookie_mode==="file"?"selected":""}>Netscape cookies.txt</option><option value="none" ${s.youtube_cookie_mode==="none"?"selected":""}>No cookies</option></select></label><label>Browser/profile<select id="set-ycookies"><option value="">Choose…</option>${[...new Set([...state.cookieCandidates,"firefox","brave","chromium","chrome","vivaldi","edge"])].map(b=>`<option value="${esc(b)}" ${s.youtube_cookies_browser===b?"selected":""}>${esc(cookieCandidateLabel(b))}</option>`).join("")}</select></label><label>cookies.txt<div class="input-action"><input id="set-ycookie-file" value="${esc(s.youtube_cookies_file)}"><button id="set-ycookie-file-btn">…</button></div></label><div class="form-grid"><label>Concurrent fragments<input id="set-yfrag" type="number" min="1" max="32" value="${s.youtube_concurrent_fragments}"></label><label>Inspect cap<input id="set-y-limit" type="number" min="20" max="1000" value="${s.youtube_inspect_limit}"></label></div><div class="cookie-status ${state.cookieCandidates.length?"ok":"warn"}"><b>${state.cookieCandidates.length?`${state.cookieCandidates.length} browser profile(s) detected`:"No browser cookie database detected"}</b><small>${state.cookieCandidates.length?esc(state.cookieCandidates.map(cookieCandidateLabel).join(" · ")):"Log into YouTube in a browser, then detect again."}</small></div></section>
  <section class="panel"><h2>IDM-style browser capture</h2><label class="check"><input id="set-offer-window" type="checkbox" ${s.browser_offer_window?"checked":""}> Use separate focused always-on-top Download File Info window</label><label class="check"><input id="set-discovery" type="checkbox" ${s.browser_discovery_enabled?"checked":""}> Collect media/file resources from paired browser pages</label><label>Ignore tiny discovery resources below bytes<input id="set-media-min" type="number" min="0" value="${s.browser_media_min_bytes}"></label><label>Bridge port<input id="set-port" type="number" value="${s.bridge_port}"></label></section>
  <section class="panel"><h2>Smart Page Grabber</h2><label>Browser engine<select id="set-web-browser"><option value="auto" ${s.web_lab_browser==="auto"?"selected":""}>Auto-detect Chromium family</option><option value="chromium" ${s.web_lab_browser==="chromium"?"selected":""}>Chromium</option><option value="brave" ${s.web_lab_browser==="brave"?"selected":""}>Brave</option><option value="google-chrome-stable" ${s.web_lab_browser==="google-chrome-stable"?"selected":""}>Google Chrome</option></select></label><label>Analysis timeout seconds<input id="set-web-timeout" type="number" min="10" max="120" value="${s.web_lab_timeout_seconds}"></label><p class="muted">The Playwright worker observes network traffic and DOM/performance resources and only clicks passive “load more” controls. It does not bypass DRM/access controls.</p></section>
  <section class="panel"><h2>Smart organization</h2><label class="check"><input id="set-categories" type="checkbox" ${s.smart_categories_enabled?"checked":""}> Automatically route recognized file types into category folders</label><div class="category-cloud">${s.categories.map(c=>`<span><b>${esc(c.name)}</b><small>${esc(c.subdir)} · ${c.extensions.slice(0,5).join(", ")}${c.extensions.length>5?"…":""}</small></span>`).join("")}</div></section>
  <section class="panel"><h2>After download</h2><label class="check"><input id="set-verify" type="checkbox" ${s.verify_checksums?"checked":""}> Verify SHA-256 when a job supplies an expected checksum</label><label class="check"><input id="set-extract" type="checkbox" ${s.auto_extract_archives?"checked":""}> Automatically extract recognized archives after successful download</label><p class="muted">Archive extraction uses bsdtar or 7z when available and refuses to overwrite an existing extraction folder. No password guessing or archive bypass behavior is included.</p></section>
  <section class="panel"><h2>Telegram</h2><label>Default watcher interval<input id="set-tg-int" type="number" min="10" value="${s.telegram_default_interval}"></label><p class="muted">Media watchers and conditional responders are cursor-based and only run while OmniGet is open.</p></section>
  <section class="panel"><h2>Keyboard shortcuts</h2><div class="shortcut-list"><span><kbd>Ctrl/⌘ L</kbd> Focus global add</span><span><kbd>Ctrl/⌘ K</kbd> Command palette</span><span><kbd>Ctrl/⌘ 1</kbd> Web / IDM</span><span><kbd>Ctrl/⌘ 2</kbd> YouTube</span><span><kbd>Ctrl/⌘ 3</kbd> Telegram</span><span><kbd>Ctrl/⌘ J</kbd> Queue</span></div></section></div>`;
  el<HTMLInputElement>("remember-drafts").onchange=()=>{rememberDrafts=el<HTMLInputElement>("remember-drafts").checked;localStorage.setItem("omniget:remember-drafts",rememberDrafts?"1":"0");if(rememberDrafts)saveDrafts();else localStorage.removeItem("omniget:drafts");};
  el("privacy-clear-drafts").onclick=()=>{rememberDrafts=false;localStorage.setItem("omniget:remember-drafts","0");localStorage.removeItem("omniget:drafts");state.drafts={...DEFAULT_DRAFTS};el<HTMLInputElement>("remember-drafts").checked=false;el<HTMLInputElement>("global-add").value="";toast("Saved input drafts cleared","ok");};
  el("privacy-clear-radar").onclick=()=>modal(`<h2>Clear desktop discovery history?</h2><p>Downloaded files and jobs are kept. The browser extension has its own cache; disable browser discovery if you do not want it to send new results.</p>`,"Clear history",async()=>{await call("browser_clear_resources",{pageUrl:null});state.browserResources=[];state.browserSelected.clear();closeModal();toast("Desktop radar history cleared","ok");});
  el("privacy-pairing").onclick=()=>{state.browserSection="pair";void go("browser");};
  document.querySelectorAll<HTMLElement>("[data-performance]").forEach(b=>b.onclick=async()=>{const mode=b.dataset.performance as "quiet"|"balanced"|"turbo";const profiles={quiet:[1,1,2,2],balanced:[3,2,8,4],turbo:[4,2,16,8]};const [max_active_jobs,max_jobs_per_host,http_connections,youtube_concurrent_fragments]=profiles[mode];const latest=await call<Settings>("get_settings");const updated={...latest,max_active_jobs,max_jobs_per_host,http_connections,youtube_concurrent_fragments,bandwidth_mode:mode};await call("save_settings",{settings:updated});state.settings=updated;toast(`${mode} profile applied to new transfers`,"ok");await renderSettings();});
  el("set-dir-browse").onclick=async()=>{const x=await open({directory:true});if(typeof x==="string")el<HTMLInputElement>("set-dir").value=x;};el("set-ycookie-file-btn").onclick=async()=>{const x=await open({multiple:false,filters:[{name:"Cookie file",extensions:["txt"]}]});if(typeof x==="string")el<HTMLInputElement>("set-ycookie-file").value=x;};el("set-y-detect").onclick=async()=>{state.cookieCandidates=await call<string[]>("youtube_cookie_candidates");toast(state.cookieCandidates.length?`Detected ${state.cookieCandidates.length} browser cookie profile(s).`:"No browser cookie profile found.",state.cookieCandidates.length?"ok":"info");await renderSettings();};
  el("save-settings").onclick=async()=>{const n:Settings={...s,max_jobs_per_host:Number(el<HTMLInputElement>("set-host-limit").value),download_dir:el<HTMLInputElement>("set-dir").value,max_active_jobs:Number(el<HTMLInputElement>("set-active").value),http_connections:Number(el<HTMLInputElement>("set-connections").value),http_chunk_mib:Number(el<HTMLInputElement>("set-chunk").value),proxy_enabled:el<HTMLInputElement>("set-proxy-on").checked,proxy_url:el<HTMLInputElement>("set-proxy").value,auto_start_queue:el<HTMLInputElement>("set-auto").checked,youtube_cookie_mode:el<HTMLSelectElement>("set-ycookie-mode").value,youtube_cookies_browser:el<HTMLSelectElement>("set-ycookies").value,youtube_cookies_file:el<HTMLInputElement>("set-ycookie-file").value,youtube_concurrent_fragments:Number(el<HTMLInputElement>("set-yfrag").value),youtube_inspect_limit:Number(el<HTMLInputElement>("set-y-limit").value),telegram_default_interval:Number(el<HTMLInputElement>("set-tg-int").value),bridge_port:Number(el<HTMLInputElement>("set-port").value),browser_offer_window:el<HTMLInputElement>("set-offer-window").checked,browser_discovery_enabled:el<HTMLInputElement>("set-discovery").checked,browser_media_min_bytes:Number(el<HTMLInputElement>("set-media-min").value),smart_categories_enabled:el<HTMLInputElement>("set-categories").checked,bandwidth_mode:el<HTMLSelectElement>("set-band-mode").value,bandwidth_limit_kbps:Number(el<HTMLInputElement>("set-band-limit").value),duplicate_policy:el<HTMLSelectElement>("set-duplicate").value,auto_extract_archives:el<HTMLInputElement>("set-extract").checked,verify_checksums:el<HTMLInputElement>("set-verify").checked,web_lab_browser:el<HTMLSelectElement>("set-web-browser").value,web_lab_timeout_seconds:Number(el<HTMLInputElement>("set-web-timeout").value)};await call("save_settings",{settings:n});state.settings=n;toast("Settings saved. Restart OmniGet after changing bridge port or job concurrency.","ok");};
  el("save-host-limit").onclick=async()=>{
    const max_jobs_per_host=Number(el<HTMLInputElement>("set-host-limit").value);
    if(!Number.isInteger(max_jobs_per_host)||max_jobs_per_host<1||max_jobs_per_host>8){toast("Per-host limit must be between 1 and 8","error");return;}
    const updated={...state.settings!,max_jobs_per_host};
    await call("save_settings",{settings:updated});state.settings=updated;
    toast("Host-aware scheduler limit applied without restarting","ok");
  };
}

function bindJumps(){document.querySelectorAll<HTMLElement>("[data-jump]").forEach(b=>b.onclick=()=>void go(b.dataset.jump||"home"));}
function modal(body:string,okLabel:string,onOk:()=>void|Promise<void>,showCancel=true,onCancel?:()=>void|Promise<void>){
  el("modal-root").innerHTML=`<div class="modal-backdrop"><div class="modal"><button id="modal-x" class="modal-x">×</button>${body}<div class="modal-actions">${showCancel?`<button id="modal-cancel">Cancel</button>`:""}<button id="modal-ok" class="primary">${esc(okLabel)}</button></div></div></div>`;
  const cancel=async()=>{if(onCancel)await onCancel();else closeModal();};el("modal-x").onclick=()=>void cancel();const c=document.querySelector<HTMLElement>("#modal-cancel");if(c)c.onclick=()=>void cancel();el("modal-ok").onclick=async()=>{const b=el<HTMLButtonElement>("modal-ok");b.disabled=true;try{await onOk();}catch(e){toast("Could not complete action","error",String(e));}finally{if(document.body.contains(b))b.disabled=false;}};
}
function closeModal(){el("modal-root").innerHTML="";}

bootstrap().catch(e=>{app.innerHTML=`<pre class="fatal">OmniGet failed to start:\n${esc(e)}</pre>`;});

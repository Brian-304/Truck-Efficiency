const STEPS=[
  {key:'breakdown',team:'oms',name:'Break down pallets',code:'OMS-BRK',note:'Separate OMS orders, validation items, department totes and large units',rates:[['units','units']]},
  {key:'validate',team:'man',name:'Validate manifest items (Zebra scan)',code:'MAN-VAL',rates:[['units','units']]},
  {key:'downstock',team:'dept',name:'Downstock totes and pallets',code:'DPT-DWN',rates:[['units','units']]},
];
const SBY=Object.fromEntries(STEPS.map(s=>[s.key,s]));
const DAY=864e5,DEFAULT_GOAL=90;
const S={roster:[],groupOpen:null,crewEdit:null,rosterLoaded:false,manifests:[],goal:DEFAULT_GOAL,sample:false,range:'30d',editId:null,labor:null};
let db=null,userCap=null,myId=null,canEdit=false,dbState='connecting';

const $=s=>document.querySelector(s);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pad=n=>String(n).padStart(2,'0');
const ymd=d=>{d=new Date(d);return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())};
const fmtDate=s=>new Date(s+'T12:00').toLocaleDateString([],{weekday:'short',month:'short',day:'numeric'});
const num=n=>Math.round(n).toLocaleString();
const hrs1=h=>(Math.round(h*10)/10).toFixed(1);
const uphFmt=u=>u==null||!isFinite(u)?'—':u>=100?num(u):(Math.round(u*10)/10).toFixed(1);
const good=u=>u>=S.goal;
const effPct=u=>u==null||!isFinite(u)?'—':Math.round(u/S.goal*100)+'%';
function uphPill(u){if(u==null||!isFinite(u))return '<span class="pill p-none">—</span>';return `<span class="pill ${good(u)?'p-good':'p-bad'}">${uphFmt(u)} UPH</span>`}
function teamChip(st){return `<span class="chip t-${st.team}"><span class="code">${st.code}</span></span>`}
function toast(msg){const t=$('#toast');t.textContent=msg;t.hidden=false;clearTimeout(toast.t);toast.t=setTimeout(()=>t.hidden=true,3200)}
const manifests=()=>S.sample?SAMPLE:S.manifests;
function minsBetween(a,b){if(!a||!b)return 0;const[h1,m1]=a.split(':').map(Number),[h2,m2]=b.split(':').map(Number);let d=(h2*60+m2)-(h1*60+m1);if(d<=0)d+=1440;return d}
const LUNCH={ftOver:300,ft:40,ptOver:120,pt:0};
const tmin=s=>{const[h,mm]=String(s).split(':').map(Number);return h*60+mm};
const hhmm=x=>{x=((x%1440)+1440)%1440;return pad(Math.floor(x/60))+':'+pad(x%60)};
const relTo=(a,s)=>((s-a+720)%1440+1440)%1440-720;
function clipLabor(rows,arr,done){if(!arr&&!done)return rows;const ref=tmin(arr||done),lo=arr?0:-Infinity,hi=done?(arr?minsBetween(arr,done):0):Infinity;
  return rows.flatMap(r=>{if(!r.start||!r.end)return[r];const min=minsBetween(r.start,r.end),s=relTo(ref,tmin(r.start)),e=s+min,cs=Math.max(s,lo),ce=Math.min(e,hi);
    if(ce<=cs)return[];if(cs===s&&ce===e)return[r];return[{...r,start:hhmm(ref+cs),end:hhmm(ref+ce),minutes:ce-cs}]})}
const eff=m=>m&&(m.arrival||m.completed)?{...m,labor:clipLabor(m.labor||[],m.arrival,m.completed)}:m;
const uphRows=rows=>rows.filter(r=>r.start&&r.end&&SBY[r.stage]&&!SBY[r.stage].noUph);
const sumMin=rows=>uphRows(rows).reduce((s,r)=>s+minsBetween(r.start,r.end),0);
const preArrival=m=>m&&m.arrival?(sumMin(m.labor||[])-sumMin(clipLabor(m.labor||[],m.arrival,'')))/60:0;
const postDone=m=>m&&m.completed?(sumMin(clipLabor(m.labor||[],m.arrival,''))-sumMin(eff(m).labor))/60:0;
const ftOf=r=>Math.max(0,Number(r.ft!=null&&r.ft!==''?r.ft:(r.pt!=null&&r.pt!==''?0:r.employees))||0),ptOf=r=>Math.max(0,Number(r.pt)||0);
const nm=r=>String(r.name||'').trim(),normName=n=>String(n||'').trim().toLowerCase();
function rowCalc(r){const min=minsBetween(r.start,r.end),heads=nm(r)?1:ftOf(r)+ptOf(r);return{min,hrs:heads*min/60}}
const rowHrs=r=>rowCalc(r).hrs;
function normTimes(rows){let iv=rows.map(r=>{const[hh,mm]=r.start.split(':').map(Number);return{r,s:hh*60+mm,min:minsBetween(r.start,r.end)}});
  if(iv.some(x=>x.s>=720)&&iv.some(x=>x.s<360))iv.forEach(x=>{if(x.s<360)x.s+=1440});iv.forEach(x=>x.e=x.s+x.min);return iv}
function people(m){m=eff(m);
  const iv=normTimes((m.labor||[]).filter(r=>nm(r)&&r.start&&r.end&&SBY[r.stage])),by={};
  iv.forEach(x=>{const k=normName(x.r.name);(by[k]=by[k]||{name:nm(x.r),types:new Set(),iv:[]});by[k].types.add(x.r.type==='pt'?'pt':'ft');by[k].iv.push(x)});
  return Object.values(by).map(p=>{const type=p.types.size>1?'mixed':[...p.types][0],min=p.iv.reduce((a,x)=>a+x.min,0);
    const ded=type==='ft'&&min>LUNCH.ftOver?LUNCH.ft:type==='pt'&&min>LUNCH.ptOver?LUNCH.pt:0;
    const so=[...p.iv].sort((a,b)=>a.s-b.s);let overlap=null;for(let i=1;i<so.length;i++)if(so[i].s<so[i-1].e){overlap=[so[i-1],so[i]];break}
    return{...p,type,min,ded,overlap,steps:STEPS.map(s=>s.key).filter(k=>p.iv.some(x=>x.r.stage===k))}}).sort((a,b)=>a.name.localeCompare(b.name));
}
function stats(m){m=eff(m);
  const raw={},dedBy={},legRaw={};STEPS.forEach(s=>{raw[s.key]=0;dedBy[s.key]=0;legRaw[s.key]=0});
  (m.labor||[]).forEach(r=>{if(raw[r.stage]==null)return;const h=rowHrs(r);raw[r.stage]+=h;if(!nm(r))legRaw[r.stage]+=h});
  people(m).forEach(p=>{if(p.ded>0&&p.min>0)p.iv.forEach(x=>{dedBy[x.r.stage]+=p.ded*(x.min/p.min)/60})});
  const legAll=Object.values(legRaw).reduce((a,b)=>a+b,0),legDed=Math.min(legAll,((Number(m.lunchFt)||0)*LUNCH.ft+(Number(m.breakPt)||0)*LUNCH.pt)/60);
  if(legAll>0)STEPS.forEach(s=>dedBy[s.key]+=legDed*legRaw[s.key]/legAll);
  const by={};STEPS.forEach(s=>by[s.key]=Math.max(0,raw[s.key]-dedBy[s.key]));
  const ded=Object.values(dedBy).reduce((a,b)=>a+b,0),total=STEPS.filter(s=>!s.noUph).reduce((a,s)=>a+by[s.key],0),all=Object.values(by).reduce((a,b)=>a+b,0);
  return{by,raw,ded,total,all,uph:total>0&&m.units>0?m.units/total:null}}
const clock=m=>{const d=new Date(2000,0,1,0,m);return d.toLocaleTimeString([],{hour:'numeric',minute:'2-digit'})};
function personCheck(m,formRows){
  if(formRows){const inc=formRows.find(r=>(r.start||r.end||nm(r))&&!(nm(r)&&r.start&&r.end));
    if(inc)return{block:true,msg:'Every row needs a first name, a start time and an end time'+(nm(inc)?`. Check the row for ${nm(inc)}.`:'.')}}
  const ps=people(m);if(!ps.length)return null;
  const mx=ps.find(p=>p.type==='mixed');if(mx)return{block:true,msg:`${mx.name} is marked full-time in one row and part-time in another. Pick one.`};
  const ov=ps.find(p=>p.overlap);if(ov){const[a,b]=ov.overlap;
    return{block:true,msg:a.r.stage===b.r.stage?`${ov.name} has two rows in ${SBY[a.r.stage].name} that overlap at ${clock(b.s)}. Fix the times or remove one row.`:`${ov.name} is in ${SBY[a.r.stage].name} and ${SBY[b.r.stage].name} at the same time (${clock(b.s)}). Adjust the times so they don't overlap.`}}
  const ft=ps.filter(p=>p.type==='ft').length;
  return{block:false,msg:`No double counting. ${ft} full-time and ${ps.length-ft} part-time on this truck, each counted once at any moment.`}}
function peopleTable(ps){return ps.length?`<table><thead><tr><th>Name</th><th>Type</th><th>Steps</th><th class="n">Hours worked</th><th class="n">Taken out</th><th class="n">Labor hrs</th></tr></thead><tbody>${ps.map(p=>`<tr><td><b>${esc(p.name)}</b></td><td>${p.type==='ft'?'Full-time':p.type==='pt'?'Part-time':'<span style="color:var(--bad)">Both?</span>'}</td><td>${p.steps.map(k=>teamChip(SBY[k])).join(' ')}</td><td class="n">${hrs1(p.min/60)}</td><td class="n">${p.ded?p.ded+' min '+(p.type==='ft'?'lunch':'break'):'—'}</td><td class="n"><b>${hrs1((p.min-p.ded)/60)}</b></td></tr>`).join('')}</tbody></table>`:'<div class="empty">People appear here as you add rows.</div>'}
function rateText(step,tot,h){if(!(h>0))return '—';const p=step.rates.filter(([k])=>tot[k]>0).map(([k,l])=>uphFmt(tot[k]/h)+' '+l);return p.length?p.join(' · ')+' per labor hr':'—'}
function stepTable(rows,totalH,totalLine){
  return `<table><thead><tr><th>Step</th><th class="n">Labor hrs</th><th class="n">% of UPH labor</th><th>Rate</th></tr></thead><tbody>${rows.map(r=>`<tr><td class="stp">${teamChip(r.s)} ${esc(r.s.name)}</td><td class="n">${hrs1(r.h)}</td><td class="n">${r.s.noUph?'<span class="sub">Not in UPH</span>':totalH>0?Math.round(r.h/totalH*100)+'%':'—'}</td><td class="vol">${esc(rateText(r.s,r.tot,r.h))}</td></tr>`).join('')}${totalLine||''}</tbody></table>`;
}

/* two-step confirm buttons (the viewer has no confirm dialog) */
let armed=null;
function arm(btn,label,fn){
  if(armed===btn){armed=null;fn();return}
  if(armed){armed.classList.remove('armed');armed.textContent=armed.dataset.orig}
  armed=btn;btn.dataset.orig=btn.textContent;btn.textContent=label;btn.classList.add('armed');
  setTimeout(()=>{if(armed===btn){btn.classList.remove('armed');btn.textContent=btn.dataset.orig;armed=null}},4000);
}
/* ---------- truck storage: shared storage on claude.ai, this browser everywhere else ---------- */
const LOCAL_TRUCKS='truck-efficiency-trucks',LOCAL_GOAL='truck-efficiency-goal';
function localLoad(k,fb){try{const v=JSON.parse(localStorage.getItem(k));return v==null?fb:v}catch(_){return fb}}
function localSave(k,v){try{localStorage.setItem(k,JSON.stringify(v));return true}catch(_){return false}}
const localFail={code:'local',message:'This browser blocked saving. Check that it is not in private browsing.'};
async function truckAdd(m){if(db){const ref=await db.collection('manifests').add(m);return ref.id}
  const id='t'+Date.now().toString(36)+Math.random().toString(36).slice(2,6);S.manifests=[{id,...m},...S.manifests];if(!localSave(LOCAL_TRUCKS,S.manifests))throw localFail;renderAll();return id}
async function truckUpdate(id,m){if(db)return db.doc('manifests/'+id).update(m);
  S.manifests=S.manifests.map(x=>x.id===id?{...x,...m}:x);if(!localSave(LOCAL_TRUCKS,S.manifests))throw localFail;renderAll()}
async function truckDelete(id){if(db)return db.doc('manifests/'+id).delete();
  S.manifests=S.manifests.filter(x=>x.id!==id);if(!localSave(LOCAL_TRUCKS,S.manifests))throw localFail;renderAll()}
async function goalSave(v){if(db)return db.doc('settings/goals').set({uph:v,updatedAt:Date.now(),updatedBy:myId||null});
  if(!localSave(LOCAL_GOAL,v))throw localFail;S.goal=v;renderAll()}
function canWrite(){
  if(S.sample){toast('Sample preview is on. Turn it off to save real data.');return false}
  return true;
}
function writeErr(e){if(e&&e.code==='local'){toast(e.message);return}toast(e&&e.code==='not_granted'?'You have view-only access. Ask the owner for edit access.':'Could not save. Check your connection and try again.')}

/* routing */
const VIEWS=['entry','dashboard','plan','crew','goals','help'];
function route(){let v=location.hash.slice(1);if(!VIEWS.includes(v))v='entry';
  document.querySelectorAll('[data-v]').forEach(s=>s.hidden=s.id!=='v-'+v);
  document.querySelectorAll('nav.tabs a').forEach(a=>{if(a.dataset.view===v)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current')});}
addEventListener('hashchange',route);

function renderBanner(){
  const b=$('#banner'),m=$('#bannerMsg'),btn=$('#sampleBtn');b.classList.toggle('sample',S.sample);
  btn.textContent=S.sample?'Back to live data':'Preview with sample data';
  if(S.sample){m.textContent='Sample preview: made-up manifests so you can see how the dashboard fills in. Nothing here is saved.';return}
  m.textContent={connecting:'Connecting to the shared log…',live:'Live. Everyone with this link sees the same trucks.',
    nodb:'Saving in this browser on this device. To share trucks and crew with your team, use the claude.ai link.',slow:'The shared log is taking a while to answer. Trucks will appear when it connects.',
    error:'Could not load the shared log. Reload the page to try again.'}[dbState];
}
$('#sampleBtn').onclick=()=>{S.sample=!S.sample;renderAll();renderLabor()};

/* ---------- entry form ---------- */
const blankRow=()=>({name:'',type:'ft',start:'',end:''});
function blankLabor(){return Object.fromEntries(STEPS.map(s=>[s.key,[blankRow()]]))}
const formRows=()=>STEPS.flatMap(s=>S.labor[s.key].map(r=>({...r,stage:s.key})));
function renderLabor(){
  const roster=activeRoster();
  $('#laborRows').innerHTML=(roster.length?'':`<div class="banner crewnote"><span class="msg"><b>Build your crew first.</b> Add your team on the Crew tab, then pick them here.</span><a class="small" href="#crew" style="font-weight:600">Go to Crew</a></div>`)+STEPS.map(s=>`<div class="steprow t-${s.team}">
    <div class="sh"><span><span class="code">${s.code}</span> <b>${esc(s.name)}</b>${s.note?`<br><small style="opacity:.85">${esc(s.note)}</small>`:''}</span>
      <span class="calc" id="sh-${s.key}"></span></div>
    ${S.labor[s.key].map((r,i)=>`<div class="crew">
      <label>Name<select id="lr-${s.key}-${i}-name" data-k="${s.key}" data-i="${i}" data-f="name">${nameOptions(r.name)}</select></label>
      <label>Type<select id="lr-${s.key}-${i}-type" data-k="${s.key}" data-i="${i}" data-f="type" ${rosterType(r.name)?'disabled title="Set on the Crew tab"':''}><option value="ft" ${r.type!=='pt'?'selected':''}>Full-time</option><option value="pt" ${r.type==='pt'?'selected':''}>Part-time</option></select></label>
      <label>Start<input id="lr-${s.key}-${i}-start" data-k="${s.key}" data-i="${i}" data-f="start" type="time" value="${esc(r.start)}"></label>
      <label>End<input id="lr-${s.key}-${i}-end" data-k="${s.key}" data-i="${i}" data-f="end" type="time" value="${esc(r.end)}"></label>
      <span class="lh" id="lh-${s.key}-${i}" hidden><span class="calc" id="lhv-${s.key}-${i}"></span>
        <select class="cont" id="ct-${s.key}-${i}" data-ck="${s.key}" data-ci="${i}" aria-label="Continue this person in another step"><option value="">Continue in…</option>${STEPS.filter(x=>x.key!==s.key).map(x=>`<option value="${x.key}">${esc(x.name)}</option>`).join('')}</select></span>
      ${S.labor[s.key].length>1?`<button class="small rm" type="button" data-rm="${s.key}|${i}" aria-label="Remove this row" title="Remove this row">✕</button>`:'<span></span>'}
    </div>`).join('')}
    ${S.groupOpen===s.key?groupPanel(s,roster):''}
    <div class="stepbtns"><button class="small" type="button" data-add="${s.key}">Add person</button><button class="small" type="button" data-gopen="${s.key}">Add several</button></div>
  </div>`).join('');
  updateResult();
}
function nameOptions(cur){
  const act=activeRoster(),n=String(cur||'').trim(),has=act.some(p=>normName(p.name)===normName(n));
  return `<option value="">Choose…</option>`+(n&&!has?`<option value="${esc(n)}" selected>${esc(n)} (not on crew)</option>`:'')+act.map(p=>`<option value="${esc(p.name)}" ${normName(p.name)===normName(n)?'selected':''}>${esc(p.name)} · ${p.type==='pt'?'PT':'FT'}</option>`).join('');
}
function groupPanel(s,roster){
  const inStep=new Set(S.labor[s.key].map(r=>normName(r.name)).filter(Boolean));
  const list=roster.filter(p=>!inStep.has(normName(p.name)));
  return `<div class="group" id="grp-${s.key}">
    <b>Add several people to ${esc(s.name)}</b>
    ${list.length?`<div class="gnames">${list.map((p,i)=>`<label><input type="checkbox" class="gchk" id="gc-${s.key}-${i}" value="${esc(p.name)}"> ${esc(p.name)} <small>${p.type==='pt'?'PT':'FT'}</small></label>`).join('')}</div>`
      :`<p class="sub">${roster.length?'Everyone on your crew is already in this step.':'No one on your crew yet. Add your team on the Crew tab first.'}</p>`}
    <div class="gtimes"><label>Start<input type="time" id="gs-${s.key}"></label><label>End<input type="time" id="ge-${s.key}"></label>
      <button class="small primary" type="button" data-gadd="${s.key}">Add selected</button><button class="small" type="button" data-gcancel="${s.key}">Cancel</button></div>
  </div>`;
}
const isBlank=r=>!nm(r)&&!r.start&&!r.end;
function addRows(k,rows){S.labor[k]=S.labor[k].filter(r=>!isBlank(r)).concat(rows);if(!S.labor[k].length)S.labor[k]=[blankRow()]}
function onRowEdit(e){const t=e.target;
  if(t.classList&&t.classList.contains('cont')){if(e.type!=='change'||!t.value)return;const k=t.dataset.ck,i=+t.dataset.ci,src=S.labor[k][i],to=t.value;
    addRows(to,[{name:nm(src),type:src.type==='pt'?'pt':'ft',start:src.end||'',end:''}]);renderLabor();
    const n=S.labor[to].length-1,el=$(`#lr-${to}-${n}-end`);if(el){el.focus();el.scrollIntoView({block:'center'})}toast(`${nm(src)} added to ${SBY[to].name} from ${src.end?clock(+src.end.slice(0,2)*60+ +src.end.slice(3)):'their end time'}. Enter the end time.`);return}
  if(!t.dataset||!t.dataset.k||!t.dataset.f)return;const row=S.labor[t.dataset.k][+t.dataset.i];row[t.dataset.f]=t.value;
  if(t.dataset.f==='name'&&nm(row)){
    const known=rosterType(row.name)||(formRows().find(x=>x!==row&&normName(x.name)===normName(row.name)&&!(x.stage===t.dataset.k&&x.start===row.start&&x.end===row.end))||{}).type;
    const sel=$(`#lr-${t.dataset.k}-${t.dataset.i}-type`);if(known){row.type=known;if(sel)sel.value=known}if(sel)sel.disabled=!!rosterType(row.name)}
  updateResult()}
$('#laborRows').addEventListener('input',onRowEdit);$('#laborRows').addEventListener('change',onRowEdit);
$('#laborRows').addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;
  if(b.dataset.gopen){S.groupOpen=S.groupOpen===b.dataset.gopen?null:b.dataset.gopen;renderLabor();return}
  if(b.dataset.gcancel){S.groupOpen=null;renderLabor();return}
  if(b.dataset.gadd){const k=b.dataset.gadd,st=$('#gs-'+k).value,en=$('#ge-'+k).value,names=[...document.querySelectorAll(`#grp-${k} .gchk:checked`)].map(x=>x.value);
    if(!names.length){toast('Tick at least one name.');return}if(!st||!en){toast('Enter the start and end time for the group.');return}
    addRows(k,names.map(n=>({name:n,type:rosterType(n)||'ft',start:st,end:en})));S.groupOpen=null;renderLabor();toast(`Added ${names.length} ${names.length>1?'people':'person'} to ${SBY[k].name}`);return}
  if(b.dataset.add){S.labor[b.dataset.add].push(blankRow());renderLabor();const n=S.labor[b.dataset.add].length-1;$(`#lr-${b.dataset.add}-${n}-name`).focus()}
  if(b.dataset.rm){const[k,i]=b.dataset.rm.split('|');S.labor[k].splice(+i,1);renderLabor()}});
['tUnits','tArr','tDl','tDone'].forEach(id=>$('#'+id).addEventListener('input',updateResult));
function formManifest(){const n=id=>Math.max(0,Math.round(Number($(id).value)||0));
  const labor=formRows().filter(r=>nm(r)&&r.start&&r.end).map(r=>({stage:r.stage,name:nm(r),type:r.type==='pt'?'pt':'ft',start:r.start,end:r.end,minutes:minsBetween(r.start,r.end)}));
  return{ref:$('#tRef').value.trim(),date:$('#tDate').value,units:n('#tUnits'),arrival:$('#tArr').value,deadline:$('#tDl').value,completed:$('#tDone').value,labor}}
function updateResult(){
  const m=formManifest(),st=stats(m),ps=people(m);
  STEPS.forEach(s=>{S.labor[s.key].forEach((r,i)=>{const el=$(`#lh-${s.key}-${i}`);if(el){const c=rowCalc(r);el.hidden=!(c.hrs>0);const v=$(`#lhv-${s.key}-${i}`);if(v)v.textContent=c.hrs>0?`= ${hrs1(c.hrs)} hrs`:'';const ct=$(`#ct-${s.key}-${i}`);if(ct)ct.hidden=!nm(r)}});const sh=$('#sh-'+s.key);if(sh)sh.textContent=st.raw[s.key]>0?`${hrs1(st.raw[s.key])} hrs before lunches`:''});
  {const seen=new Set(),opts=[];rosterAll().concat(ps).forEach(p=>{const k=normName(p.name);if(k&&!seen.has(k)){seen.add(k);opts.push(p.name)}});$('#nameList').innerHTML=opts.map(n=>`<option value="${esc(n)}">`).join('')}
  const ck=personCheck(m,formRows()),cb=$('#crewCheck');cb.hidden=!ck;if(ck){cb.textContent=ck.msg;cb.className='banner '+(ck.block?'bad':'ok')}
  $('#peopleTable').innerHTML=peopleTable(ps);
  const u=st.uph;$('#rUph').textContent=uphFmt(u);$('#rUph').className='uph-big'+(u==null?'':good(u)?' uph-good':' uph-bad');
  $('#rUphNote').textContent=u==null?'Enter total units and at least one person.':(good(u)?`At or above the goal of ${uphFmt(S.goal)}`:`Below the goal of ${uphFmt(S.goal)}`)+` · Efficiency ${effPct(u)} of standard`;
  {const pre=preArrival(m),post=postDone(m);$('#rCalc').innerHTML=st.total>0?`${num(m.units)} units ÷ <b>${hrs1(st.total)} downstocking labor hrs</b> = <b>${uphFmt(u)} UPH</b>${st.ded>0?`<br>${hrs1(st.ded)} hrs of unpaid lunches taken out`:''}${pre>0?`<br>${hrs1(pre)} hrs before the truck arrived (${clock(tmin(m.arrival))}) not counted`:''}${post>0?`<br>${hrs1(post)} hrs after the truck was completed (${clock(tmin(m.completed))}) not counted`:''}`:''}
  $('#rSteps').innerHTML=st.all>0?stepTable(STEPS.map(s=>({s,h:st.by[s.key],tot:m})),st.total,`<tr><td><b>Downstocking labor (UPH)</b></td><td class="n"><b>${hrs1(st.total)}</b></td><td class="n">100%</td><td class="vol"><b>${uphFmt(st.uph)} UPH</b></td></tr>`):'';
  renderAnalysis(m,st);
  {const cb=$('#clearForm');if(cb)cb.textContent=S.locked?'New truck':'Clear';const sb=$('#saveBtn');if(sb)sb.textContent=S.locked?'Saved':'Save truck';
   document.querySelectorAll('#truckForm input,#truckForm select,#truckForm button').forEach(el=>{if(el.id!=='clearForm')el.disabled=!!S.locked})}
}
/* ---------- truck analysis (shown once a truck is saved or opened) ---------- */
const fmtDur=ms=>{const m=Math.round(ms/6e4);return m<60?m+' min':Math.floor(m/60)+'h '+String(m%60).padStart(2,'0')+'m'};
function staffing(m){m=eff(m);
  const iv=normTimes((m.labor||[]).filter(r=>r.start&&r.end&&SBY[r.stage]&&!SBY[r.stage].noUph&&(nm(r)||ftOf(r)+ptOf(r))));
  if(!iv.length)return null;const heads=x=>nm(x.r)?1:ftOf(x.r)+ptOf(x.r);
  const a=Math.min(...iv.map(x=>x.s)),b=Math.max(...iv.map(x=>x.e));let peak=0,peakAt=a,gap=0,gapAt=null,run=0,runAt=null;
  for(let t=a;t<b;t+=15){const n=iv.filter(x=>x.s<=t&&t<x.e).reduce((s,x)=>s+heads(x),0);if(n>peak){peak=n;peakAt=t}
    if(n===0){if(!run)runAt=t;run+=15;if(run>gap){gap=run;gapAt=runAt}}else run=0}
  const tailStart=Math.max(a,b-60),tail=iv.filter(x=>x.s<b&&x.e>tailStart).reduce((s,x)=>s+heads(x),0);
  return{a,b,peak,peakAt,gap,gapAt,tail}}
function renderAnalysis(m,st){
  const box=$('#rAnalysis');if(!box)return;
  if(!S.analyze||!(st.uph>0)){box.hidden=true;box.innerHTML='';return}
  const g=S.goal,uph=st.uph,need=m.units/g,diff=st.total-need,pts=[];
  pts.push(`<li><b>Efficiency: ${effPct(uph)} of standard</b> (${uphFmt(uph)} ÷ ${uphFmt(g)} UPH). Standard hours ${hrs1(need)} ÷ actual hours ${hrs1(st.total)} gives the same.</li>`);
  pts.push(uph>=g?`<li><b>At or above standard.</b> ${uphFmt(uph)} UPH is ${uphFmt(uph-g)} above ${uphFmt(g)}. The truck used ${hrs1(st.total)} labor hrs; ${uphFmt(g)} UPH allows up to ${hrs1(need)}.</li>`
    :`<li><b>Below standard by ${uphFmt(g-uph)} UPH.</b> ${num(m.units)} units at ${uphFmt(g)} UPH needs ${hrs1(need)} labor hrs or fewer. This truck used ${hrs1(st.total)}, so it was <b>${hrs1(diff)} hrs over</b>.</li>`);
  const steps=STEPS.filter(s=>!s.noUph&&st.by[s.key]>0).sort((x,y)=>st.by[y.key]-st.by[x.key]);
  if(steps.length){const s=steps[0],sh=st.by[s.key]/st.total;
    pts.push(`<li><b>Most time: ${esc(s.name)}</b>, ${hrs1(st.by[s.key])} hrs (${Math.round(sh*100)}% of UPH labor) at ${esc(rateText(s,m,st.by[s.key]))}.${uph<g&&diff>0?` Taking ${hrs1(Math.min(diff,st.by[s.key]))} hrs out of this step alone would reach ${uphFmt(g)}.`:''}</li>`)}
  const sf=staffing(m);
  if(sf){const span=(sf.b-sf.a)/60;
    pts.push(`<li><b>Staffing:</b> work ran ${clock(sf.a)} to ${clock(sf.b)} (${hrs1(span)} hrs). Peak was <b>${sf.peak} ${sf.peak>1?'people':'person'} at ${clock(sf.peakAt)}</b>.${sf.peak>=8?' A big peak can mean crowded aisles; compare with your best trucks.':''}</li>`);
    if(sf.gap>=30)pts.push(`<li><b>Gap:</b> nobody was on the truck for ${fmtDur(sf.gap*6e4)} from ${clock(sf.gapAt)}. Using that time could spread the work and shrink the peak.</li>`);
    if(sf.tail>0&&sf.tail<=Math.max(2,Math.floor(sf.peak/3))&&span>3)pts.push(`<li><b>Slow finish:</b> only ${sf.tail} ${sf.tail>1?'people':'person'} in the last hour. Planning the hardest items earlier, or finishing with a slightly bigger crew, can shorten the tail.</li>`)}
  if(m.arrival&&preArrival(m)>0)pts.push(`<li><b>Before arrival:</b> ${hrs1(preArrival(m))} hrs worked before the truck arrived at ${clock(tmin(m.arrival))} are not counted in UPH.</li>`);
  if(m.completed&&postDone(m)>0)pts.push(`<li><b>After completion:</b> ${hrs1(postDone(m))} hrs worked after the truck was completed at ${clock(tmin(m.completed))} are not counted in UPH.</li>`);
  if(m.arrival&&m.deadline){const a=tmin(m.arrival),win=minsBetween(m.arrival,m.deadline),rows=uphRows(eff(m).labor);
    if(m.completed){const fin=minsBetween(m.arrival,m.completed),over=fin-win;
      pts.push(`<li><b>Deadline:</b> truck arrived ${clock(a)}, deadline ${clock(a+win)}. The truck was completed at ${clock(a+fin)}, ${over>0?`<b>${fmtDur(over*6e4)} past the deadline</b>`:over<0?`${fmtDur(-over*6e4)} before the deadline`:'right at the deadline'}.</li>`)}
    else if(rows.length){const last=Math.max(...rows.map(r=>relTo(a,tmin(r.start))+minsBetween(r.start,r.end))),over=last-win;
      pts.push(`<li><b>Deadline:</b> truck arrived ${clock(a)}, deadline ${clock(a+win)}. The last labor on the truck ended at ${clock(a+last)}, ${over>0?`<b>${fmtDur(over*6e4)} past the deadline</b>`:over<0?`${fmtDur(-over*6e4)} before the deadline`:'right at the deadline'}.</li>`)}
    const hasL=win>LUNCH.ftOver,net=(hasL?win-LUNCH.ft:win)/60,heads=Math.ceil(need/net-1e-9),used=people(m).filter(p=>p.steps.some(k=>!SBY[k].noUph)).length;
    pts.push(`<li><b>Crew for the window:</b> at ${uphFmt(g)} UPH, ${num(m.units)} units needed about <b>${heads} ${heads>1?'people':'person'}</b> working the full ${hrs1(win/60)} hr window. This truck used ${used}.</li>`)}
  if(st.ded>0)pts.push(`<li><b>Lunches:</b> ${hrs1(st.ded)} hrs of unpaid full-time lunches were taken out.</li>`);
  box.hidden=false;
  box.innerHTML=`<div class="ahead"><h3>Truck analysis</h3><span class="sub">${esc(m.ref||'This truck')}${m.date?' · '+fmtDate(m.date):''}</span></div><ul>${pts.join('')}</ul>`;
}
function resetForm(){S.locked=false;S.analyze=false;S.editId=null;S.labor=blankLabor();['#tRef','#tUnits','#tArr','#tDl','#tDone'].forEach(i=>$(i).value='');$('#tDate').value=ymd(Date.now());
  $('#formTitle').textContent='Enter a received truck';$('#saveBtn').textContent='Save truck';renderLabor()}
function loadForm(m){S.analyze=true;S.editId=S.sample?null:m.id;$('#tRef').value=m.ref||'';$('#tDate').value=m.date||'';
  [['#tUnits','units'],['#tArr','arrival'],['#tDl','deadline'],['#tDone','completed']].forEach(([i,k])=>$(i).value=m[k]||'');
  S.labor=Object.fromEntries(STEPS.map(s=>{const rows=[];(m.labor||[]).filter(r=>r.stage===s.key).forEach(r=>{
    if(nm(r))rows.push({name:nm(r),type:r.type==='pt'?'pt':'ft',start:r.start,end:r.end});
    else{const f=ftOf(r),q=ptOf(r);for(let i=0;i<f+q;i++)rows.push({name:'',type:i<f?'ft':'pt',start:r.start,end:r.end})}});
    return[s.key,rows.length?rows:[blankRow()]]}));
  $('#formTitle').textContent=S.editId?`Editing manifest ${m.ref}`:`Viewing sample ${m.ref}`;$('#saveBtn').textContent=S.editId?'Save changes':'Save truck';renderLabor();location.hash='entry';scrollTo(0,0)}
$('#clearForm').addEventListener('click',()=>{const wasEditing=!!S.editId;resetForm();scrollTo(0,0);const r=$('#tRef');if(r)r.focus();toast(wasEditing?'Ready for the next truck. The saved truck is on the Dashboard.':'Form cleared')});
$('#truckForm').addEventListener('submit',async e=>{
  e.preventDefault();if(S.locked){toast('This truck is saved and locked. Click New truck to enter the next one.');return}if(!canWrite())return;const m=formManifest();
  if(!m.ref||!m.date)return;if(!/^\d{6}$/.test(m.ref)){toast('Manifest # must be exactly 6 digits, like 000013.');$('#tRef').focus();return}if(!(m.units>0)){toast('Enter the total units from the manifest.');return}
  const refKey=x=>String(x||'').trim().toLowerCase(),cur=S.editId&&manifests().find(x=>x.id===S.editId);let asNew=false;
  if(cur&&refKey(cur.ref)!==refKey(m.ref)){S.editId=null;asNew=true}
  const dup=manifests().find(x=>x.id!==S.editId&&refKey(x.ref)===refKey(m.ref));
  if(dup){toast(`Manifest ${m.ref} is already saved. Open it from the Dashboard to change it, or check the manifest number.`);return}
  if(!m.labor.length){toast('Add at least one person with a start and end time.');return}
  const ck=personCheck(m,formRows());if(ck&&ck.block){toast(ck.msg);$('#crewCheck').scrollIntoView({block:'center'});return}
  const st=stats(m);
  try{
    if(S.editId){await truckUpdate(S.editId,{...m,updatedAt:Date.now(),updatedBy:myId||null});toast(`Manifest ${m.ref} updated: ${uphFmt(st.uph)} UPH`);S.analyze=true;updateResult();setTimeout(()=>{const a=$('#rAnalysis');if(a&&!a.hidden)a.scrollIntoView({block:'center',behavior:'smooth'})},60);}
    else{S.editId=await truckAdd({...m,createdAt:Date.now(),createdBy:myId||null});S.locked=true;$('#formTitle').textContent=`Manifest ${m.ref} saved and locked`;toast(`Manifest ${m.ref} saved${asNew?' as a new truck':''}: ${uphFmt(st.uph)} UPH`);S.analyze=true;updateResult();setTimeout(()=>{const a=$('#rAnalysis');if(a&&!a.hidden)a.scrollIntoView({block:'center',behavior:'smooth'})},60);}
  }catch(err){writeErr(err)}
});

/* ---------- dashboard ---------- */
function inRange(){return manifests()}
function renderDashboard(){
  const rec=inRange().map(m=>({m,st:stats(m)})).sort((a,b)=>(b.m.date||'').localeCompare(a.m.date||'')||(b.m.createdAt||0)-(a.m.createdAt||0));
  renderChart(rec);
  $('#truckTable').innerHTML=rec.length?`<table><thead><tr><th>Manifest #</th><th>Received</th><th class="n">Units</th>${STEPS.map(s=>`<th class="n">${esc(s.code)}</th>`).join('')}<th class="n">UPH labor hrs</th><th class="n">UPH</th><th class="n">Efficiency</th></tr></thead><tbody>${rec.map(({m,st})=>`<tr><td><b>${esc(m.ref)}</b></td><td style="white-space:nowrap">${m.date?fmtDate(m.date):'—'}</td><td class="n">${m.units?num(m.units):'—'}</td>${STEPS.map(s=>`<td class="n">${hrs1(st.by[s.key])}</td>`).join('')}<td class="n"><b>${hrs1(st.total)}</b></td><td class="n">${uphPill(st.uph)}</td><td class="n">${effPct(st.uph)}</td></tr>`).join('')}</tbody></table>`:emptyDash();
}
document.addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;
  if(b.dataset.open){const m=manifests().find(x=>x.id===b.dataset.open);if(m)loadForm(m)}});
function emptyDash(){return `<div class="empty">No trucks yet. Enter a received truck on the Enter truck tab${S.sample?'':', or preview with sample data'}.</div>`}
function renderChart(rec){
  const all=rec.filter(r=>r.st.uph!=null).sort((x,y)=>(x.m.date||'').localeCompare(y.m.date||'')||(x.m.createdAt||0)-(y.m.createdAt||0));
  const pts=all.slice(-30);
  $('#chartTitle').textContent='UPH by truck';
  $('#chartNote').textContent=`One point per truck, oldest to newest${all.length>30?' (latest 30)':''}. Dashed line = goal of ${uphFmt(S.goal)} UPH.`;
  if(!pts.length){$('#chart').innerHTML=emptyDash();return}
  const W=900,H=300,L=44,R=24,T=30,B=46,MAX=120,y=v=>T+(H-T-B)*(1-Math.min(v,MAX)/MAX);
  const n=pts.length,x=i=>n===1?(L+W-R)/2:L+12+i*((W-R-L-24)/(n-1)),every=Math.ceil(n/12),labelAll=n<=15;
  let s=`<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="UPH by truck, ${n} trucks">`;
  for(let v=0;v<=MAX;v+=20)s+=`<line x1="${L}" x2="${W-R}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)" stroke-width="1"/><text x="${L-8}" y="${y(v)+4}" text-anchor="end" font-size="12" fill="var(--muted)">${v}</text>`;
  s+=`<line x1="${L}" x2="${W-R}" y1="${y(S.goal)}" y2="${y(S.goal)}" stroke="var(--ink)" stroke-width="1.5" stroke-dasharray="6 4"/>`;
  if(n>1)s+=`<polyline fill="none" stroke="var(--series)" stroke-width="2" stroke-linejoin="round" points="${pts.map((p,i)=>x(i)+','+y(p.st.uph)).join(' ')}"/>`;
  pts.forEach((p,i)=>{const u=p.st.uph,cx=x(i),cy=y(u),ok=good(u),over=u>MAX;
    s+=`<circle cx="${cx}" cy="${cy}" r="6" fill="${ok?'var(--good)':'var(--bad)'}" stroke="var(--surface)" stroke-width="2"/>`;
    if(over)s+=`<path d="M${cx-5} ${cy-11} L${cx+5} ${cy-11} L${cx} ${cy-18} Z" fill="var(--ink)"/>`;
    if(labelAll||i===n-1)s+=`<text x="${cx}" y="${cy-(over?22:12)}" text-anchor="middle" font-size="12" font-weight="600" fill="var(--ink)" stroke="var(--surface)" stroke-width="4" stroke-linejoin="round" paint-order="stroke">${uphFmt(u)}</text>`;
    if(i%every===0||i===n-1)s+=`<text x="${cx}" y="${H-B+18}" text-anchor="middle" font-size="11.5" fill="var(--muted)">${esc(p.m.ref)}</text>${p.m.date?`<text x="${cx}" y="${H-B+32}" text-anchor="middle" font-size="10.5" fill="var(--muted)">${new Date(p.m.date+'T12:00').toLocaleDateString([],{month:'short',day:'numeric'})}</text>`:''}`;
    s+=`<circle cx="${cx}" cy="${cy}" r="16" fill="transparent"><title>${esc(p.m.ref)}${p.m.date?' · '+fmtDate(p.m.date):''}: ${uphFmt(u)} UPH (${num(p.m.units||0)} units ÷ ${hrs1(p.st.total)} labor hrs) · ${ok?'at or above':'below'} goal</title></circle>`});
  $('#chart').innerHTML=s+'</svg>';
}

/* ---------- goal ---------- */
function renderGoals(){const ro=!canEdit||S.sample;$('#saveGoal').hidden=ro;$('#gUph').disabled=ro;
  $('#goalNote').textContent='UPH at or above the goal shows green. UPH below the goal shows red.'+(ro?' Only people with edit access to this page can change it.':'');
  if(document.activeElement!==$('#gUph'))$('#gUph').value=S.goal}
$('#goalForm').addEventListener('submit',async e=>{e.preventDefault();if(!canWrite())return;const v=Number($('#gUph').value);
  if(!(v>0)){toast('Enter a UPH goal above 0.');return}
  try{await goalSave(v);toast('UPH goal saved')}catch(err){writeErr(err)}});

/* ---------- sample data (preview only, never saved) ---------- */
const SAMPLE=(()=>{
  let seed=21;const r=()=>(seed=(seed*16807)%2147483647)/2147483647,ri=(a,b)=>a+Math.floor(r()*(b-a+1));
  const t0=new Date();t0.setHours(0,0,0,0);const out=[];let n=0;
  const tm=m=>pad(Math.floor(m/60)%24)+':'+pad(m%60),POOL=['Alex','Sam','Jordan','Taylor','Casey','Riley','Morgan','Jamie','Drew','Avery'];
  for(let d=20;d>=1;d--){if(r()<.25)continue;const k=ri(1,2);for(let j=0;j<k;j++){const base=360+j*240,P=[...POOL].sort(()=>r()-.5),L=[];
    const add=(stage,i,type,s,e)=>L.push({stage,name:P[i],type,start:tm(s),end:tm(e),minutes:e-s});
    const u=base+ri(45,75),b=u+ri(150,210);
    add('breakdown',0,'ft',u,b);add('breakdown',1,'ft',u,b);add('breakdown',2,'pt',u,u+ri(100,150));
    add('validate',3,'ft',u+30,u+30+ri(120,180));
    add('downstock',0,'ft',b,b+ri(120,180));add('downstock',1,'ft',b,b+ri(120,180));
    add('downstock',4,'pt',u+60,u+60+ri(180,240));add('downstock',5,'ft',u+60,u+60+ri(240,330));if(r()<.6)add('downstock',6,'pt',u+90,u+90+ri(150,220));
    out.push({id:'s'+(++n),ref:'SAMPLE '+(600+n),date:ymd(t0.getTime()-d*DAY),units:ri(1500,2700),pallets:ri(16,28),oms:ri(150,400),mvu:ri(100,300),labor:L,createdAt:n})}}
  return out;
})();

/* ---------- wiring ---------- */
/* ---------- plan ---------- */
function renderPlanInputs(){updatePlan()}
function updatePlan(){
  const v=id=>Math.max(0,Number($(id).value)||0),units=v('#pUnits'),uph=v('#pUph'),ft=Math.round(v('#pFt')),pt=Math.round(v('#pPt')),other=v('#pOther');
  const arr=$('#pArr').value,dl=$('#pDl').value,win=arr&&dl?minsBetween(arr,dl)/60:0;
  const fthIn=v('#pFtH'),pthIn=v('#pPtH'),fth=win?Math.min(fthIn,win):fthIn,pth=win?Math.min(pthIn,win):pthIn,capped=!!win&&((ft>0&&fthIn>win)||(pt>0&&pthIn>win));
  const lunch=fth>LUNCH.ftOver/60?LUNCH.ft/60:0,ftNet=Math.max(0,fth-lunch),sched=ft*fth+pt*pth,crewH=ft*ftNet+pt*pth,truckH=Math.max(0,crewH-other);
  const vb=$('#planVerdict'),out=(c,t,a)=>{$('#planCalc').innerHTML=c;$('#planTable').innerHTML=t;$('#planAnalysis').innerHTML=a};
  if(!(units>0)||!(uph>0)||!(truckH>0)){vb.hidden=true;out(crewH>0&&other>=crewH?`The ${hrs1(other)} hrs on picks and other tasks use up all ${hrs1(crewH)} crew hours, so no time is left for the truck.`:'Enter the manifest units, the UPH plan, and at least one full-time or part-time group with hours.','','');return}
  const cap=truckH*uph,need=units/uph,gap=truckH-need,pace=units/truckH,ok=gap>=-0.005;
  vb.hidden=false;vb.className='banner '+(ok?'ok':'bad');
  vb.textContent=ok?`Yes. At ${uphFmt(uph)} UPH this crew covers ${num(cap)} of ${num(units)} units, with ${hrs1(gap)} labor hrs to spare.`
    :`No. At ${uphFmt(uph)} UPH this crew covers ${num(cap)} of ${num(units)} units, about ${num(units-cap)} short. It needs ${hrs1(-gap)} more labor hrs.`;
  out(`${ft} full-time × ${fth} hrs + ${pt} part-time × ${pth} hrs = ${hrs1(sched)} scheduled hrs`+(ft&&lunch?`<br>− ${hrs1(ft*lunch)} hrs unpaid lunches (${ft} × 40 min)`:'')+(other?`<br>− ${hrs1(other)} hrs on picks and other tasks`:'')+`<br>= <b>${hrs1(truckH)} labor hrs on the truck</b><br>${hrs1(truckH)} hrs × ${uphFmt(uph)} UPH = <b>${num(cap)} units</b>`,
    `<table><thead><tr><th></th><th class="n">Each person</th><th class="n">Hours on truck</th><th class="n">Units at ${uphFmt(uph)} UPH</th></tr></thead><tbody>
      ${ft?`<tr><td>Full-time</td><td class="n">${ft} ×</td><td class="n">${hrs1(ftNet)}</td><td class="n">${num(ftNet*uph)} each</td></tr>`:''}
      ${pt?`<tr><td>Part-time</td><td class="n">${pt} ×</td><td class="n">${hrs1(pth)}</td><td class="n">${num(pth*uph)} each</td></tr>`:''}
${other?`<tr><td>Picks and other tasks</td><td></td><td class="n">−${hrs1(other)}</td><td class="n">−${num(other*uph)}</td></tr>`:''}
      <tr><td><b>Crew total on truck</b></td><td class="n">${ft+pt}</td><td class="n"><b>${hrs1(truckH)}</b></td><td class="n"><b>${num(cap)}</b></td></tr>
      <tr><td>Manifest</td><td></td><td class="n">${hrs1(need)} needed</td><td class="n">${num(units)}</td></tr></tbody></table>`,
    planAnalysis({units,uph,ft,fth,ftNet,pt,pth,truckH,need,gap,pace,ok,other,win,arr,dl,capped}));
}
function planAnalysis(p){
  const pts=[],short=-p.gap;
  if(p.win){const tm=s=>+s.slice(0,2)*60+ +s.slice(3),a=tm(p.arr),d=a+Math.round(p.win*60);
    const hasLunch=p.win>LUNCH.ftOver/60,winNet=hasLunch?p.win-LUNCH.ft/60:p.win,needH=p.need+p.other,heads=Math.ceil(needH/winNet-1e-9),have=p.ft+p.pt;
    pts.push(`<li><b>Time window:</b> truck arrives ${clock(a)}, deadline ${clock(d)} = <b>${hrs1(p.win)} hrs</b>. To finish the same day at ${uphFmt(p.uph)} UPH, you need about <b>${heads} ${heads>1?'people':'person'} working the whole window</b> (${hrs1(p.need)} labor hrs on the truck${p.other?` + ${hrs1(p.other)} on other tasks`:''}${hasLunch?', each full-time losing a 40 min lunch':''}).${have>0?` You have ${have} scheduled${have>=heads?'.':`, so ${heads-have} short if everyone works the full window.`}`:''}</li>`);
    if(p.capped)pts.push(`<li><b>Hours capped to the window:</b> hours each were longer than the ${hrs1(p.win)} hr window. Time before the truck arrives can't go to this truck, so only ${hrs1(p.win)} hrs each are counted.</li>`);
  }
  pts.push(`<li><b>Pace needed:</b> ${num(p.units)} units ÷ ${hrs1(p.truckH)} labor hrs = <b>${uphFmt(p.pace)} UPH</b>. ${p.pace<=p.uph?`That's at or under the ${uphFmt(p.uph)} plan, so the crew has room.`:`That's ${uphFmt(p.pace-p.uph)} UPH faster than the ${uphFmt(p.uph)} plan.`}</li>`);
  if(p.ok){
    const spare=p.gap*p.uph;
    pts.push(`<li><b>Spare capacity:</b> about ${num(spare)} more units, or ${hrs1(p.gap)} labor hrs, if the crew holds ${uphFmt(p.uph)} UPH.</li>`);
    if(p.pth>0&&p.gap>=p.pth)pts.push(`<li><b>Room to trim:</b> the truck could still finish with about ${Math.floor(p.gap/p.pth)} fewer part-time (${p.pth} hrs each) at ${uphFmt(p.uph)} UPH. Only trim if the crew really runs at that pace.</li>`);
    else if(p.ftNet>0&&p.gap>=p.ftNet)pts.push(`<li><b>Room to trim:</b> the truck could still finish with about ${Math.floor(p.gap/p.ftNet)} fewer full-time at ${uphFmt(p.uph)} UPH. Only trim if the crew really runs at that pace.</li>`);
    pts.push(`<li><b>Risk:</b> if the crew runs slower than ${uphFmt(p.uph)} UPH, this plan only works down to ${uphFmt(p.pace)} UPH. Below that, units are left over.</li>`);
  }else{
    const opts=[];
    if(p.pth>0){const n=Math.ceil(short/p.pth-1e-9);opts.push(`add <b>${n} part-time</b> at ${p.pth} hrs (${hrs1(n*p.pth)} hrs)`)}
    if(p.ftNet>0){const n=Math.ceil(short/p.ftNet-1e-9);opts.push(`add <b>${n} full-time</b> at ${p.fth} hrs (${hrs1(n*p.ftNet)} hrs after lunch)`)}
    const heads=p.ft+p.pt;if(heads>0)opts.push(`keep everyone about <b>${Math.ceil(short/heads*60)} min longer</b>`);
    opts.push(`raise the pace to <b>${uphFmt(p.pace)} UPH</b>`);
    pts.push(`<li><b>To finish the truck,</b> any one of: ${opts.join('; ')}.</li>`);
    pts.push(`<li><b>Without changes,</b> about ${num(p.units-p.truckH*p.uph)} units would be left at the end of the shift.</li>`);
  }
  if(p.other>0){const lost=p.other*p.uph;pts.push(`<li><b>Picks and other tasks:</b> ${hrs1(p.other)} hrs off the truck is about ${num(lost)} units at ${uphFmt(p.uph)} UPH.${p.ok?'':` Without them, the crew would ${p.gap+p.other>=0?'finish the truck':`still be ${hrs1(-(p.gap+p.other))} hrs short`}.`}</li>`)}
  if(p.ft&&p.fth>5&&p.fth<=5.67)pts.push(`<li><b>Lunch:</b> full-time shifts of ${p.fth} hrs trigger the 40 min unpaid lunch. A shift of 5 hrs or less has no lunch.</li>`);
  return `<h3 style="margin-top:4px">Analysis</h3><ul style="margin:6px 0 0;padding-left:18px;display:flex;flex-direction:column;gap:6px;font-size:14px">${pts.join('')}</ul>`;
}
['pUnits','pUph','pFt','pFtH','pPt','pPtH','pOther'].forEach(i=>$('#'+i).addEventListener('input',updatePlan));
$('#planForm').addEventListener('submit',e=>e.preventDefault());

/* ---------- crew storage: shared storage on claude.ai, this browser everywhere else ---------- */
const LOCAL_CREW='truck-efficiency-crew';
function localCrewLoad(){try{const a=JSON.parse(localStorage.getItem(LOCAL_CREW)||'[]');return Array.isArray(a)?a.filter(p=>p&&p.id&&nm(p)):[]}catch(_){return []}}
function localCrewSave(){try{localStorage.setItem(LOCAL_CREW,JSON.stringify(S.roster));return true}catch(_){return false}}
function crewCanWrite(){if(S.sample){toast('Sample preview is on. Turn it off to change your crew.');return false}return true}
function crewLocalDone(ok){if(!ok){toast('This browser blocked saving. Check that it is not in private browsing.');return false}renderCrew();renderLabor();return true}
async function crewSet(id,data){if(db)return db.doc('roster/'+id).set(data);S.roster=S.roster.filter(p=>p.id!==id).concat({id,...data});if(!crewLocalDone(localCrewSave()))throw {code:'local'}}
async function crewUpdate(id,patch){if(db)return db.doc('roster/'+id).update(patch);S.roster=S.roster.map(p=>p.id===id?{...p,...patch}:p);if(!crewLocalDone(localCrewSave()))throw {code:'local'}}
async function crewDelete(id){if(db)return db.doc('roster/'+id).delete();S.roster=S.roster.filter(p=>p.id!==id);if(!crewLocalDone(localCrewSave()))throw {code:'local'}}
const crewErr=err=>{if(!err||err.code!=='local')writeErr(err)};
/* ---------- crew roster ---------- */
const rosterId=n=>'n_'+normName(n).replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
function rosterAll(){
  if(S.sample){const m={};SAMPLE.forEach(t=>(t.labor||[]).forEach(r=>{if(nm(r))m[normName(r.name)]={name:nm(r),type:r.type==='pt'?'pt':'ft'}}));return Object.values(m).sort((a,b)=>a.name.localeCompare(b.name))}
  return [...S.roster].sort((a,b)=>a.name.localeCompare(b.name))}
const activeRoster=()=>rosterAll();
const rosterType=n=>{const p=rosterAll().find(x=>normName(x.name)===normName(n));return p?p.type:null};
async function saveRosterNames(m){
  if(!db||S.sample)return;const have=new Set(S.roster.map(p=>normName(p.name)));
  for(const p of people(m)){if(have.has(normName(p.name))||p.type==='mixed')continue;have.add(normName(p.name));
    try{await db.doc('roster/'+rosterId(p.name)).set({name:p.name,type:p.type,createdAt:Date.now(),createdBy:myId||null})}catch(_){}}
}
function renderCrew(){
  const all=rosterAll(),ro=S.sample;
  const row=p=>{const ed=S.crewEdit===p.id&&!ro;return `<tr><td>${ed?`<span class="crewedit"><input id="ce-name" maxlength="30" value="${esc(p.name)}" aria-label="Name"><button class="small primary" type="button" data-csave="${esc(p.id)}">Save</button><button class="small" type="button" data-ccancel>Cancel</button></span>`:`<b>${esc(p.name)}</b>`}</td>
    <td><select data-rtype="${esc(p.id||'')}" ${ro?'disabled':''} style="min-width:124px;max-width:150px" aria-label="Type for ${esc(p.name)}"><option value="ft" ${p.type!=='pt'?'selected':''}>Full-time</option><option value="pt" ${p.type==='pt'?'selected':''}>Part-time</option></select></td>
    <td style="white-space:nowrap">${ro||ed?'':`<button class="small" type="button" data-cedit="${esc(p.id)}">Edit name</button> <button class="small danger" type="button" data-rdel="${esc(p.id)}">Remove</button>`}</td></tr>`};
  const head=`<thead><tr><th>Name</th><th>Type</th><th></th></tr></thead>`;
  $('#crewTable').innerHTML=(all.length?`<p class="sub" style="margin:0 0 8px">${all.length} on the crew. ${ro?'':(db?'Saved and shared with everyone using the app.':'Saved in this browser, so it is still here next time you open the app on this device.')+' Remove someone when they leave; past trucks keep their name and hours.'}</p>`:'')+
    (all.length?`<table>${head}<tbody>${all.map(row).join('')}</tbody></table>`:`<div class="empty">No crew yet. Add your team above. Each person is saved as soon as you add them.</div>`);
}
$('#crewForm').addEventListener('submit',async e=>{e.preventDefault();if(!crewCanWrite())return;const n=$('#cName').value.trim();if(!n)return;
  const ex=S.roster.find(p=>normName(p.name)===normName(n));
  if(ex){toast(`${ex.name} is already on your crew.`);return}
  try{await crewSet(rosterId(n),{name:n,type:$('#cType').value,createdAt:Date.now(),createdBy:myId||null});toast(`${n} saved to your crew`);
    $('#cName').value='';$('#cName').focus()}catch(err){crewErr(err)}});
$('#crewTable').addEventListener('change',async e=>{const id=e.target.dataset&&e.target.dataset.rtype;if(!id||!crewCanWrite())return;
  try{await crewUpdate(id,{type:e.target.value});toast('Type saved')}catch(err){crewErr(err)}});
$('#crewTable').addEventListener('click',async e=>{const b=e.target.closest('button');if(!b)return;
  if(b.dataset.cedit){S.crewEdit=b.dataset.cedit;renderCrew();const i=$('#ce-name');if(i){i.focus();i.select()}return}
  if(b.hasAttribute('data-ccancel')){S.crewEdit=null;renderCrew();return}
  if(b.dataset.csave){if(!crewCanWrite())return;const id=b.dataset.csave,n=$('#ce-name').value.trim();if(!n){toast('Enter a name.');return}
    if(S.roster.some(p=>p.id!==id&&normName(p.name)===normName(n))){toast(`${n} is already on the crew list.`);return}
    S.crewEdit=null;try{await crewUpdate(id,{name:n});toast('Name saved. Past trucks keep the name they were saved with.')}catch(err){crewErr(err)}renderCrew();return}
  if(b.dataset.rdel){const id=b.dataset.rdel;arm(b,'Confirm remove',async()=>{if(!crewCanWrite())return;try{await crewDelete(id);toast('Removed from the crew. Past trucks keep their name and hours.')}catch(err){crewErr(err)}})}});

function renderAll(){renderBanner();renderDashboard();renderGoals();updateResult();renderPlanInputs();renderCrew()}
resetForm();route();renderAll();

(async()=>{
  const slow=setTimeout(()=>{if(dbState==='connecting'){dbState='slow';renderBanner()}},10000);
  const use=window.claude&&window.claude.use?n=>window.claude.use(n):async()=>null;
  [db,userCap]=await Promise.all([use('db'),use('user')]);
  if(userCap){try{canEdit=await userCap.canEdit();myId=await userCap.id()}catch(_){}}
  if(!db){clearTimeout(slow);dbState='nodb';canEdit=true;S.manifests=(localLoad(LOCAL_TRUCKS,[])||[]).filter(x=>x&&x.id);{const g=Number(localLoad(LOCAL_GOAL,0));if(g>0)S.goal=g}S.roster=localCrewLoad();S.rosterLoaded=true;renderAll();renderLabor();if(!S.roster.length&&!location.hash)location.hash='crew';return}
  const ok=()=>{clearTimeout(slow);dbState='live'},fail=()=>{clearTimeout(slow);dbState='error';renderBanner()};
  db.collection('manifests').orderBy('date','desc').limit(1000).onSnapshot(s=>{ok();S.manifests=s.docs.map(d=>({id:d.id,...d.data()}));renderAll()},fail);
  db.collection('roster').limit(500).onSnapshot(s=>{ok();S.roster=s.docs.map(d=>({id:d.id,...d.data()})).filter(p=>nm(p));const first=!S.rosterLoaded;S.rosterLoaded=true;renderCrew();renderLabor();if(first&&!S.roster.length&&!location.hash)location.hash='crew'},fail);
  db.doc('settings/goals').onSnapshot(s=>{ok();const g=s.exists&&Number(s.data().uph);S.goal=g>0?g:DEFAULT_GOAL;renderAll()},fail);
})();

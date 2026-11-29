import { boilerSlots, slots, events, minutes, clock, timePattern, israelZone as zone, shabbatDates, reviewChanges, conflictChanges,
  replacementChoices, routineTitle, scheduleScope, shabbatOccurrences, weekDays } from './plan.mjs';
import { latest, runWorkflow, runUrl, validateSnapshot, waitForRun } from './github.mjs';

const $ = id => document.getElementById(id);
const formatTime=new Intl.DateTimeFormat('en-GB',{timeZone:zone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const days=['Friday','Saturday'];
const codes=['FR','SA'];
const key='shabbat-planner-v1';
const tokenKey='shabbat-github-token-v1';
let token='';
try { token=sessionStorage.getItem(tokenKey) || localStorage.getItem(tokenKey) || ''; } catch { /* Storage is optional. */ }
let busy=false;
const runKey='shabbat-active-apply-v1';
let pendingId=readPending();
let submitted=false;
let reviewedPlan;
let reviewedMode='apply';
let approval=false;
let screen='plan';
let resolutionFields=[];
let saved={};
try { saved=JSON.parse(localStorage.getItem(key) || '{}'); } catch { /* Start with a clean editor. */ }
let snapshot;
try {snapshot=validateSnapshot(saved.snapshot);} catch { /* An old cache can be refreshed. */ }
let settings=saved.draftVersion===2?saved.settings:undefined;
let view='draft';
let markers=[null,null];
let forecast=null;
let week;

function element(tag,text,className) {
  const node=document.createElement(tag);
  if(text !== undefined) node.textContent=text;
  if(className) node.className=className;
  return node;
}
function persist() {
  try { localStorage.setItem(key,JSON.stringify({snapshot,settings,draftVersion:2})); } catch { /* The editor works without storage. */ }
}
function displayDay(date) {
  return new Intl.DateTimeFormat('en-GB',{weekday:'long',day:'numeric',month:'short',timeZone:'UTC'}).format(date);
}
function dateKey(date){return date.toISOString().slice(0,10);}
function setWeek(next=false) {
  week=shabbatDates(new Date(),next);
}
function celsius(value) {
  // Older snapshots mixed Fahrenheit values into the Celsius field.
  if(value>=61 && value<=86) return Math.round((value-32)*10/9)/2;
  return typeof value==='number' && value>=16 && value<=30 ? value : 23;
}
function defaults() {
  const seed=snapshot?.defaults ?? {};
  const base={dinner:['18:30','20:00'],overnight:['21:30','08:30'],kiddush:['10:20','11:30'],lunch:['12:00','12:30']};
  const fallback={bedroomOpen:'07:45',bedroomClose:'21:30',mainOpen:'07:45',mainClose:'22:00',couchOn:'07:30',couchOff:'22:00'};
  const draft=Object.fromEntries(slots.map(([id,,kind,day])=>{
    const ac=kind==='ac';
    const source=seed[id] ?? {};
    const start=(id==='dinner' ? base[id][0] : source.time) ?? (ac ? base[id][0] : fallback[id]);
    if (!ac) return [id,{start,day,enabled:false}];
    return [id,{start,end:seed[id+'Off']?.time ?? base[id][1],
      enabled:false,temp:celsius(source.temp),fan:source.fan ?? 60,
      ...(id==='dinner' ? {startOffset:60,endOffset:150} : {})}];
  }));
  draft.boiler=Object.fromEntries(boilerSlots.map((id,i)=>[id,{day:i<2?0:1,start:i<2?'17:00':'07:00',end:i<2?'18:00':'08:00',enabled:false}]));
  return draft;
}
function field(label,node) {
  const wrap=element('label',label);
  wrap.append(node);
  return wrap;
}
function input(id,name,label,type,options={},row=settings[id]) {
  const control=element('input');
  Object.assign(control,{type,...options});
  if(type==='checkbox') control.checked=row[name];
  else control.value=row[name];
  control.addEventListener('input',()=>{
    row[name]=type==='checkbox'?control.checked:type==='number'?control.valueAsNumber:control.value;
    updated();
  });
  return field(label,control);
}
function suggestDinner() {
  const row=settings.dinner;
  if (!markers[0] || !Number.isInteger(row.startOffset) || !Number.isInteger(row.endOffset)) return null;
  const sunset=minutes(markers[0]);
  const start=sunset+row.startOffset;
  const end=sunset+row.endOffset;
  return start>=0 && start<1440 && end>=0 && end<1440 && end>start ? [clock(start),clock(end)] : null;
}
function renderEditor(open) {
  $('ac').replaceChildren();
  $('devices').replaceChildren();
  for (const [id,label,kind] of slots) {
    const ac=kind==='ac';
    const details=element('details',undefined,'row');
    details.open=id===open;
    details.append(element('summary',label));
    const fields=element('div',undefined,'fields');
    const toggle=input(id,'enabled','Enabled ','checkbox');
    toggle.className='wide';
    fields.append(toggle);
    if (!ac) {
      const select=element('select');
      for (const [day,label] of days.entries()) { const option=element('option',label);option.value=day;select.append(option); }
      select.value=settings[id].day;
      select.addEventListener('change',()=>{settings[id].day=Number(select.value);updated();});
      fields.append(field('Day',select));
    }
    fields.append(input(id,'start',ac?'Starts':'Time','time'));
    if(ac) fields.append(input(id,'end','Ends','time'),input(id,'temp','Temperature °C','number',{min:16,max:30,step:0.5}),
      input(id,'fan','Fan % (0 is auto if supported)','number',{min:0,max:100}));
    if(id==='dinner') {
      fields.append(input(id,'startOffset','Start offset from candle lighting (min)','number'),
        input(id,'endOffset','End offset from candle lighting (min)','number'));
      const hint=element('p','','hint wide');hint.id='dinnerSuggestion';
      const button=element('button','Use suggested times');button.type='button';button.id='useDinnerSuggestion';
      button.addEventListener('click',()=>{const suggestion=suggestDinner();if(!suggestion)return;
        [settings.dinner.start,settings.dinner.end]=suggestion;renderEditor('dinner');updated();});
      fields.append(hint,button);
    }
    details.append(fields);
    $(ac?'ac':'devices').append(details);
  }
  $('boiler').replaceChildren();
  for(const [index,id] of boilerSlots.entries()){
    const row=settings.boiler[id];
    const detail=element('details',undefined,'row');
    detail.append(element('summary',`Heating period ${index+1}`));
    const fields=element('div',undefined,'fields');
    const select=element('select');
    days.forEach((day,index)=>{const option=element('option',day);option.value=index;select.append(option);});
    select.value=row.day;
    select.addEventListener('change',()=>{row.day=Number(select.value);updated();});
    const duration=element('select');
    for(const [value,label] of [[0,'Choose duration'],[30,'30 minutes'],[60,'1 hour'],[90,'90 minutes'],[120,'2 hours']]){
      const option=element('option',label);option.value=value;duration.append(option);
    }
    const end=input(id,'end','Ends','time',{},row);
    duration.addEventListener('change',()=>{
      if(!Number(duration.value)||!timePattern.test(row.start))return;
      row.end=clock((minutes(row.start)+Number(duration.value))%1440);
      end.querySelector('input').value=row.end;
      updated();
    });
    fields.append(input(id,'enabled','Enabled','checkbox',{},row),field('Day',select),
      input(id,'start','Starts','time',{},row),end,field('Duration',duration));
    detail.append(fields);
    $('boiler').append(detail);
  }
}
function stat(label,value) {
  const node=element('div',undefined,'stat');
  node.append(element('span',label),element('strong',value));
  return node;
}
function renderContext() {
  $('weekend').replaceChildren(stat('Outdoor now',forecast?.current ? `${Math.round(forecast.current.temperature_2m)}°C`:'Unavailable'));
  week.forEach((date,i)=>{
    const index=forecast?.daily?.time?.indexOf(dateKey(date)) ?? -1;
    const high=forecast?.daily?.temperature_2m_max?.[index];
    const low=forecast?.daily?.temperature_2m_min?.[index];
    $('weekend').append(stat(displayDay(date),Number.isFinite(high)&&Number.isFinite(low)?`${Math.round(high)}° / ${Math.round(low)}°C`:'Forecast unavailable'),
      stat(i?'Havdalah':'Candle lighting',markers[i] ?? 'Unavailable'));
  });
}
function timeline(target,rows,{context=false}={}) {
  target.replaceChildren();
  for (const [day,date] of week.entries()) {
    const relevant=rows.filter(row=>row.day===day).slice();
    if(context && markers[day]) relevant.push({time:markers[day],label:day?'Havdalah':'Candle lighting',marker:true});
    relevant.sort((a,b)=>a.time.localeCompare(b.time));
    target.append(element('h3',displayDay(date)));
    if(!relevant.length){target.append(element('p','No scheduled actions.'));continue;}
    const list=element('ul',undefined,'day');
    for(const row of relevant){
      const item=element('li',undefined,`item ${row.marker?'marker':row.existing?'existing':''}`);
      const label=element('span',row.label);
      if(row.temp!==undefined) label.append(element('small',`${row.temp}°C · fan ${row.fan}%`));
      if(row.position!==undefined) label.append(element('small',`Position ${row.position}%`));
      if(row.existing) label.append(element('small','Existing routine'));
      if(row.disabled) label.append(element('small','Will be disabled'));
      item.append(element('time',row.time),label);list.append(item);
    }
    target.append(list);
  }
}
const shabbatWindow=()=>markers.every(Boolean)?{start:markers[0],end:markers[1]}:null;
const fullDays=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
function dayInputs(values) {
  const wrap=element('div',undefined,'routine-days');
  for(const [i,day] of weekDays.entries()){
    const box=element('input');box.type='checkbox';box.value=day;box.checked=values.includes(day);
    wrap.append(field(fullDays[i],box));
  }
  return wrap;
}
const selectedDays=node=>[...node.querySelectorAll('input:checked')].map(box=>box.value);
function stageReview(request,mode,requireApproval) {
  reviewedPlan=request;
  reviewedMode=mode;
  approval=requireApproval;
  $('confirmConflicts').checked=false;
  $('confirmConflictRow').hidden=!approval;
  $('conflictReview').hidden=!approval && !$('conflictList').childElementCount;
  $('applyStatus').textContent='';
  $('outcomes').replaceChildren();
  submitted=false;
  connectedUi();
  $('review').hidden=false;
  $('reviewTitle').focus();
}
function renderManage() {
  const area=$('manageList');
  area.replaceChildren();
  const window=shabbatWindow();
  if(!snapshot?.routines || !window) {
    area.append(element('p',!window?'Waiting for Shabbat times.':'Refresh Alexa to load its current routines.'));
    return;
  }
  const occurrences=shabbatOccurrences(snapshot.routines,window);
  function card(routine,at) {
    const detail=element('details',undefined,'row');
    detail.append(element('summary',`${at?at+' · ':''}${routine.name} · ${routine.enabled?'Enabled':'Disabled'}`));
    detail.append(element('p',`${scheduleScope(routine,window)} · ${routine.days.map(day=>fullDays[weekDays.indexOf(day)]??day).join(', ')||'Unspecified days'} · ${routine.managed?'Planner-managed':'Existing Alexa routine'}`,'hint'));
    const actionList=element('ul');
    const labels={turnOn:'Turn on',turnOff:'Turn off',setTargetTemperature:'Set temperature',setRangeValue:'Set level'};
    for(const action of routine.actions)actionList.append(element('li',`${action.device} · ${labels[action.type]??action.type}${typeof action.value==='number'?' '+action.value+(action.unit??''):''}`));
    detail.append(actionList);
    const editor=element('div',undefined,'fields');
    const atInput=element('input');atInput.type='time';atInput.value=routine.time??'';
    const recurrence=dayInputs(routine.days);
    const parameters=[];
    if(routine.editable){
      editor.append(field('Scheduled time',atInput),recurrence);
      for(const action of routine.actions.filter(action=>action.parameter)){
        const control=element(action.parameter==='power'?'select':'input');
        if(action.parameter==='power'){
          for(const value of ['turnOn','turnOff']){const option=element('option',labels[value]);option.value=value;control.append(option);}
        } else {
          control.type='number';control.min=action.parameter==='temperature'?16:0;control.max=action.parameter==='temperature'?30:100;
          control.step=action.parameter==='temperature'?'0.5':'1';
        }
        control.value=action.value;
        parameters.push([action,control]);
        editor.append(field(`${action.device} ${action.parameter}`,control));
      }
      detail.append(editor);
    } else detail.append(element('p','This trigger is read-only. Use Alexa for schedule edits.','hint'));
    const controls=element('div',undefined,'buttons');
    const add=(change,label)=>{
      const button=element('button',label);button.type='button';
      button.addEventListener('click',()=>{
        const edit=change==='edit'?{time:atInput.value,days:selectedDays(recurrence),parameters:Object.fromEntries(parameters
          .map(([action,input])=>[action,action.parameter==='power'?input.value:input.valueAsNumber])
          .filter(([action,value])=>value!==action.value).map(([action,value])=>[action.index,value]))}:{};
        if(change==='edit' && (!timePattern.test(edit.time)||!edit.days.length)){$('manageStatus').textContent='Choose a valid time and at least one day.';return;}
        $('manageStatus').textContent='';
        $('reviewList').replaceChildren(element('p',`${label} · ${routine.name}`));
        if(scheduleScope(routine,window)!=='Shabbat-only' || (edit.days && scheduleScope({...routine,...edit},window)!=='Shabbat-only')){
          $('reviewList').append(element('p','This change can affect occurrences outside Shabbat.'));
        }
        if(edit.time)$('reviewList').append(element('p',`New schedule · ${edit.time}, ${edit.days.map(day=>fullDays[weekDays.indexOf(day)]).join(', ')}`));
        $('conflictList').replaceChildren();
        $('confirmConflictRow').lastChild.textContent=change==='delete'?' I confirm deleting this routine':' I confirm this change';
        resolutionFields=[];
        stageReview({version:3,revision:snapshot.revision,id:routine.id,change,...edit},'manage',true);
      });
      controls.append(button);
    };
    if(routine.editable)add('edit','Review edit');
    add(routine.enabled?'disable':'enable',routine.enabled?'Disable':'Enable');
    add('delete','Delete');
    detail.append(controls);
    return detail;
  }
  for(const [day,date] of week.entries()){
    area.append(element('h3',displayDay(date)));
    const rows=occurrences.filter(r=>r.day===day);
    if(!rows.length)area.append(element('p','No routine occurrences.'));
    for(const row of rows)area.append(card(row,row.at));
  }
  const unresolved=snapshot.routines.filter(r=>!occurrences.some(row=>row.id===r.id) && r.days.some(day=>['FR','SA'].includes(day)) &&
    (!r.time || scheduleScope(r,window)==='uncertain'));
  if(unresolved.length){
    const section=element('details',undefined,'row');section.append(element('summary','Routines with timing that needs review'));
    for(const r of unresolved)section.append(card(r));
    area.append(section);
  }
}
function modernReview(draft,window) {
  const choices=replacementChoices(draft,snapshot.routines,snapshot.conflictRoutines,window);
  const grouped=new Map([['Create',[]],['Update',[]],['Delete',[]],['Disable',[]],['Everyday or multi-day routines affected',[]],['Unchanged',[]]]);
  const excluded=new Set(choices.map(row=>row.id));
  const chosen=new Set(draft.filter(row=>row.enabled).map(row=>row.key));
  const unchanged=new Map(shabbatOccurrences(snapshot.routines,window)
    .filter(row=>!excluded.has(row.id) && !chosen.has(row.key)).map(row=>[row.id,row.name]));
  grouped.get('Unchanged').push(...unchanged.values());
  for(const event of draft.filter(row=>row.enabled)){
    const existing=snapshot.current.find(row=>row.key===event.key);
    const unchanged=existing?.name===routineTitle(event) && existing.enabled && existing.time===event.time &&
      existing.days.join(',')===codes[event.day] && (event.temp===undefined || (existing.temp===event.temp && existing.fan===event.fan));
    grouped.get(unchanged?'Unchanged':existing?'Update':'Create').push(routineTitle(event));
  }
  resolutionFields=[];
  $('conflictList').replaceChildren(...choices.map(row=>{
    const item=element('li');
    if(row.change==='review'){
      item.textContent=`Check in Alexa · ${row.name}`;
      grouped.get('Unchanged').push(row.name);
      return item;
    }
    const scope=row.scope==='Shabbat-only'?'Shabbat only':'May affect occurrences outside Shabbat';
    const select=element('select');
    const options=[['keep','Keep unchanged'],['disable','Disable all occurrences'],
      ...(row.change==='trim'?[['trim',`Exclude ${row.remove.join(' / ')} only`]]:[]),
      ...(row.editable&&!row.managed?[['edit','Edit recurring time and days']]:[]),['delete','Delete entire routine']];
    for(const [value,label] of options){const option=element('option',label);option.value=value;select.append(option);}
    select.value=row.obsolete?'delete':'keep';
    const actual=snapshot.routines.find(item=>item.id===row.id);
    const extra=element('div');
    extra.hidden=true;
    const input=element('input');input.type='time';input.value=row.time??'';
    const days=dayInputs(actual?.days??[]);
    extra.append(field('New time',input),days,element('p','This edits the entire recurring schedule.','hint'));
    item.append(field(`${row.name} · ${scope}`,select),extra);
    resolutionFields.push({row,select,input,days});
    select.addEventListener('change',()=>{extra.hidden=select.value!=='edit';renderGroups();});
    return item;
  }));
  function renderGroups(){
    const resolved=new Map([...grouped].map(([label,rows])=>[label,[...rows]]));
    for(const {row,select} of resolutionFields){
      const verb=select.value;
      resolved.get(({keep:'Unchanged',delete:'Delete',disable:'Disable',trim:'Update',edit:'Update'})[verb]).push(row.name);
      if(verb!=='keep' && row.scope!=='Shabbat-only' && !row.managed)resolved.get('Everyday or multi-day routines affected').push(row.name);
    }
    $('reviewList').replaceChildren(...[...resolved].flatMap(([label,rows])=>{
      const list=element('ul');list.append(...rows.map(row=>element('li',row)));
      return [element('h3',label),rows.length?list:element('p','None','hint')];
    }));
    $('confirmConflicts').checked=false;
    connectedUi();
  }
  $('confirmConflictRow').lastChild.textContent=' I confirm this replacement and the selected routine changes';
  stageReview({version:3,revision:snapshot.revision,settings:structuredClone(settings),window},'apply',true);
  renderGroups();
}
const scheduled = (rows,existing=false) => rows.flatMap(row=>row.enabled && timePattern.test(row.time)
  ? codes.flatMap((day,i)=>row.days?.includes(day) ? [{...row,day:i,label:slots.flatMap(([id,label,kind])=>
      kind==='ac'?[[id+'On',label+' AC on'],[id+'Off',label+' AC off']]:[[id,label]]).find(([id])=>id===row.key)?.[1] ?? row.name,existing}] : [])
  : []);
function render() {
  const shared=scheduled(snapshot?.shared ?? [],true);
  let draft=[];
  try{draft=events(settings);$('validation').textContent='';}catch(error){$('validation').textContent=error.message;}
  const current=scheduled(snapshot?.current ?? []);
  timeline($('timeline'),[...(view==='draft'?draft.filter(r=>r.enabled):current),...shared],{context:true});
  if(shared.length && view==='draft') $('timeline').append(element('p','Existing routines can still run during the proposed schedule. Review any conflicts in Alexa.','hint'));
  const suggestion=suggestDinner();
  $('dinnerSuggestion').textContent=suggestion?`This week’s suggestion · ${suggestion.join('–')}`:'Dinner suggestion unavailable. Check candle lighting and the offsets.';
  $('useDinnerSuggestion').disabled=!suggestion;
  const long=Object.values(settings.boiler).some(row=>row.enabled && timePattern.test(row.start) && timePattern.test(row.end) &&
    (minutes(row.end)-minutes(row.start)+1440)%1440>90);
  $('boilerWarning').textContent=long?'This draft includes a Dud period longer than 90 minutes. Verify the OFF time.':'';
  if(screen==='manage')renderManage();
}
function updated() { reviewedPlan=undefined;$('review').hidden=true;persist();render(); }
function connection(message) {
  $('connection').textContent=message ?? (snapshot ? 'Last read from Alexa · '+new Date(snapshot.fetchedAt).toLocaleString('en-IL',{timeZone:zone}) : 'Connect GitHub to load your current Alexa schedule.');
}
function loadSnapshot(data) {
  validateSnapshot(data);
  if(snapshot && Date.parse(data.fetchedAt)<Date.parse(snapshot.fetchedAt)) return false;
  const initial=!snapshot;
  const changed=snapshot?.revision!==data.revision;
  snapshot=data;
  if(initial) { settings=defaults();renderEditor(); }
  connection();
  persist();
  render();
  return changed;
}
function connectedUi() {
  $('connectToggle').textContent=token?'GitHub connection':'Connect GitHub';
  $('refresh').hidden=!token;
  $('disconnect').hidden=!token;
  $('refresh').disabled=busy;
  $('disconnect').disabled=busy;
  $('connectPanel').querySelector('[type=submit]').disabled=busy;
  $('applyAlexa').textContent=token?'Apply to Alexa':'Connect GitHub to apply';
  $('applyAlexa').disabled=busy || submitted || Boolean(pendingId) || !reviewedPlan || (approval && !$('confirmConflicts').checked);
  $('cancelReview').disabled=busy;
  $('resume').hidden=!token || !pendingId || busy;
}
function toggleConnect(show) {
  $('connectPanel').hidden=!show;
  $('connectToggle').setAttribute('aria-expanded',String(show));
  if(show) $('githubToken').focus();
}
function saveToken(value,remember=false) {
  token=value;
  try {
    sessionStorage.removeItem(tokenKey);
    localStorage.removeItem(tokenKey);
    if(value) (remember ? localStorage : sessionStorage).setItem(tokenKey,value);
  } catch { /* Keep the current connection in memory. */ }
}
function readPending() {
  try {
    const id=Number(localStorage.getItem(runKey));
    return Number.isSafeInteger(id) && id>0?id:null;
  } catch {return null;}
}
function setPending(id) {
  pendingId=id;
  try {if(id) localStorage.setItem(runKey,String(id));else localStorage.removeItem(runKey);}
  catch { /* This tab can still monitor the request. */ }
}
function showRun(id) {
  $('runLink').href=runUrl(id);
  $('runLink').hidden=false;
}
function showOutcome(result) {
  setPending(null);
  if(result.snapshot) loadSnapshot(result.snapshot);
  const count=result.verified.length;
  $('applyStatus').textContent=result.error ? `${count} confirmed. ${result.error}` :
    count ? `Alexa confirmed ${count} change${count===1?'':'s'}.` : 'Alexa confirmed no changes were needed.';
  const labels={confirmed:'Confirmed',failed:'Failed',unconfirmed:'Unconfirmed',not_attempted:'Not attempted'};
  $('outcomes').replaceChildren(...(result.operations??[]).map(item=>element('li',`${labels[item.status]} · ${item.label}${item.message?' — '+item.message:''}`)));
  if(result.snapshot) {
    view='current';
    for(const tab of document.querySelectorAll('[data-view]')) tab.setAttribute('aria-pressed',String(tab.dataset.view==='current'));
    render();
  }
}
async function resume() {
  if(!token || busy || !pendingId) return;
  const id=pendingId;
  busy=true;submitted=true;connectedUi();
  showRun(id);
  $('review').hidden=false;
  $('applyStatus').textContent='Checking the existing GitHub run…';
  try {showOutcome(await waitForRun(token,id));}
  catch(error) { $('applyStatus').textContent=error.message; }
  finally {busy=false;connectedUi();}
}
async function refreshAlexa({live=false}={}) {
  if(!token || busy) return;
  busy=true;connectedUi();
  $('githubStatus').textContent='Loading your Alexa schedule…';
  try {
    const data=live ? null : await latest(token);
    if(data && loadSnapshot(data)) {reviewedPlan=undefined;$('review').hidden=true;}
    if(live || !data?.conflictRoutines) {
      const result=await runWorkflow(token,'snapshot',null,()=>{ $('githubStatus').textContent='Reading Alexa through GitHub Actions…'; });
      if(result.error) throw Error(result.error);
      if(loadSnapshot(result.snapshot)) {reviewedPlan=undefined;$('review').hidden=true;}
    }
    $('githubStatus').textContent='GitHub connected.';
  } catch(error) { $('githubStatus').textContent=error.message; }
  finally {busy=false;connectedUi();}
}
$('connectToggle').addEventListener('click',()=>toggleConnect($('connectPanel').hidden));
$('connectPanel').addEventListener('submit',event=>{
  event.preventDefault();
  if(busy) return;
  const value=$('githubToken').value.trim();
  if(!/^github_pat_[A-Za-z0-9_]+$/.test(value)) {
    $('githubStatus').textContent='Enter a fine-grained GitHub token that starts with github_pat_.';
    return;
  }
  saveToken(value,$('remember').checked);
  $('githubToken').value='';
  toggleConnect(false);
  if(pendingId) resume();else refreshAlexa();
});
$('disconnect').addEventListener('click',()=>{
  saveToken('');
  toggleConnect(false);
  $('githubStatus').textContent='GitHub disconnected.';
  connectedUi();
});
$('refresh').addEventListener('click',()=>refreshAlexa({live:true}));
$('resume').addEventListener('click',resume);
$('confirmConflicts').addEventListener('change',connectedUi);
$('cancelReview').addEventListener('click',()=>{reviewedPlan=undefined;$('review').hidden=true;connectedUi();});
$('newDraft').addEventListener('click',()=>{settings=defaults();view='draft';renderEditor();updated();});
for(const button of document.querySelectorAll('[data-mode]'))button.addEventListener('click',()=>{
  screen=button.dataset.mode;
  $('planScreen').hidden=screen!=='plan';$('manageScreen').hidden=screen!=='manage';
  for(const tab of document.querySelectorAll('[data-mode]'))tab.setAttribute('aria-pressed',String(tab===button));
  if(!busy){reviewedPlan=undefined;$('review').hidden=true;connectedUi();}
  render();
  if(screen==='manage' && token && !snapshot?.routines)refreshAlexa({live:true});
});
window.addEventListener('storage',event=>{
  if(event.key===runKey){pendingId=readPending();connectedUi();}
  if(event.key===key && event.newValue){
    try {
      const data=validateSnapshot(JSON.parse(event.newValue).snapshot);
      if(!snapshot || Date.parse(data.fetchedAt)>Date.parse(snapshot.fetchedAt)){
        snapshot=data;
        reviewedPlan=undefined;
        $('review').hidden=true;
        connection();
        render();
      }
    } catch { /* Ignore invalid or missing snapshots from other tabs. */ }
  }
});
for(const button of document.querySelectorAll('[data-view]')) button.addEventListener('click',()=>{
  view=button.dataset.view;
  for(const other of document.querySelectorAll('[data-view]')) other.setAttribute('aria-pressed',String(other===button));
  render();
});
$('editor').addEventListener('submit',event=>{
  event.preventDefault();
  try{
    const draft=events(settings);
    if(!snapshot){if(!token)toggleConnect(true);throw Error('Load the current Alexa schedule before preparing Apply.');}
    if(!snapshot.conflictRoutines) {
      refreshAlexa({live:true});
      throw Error('Wait for Alexa to refresh, then review your changes again.');
    }
    if(snapshot.routines){
      const window=shabbatWindow();
      if(!window)throw Error('Wait for candle lighting and Havdalah times before reviewing a replacement.');
      modernReview(draft,window);
      return;
    }
    const candidates=reviewChanges(draft,snapshot.current,snapshot.defaults);
    if(candidates.length) timeline($('reviewList'),candidates);
    else $('reviewList').replaceChildren(element('p','No schedule changes in this preview.'));
    const conflicts=conflictChanges(draft,snapshot.conflictRoutines);
    const conflictIds=conflicts.filter(row=>row.change!=='review').map(row=>row.id);
    $('conflictList').replaceChildren(...conflicts.map(row=>element('li',row.change==='review'
      ? `Check in Alexa · ${row.name} uses a trigger or action the planner cannot safely change.`
      : row.change==='delete' ? `Delete routine · ${row.name}`
      : `Remove ${row.remove.map(day=>day==='FR'?'Friday':'Saturday').join(' and ')} only · ${row.name}`)));
    $('confirmConflictRow').lastChild.textContent=' I approve the listed routine removals';
    if(boilerSlots.some(id=>settings.boiler[id].enabled))throw Error('Refresh Alexa before scheduling Dud.');
    resolutionFields=[];
    stageReview({version:2,revision:snapshot.revision,settings:structuredClone(settings),conflictIds},'apply',conflictIds.length>0);
  }catch(error){$('validation').textContent=error.message;}
});
$('applyAlexa').addEventListener('click',async()=>{
  if(!token){toggleConnect(true);return;}
  if(busy || submitted || pendingId || !reviewedPlan) return;
  if(approval && !$('confirmConflicts').checked) return;
  const request={...reviewedPlan,confirm:true};
  if(reviewedMode==='apply' && request.version===3){
    request.resolutions=resolutionFields.map(({row,select,input,days})=>({id:row.id,change:select.value,confirm:select.value==='delete',
      ...(select.value==='edit'?{time:input.value,days:selectedDays(days)}:{})}));
    if(request.resolutions.some(row=>row.change==='edit'&&(!timePattern.test(row.time)||!row.days.length))){
      $('applyStatus').textContent='Choose a valid new time and days for each conflict edit.';return;
    }
  }
  busy=true;connectedUi();
  $('applyStatus').textContent='Sending the reviewed schedule to GitHub…';
  $('runLink').hidden=true;
  const plan=JSON.stringify(request);
  const mode=reviewedMode;
  const initiate=async ()=>{
    const existing=readPending();
    if(existing) {
      pendingId=existing;
      showRun(existing);
      throw Error('An Apply is already running. Use Check Apply status to resume it.');
    }
    return runWorkflow(token,mode,plan,id=>{
      setPending(id);
      submitted=true;
      showRun(id);
      $('applyStatus').textContent='Waiting for Alexa to confirm the changes… GitHub shows any retry delays.';
    });
  };
  try {
    const result=navigator.locks ? await navigator.locks.request(runKey,{ifAvailable:true},lock=>{
      if(!lock) throw Error('Another tab is already applying a schedule.');
      return initiate();
    }) : await initiate();
    showOutcome(result);
    $('review').hidden=false;
  } catch(error) { $('applyStatus').textContent=error.message; }
  finally {busy=false;connectedUi();}
});

async function get(url) {
  const response=await fetch(url,{signal:AbortSignal.timeout(8000)});
  if(!response.ok) throw Error('Source unavailable');
  return response.json();
}
async function shabbatTimes() {
  const year=week[0].getUTCFullYear();
  const url='https://www.hebcal.com/hebcal?v=1&cfg=json&geo=geoname&geonameid=293842&c=on&b=18&m=50&M=off&i=on';
  const batches=await Promise.all([...new Set([year,week[1].getUTCFullYear()])].map(y=>get(url+'&year='+y)));
  const items=batches.flatMap(data=>data.items ?? []);
  const entries=week.map((date,i)=>items.find(item=>item.category===(i?'havdalah':'candles')&&item.date.startsWith(dateKey(date))));
  if(new Date()>=new Date(entries[1]?.date) && new Date().getTime() < week[1].getTime()+24*3600000) {
    setWeek(true);
    return shabbatTimes();
  }
  markers=entries.map(item=>item ? formatTime.format(new Date(item.date)):null);
}
setWeek();
settings=settings ?? defaults();
settings.boiler??=defaults().boiler;
for (const [id,,kind] of slots) if(kind==='ac' && settings[id]) settings[id].temp=celsius(settings[id].temp);
connection();renderEditor();renderContext();render();connectedUi();
if(token) {if(pendingId) resume();else refreshAlexa();}
shabbatTimes().then(()=>{renderContext();render();}).catch(()=>{});
get('https://api.open-meteo.com/v1/forecast?latitude=31.61&longitude=34.77&current=temperature_2m&daily=temperature_2m_max,temperature_2m_min&timezone=Asia%2FJerusalem&forecast_days=9&past_days=1')
  .then(data=>{forecast=data;renderContext();}).catch(()=>{});

export const slots = [
  ['dinner','Friday dinner','ac',0,0], ['overnight','Overnight','ac',0,1],
  ['kiddush','Kiddush','ac',1,1], ['lunch','Lunch','ac',1,1],
  ['bedroomOpen','Bedroom blinds open','device',1], ['bedroomClose','Bedroom blinds close','device',0],
  ['mainOpen','Main blinds open','device',1], ['mainClose','Main blinds close','device',0],
  ['couchOn','Couch on','device',1], ['couchOff','Couch off','device',0],
];
export const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
export const minutes = time => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
export const clock = value => `${String(Math.floor(value / 60)).padStart(2,'0')}:${String(value % 60).padStart(2,'0')}`;
export const israelZone='Asia/Jerusalem';
export const weekDays=['SU','MO','TU','WE','TH','FR','SA'];
export const boilerSlots=['dud1','dud2','dud3','dud4'];
export const routineKeys=[...slots.flatMap(([key,,kind])=>kind==='ac'?[key+'On',key+'Off']:[key]),
  ...boilerSlots.flatMap(key=>[key+'On',key+'Off'])];
export const paired = key => /^(dinner|overnight|kiddush|lunch|dud[1-4])(On|Off)$/.test(key);
export const boiler = key => /^dud[1-4](On|Off)$/.test(key);

const shortNames=['Dinner','Overnight','Kiddush','Lunch'];
export function routineTitle(event) {
  const code=routineKeys.indexOf(event.key)+1;
  if(!code)throw Error('Unknown planner routine');
  const group=event.key.replace(/(On|Off|Open|Close)$/,'');
  const verb=event.key.slice(group.length).toUpperCase();
  const day=event.day===0?'Fri':'Sat';
  const slot=slots.findIndex(([id])=>id===group);
  const description=boiler(event.key)?'Dud '+verb+' '+group.at(-1):paired(event.key)?'AC '+verb+' | '+shortNames[slot]:
    ({bedroom:'Bed blinds',main:'Main blinds',couch:'Couch'}[group]+' '+verb);
  return `Shabbat | ${day} ${event.time} | ${description} [P${code}]`;
}
export function titledKey(name) {
  const match=/^Shabbat \| (Fri|Sat) (\d\d:\d\d) \| .+ \[P(\d+)\]$/.exec(name);
  if(!match||!timePattern.test(match[2]))return undefined;
  const key=routineKeys[Number(match[3])-1];
  return key && routineTitle({key,day:match[1]==='Fri'?0:1,time:match[2]})===name?key:undefined;
}
export const isShabbatTime=(day,at,window)=>timePattern.test(at) && Boolean(window) &&
  ((day==='FR' && at>=window.start) || (day==='SA' && at<=window.end));
export function scheduleScope(routine,window) {
  if(!routine.days?.length || !window || (!routine.weekly && routine.solar!=='sunset'))return 'uncertain';
  const fixed=routine.times?.length?routine.times:[routine.time].filter(Boolean);
  const solar=routine.solar==='sunset';
  if(!solar&&!fixed.length)return 'uncertain';
  const tests=routine.days.flatMap(day=>solar?['FR','SA'].includes(day)?
    [isShabbatTime(day,sunsetTime(day,routine,window),window)]:[false]:fixed.map(at=>isShabbatTime(day,at,window)));
  const hits=tests.filter(Boolean).length;
  return hits===tests.length?'Shabbat-only':hits?routine.days.length===7?'Every day':'Shabbat and other days':'Outside Shabbat';
}
const sunsetTime=(day,routine,window)=>clock((minutes(day==='FR'?window.start:window.end)+(day==='FR'?18:-50)+(routine.offset??0)+1440)%1440);
export function shabbatOccurrences(routines,window) {
  return routines.flatMap(routine=>['FR','SA'].flatMap((day,index)=>routine.days?.includes(day)&&(routine.weekly||routine.solar==='sunset')
    ? (routine.solar==='sunset' && window ? [sunsetTime(day,routine,window)]
      :routine.times?.length?routine.times:[routine.time]).filter(at=>isShabbatTime(day,at,window))
      .map(at=>({...routine,at,day:index,scope:scheduleScope(routine,window)})):[]))
    .sort((a,b)=>a.day-b.day || a.at.localeCompare(b.at) || a.name.localeCompare(b.name));
}
const localDate=new Intl.DateTimeFormat('en-CA',{timeZone:israelZone,year:'numeric',month:'2-digit',day:'2-digit'});
export function shabbatDates(now,next=false) {
  const parts=Object.fromEntries(localDate.formatToParts(now).map(part=>[part.type,part.value]));
  const friday=new Date(Date.UTC(Number(parts.year),Number(parts.month)-1,Number(parts.day),12));
  const day=friday.getUTCDay();
  friday.setUTCDate(friday.getUTCDate()+(day===6?-1:(5-day+7)%7)+(next?7:0));
  const saturday=new Date(friday);
  saturday.setUTCDate(saturday.getUTCDate()+1);
  return [friday,saturday];
}

export function reviewChanges(draft,current,defaults) {
  return draft.flatMap(event=>{
    const previous=current.find(row=>row.key===event.key);
    if(!event.enabled && !previous?.enabled) return [];
    if(event.enabled && previous?.enabled && previous.name==='Shabbat Planner - '+event.key &&
      previous.days.join(',')===(event.day===0?'FR':'SA') && previous.time===event.time &&
      previous.timezone===israelZone && previous.weekly===true &&
      (event.temp===undefined || (previous.temp===event.temp && previous.fan===event.fan))) return [];
    const previousTime=!event.enabled && previous?.time;
    return [{...event,disabled:!event.enabled,position:defaults[event.key]?.position,
      ...(previousTime?{time:previous.time,day:previous.days.includes('SA')?1:0}:{})}];
  });
}

export function conflictChanges(draft,routines,window) {
  const enabled=draft.filter(event=>event.enabled);
  const days=['FR','SA'];
  const point=(day,time)=>day*1440+minutes(time);
  return routines.flatMap(routine=>{
    const relevant=enabled.filter(event=>routine.actions.some(action=>{
      if(action.group==='ac') return event.temp!==undefined;
      if(action.group==='dud') return boiler(event.key) && event.key.endsWith('On');
      return event.key.startsWith(action.group);
    }));
    if(!relevant.length) return [];
    if(!routine.editable) return [{...routine,change:'review'}];
    const remove=routine.days.filter(day=>{
      const index=days.indexOf(day);
      if(index<0 || (window && !isShabbatTime(day,routine.time,window))) return false;
      return relevant.some(event=>{
        if(routine.actions.some(action=>['ac','dud'].includes(action.group))) {
          const end=draft.find(end=>end.key===event.key.replace(/On$/,'Off'));
          const at=point(index,routine.time);
          return at>=point(event.day,event.time) && at<=point(end.day,end.time);
        }
        const verb=event.key.match(/(Open|Close|On|Off)$/)?.[0].toLowerCase();
        return event.day===index && (routine.actions.some(action=>action.verb===verb) || event.time<=routine.time);
      });
    });
    if(!remove.length) return [];
    const keep=routine.days.filter(day=>!remove.includes(day));
    if(keep.length && routine.canTrim===false) return [{...routine,change:'review'}];
    return [{...routine,change:keep.length?'trim':'delete',remove,keep}];
  }).sort((a,b)=>a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

export function replacementChoices(draft,routines,conflicts,window) {
  const chosen=new Set(draft.filter(event=>event.enabled).map(event=>event.key));
  const map=new Map();
  for(const routine of routines) {
    const scope=scheduleScope(routine,window);
    if((routine.managed && !chosen.has(routine.key)) || (!routine.managed && routine.safeReplace && scope==='Shabbat-only')) {
      map.set(routine.id,{...routine,scope,change:'delete',obsolete:true});
    }
  }
  for(const conflict of conflictChanges(draft,conflicts,window)) {
    if(!map.has(conflict.id))map.set(conflict.id,{...conflict,scope:scheduleScope(routines.find(row=>row.id===conflict.id)??conflict,window)});
  }
  return [...map.values()];
}

export function events(settings) {
  if(!settings || typeof settings!=='object' || Array.isArray(settings) ||
    Object.keys(settings).some(key=>key!=='boiler' && !slots.some(slot=>slot[0]===key))) throw Error('Schedule contains an unsupported device or period');
  const output = [];
  const periods = [];
  for (const [key,label,kind,first,last] of slots) {
    const row = settings?.[key];
    if (!row || typeof row.enabled !== 'boolean') throw Error(`Missing setting for ${label}`);
    const ac = kind === 'ac';
    const fields=ac?['enabled','start','end','temp','fan',...(key==='dinner'?['startOffset','endOffset']:[])]:['enabled','start','day'];
    if(Object.keys(row).some(field=>!fields.includes(field))) throw Error(`Unsupported setting for ${label}`);
    const day = ac ? first : row.day;
    if (!ac && day !== 0 && day !== 1) throw Error(`Choose a day for ${label}`);
    if (typeof row.start!=='string' || !timePattern.test(row.start) ||
      (ac && (typeof row.end!=='string' || !timePattern.test(row.end)))) throw Error(`Enter valid times for ${label}`);
    if (ac && (typeof row.temp !== 'number' || !Number.isInteger(row.temp*2) || row.temp < 16 || row.temp > 30 ||
        !Number.isInteger(row.fan) || row.fan < 0 || row.fan > 100)) throw Error(`Check the temperature and fan for ${label}`);
    output.push({key: ac ? key+'On' : key,label: ac ? label+' AC on' : label,day,time:row.start,enabled:row.enabled,...(ac ? {temp:row.temp,fan:row.fan} : {})});
    if (ac) {
      output.push({key:key+'Off',label:label+' AC off',day:last,time:row.end,enabled:row.enabled});
      if (row.enabled) {
        const start = day * 1440 + minutes(row.start);
        const end = last * 1440 + minutes(row.end);
        if (end <= start) throw Error(`${label} must end after it starts`);
        periods.push({start,end,label});
      }
    }
  }
  periods.sort((a,b) => a.start-b.start);
  for (let i=1; i<periods.length; i++) {
    if (periods[i].start <= periods[i-1].end) throw Error(`${periods[i-1].label} and ${periods[i].label} overlap or touch. Leave at least one minute between periods.`);
  }
  const heat=settings.boiler??{};
  if(typeof heat!=='object' || Array.isArray(heat) || Object.keys(heat).some(key=>!boilerSlots.includes(key))) throw Error('Unsupported Dud period');
  const heating=[];
  for(const [key,row] of Object.entries(heat)){
    if(!row || typeof row.enabled!=='boolean' || ![0,1].includes(row.day) ||
      typeof row.start!=='string' || typeof row.end!=='string' || !timePattern.test(row.start) || !timePattern.test(row.end)) {
      throw Error('Choose valid Dud start and end times.');
    }
    const start=row.day*1440+minutes(row.start);
    const endDay=row.day+(row.end<row.start?1:0);
    const end=endDay*1440+minutes(row.end);
    if(row.enabled && (end<=start || endDay>1)) throw Error('Dud heating must end after it starts, by Saturday night.');
    if(row.enabled && end-start>180) throw Error('Dud heating is limited to three hours per period.');
    if(row.enabled)heating.push({start,end});
    output.push({key:key+'On',label:'Dud ON '+key.at(-1),day:row.day,time:row.start,enabled:row.enabled},
      {key:key+'Off',label:'Dud OFF '+key.at(-1),day:Math.min(endDay,1),time:row.end,enabled:row.enabled});
  }
  heating.sort((a,b)=>a.start-b.start);
  if(heating.some((period,i)=>i>0 && period.start<=heating[i-1].end))throw Error('Dud heating periods overlap or touch.');
  return output.sort((a,b) => a.day-b.day || a.time.localeCompare(b.time));
}

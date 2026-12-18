import { dateOf, durationLabel, durations, statusLabels, type License } from './licenses';
export type Incoming = {
  key:string; days?:number; hours?:number; permanent?:boolean; fixed?:boolean; activated?:number; expires?:number;
  max_devices?:number; unbinds?:number; note?:string;
};

function readCsv(text:string) {
  const rows:string[][] = [[]];
  let field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (quoted && text[i+1] === '"') { field += '"'; i++; }
      else {
        if (quoted ? i+1<text.length && !',\n'.includes(text[i+1]) : field!=='') throw 'CSV 引号位置无效';
        quoted = !quoted;
      }
    } else if (!quoted && (ch === ',' || ch === '\n')) {
      rows.at(-1)!.push(field); field = '';
      if (ch === '\n') rows.push([]);
    } else field += ch;
  }
  if (quoted) throw 'CSV 引号未闭合';
  rows.at(-1)!.push(field);
  return rows.filter(row => row.some(Boolean));
}

const aliases:Record<string,string> = { license:'key', code:'key', card_key:'key', 卡密:'key', expires_at:'expires', 到期时间:'expires', 备注:'note' };
const metadata = ['app','id','created','ip','status'];
const fields = ['key','type','days','hours','permanent','activated','expires','max_devices','unbinds','note',...metadata];

function parseText(text:string) {
  const lines = text.split('\n').filter(line=>line.trim());
  const header = lines[0];
  const tab = header.includes('\t');
  if (!tab && !header.includes(',') && !header.startsWith('"')) {
    if (lines.some(line=>/[\t,，;；|]|\s/u.test(line.trim()) || line.includes('\t'))) throw 'TXT 请每行一张卡密，多列文件请使用带表头的 CSV 或详细 TXT';
    return lines;
  }
  const rows = tab ? lines.map(line=>line.split('\t')) : readCsv(text);
  if (!rows.length) throw '缺少表头';
  const labels = rows.shift()!.map(label=>label.trim().toLowerCase());
  if (!labels.some(label=>label==='key' || aliases[label]==='key') || new Set(labels).size!==labels.length) throw '表头缺少卡密列或存在重复列';
  return rows.map(row=>{
    if (row.length!==labels.length) throw '列数与表头不一致';
    if (!tab && row.some(field=>/^'\s*[=+@-]/.test(field))) throw 'CSV 含防公式前缀，无法判断原值，请改用 JSON 导入';
    return Object.fromEntries(labels.map((label,i)=>[label,row[i]]));
  });
}

// 旧版详细导出仅有显示用的卡种名称。
function readType(label:string) {
  const hours = label.match(/^小时卡（(\d+) 小时）$/);
  if (hours) return {hours:Number(hours[1])};
  const days = label.match(/^(\d+) 天$/);
  if (days) return {days:Number(days[1])};
  const type = durations.find(item=>item.label===label && item.hours!==1);
  if (!type) throw '无法识别卡密类型，请检查原始时长';
  return type.hours ? {days:type.hours/24} : {permanent:true};
}

function timestamp(value:unknown) {
  if (typeof value!=='string' && typeof value!=='number') throw '时间格式错误';
  const n=Number(value);
  if (Number.isFinite(n)) return n>1e12?n/1000:n;
  const seconds=Date.parse(String(value))/1000;
  if (!Number.isFinite(seconds)) throw '时间格式错误';
  return seconds;
}

function parseRow(value:unknown):Incoming {
  if (typeof value==='string') return {key:value.trim()};
  if (!value || typeof value!=='object' || Array.isArray(value)) throw '请提供卡密字符串或包含卡密的对象';
  const row:Record<string,unknown> = {};
  for (const [name,field] of Object.entries(value)) {
    const key=aliases[name]??name;
    if (!fields.includes(key)) throw '不支持的列：'+name;
    if (Object.hasOwn(row,key)) throw '字段重复：'+key;
    row[key]=field;
  }
  if (typeof row.key!=='string') throw '没有找到卡密列';
  if (row.status===statusLabels.banned || row.status===statusLabels.frozen || row.status==='banned' || row.status==='frozen') throw '无法保留封禁或冻结状态，请将这些卡密移出导入文件';
  if (row.status!==undefined && ![...Object.values(statusLabels),'unused','active','expired','使用中'].includes(String(row.status))) throw '卡密状态无法识别';
  const data:Incoming={key:row.key.trim()};
  for (const key of ['days','hours','max_devices','unbinds'] as const) {
    const n=row[key];
    if (n===undefined || n==='') continue;
    if (typeof n!=='number' && !(typeof n==='string' && /^\d+$/.test(n))) throw '数值格式错误：'+key;
    data[key]=Number(n);
  }
  if (row.permanent===true || row.permanent==='true' || row.expires==='永久有效') data.permanent=true;
  else if (row.permanent!==undefined && row.permanent!=='' && row.permanent!==false && row.permanent!=='false') throw '永久卡标记无效';
  if (row.type!==undefined) {
    if (typeof row.type!=='string') throw '卡密类型无效';
    // 早期导出的固定到期卡没有原始时长，曾被标成永久卡。
    if (row.type==='固定到期' || (row.type==='永久卡' && row.permanent===undefined && row.expires!=='' && row.expires!=null && row.expires!=='永久有效')) {
      data.fixed=true;
    } else {
      const type=readType(row.type);
      if (data.days!==undefined || data.hours!==undefined || data.permanent) {
        if (Object.entries(type).some(([k,v])=>data[k as keyof Incoming]!==v)) throw '卡种与时长不一致';
      } else Object.assign(data,type);
    }
  }
  if (row.activated!==undefined && row.activated!=='' && row.activated!=='—' && row.activated!=='未激活') data.activated=timestamp(row.activated);
  if (row.expires!==undefined && row.expires!=='' && row.expires!=='永久有效' && row.expires!=='未激活') data.expires=timestamp(row.expires);
  if (row.note!==undefined) {
    if (typeof row.note!=='string') throw '备注须为文本';
    data.note=row.note;
  }
  return data;
}

export function parseCards(raw:string) {
  const text=raw.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n');
  if (!text.trim()) return {items:[],duplicates:0,details:false};
  const data=/^\s*[\[{]/.test(text) ? JSON.parse(text) : parseText(text);
  const values:unknown[]=Array.isArray(data)?data:[data];
  if (values.length>10000) throw '一次最多导入 10000 张';
  const unique=new Map<string,Incoming>();
  let details=false;
  for(const value of values) {
    const row=parseRow(value);
    if (!row.key || /[\s,]/.test(row.key) || new TextEncoder().encode(row.key).length>128) throw '存在空卡密、分隔符或超长卡密';
    if (typeof value==='object' && value && metadata.some(k=>Object.hasOwn(value,k))) details=true;
    const existing=unique.get(row.key);
    if (existing && JSON.stringify(row)!==JSON.stringify(existing)) throw '同一卡密的参数不一致，请核对后再导入';
    unique.set(row.key,row);
  }
  return {items:[...unique.values()],duplicates:values.length-unique.size,details};
}

function csvField(value:unknown) {
  const text=String(value ?? '');
  return '"'+(/^[\s]*[=+@-]/.test(text) ? "'" : '')+text.replaceAll('"','""')+'"';
}
export function exportCards(rows:License[], format:string, details:boolean) {
  if (!rows.length) throw '没有可导出的卡密';
  if (rows.some(row=>!row.key)) throw '选区包含仅保留摘要的旧卡，无法导出原文';
  const items = rows.map(row=>details ? { key:row.key!, app:row.app.name, id:row.id,
    type:durationLabel(row), days:row.days??'', hours:row.hours??'', permanent:!row.days&&!row.hours&&row.expires==null,
    status:statusLabels[row.status], created:dateOf(row.created), activated:row.activated??'',
    expires:row.expires??'', max_devices:row.limit??row.max_devices??'',
    unbinds:row.unbinds??0, ip:row.first?.ip??'', note:row.note??'' } : {key:row.key!});
  if (format==='json') return JSON.stringify(details ? items : items.map(row=>row.key),null,2);
  if (format==='txt' && !details) {
    if (items.some(row=>/^[\[{"]|[，;；|]/.test(row.key))) throw '卡密含格式分隔符，请改用 JSON 导出';
    return items.map(row=>row.key).join('\n');
  }
  const records=[Object.keys(items[0]),...items.map(row=>Object.values(row))];
  if (format==='csv') return records.map(row=>row.map(csvField).join(',')).join('\r\n');
  if (records.some(row=>row.some(value=>/[\t\r\n]/.test(String(value))))) throw '内容包含制表符或换行，请改用详细 JSON';
  return records.map(row=>row.join('\t')).join('\n');
}

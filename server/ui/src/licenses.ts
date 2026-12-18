import { collect, manageActions, type Software } from './Remote.svelte';
export const statusLabels = { unused: '未使用', active: '已激活', expired: '已过期', banned: '已封禁', frozen: '已冻结' };
export const unbindPolicies = { clear:'仅解除绑定', reset:'重置为未使用', subtract:'扣减有效期', add:'增加有效期' };
export type Status = keyof typeof statusLabels;
export type Overview = {
  status: Record<Status, number>; sessions: number; activated_count: number;
  created: number[]; activated: number[]; today: number; after?: string;
};
export type License = {
  app: Software; origin?: string; unbind_effect?: string; limit?: number; unbinds?: number;
  first?: {ip?:string; time?:number}; frozen?:number; banned?:boolean;
  id: string; key?: string; days?: number; hours?: number; note?: string; created: number;
  activated?: number; expires?: number; bound: number; max_devices?: number;
  status: Status; sessions: number;
};
export type Issued = { id: string; key: string };
export const durations = [
  { label: '小时卡', hours: 1 }, { label: '天卡', hours: 24 }, { label: '周卡', hours: 168 },
  { label: '月卡', hours: 720 }, { label: '季卡', hours: 2160 }, { label: '年卡', hours: 8760 },
  { label: '永久卡', hours: 0 },
];

export function deviceHint(app: Software) {
  if (app.settings.free_mode) return '免费模式跳过卡密和设备校验。';
  return app.settings.verify_device === false ? '本软件未校验设备，设备限制和解绑次数不生效。' : '';
}

export function durationLabel(card: Pick<License, 'days' | 'hours' | 'expires'>) {
  if (card.expires != null && !card.days && !card.hours) return '固定到期';
  const hours = card.hours ?? (card.days ?? 0) * 24;
  if (card.hours) return '小时卡（' + hours + ' 小时）';
  return durations.find(item => item.hours === hours)?.label ??
    (card.days + ' 天');
}

export const types = Object.fromEntries(durations.map(d=>[d.hours === 1 ? 'hour' : 'd'+d.hours, d.label + (d.hours > 1 ? '（'+ d.hours/24 +' 天）' : '')]));
export function typeOf(card: License) { return card.hours ? 'hour' : !card.days && card.expires != null ? 'fixed' : 'd'+(card.days ?? 0)*24; }
export function dateOf(value?: number) { return value != null ? new Date(value*1000).toLocaleString('zh-CN',{hour12:false}) : '—'; }
export function expiry(row: License) { return row.expires != null ? dateOf(row.expires) : row.days || row.hours ? '未激活' : '永久有效'; }
export function optionsFor(items: {id:string;name:string}[]) { return Object.fromEntries(items.map(a=>[a.id,a.name])); }
export async function catalog(apps:Software[],current:()=>boolean) {
  const cards:License[]=[];
  const actions=new Map<string,string[]>();
  for(const app of apps) {
    const manage=await manageActions(app);
    if(!current()) break;
    actions.set(app.id,manage);
    if(!manage.includes('licenses')) continue;
    const data=await collect<License>(app,manage.includes('catalog')?'catalog':'licenses',{},current);
    for(const card of data) cards.push({...card,app});
  }
  return {cards,actions};
}

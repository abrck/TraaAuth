<script lang="ts">
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import { on } from 'svelte/events';
  import { untrack } from 'svelte';
  import { collect, type Software } from './Remote.svelte';
  import { catalog,optionsFor,type License,type Overview } from './licenses';
  import OverviewCharts from './OverviewCharts.svelte';
  import Action from './Action.svelte';
  import Choice from './Choice.svelte';
  let {apps,active,dark,overview}:{apps:Software[];active:boolean;dark:boolean;overview:(id:string)=>void}=$props();
  let list=$state.raw<License[]>([]);
  let sessions=$state.raw<{app:string;device?:string;id:string;license?:string;online:boolean}[]>([]);
  let target=$state(''),error=$state('');
  let refreshId=$state<symbol>();
  const busy=$derived(!!refreshId);
  const revision=$derived(apps.map(a=>a.id+a.revision).join(','));
  async function refresh(){
    const id=Symbol();refreshId=id;error='';
    try{
      const data=await catalog(apps,()=>refreshId===id);
      const live:typeof sessions=[];
      for(const app of apps){
        if(id!==refreshId)return;
        if(!data.actions.get(app.id)?.includes('activity'))continue;
        const rows=await collect<(typeof sessions)[number]>(app,'activity',{mode:'sessions'},()=>id===refreshId);
        for(const item of rows)if(item.online)live.push({...item,app:app.id});
      }
      if(id===refreshId){list=data.cards;sessions=live}
    }catch(e){if(id===refreshId)error=String(e)}finally{if(id===refreshId)refreshId=undefined}
  }
  $effect(()=>{if(!active)return;void revision;untrack(()=>void refresh());const timer=setInterval(()=>{if(!busy&&list.length<500)void refresh()},15000);return ()=>{refreshId=undefined;clearInterval(timer)}});
  const cards=$derived(target ? list.filter(card=>card.app.id===target) : list);
  const stats=$derived.by(()=>{
    const offset=-new Date().getTimezoneOffset()*60;
    const day=(n:number)=>Math.floor((n+offset)/86400);
    const today=day(Date.now()/1000);
    const result:Overview={today,status:{active:0,unused:0,expired:0,banned:0,frozen:0},sessions:0,activated_count:0,created:Array(7).fill(0),activated:Array(7).fill(0)};
    const ids=new Set<string>();
    for(const c of cards){
      ids.add(c.app.id+':'+c.id);result.status[c.status]++;
      const i=6+day(c.created)-today;if(i>=0&&i<=6)result.created[i]++;
      if(c.activated){result.activated_count++;const j=6+day(c.activated)-today;if(j>=0&&j<=6)result.activated[j]++}
    }
    const online=sessions.filter(s=>s.license?ids.has(s.app+':'+s.license):(!target||target===s.app));
    result.sessions=new Set(online.map(s=>s.device||s.id)).size;
    return result;
  });
</script>
<section aria-label="仪表盘">
  <header><strong>{target?apps.find(item=>item.id===target)?.name:'全部软件'}</strong>
    <vscode-toolbar-button label={error?'重试刷新仪表盘':'刷新仪表盘'} title={error?'重试刷新仪表盘':'刷新仪表盘'} disabled={busy || undefined}
      {@attach (el:HTMLElement) => on(el,'click',()=>{if(!busy)void refresh()})}><RefreshCw size={16}/></vscode-toolbar-button></header>
  <div class="controls">
    <Choice compact label="软件" options={{'':'全部软件',...optionsFor(apps)}} bind:value={target}/>
    {#if apps.some(app=>app.id===target)}<Action click={()=>overview(target)}>软件概览</Action>{/if}
  </div>
  {#if error}<p role="alert">{error} <Action disabled={busy} click={refresh}>重试</Action></p>{/if}
  <dl>
    {#each Object.entries({'总卡密':cards.length,'今日新增':stats.created[6],'在线设备':stats.sessions,'已激活':stats.activated_count,'激活率':cards.length?(stats.activated_count*100/cards.length).toFixed(1)+'%':'—','今日激活':stats.activated[6]}) as [name,value]}
      <div><dt>{name}</dt><dd>{value}</dd></div>
    {/each}
  </dl>
  {#if active}<OverviewCharts {stats} {dark}/>{/if}
</section>
<style>
  section {margin:20px} header,.controls,dl{display:flex;align-items:center;gap:10px;flex-wrap:wrap} header{justify-content:space-between} dl{gap:20px;padding-block:14px;border-block:1px solid var(--vscode-editorGroup-border)}
  dd{margin:6px 0 0;font-size:1.5em} dt{color:var(--vscode-descriptionForeground)} [role=alert]{color:var(--vscode-errorForeground)}
</style>

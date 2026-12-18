<script lang="ts">
  import { untrack } from 'svelte';
  import { on } from 'svelte/events';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import Copy from '@lucide/svelte/icons/copy';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import { call, collect, manageActions, sections, type Software, type ActivityPath, type ActivityScope, type OpenActivity } from './Remote.svelte';
  import { dateOf } from './licenses';
  import Action from './Action.svelte';
  import Choice from './Choice.svelte';
  import Field from './Field.svelte';
  import Pager from './Pager.svelte';
  import Dialog from './Dialog.svelte';
  const states = { online:'在线', logout:'已退出', disconnected:'管理员结束', timeout:'会话超时', expired:'卡密到期', offline:'已离线' };
  type RecordRow = {
    id?:string; key?:string; license?:string; device?:string; ip?:string; online?:boolean; uses?:number; limit?:number;
    started?:number; touched?:number; time?:number; primary?:boolean; action?:string; verify_interval?:number; has_key?:boolean;
    status?:keyof typeof states; timeout?:number; deadline?:number; license_expires?:number; ended?:number;
    retained_until?:number; session_id?:string; serial?:number; unbind_effect?:string;
  };
  let {apps, active, path, initial, openActivity}:{
    apps:Software[]; active:boolean; path:ActivityPath; initial?:ActivityScope; openActivity:OpenActivity;
  }=$props();
  const mode=$derived(path==='app:devices'?'devices':path==='app:audit'?'audit':'sessions');
  const title=$derived(sections[path]);
  let scope=$state.raw(untrack(()=>initial));
  let target=$state(untrack(()=>initial?.software??''));
  let search=$state(''), filter=$state('');
  let page=$state(1), size=$state('20'), expanded=$state('');
  let error=$state(''), message=$state(''), actionError=$state('');
  let entries=$state.raw<RecordRow[]>([]), actions=$state.raw<string[]>([]);
  let pending=$state.raw<RecordRow>();
  let loadedAt=$state('');
  let operation=$state<symbol>();
  const busy=$derived(!!operation);
  const app=$derived(apps.find(a=>a.id===target)??apps[0]);
  const revision=$derived(app?.id+':'+app?.revision);
  const query=$derived(search.trim().toLowerCase());
  const related=$derived(entries.filter(row=>(!scope?.device||row.device===scope.device)&&(!scope?.license||row.license===scope.license)));
  const rows=$derived(related.filter(row=>(!filter||(filter==='online'&&row.online)||(filter==='offline'&&!row.online)||
    (filter==='withKey'&&row.has_key)||(filter==='license'&&!!row.license)||(filter==='free'&&!row.license)||(filter==='bound'&&!!row.device))&&
    (!query||[row.id,row.session_id,row.license,row.key,row.ip,row.device,row.action].some(v=>v?.toLowerCase().includes(query)))));
  const refreshLabel=$derived((error?'重试刷新':'刷新')+title);
  function time(value?:number) { return value==null?'未记录':dateOf(value); }
  function identity(row:RecordRow){
    return row.key ?? (row.license?'卡密 ID '+row.license.slice(0,12)+'…':mode==='sessions'?'免费模式':'');
  }
  function clear(){ scope=undefined;filter=search=expanded=message=actionError='';page=1; }
  async function load(){
    const current=app;
    if(!current)return;
    const id=Symbol();
    operation=id;
    try{
      const action=mode==='devices'?'devices':'activity';
      const manage=await manageActions(current);
      if(id!==operation)return;
      if(!manage.includes(action))throw '此软件的 Lua 脚本未提供此功能';
      const result=await collect<RecordRow>(current,action,{mode},()=>id===operation);
      if(id!==operation)return;
      entries=result.sort((a,b)=>(b.touched??b.time??0)-(a.touched??a.time??0)||(b.serial??0)-(a.serial??0));
      actions=manage;
      loadedAt=new Date().toLocaleTimeString('zh-CN',{hour12:false});
      error='';
    }catch(e){if(id===operation)error=String(e)}finally{if(id===operation)operation=undefined}
  }
  $effect(()=>{
    void target;
    entries=[];actions=[];loadedAt='';error='';page=1;
  });
  $effect(()=>{
    if(!active)return;
    void revision;
    untrack(()=>void load());
    const timer=setInterval(()=>{if(!busy&&!pending)void load()},10000);
    return ()=>{operation=undefined;clearInterval(timer)};
  });
  $effect(()=>{void filter;void search;void size;page=1});
  async function change(){
    if(!pending||busy)return;
    const row=pending, disconnect=mode==='sessions';
    pending=undefined;
    const id=Symbol();
    operation=id;message='';actionError='';
    try{
      await call(app,disconnect?'disconnect':'unbind',disconnect?{id:row.id}:{id:row.license,device:row.device});
      if(id===operation)message=disconnect?'已结束会话':'设备已解绑';
    }catch(e){if(id===operation)actionError=String(e)}
    if(id===operation)await load();
  }
  async function copy(text:string){
    try{await navigator.clipboard.writeText(text);message='已复制指纹';actionError=''}catch{actionError='无法写入剪贴板'}
  }
</script>
<section aria-label={title}>
  {#if app}
    <header>
      <strong>{app.name}</strong>
      {#if scope?.license}<span>卡密 {scope.key??scope.license.slice(0,12)+'…'}</span>{/if}
      {#if scope?.device}<span>设备 {scope.device.slice(0,12)}… {scope.license?'':'（整台设备）'}</span>{/if}
      {#if loadedAt}<span>上次成功 {loadedAt}</span>{/if}
      <vscode-toolbar-button label={refreshLabel} title={refreshLabel} disabled={busy||undefined}
        {@attach (el:HTMLElement)=>on(el,'click',()=>{if(!busy)void load()})}><RefreshCw size={16}/></vscode-toolbar-button>
    </header>
    {#if apps.length>1}<div class="bar">{#each apps as item}<Action primary={app.id===item.id} click={()=>{clear();target=item.id}}>{item.name}</Action>{/each}</div>{/if}
    {#if error}<p role="alert">{title}读取失败。{error} <Action disabled={busy} click={load}>重试</Action></p>{/if}
    {#if loadedAt}
      <div class="bar">
        {#if mode!=='audit'}<strong>在线 {related.filter(r=>r.online).length}</strong>{/if}
        <span>{mode==='sessions'?'近期记录':title} {related.length}</span>
        {#if mode==='sessions'}<span>关联卡密 {new Set(related.map(row=>row.license).filter(Boolean)).size} 张</span>{/if}
        {#if query||filter}<span>命中 {rows.length} 条</span>{/if}
      </div>
    {/if}
    <div class="filters">
      <Field id="activity-search" label="搜索" placeholder="卡密、设备指纹、会话 ID、IP 或操作" bind:value={search}/>
      {#if mode!=='audit'}
        <Choice id="activity-filter" label="筛选" bind:value={filter} options={{'':'全部',online:'在线',offline:'离线',license:'已登录卡密',bound:'有设备标识',...(mode==='sessions'?{free:'免费会话',withKey:'有会话密钥'}:{})}}/>
      {/if}
      <Action click={clear} disabled={!search&&!filter&&!scope}>清除筛选</Action>
    </div>
    {#if message}<p role="status">{message}</p>{/if}
    {#if actionError}<p role="alert">{actionError}</p>{/if}
    {#each rows.slice((page-1)*Number(size),page*Number(size)) as row}
      {@const id=String(row.serial??row.id??(row.license+':'+row.device))}
      {@const toggle=expanded===id?'收起详情':'展开详情'}
      {@const status=(row.status && states[row.status])??(row.online?'在线':'已离线')}
      <article>
        <div>
          <vscode-toolbar-button label={toggle} title={toggle} aria-expanded={expanded===id}
            {@attach (el:HTMLElement)=>on(el,'click',()=>expanded=expanded===id?'':id)}><ChevronRight size={16}/></vscode-toolbar-button>
          <strong>{mode==='audit'?row.action:status}</strong>　{identity(row)} {row.primary?'主设备':''}
          <p>{row.device?'设备 '+row.device.slice(0,12)+'…':'设备未记录'}　{mode==='audit'?time(row.time):(mode==='devices'?'最近使用 ':'最近活动 ')+time(row.touched)}</p>
          {#if mode==='devices'}<small>登录 {row.uses??0} 次　{row.limit==null?'该卡不限设备数':'该卡限 '+row.limit+' 台'}</small>{/if}
          {#if expanded===id}
            <div class="details">
              {#if row.id||row.session_id}<span>会话 ID {row.session_id??row.id}</span>{/if}
              {#if row.license}<span>卡密 ID {row.license}</span>{/if}
              <span>IP {row.ip??'未记录'}</span>
              {#if row.device}<span>设备指纹 {row.device}
                <vscode-toolbar-button label="复制指纹" title="复制指纹" {@attach (el:HTMLElement)=>on(el,'click',()=>void copy(row.device!))}><Copy size={16}/></vscode-toolbar-button></span>{/if}
              {#if mode==='sessions'}
                <span>登录时间 {time(row.started)}</span>
                <span>验证间隔 {row.verify_interval==null?'未记录':row.verify_interval+' 秒'}</span>
                <span>会话有效期 {row.timeout==null?'未记录':row.timeout+' 秒'}</span>
                <span>预计到期时间 {time(row.deadline)}</span>
                {#if row.license_expires}<span>卡密到期时间 {time(row.license_expires)}</span>{/if}
                {#if !row.online}<span>结束时间 {time(row.ended)}</span>{/if}
                <span>近期记录保留至 {time(row.retained_until)}</span>
              {/if}
            </div>
          {/if}
        </div>
        <div class="actions">
          {#if mode==='devices' && row.device && actions.includes('activity')}
            {#if row.license}<Action click={()=>openActivity('app:activity',{software:app.id,device:row.device,license:row.license,key:row.key})}>查看会话</Action>{/if}
            <Action click={()=>openActivity('app:activity',{software:app.id,device:row.device})}>查看整台设备会话</Action>
          {/if}
          {#if row.license && mode!=='audit' && actions.includes('activity')}
            <Action click={()=>openActivity('app:audit',{software:app.id,license:row.license,key:row.key})}>查看操作记录</Action>
          {/if}
          {#if mode==='devices' && row.license && row.device && actions.includes('unbind')}
            <Action disabled={busy||!!error} click={()=>pending=row}>解绑</Action>
          {:else if mode==='sessions' && row.online && row.id && actions.includes('disconnect')}
            <Action disabled={busy||!!error} click={()=>pending=row}>结束会话</Action>
          {/if}
        </div>
      </article>
    {:else}
      {#if !error}<p role="status">{busy?'正在加载…':query||filter||scope?'没有匹配的记录':mode==='devices'?'尚未绑定设备':mode==='audit'?'暂无操作记录':'暂无会话记录'}</p>{/if}
    {/each}
    {#if rows.length}<Pager bind:page bind:size total={rows.length}/>{/if}
    {#if pending}
      {@const item=pending}
      {@const unbind=mode==='devices'}
      <Dialog title={unbind?'解绑设备':'结束会话'} confirm={unbind?'确认解绑':'确认结束'} {busy} issue="" submit={change} close={()=>pending=undefined}>
        <p>软件　{app.name}</p><p>{identity(item)}</p><p>设备　{item.device??'未记录'}</p>
        {#if unbind}
          <p>解除此设备的绑定，结束这张卡的所有会话，包括其他设备上的会话。不扣自助解绑次数。</p>
          <p>{item.unbind_effect??'请先核对当前软件的解绑策略。'}</p>
        {:else}
          <p>会话 ID　{item.id}</p><p>登录时间　{time(item.started)}</p><p>只结束本次登录，保留设备绑定。</p>
        {/if}
      </Dialog>
    {/if}
  {:else}<p>请先新建软件。</p>{/if}
</section>
<style>
  section { margin:24px clamp(16px,2vw,32px); overflow-wrap:anywhere; }
  header,article,.bar,.filters,.actions { display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px }
  header strong { margin-right:auto }
  article { border-top:1px solid var(--vscode-editorGroup-border);padding:14px 0 }
  article>div:first-child { flex:1 1 280px;min-width:0;user-select:text }
  .details { display:grid;gap:4px;margin-top:10px }
  .actions { margin-bottom:0 }
  p,small { color:var(--vscode-descriptionForeground) }
  .filters { align-items:end;margin:16px 0 }
  .filters :global(vscode-form-group) { flex:1 1 130px }
  .filters :global(vscode-form-group:first-child) { flex:3 1 220px }
  [role=alert] { color:var(--vscode-errorForeground) }
  [aria-expanded=true] :global(svg) { transform:rotate(90deg) }
</style>

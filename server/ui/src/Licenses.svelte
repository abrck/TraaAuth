<script lang="ts">
  import { untrack } from 'svelte';
  import { on } from 'svelte/events';
  import Copy from '@lucide/svelte/icons/copy';
  import Check from '@lucide/svelte/icons/check';
  import Ellipsis from '@lucide/svelte/icons/ellipsis';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import '@vscode-elements/elements/dist/vscode-table/index.js';
  import '@vscode-elements/elements/dist/vscode-table-body/index.js';
  import '@vscode-elements/elements/dist/vscode-table-header/index.js';
  import '@vscode-elements/elements/dist/vscode-table-header-cell/index.js';
  import '@vscode-elements/elements/dist/vscode-table-row/index.js';
  import '@vscode-elements/elements/dist/vscode-table-cell/index.js';
  import '@vscode-elements/elements/dist/vscode-single-select/index.js';
  import '@vscode-elements/elements/dist/vscode-option/index.js';
  import '@vscode-elements/elements/dist/vscode-checkbox/index.js';
  import '@vscode-elements/elements/dist/vscode-context-menu/index.js';
  import Dialog from './Dialog.svelte';
  import IssueDialog from './IssueDialog.svelte';
  import ExportDialog from './ExportDialog.svelte';
  import CardDialog from './CardDialog.svelte';
  import Action from './Action.svelte';
  import Pager from './Pager.svelte';
  import Choice from './Choice.svelte';
  import { call, type Software, type OpenActivity } from './Remote.svelte';
  import { catalog, optionsFor, types, typeOf, dateOf, expiry, durationLabel, statusLabels, type License } from './licenses';
  let {app,apps,active,openActivity}:{app?:Software;apps:Software[];active:boolean;openActivity:OpenActivity}=$props();
  let cards=$state.raw<License[]>([]);
  let actions=$state.raw(new Map<string,string[]>());
  let selected=$state.raw<string[]>([]);
  let expanded=$state('');
  let search=$state(''),ip=$state(''),status=$state(''),duration=$state(''),source=$state('');
  let period=$state(''),start=$state(''),end=$state(''),desc=$state(true);
  let target=$state(untrack(()=>app?.id??''));
  let page=$state(1),size=$state('20');
  let busy=$state(false),error=$state(''),copied=$state('');
  let modal=$state('');
  let menu:HTMLElementTagNameMap['vscode-context-menu'];
  let current=$state.raw<License>();
  let refreshId=$state<symbol>();
  const loading=$derived(!!refreshId);
  const revision=$derived(apps.map(a=>a.id+':'+a.revision).join(','));
  const keyOf=(card:License)=>card.app.id+':'+card.id;
  const operations={ban:'封禁',unban:'解封',freeze:'冻结',thaw:'解冻',unbind:'解绑',reset_first:'重置首次绑定记录',revoke:'删除'};
  type Operation=keyof typeof operations;
  const choices=Object.keys(operations) as Operation[];
  const label = $derived(app?'搜索卡密或备注':'搜索卡密、软件或备注');
  const dates = {created:'创建时间',activated:'激活时间',expires:'到期时间'};
  type DateField = keyof typeof dates;
  let sort = $state<DateField>('created');
  let dateField = $state('created');
  let advanced = $state(false);
  let refreshed = $state('');
  let loadError = $state('');
  let notice = $state('');
  let batch = $state.raw<{label:string; keys:string[]}>();
  let pending = $state.raw<{op:Operation; items:License[]}>();
  const sources = {generate:'生成',import:'导入'};
  const periods = $derived<Record<string,string>>({1:'今天',7:'近 7 天',30:'近 30 天',month:'本月',
    ...(dateField==='expires'?{future:'未来 7 天'}:{}),custom:'自定义日期'});
  const kinds = $derived.by(()=>{
    const labels = {...types};
    for (const card of cards) labels[typeOf(card)] ??= durationLabel(card);
    return labels;
  });
  const filtered = $derived.by(()=>{
    const now = new Date();
    const day = new Date(now.getFullYear(),now.getMonth(),now.getDate());
    let from = 0, to = Infinity;
    if (period==='future') {
      from = now.getTime();
      to = from + 7*86400000;
    } else if (period==='custom') {
      if (start) from = new Date(start+'T00:00:00').getTime();
      if (end) to = new Date(end+'T23:59:59.999').getTime();
    } else if (period) {
      to = now.getTime();
      from = day.setDate(period==='month' ? 1 : day.getDate()-Number(period)+1);
    }
    const term=search.trim().toLowerCase();
    const address=ip.trim().toLowerCase();
    const values=cards.filter(row=>{
      const time=row[dateField as DateField];
      if (period && (time==null || time*1000<from || time*1000>to)) return false;
      return (!target||row.app.id===target) && (!status||status===row.status)
        && (!duration||duration===typeOf(row)) && (!source||source===(row.origin??'generate'))
        && (!address||row.first?.ip?.toLowerCase().includes(address))
        && (!term||[row.key,row.id,app?undefined:row.app.name,row.note].some(s=>s?.toLowerCase().includes(term)));
    });
    return values.sort((a,b)=>{
      const x=a[sort], y=b[sort];
      if (x==null || y==null) return Number(x==null)-Number(y==null);
      return (desc?-1:1)*(x-y || keyOf(a).localeCompare(keyOf(b)));
    });
  });
  const selectedSet=$derived(new Set(selected));
  const selectedRows=$derived(filtered.filter(c=>selectedSet.has(keyOf(c))));
  const selectedKeys=$derived(selectedRows.flatMap(c=>c.key?[c.key]:[]));
  const pages=$derived(Math.max(1,Math.ceil(filtered.length/Number(size))));
  const currentPage=$derived(Math.min(page,pages));
  const rows=$derived(filtered.slice((currentPage-1)*Number(size), currentPage*Number(size)));
  const all=$derived(rows.length>0&&rows.every(r=>selectedSet.has(keyOf(r))));
  const some=$derived(rows.some(r=>selectedSet.has(keyOf(r))));
  const targets=$derived(apps.filter(a=>!target||a.id===target));
  const can=(op:string)=>targets.some(a=>a.enabled&&actions.get(a.id)?.includes(op));
  const filters=$derived([target,search,ip,status,duration,source,dateField,period,start,end].join('|'));
  $effect(()=>{void filters;page=1;expanded='';notice='';});
  $effect(()=>{void sort;void desc;void size;page=1;copied='';});
  $effect(()=>{if(page>pages) page=pages;});
  $effect(()=>{if (dateField!=='expires' && period==='future') period='';});
  $effect(()=>{
    if (selectedRows.length===selected.length) return;
    notice='已取消 '+(selected.length-selectedRows.length)+' 张不在结果中的选择';
    selected=selectedRows.map(keyOf);
    copied='';
  });
  async function load(){
    const id=Symbol();refreshId=id;error='';
    try {
      const data=await catalog(app?[app]:apps,()=>refreshId===id);
      if(refreshId!==id)return;
      cards=data.cards;actions=data.actions;
      refreshed=new Date().toLocaleTimeString('zh-CN',{hour12:false});loadError='';
    } catch(e) {if(refreshId===id)loadError=String(e)} finally {if(refreshId===id)refreshId=undefined}
  }
  $effect(()=>{
    if(!active)return;
    void revision;untrack(()=>void load());
    const timer=setInterval(()=>{if(!loading&&!busy&&!modal&&!pending&&!menu?.show&&cards.length<=300)void load()},10000);
    return ()=>{refreshId=undefined;clearInterval(timer)};
  });
  function reset(){
    search=ip=status=duration=source=period=start=end='';target=app?.id??'';dateField='created';
  }
  function order(field:DateField){
    desc=sort===field?!desc:true;
    sort=field;
  }
  function selectPage(invert=false){
    const next=new Set(selected);
    for(const row of rows){const key=keyOf(row);if(invert?next.has(key):all)next.delete(key);else next.add(key)}
    selected=[...next];copied='';
  }
  function applicable(op:Operation,row:License){
    if(!actions.get(row.app.id)?.includes(op))return false;
    if(op==='ban')return !row.banned;
    if(op==='unban')return !!row.banned;
    if(op==='freeze')return !row.frozen&&!row.banned;
    if(op==='thaw')return !!row.frozen;
    if(op==='unbind')return !!row.bound;
    if(op==='reset_first')return !!row.first;
    return true;
  }
  function confirmChange(op:Operation,items:License[]){
    const affected=items.filter(row=>applicable(op,row));
    if(affected.length && !busy) pending={op,items:affected};
  }
  async function change(){
    if(!pending || busy) return;
    const {op,items:affected}=pending;
    pending=undefined;
    busy=true;let completed=0;
    try {
      for(const a of apps){
        const ids=affected.filter(row=>row.app.id===a.id).map(row=>row.id);
        for(let i=0;i<ids.length;i+=20){const group=ids.slice(i,i+20);await call(a,op,{ids:group});completed+=group.length;}
      }
      selected=[];await load();
    } catch(e){await load();error='已处理 '+completed+' 张。'+String(e)} finally{busy=false}
  }
  async function copy(keys:string[],key:string){
    try{await navigator.clipboard.writeText(keys.join('\n'));copied=key;}
    catch{error='无法写入剪贴板，请选中卡密后手动复制。'}
  }
  function showMenu(el:HTMLElement, data:typeof menu.data){
    menu.data=data;
    menu.show=true;
    menu.updateComplete.then(()=>{
      const rect=el.getBoundingClientRect();
      menu.style.left=Math.max(0,rect.right-menu.offsetWidth)+'px';
      menu.style.top=Math.max(0,Math.min(rect.bottom,innerHeight-menu.offsetHeight))+'px';
    });
  }
  function openMenu(el:HTMLElement,row?:License){
    current=row;
    const items=row?[row]:selectedRows;
    const list:typeof menu.data=[];
    if(row){
      if(row.key) list.push({value:'copy',label:'复制卡密'});
      list.push({value:'detail',label:'查看详情'});
      const manage=actions.get(row.app.id)??[];
      if(manage.includes('activity')) list.push({value:'app:activity',label:'查看会话'});
      if(manage.includes('devices')) list.push({value:'app:devices',label:'查看绑定设备'});
      if(manage.includes('activity')) list.push({value:'app:audit',label:'查看操作记录'});
      if(manage.includes('edit_license')) list.push({separator:true},{value:'edit',label:'编辑'});
    }
    const states:typeof menu.data=[];
    for(const op of choices){
      if(op==='revoke') continue;
      const count=items.filter(r=>applicable(op,r)).length;
      if(count) states.push({value:op,label:operations[op]+(row?'':' '+count+' 张')});
    }
    if(list.length && states.length) list.push({separator:true});
    list.push(...states);
    if(items.some(r=>applicable('revoke',r))){
      if(list.length) list.push({separator:true});
      list.push({value:'revoke',label:'删除卡密'});
    }
    showMenu(el,list);
  }
  function choose(op:string){
    if(op==='invert') return selectPage(true);
    if(op==='copy'&&current?.key)return copy([current.key],keyOf(current));
    if(current && (op==='app:activity'||op==='app:devices'||op==='app:audit')){
      openActivity(op,{software:current.app.id,license:current.id,key:current.key});
      return;
    }
    if(op==='detail'||op==='edit'){modal=op;return;}
    if(op in operations)confirmChange(op as Operation,current?[current]:selectedRows);
  }
  function close(){
    if(modal==='batch') copied='';
    modal='';
  }
  function done(keys:string[]){
    batch={label:modal==='import'?'本次导入':'本次生成',keys};
    close();void load();
  }
</script>
<section aria-label="卡密管理">
  <header>
    <strong>{app?.name??'全部软件'}</strong>
    <span role="status">{loading?'正在刷新…':loadError?'刷新失败，数据可能已过时':cards.length>300?'超过 300 张，手动刷新':'每 10 秒自动刷新'}{refreshed?' · 上次成功 '+refreshed:''}</span>
    <vscode-toolbar-button label={loadError?'重试刷新卡密':'刷新卡密'} title={loadError?'重试刷新卡密':'刷新卡密'} disabled={loading || undefined} {@attach (el:HTMLElement)=>on(el,'click',()=>void load())}><RefreshCw size={16}/></vscode-toolbar-button>
  </header>
  {#if app&&!app.enabled}<p>软件已停用，暂时不能生成卡密。</p>{:else if app?.settings.free_mode}<p>免费模式已开启，登录时不会使用卡密。</p>{/if}
  {#if loadError}<p role="alert">{loadError} <Action disabled={loading} click={()=>void load()}>重试</Action></p>{/if}
  {#if error}<p role="alert">{error}</p>{/if}
  {#if app&&actions.has(app.id)&&!actions.get(app.id)?.includes('licenses')}<p>当前 main.lua 未提供卡密管理。</p>{/if}
  <div class="toolbar">
    <div class="filters">
      <vscode-textfield type="search" aria-label={label} placeholder={label} value={search}
        {@attach (el:HTMLElementTagNameMap['vscode-textfield'])=>on(el,'input',()=>search=el.value)}></vscode-textfield>
      <Choice compact label="卡密状态" bind:value={status} options={{'':'全部状态',...statusLabels}} />
      <Action primary={advanced} click={()=>advanced=!advanced}>{advanced?'收起筛选':'筛选'}</Action>
    </div>
    <div class="actions">
      {#if selectedRows.length}
        <span>跨页已选 {selectedRows.length} 张</span>
        <Action click={()=>{selected=[];copied=''}}>取消选择</Action>
        <Action disabled={selectedKeys.length!==selectedRows.length} click={()=>copy(selectedKeys,'selection')}>{copied==='selection'?'已复制':'复制卡密'}</Action>
        <Action disabled={busy} click={()=>modal='export'}>导出卡密</Action>
        <vscode-toolbar-button label="批量操作" title="批量操作" disabled={busy || undefined} {@attach (el:HTMLElement)=>on(el,'click',()=>openMenu(el))}><Ellipsis size={16}/></vscode-toolbar-button>
      {:else}
        <Action primary disabled={busy||(!can('issue_many')&&!can('issue'))} click={()=>modal='issue'}>生成卡密</Action>
        <Action disabled={busy||!can('import_cards')} click={()=>modal='import'}>导入卡密</Action>
        <Action disabled={!filtered.length||busy} click={()=>modal='export'}>导出卡密</Action>
      {/if}
    </div>
  </div>
  {#if advanced}
    <div class="advanced">
      {#if !app}<Choice label="软件" bind:value={target} options={{'':'全部软件',...optionsFor(apps)}} />{/if}
      <Choice label="卡密类型" bind:value={duration} options={{'':'全部类型',...kinds}} />
      <Choice label="卡密来源" bind:value={source} options={{'':'全部来源',...sources}} />
      <vscode-form-group variant="vertical"><vscode-label for="first-ip">首次绑定 IP</vscode-label>
        <vscode-textfield id="first-ip" type="search" value={ip} {@attach (el:HTMLElementTagNameMap['vscode-textfield'])=>on(el,'input',()=>ip=el.value)}></vscode-textfield>
      </vscode-form-group>
      <Choice label="时间字段" bind:value={dateField} options={dates} />
      <Choice label="日期范围" bind:value={period} options={{'':'全部时间',...periods}} />
      {#if period==='custom'}<label>开始日期 <input type="date" bind:value={start} max={end}/></label><label>结束日期 <input type="date" bind:value={end} min={start}/></label>{/if}
      <Action click={()=>{dateField='expires';period='future'}}>未来 7 天到期</Action>
      <Action click={reset}>清除全部筛选</Action>
    </div>
  {/if}
  <div class="conditions">
    {#if !app && target}<Action click={()=>target=''}>{targets[0]?.name} ×</Action>{/if}
    {#if search}<Action click={()=>search=''}>搜索 {search} ×</Action>{/if}
    {#if status}<Action click={()=>status=''}>{statusLabels[status as keyof typeof statusLabels]} ×</Action>{/if}
    {#if duration}<Action click={()=>duration=''}>{kinds[duration]??duration} ×</Action>{/if}
    {#if source}<Action click={()=>source=''}>{sources[source as keyof typeof sources]} ×</Action>{/if}
    {#if ip}<Action click={()=>ip=''}>首次绑定 IP {ip} ×</Action>{/if}
    {#if period}<Action click={()=>{period=start=end=''}}>{dates[dateField as DateField]} {period==='custom'?(start||'不限')+' 至 '+(end||'不限'):periods[period]} ×</Action>{/if}
    {#if batch?.keys.length}<Action click={()=>modal='batch'}>查看{batch.label} {batch.keys.length} 张</Action>{/if}
    {#if notice}<span role="status">{notice}</span>{/if}
  </div>
  {#if rows.length}
    <div class="table" class:multiple={!app}>
      <vscode-table bordered-rows>
        <vscode-table-header slot="header">
          <vscode-table-header-cell><vscode-checkbox aria-label="全选本页" checked={all} indeterminate={some&&!all} disabled={busy}
            {@attach (el:HTMLElement)=>on(el,'change',()=>selectPage())}></vscode-checkbox></vscode-table-header-cell>
          <vscode-table-header-cell>
            <vscode-toolbar-button label="选择菜单" title="选择菜单" disabled={busy || undefined}
              {@attach (el:HTMLElement)=>on(el,'click',()=>showMenu(el,[{label:'反选当前页',value:'invert'}]))}>⌄</vscode-toolbar-button>
          </vscode-table-header-cell>
          <vscode-table-header-cell><span class="key-heading">卡密</span></vscode-table-header-cell>
          {#if !app}<vscode-table-header-cell>软件</vscode-table-header-cell>{/if}
          <vscode-table-header-cell>类型</vscode-table-header-cell>
          <vscode-table-header-cell>状态</vscode-table-header-cell>
          <vscode-table-header-cell class="devices">设备</vscode-table-header-cell>
          {#each Object.keys(dates) as field}
            {@const key=field as DateField}
            <vscode-table-header-cell aria-sort={sort===key?desc?'descending':'ascending':'none'}>
              <vscode-toolbar-button label={'按'+dates[key]+'排序'} title={'按'+dates[key]+'排序'}
                {@attach (el:HTMLElement)=>on(el,'click',()=>order(key))}>{dates[key]}{sort===key?desc?' ↓':' ↑':''}</vscode-toolbar-button>
            </vscode-table-header-cell>
          {/each}
          <vscode-table-header-cell class="note">备注</vscode-table-header-cell>
          <vscode-table-header-cell>{selectedRows.length?'':'操作'}</vscode-table-header-cell>
        </vscode-table-header>
        <vscode-table-body slot="body">
          {#each rows as row (keyOf(row))}
            {@const id=keyOf(row)}
            {@const expand=expanded===id?'收起详情':'展开详情'}
            <vscode-table-row>
              <vscode-table-cell><vscode-checkbox aria-label={'选择 '+row.id.slice(0,12)} checked={selectedSet.has(id)} disabled={busy}
                {@attach (el:HTMLElementTagNameMap['vscode-checkbox'])=>on(el,'change',()=>{selected=el.checked?[...selected,id]:selected.filter(k=>k!==id);copied='';notice=''})}></vscode-checkbox></vscode-table-cell>
              <vscode-table-cell>
                <vscode-toolbar-button label={expand} title={expand} aria-expanded={expanded===id}
                  {@attach (el:HTMLElement)=>on(el,'click',()=>expanded=expanded===id?'':id)}>
                  <ChevronRight size={16}/>
                </vscode-toolbar-button>
              </vscode-table-cell>
              <vscode-table-cell>
                <div class="value">
                  {#if row.key}
                    <div><code>{row.key}</code>{#if row.first}<br/><span title="首次绑定 IP">{row.first.ip||'未记录'}</span>{/if}</div>
                    <vscode-toolbar-button class:hidden={selectedRows.length>0} label="复制卡密" title="复制卡密" {@attach (el:HTMLElement)=>on(el,'click',()=>void copy([row.key!],id))}>
                      {#if copied===id}<Check size={15}/>{:else}<Copy size={15}/>{/if}
                    </vscode-toolbar-button>
                  {:else}<span title={row.id}>旧卡仅存 ID　{row.id.slice(0,12)}</span>{/if}
                </div>
              </vscode-table-cell>
              {#if !app}<vscode-table-cell title={row.app.name}>{row.app.name}</vscode-table-cell>{/if}
              <vscode-table-cell title={durationLabel(row)}>{durationLabel(row)}</vscode-table-cell>
              <vscode-table-cell>{statusLabels[row.status]}<br/>在线 {row.sessions}</vscode-table-cell>
              <vscode-table-cell class="devices">{row.bound}/{row.max_devices??'不限'}</vscode-table-cell>
              <vscode-table-cell>{dateOf(row.created)}</vscode-table-cell>
              <vscode-table-cell>{row.activated==null?'未激活':dateOf(row.activated)}</vscode-table-cell>
              <vscode-table-cell title={expiry(row)}>{expiry(row)}</vscode-table-cell>
              <vscode-table-cell class="note" title={row.note??''}>{row.note||'—'}</vscode-table-cell>
              <vscode-table-cell>
                {#if !selectedRows.length}<vscode-toolbar-button label="更多操作" title="更多操作" disabled={busy || undefined} {@attach (el:HTMLElement)=>on(el,'click',()=>openMenu(el,row))}><Ellipsis size={16}/></vscode-toolbar-button>{/if}
              </vscode-table-cell>
            </vscode-table-row>
            {#if expanded===id}
              <div class="detail"><span>来源　{row.origin==='import'?'导入':'生成'}</span><span>创建时间　{dateOf(row.created)}</span><span>激活时间　{dateOf(row.activated)}</span>
                <span>到期时间　{expiry(row)}</span><span>卡密时长　{durationLabel(row)}</span><span>设备限制　{row.max_devices??'不限'}</span>
                <span>已用设备　{row.bound}</span><span>解绑次数　{row.unbinds??0}</span><span>首次绑定 IP　{row.first?.ip||'未记录'}</span><span>卡密 ID　{row.id}</span><span>备注　{row.note||'无'}</span></div>
            {/if}
          {/each}
        </vscode-table-body>
      </vscode-table>
    </div>
    <Pager bind:page bind:size total={filtered.length}/>
  {:else if !error && !loadError}<p class="empty" role="status">{loading?'正在加载卡密…':cards.length?'没有符合条件的卡密':'暂无卡密'}</p>{/if}
  <vscode-context-menu bind:this={menu} onvsc-context-menu-select={(e:GlobalEventHandlersEventMap['vsc-context-menu-select'])=>choose(e.detail.value)}></vscode-context-menu>
  {#if modal==='issue'||modal==='import'}
    <IssueDialog {apps} initial={target} {actions} importing={modal==='import'} {close} {done}/>
  {:else if modal==='export'}
    <ExportDialog page={rows} selected={selectedRows} {filtered} {close}/>
  {:else if current&&(modal==='edit'||modal==='detail')}
    <CardDialog row={current} edit={modal==='edit'} {close} done={()=>{close();void load()}}/>
  {/if}
  {#if pending}
    {@const list=pending.items}
    {@const verb=operations[pending.op]}
    <Dialog title={verb+'卡密'} confirm={'确认'+verb} {busy} issue="" submit={change} close={()=>pending=undefined}>
      <p>软件　{[...new Set(list.map(row=>row.app.name))].join('、')}</p>
      <p>{list.length===1?'卡密尾部　…'+(list[0].key||list[0].id).slice(-6):'当前筛选内跨页选中、可'+verb+'的卡密'}，共 {list.length} 张</p>
      {#if pending.op==='unbind'}
        <p>将解除所选卡密的全部设备绑定，结束这些卡密的所有会话。不扣自助解绑次数。</p>
        {#each [...new Set(list.map(row=>row.unbind_effect))] as effect}<p>{effect ?? '请先核对当前软件的解绑策略。'}</p>{/each}
      {/if}
      {#if pending.op==='revoke'}<strong class="danger">删除后无法恢复。</strong>{/if}
    </Dialog>
  {:else if modal==='batch' && batch}
    <Dialog title={batch.label+' '+batch.keys.length+' 张'} confirm="关闭" {busy} issue="" submit={close} escape={close}>
      <vscode-textarea label="卡密" readonly monospace rows={Math.min(10,batch.keys.length+1)} value={batch.keys.join('\n')}></vscode-textarea>
      {#snippet beforeConfirm()}<vscode-toolbar-button label={copied==='batch'?'已复制卡密':'复制卡密'} title={copied==='batch'?'已复制卡密':'复制卡密'} {@attach (el:HTMLElement)=>on(el,'click',()=>void copy(batch!.keys,'batch'))}>{#if copied==='batch'}<Check size={16}/>{:else}<Copy size={16}/>{/if}</vscode-toolbar-button>{/snippet}
    </Dialog>
  {/if}
</section>
<style>
  section { margin:24px clamp(16px,2vw,32px); container-type:inline-size; }
  header, .filters, .actions, .conditions { display:flex; align-items:center; gap:8px; }
  header, .conditions { flex-wrap:wrap; }
  header { margin-bottom:12px; }
  header strong { margin-right:auto; overflow-wrap:anywhere; }
  .toolbar { display:grid; grid-template-columns:minmax(0,1fr) auto; align-items:center; gap:8px; }
  .filters, .actions { min-width:0; min-height:30px; white-space:nowrap; }
  .actions { justify-self:end; max-width:100%; overflow-x:auto; }
  .filters vscode-textfield { flex:1; min-width:90px; max-width:320px; }
  .filters :global(vscode-form-group) { width:110px; }
  .advanced { display:grid; align-items:end; gap:10px; margin-top:12px; grid-template-columns:repeat(auto-fit,minmax(148px,1fr)); }
  .advanced :global(vscode-form-group) { min-width:0; margin:0; }
  .advanced vscode-textfield { width:100%; }
  .conditions { margin-block:10px; }
  .conditions :global(vscode-button) { max-width:100%; overflow:hidden; }
  span, p { color:var(--vscode-descriptionForeground); overflow-wrap:anywhere; }
  .key-heading { color:inherit; }
  .detail { display:grid; grid-template-columns:repeat(auto-fit,minmax(190px,1fr)); gap:12px; padding:16px; background:var(--vscode-editorWidget-background); user-select:text; }
  input { color:var(--vscode-input-foreground); background:var(--vscode-input-background); border:1px solid var(--vscode-input-border); padding:3px; }
  .table { overflow-x:auto; --software: ; --extra:minmax(74px,1fr); }
  .multiple { --software:100px; }
  vscode-table { min-width:930px; }
  .multiple vscode-table { min-width:1030px; }
  vscode-table-body { display:block; }
  vscode-table-header, vscode-table-row {
    display:grid;
    grid-template-columns:36px 32px minmax(150px,2fr) var(--software) 80px 70px 60px repeat(3,minmax(112px,1.1fr)) var(--extra) 48px;
  }
  vscode-table-header-cell, vscode-table-cell { display:flex; align-items:center; min-width:0; height:auto; min-height:34px; width:auto !important; white-space:normal; overflow-wrap:anywhere; }
  .value > div { min-width:0; }
  .value { display:flex; align-items:center; gap:6px; padding-block:5px; }
  .value vscode-toolbar-button { flex:none; }
  .hidden { visibility:hidden; }
  [aria-expanded=true] :global(svg) { transform:rotate(90deg) }
  code { white-space:normal; overflow-wrap:anywhere; word-break:break-all; min-width:0; font-family:var(--vscode-editor-font-family); user-select:all; }
  .empty { text-align:center; padding:48px 0; border-top:1px solid var(--vscode-editorGroup-border); }
  vscode-context-menu { position:fixed; z-index:10; }
  .danger, [role='alert'] { color:var(--vscode-errorForeground); }
  section :global(dialog[aria-label="删除卡密"] vscode-button[type=submit]) { --vscode-button-background:var(--vscode-errorForeground); }
  @container (max-width:780px) {
    .toolbar { grid-template-columns:minmax(0,1fr); }
    .actions { justify-self:start; }
  }
  @container (max-width:920px) {
    .table { --extra: ; }
    .note { display:none; }
    vscode-table { min-width:820px; }
  }
</style>

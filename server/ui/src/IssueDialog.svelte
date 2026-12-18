<script lang="ts">
  import Copy from '@lucide/svelte/icons/copy';
  import Check from '@lucide/svelte/icons/check';
  import { untrack } from 'svelte';
  import { on } from 'svelte/events';
  import '@vscode-elements/elements/dist/vscode-textarea/index.js';
  import { call, type Software } from './Remote.svelte';
  import { dateOf, deviceHint, optionsFor, types, type Issued } from './licenses';
  import { parseCards, type Incoming } from './transfers';
  import Dialog from './Dialog.svelte';
  import Action from './Action.svelte';
  import Choice from './Choice.svelte';
  import Field from './Field.svelte';
  import Pager from './Pager.svelte';
  import Toggle from './Toggle.svelte';
  let { apps, initial, actions, importing, close, done }: {
    apps:Software[]; initial:string;actions:Map<string,string[]>;importing:boolean; close:()=>void;done:(keys:string[])=>void;
  } = $props();
  const available = $derived(apps.filter(a=>a.enabled && (!actions.has(a.id)||actions.get(a.id)?.includes(importing?'import_cards':'issue_many')||(!importing&&actions.get(a.id)?.includes('issue')))));
  let target = $state(untrack(()=>initial || (importing?available[0]?.id??'':'')));
  const targets = $derived(available.filter(a=>!target || a.id===target));
  const noDevices = $derived(targets.every(app=>deviceHint(app)));
  let kind = $state('d24');
  let hours = $state(24);
  let days = $state(1);
  let quantity = $state(1);
  let length = $state(16);
  let devices = $state(1);
  let unbinds = $state(untrack(()=>importing ? 0 : 1));
  let prefix = $state('');
  let method = $state('random');
  let key = $state('');
  const specified = $derived(!importing && method==='specified');
  let note = $state('');
  let raw = $state('');
  let includeExpired = $state(true);
  let infer = $state(false);
  let busy = $state(false);
  let copied = $state(false);
  let error = $state('');
  let progress = $state('');
  let result = $state.raw<{items:Pick<Issued,'key'>[];summary:string}>();
  let preview = $state.raw<{
    signature:string; count:number; skipped:number; plans:string[];
    items:Incoming[]; details:boolean; duplicates:number;
  }>();
  let accepted = $state(false);
  let page = $state(1), size = $state('20');
  const text = $derived(result?.items.map(item=>item.key).join('\n')??'');
  const input = $derived({max_devices:noDevices?undefined:devices, unbinds:noDevices?undefined:unbinds, note:note.trim()||undefined,
    days:kind==='custom'?days:kind.startsWith('d') && kind!=='d0'?Number(kind.slice(1))/24:undefined,
    hours:kind==='hour'?hours:undefined,include_expired:includeExpired,infer});
  const signature = $derived(JSON.stringify([target,targets[0]?.revision,raw,input]));
  const estimate = $derived(preview?.signature===signature ? preview : undefined);
  function duration(row:Incoming) {
    if (row.fixed) return '固定到期';
    if (row.permanent) return '永久卡';
    if (row.days!==undefined) return row.days+' 天';
    if (row.hours!==undefined) return row.hours+' 小时';
    if (input.days) return input.days+' 天';
    return input.hours ? input.hours+' 小时' : row.expires!=null ? '固定到期' : '永久卡';
  }
  let file = $state<HTMLInputElement>()!;
  async function loadFile() {
    try {
      const selected=file.files?.[0]; if (!selected) return;
      if(selected.size>8*1024*1024) throw '文件不能超过 8 MiB';
      raw=await selected.text(); error='';
    } catch(e) {error=String(e)} finally {file.value=''}
  }
  async function submit(previewOnly=false) {
    if(busy) return;
    error=''; busy=true;
    const issued:Pick<Issued,'key'>[]=[];
    let count=0, skipped=0;
    const summary:string[]=[];
    try {
      if(!targets.length) throw '请选择支持此操作且已启用的软件';
      if(importing) {
        if(!target || targets.length!==1) throw '请选择目标软件';
        if(!previewOnly && !estimate) throw '请先解析预估';
        const prior=estimate;
        preview=undefined;accepted=false;page=1;
        const parsed=prior && !previewOnly ? prior : parseCards(raw);
        if(!parsed.items.length) throw '请先输入卡密';
        skipped=parsed.duplicates;
        const batches:Incoming[][]=[];
        let bytes=0;
        for (const item of parsed.items) {
          const size=new TextEncoder().encode(JSON.stringify(item)).length+1;
          if(size>14000) throw '单条数据过长';
          if(!batches.length || bytes+size>14000 || batches.at(-1)!.length===100){batches.push([]);bytes=0;}
          batches.at(-1)!.push(item);bytes+=size;
        }
        const original=signature;
        const parameters=input;
        const plans:string[]=[];
        const destination=targets[0];
        for(const [index,items] of batches.entries()) {
          const data=await call<{count:number;skipped:number;plan:string}>(destination,previewOnly?'import_preview':'import_cards',{
            ...parameters,items,plan:previewOnly?undefined:prior?.plans[index],
          });
          if (previewOnly) {
            if (!data.plan || data.plan.length!==items.length) throw '此软件不支持核对导入结果，请先更新发卡业务';
            plans.push(data.plan);
          } else {
            for (const [i,item] of items.entries()) if (data.plan[i]==='1') issued.push(item);
          }
          count+=data.count; skipped+=data.skipped;
          progress=(previewOnly?'已预估 ':'已导入 ')+count+' 张';
        }
        if(previewOnly) preview={signature:original,count,skipped,plans,items:parsed.items,details:parsed.details,duplicates:parsed.duplicates};
        else result={items:issued,summary:'已导入 '+count+' 张，跳过 '+skipped+' 张'};
      } else if (specified) {
        if (targets.length !== 1) throw '请指定一个目标软件';
        const card = await call<Issued>(targets[0],'issue',{...input,key});
        result = {items:[card],summary:targets[0].name+' 1 张'};
      } else {
        if(!Number.isInteger(quantity)||quantity<1||quantity>10000) throw '生成数量应为 1–10000';
        if(!Number.isInteger(length)||length<8||length>64) throw '卡密长度应为 8–64 位';
        const common={...input,prefix,length};
        const total=quantity;
        for(const app of targets) {
          const parameters=deviceHint(app)?{...common,max_devices:undefined,unbinds:undefined}:common;
          if(actions.get(app.id)?.includes('issue')&&!actions.get(app.id)?.includes('issue_many')){
            if(total!==1) throw '此软件仅支持单张生成';
            issued.push(await call<Issued>(app,'issue',parameters));summary.push(app.name+' 1 张');continue;
          }
          for(let offset=0;offset<total;offset+=100){
            const data=await call<{items:Issued[]}>(app,'issue_many',{...parameters,count:Math.min(100,total-offset)});
            issued.push(...data.items);
            progress='已生成 '+issued.length+' / '+total*targets.length;
          }
          summary.push(app.name+' '+total+' 张');
        }
        result={items:issued,summary:summary.join('，')};
      }
    } catch(e) {
      error=String(e);
      if(issued.length) result={items:issued,summary:importing?'已导入 '+count+' 张，请重新预估剩余数据。':'生成中断，以下卡密已保存。'};
    } finally {busy=false;progress=''}
  }
  async function copy() {
    try {await navigator.clipboard.writeText(text);copied=true;}
    catch {error='无法写入剪贴板，请选中卡密后手动复制。'}
  }
</script>
{#if result}
  <Dialog title={importing?'导入结果':'已生成 '+result.items.length+' 张卡密'} confirm="完成" {busy} issue={error} submit={()=>done(result!.items.map(item=>item.key))}>
    <p>{result.summary}</p>
    {#if result.items.length}<vscode-textarea label="卡密" readonly monospace spellcheck={false} rows={Math.min(10,result.items.length+1)} value={text}></vscode-textarea>{/if}
    {#snippet beforeConfirm()}
      {#if result?.items.length}<vscode-toolbar-button label={copied?'已复制卡密':'复制卡密'} title={copied?'已复制卡密':'复制卡密'} {@attach (el:HTMLElement)=>on(el,'click',copy)}>{#if copied}<Check size={16}/>{:else}<Copy size={16}/>{/if}</vscode-toolbar-button>{/if}
    {/snippet}
  </Dialog>
{:else}
  <Dialog wide title={importing?'导入卡密':'生成卡密'} confirm={importing?'确认导入':'生成'} {busy} issue={error} submit={()=>submit()} {close}
    blocked={!targets.length || (specified && targets.length!==1) || (importing && (!estimate?.count || (estimate.details && !accepted)))}>
    <fieldset disabled={busy}>
      {#if importing}
        <p>支持每行一张卡密的 TXT、详细 TXT、带表头的 CSV 及 JSON。文件中的参数优先，下方表单只补充缺失值。</p>
        <input type="file" accept=".txt,.csv,.json" hidden bind:this={file} onchange={loadFile} />
        <Action click={()=>file.click()}>从文件导入</Action>
        <vscode-textarea label="卡密内容" rows={4} placeholder="粘贴卡密内容" value={raw}
          {@attach (el:HTMLElementTagNameMap['vscode-textarea'])=>on(el,'input',()=>raw=el.value)}></vscode-textarea>
      {/if}
      {#if apps.length > 1}
        <Choice label="目标软件" bind:value={target} options={importing?optionsFor(available):{'':'所有活跃软件',...optionsFor(available)}} />
      {:else if apps[0]}<span>{apps[0].name}</span>{/if}
      {#if !importing && targets.every(app=>actions.get(app.id)?.includes('issue'))}
        <Choice id="issue-mode" label="发卡方式" bind:value={method} options={{random:'随机生成',specified:'指定卡密'}} />
        {#if specified}
          {#if targets.length>1}<p class="hint">指定卡密时请选择一个目标软件。</p>{/if}
          <Field id="specified-key" label="指定卡密" bind:value={key} />
        {/if}
      {/if}
      {#if apps.length > 1 && !target && !importing && !specified}<p class="hint">为每个已启用的软件各生成一份，共 {quantity*targets.length} 张。</p>{/if}
      <div class="fields">
        <Choice id="duration" label="卡密类型" bind:value={kind} options={{...types,custom:'自定义天数'}} />
        {#if kind==='hour'}<Field id="hours" label="时长（小时）" bind:value={hours} min={1} max={876000} required />
        {:else if kind==='custom'}<Field id="custom-days" label="有效天数" bind:value={days} min={1} max={36500} required />{/if}
      </div>
      {#if !importing && !specified}
        <div class="fields">
          <Field id="quantity" label="生成数量（1–10000）" min={1} max={10000} required bind:value={quantity} />
          <Field id="key-length" label="卡密长度（8–64）" min={8} max={64} required bind:value={length} />
        </div>
      {/if}
      {#each targets as app}
        {#if deviceHint(app)}<p class="hint">{targets.length>1?app.name+'：':''}{deviceHint(app)}</p>{/if}
      {/each}
      {#if !noDevices}
        <div class="fields">
          <Field id="devices" label="设备限制" min={1} max={9999} required bind:value={devices} />
          <Field id="unbinds" label="解绑次数" min={0} max={99} required bind:value={unbinds} />
        </div>
      {/if}
      {#if !importing && !specified}
        <Field id="prefix" label="卡密前缀" bind:value={prefix} />
        <p class="hint">例如总长 16 位，前缀 VIP- 占 4 位，随机部分为 12 位。</p>
      {/if}
      <Field id="note" label="备注" bind:value={note} />
      {#if importing}
        <Toggle label="导入已过期的卡" bind:checked={includeExpired} />
        <Toggle label="缺少激活时间时按到期时间倒推" bind:checked={infer} />
        {#if estimate}
          <p role="status">预计导入 {estimate.count} 张，跳过 {estimate.skipped} 张</p>
          {#if estimate.details}
            <p>将按目标软件重新建卡，创建时间和来源更新。原软件、ID、状态、绑定设备、首次绑定 IP、会话及业务数据不迁移。</p>
            <Toggle label="接受以上差异" bind:checked={accepted} />
          {/if}
          {@const decisions=estimate.plans.join('')}
          <p class="hint">重复项不覆盖。{estimate.duplicates?'文件内已合并 '+estimate.duplicates+' 张重复卡密。':''}{noDevices?'文件中的设备和解绑参数仅保存，当前不生效。':''}</p>
          {#each estimate.items.slice((page-1)*Number(size),page*Number(size)) as row,index}
            <p class="record">{decisions[(page-1)*Number(size)+index]==='1'?'导入':'跳过'}　<code>{row.key}</code>　{duration(row)}　设备 {row.max_devices??input.max_devices??(noDevices?'未设置':1)}{row.max_devices!=null||!noDevices?' 台':''}　可解绑 {row.unbinds??input.unbinds??0} 次<br/>
              激活 {row.activated!==undefined?dateOf(row.activated):row.expires!==undefined?(infer?'按有效期倒推':'导入时'):'未激活'}
              {#if row.expires!==undefined}　到期 {dateOf(row.expires)}{/if}
              {#if row.note??input.note}　备注 {row.note??input.note}{/if}
            </p>
          {/each}
          {#if estimate.items.length>20}<Pager bind:page bind:size total={estimate.items.length}/>{/if}
        {/if}
      {/if}
      {#if progress}<p role="status">{progress}</p>{/if}
    </fieldset>
    {#snippet beforeConfirm()}{#if importing}<Action disabled={busy||!raw.trim()} click={()=>submit(true)}>解析预估</Action>{/if}{/snippet}
  </Dialog>
{/if}
<style>.record { overflow-wrap:anywhere } fieldset { border:0; min-width:0; padding:0; margin:0 } fieldset:disabled { pointer-events:none } vscode-textarea { margin-top:10px }</style>

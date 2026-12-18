<script lang="ts">
  import { untrack } from 'svelte';
  import { call } from './Remote.svelte';
  import { dateOf, deviceHint, durationLabel, expiry, statusLabels, type License } from './licenses';
  import Toggle from './Toggle.svelte';
  import Dialog from './Dialog.svelte';
  import Field from './Field.svelte';
  import Choice from './Choice.svelte';
  let {row, edit, close, done}:{row:License;edit:boolean;close:()=>void;done:()=>void}=$props();
  let devices=$state(untrack(()=>row.limit??row.max_devices??1));
  let unbinds=$state(untrack(()=>row.unbinds??0));
  let note=$state(untrack(()=>row.note??''));
  let adjust=$state('keep');
  let amount=$state(24);
  let busy=$state(false);
  let issue=$state('');
  const hint = $derived(deviceHint(row.app));
  const unlimited = $derived(row.app.settings.verify_device === undefined && row.max_devices == null);
  let setLimit = $state(false);
  const input = $derived({
    id: row.id,
    max_devices: !hint && (unlimited ? setLimit : devices !== (row.limit ?? row.max_devices ?? 1)) ? devices : undefined,
    unbinds: !hint && unbinds !== (row.unbinds ?? 0) ? unbinds : undefined,
    note: note !== (row.note ?? '') ? note : undefined,
    adjust, amount: adjust === 'keep' ? undefined : amount,
  });
  type Preview = Pick<License, 'days' | 'hours' | 'expires'> & {changed:boolean; invalidate?:boolean};
  let preview = $state.raw<{input:typeof input; result:Preview}>();
  const result = $derived(preview?.input === input ? preview.result : undefined);
  const needsPreview = $derived(adjust !== 'keep' || input.max_devices !== undefined || input.unbinds !== undefined);
  const unchanged = $derived(!needsPreview && input.note === undefined);
  async function save(){
    if(!edit || unchanged) return close();
    busy=true; issue='';
    try {
      if(needsPreview && !result){
        const current = input;
        preview = {input:current, result:await call<Preview>(row.app,'preview_license',current)};
        return;
      }
      await call(row.app,'edit_license',input);
      done();
    } catch(e){issue=String(e)} finally {busy=false}
  }
</script>
<Dialog title={edit?'编辑卡密':'卡密详情'} wide confirm={!edit?'完成':needsPreview && !result?'预览调整':'保存'}
  blocked={edit && (unchanged || result?.changed === false)} {busy} {issue} submit={save} close={edit?close:undefined}>
  <code>{row.key??row.id}</code>
  <p>{statusLabels[row.status]}　在线 {row.sessions}　{durationLabel(row)}　{expiry(row)}</p>
  {#if edit}
    {#if hint}<p class="hint">{hint}</p>{/if}
    <div class="fields">
      {#if !hint}
        {#if unlimited}<Toggle label="设置设备限制（当前不限）" bind:checked={setLimit} />{/if}
        {#if !unlimited || setLimit}<Field id="card-devices" label="设备限制" min={1} max={9999} required bind:value={devices} />{/if}
        <Field id="card-unbinds" label="解绑次数" min={0} max={99} required bind:value={unbinds} />
      {/if}
      <Choice id="card-adjust" label="时长调整" bind:value={adjust} options={{keep:'不修改',...(row.hours||row.days||row.expires!=null?{add:'延长',subtract:'缩短'}:{}),set:'重新设置'}} />
      {#if adjust!=='keep'}<Field id="card-amount" label="时长（小时）" min={1} max={876000} required bind:value={amount} />{/if}
    </div>
    {#if adjust==='set' && row.activated}<p class="hint">到期时间从保存时起算，预览按当前时间估算。</p>
    {:else if adjust!=='keep'}<p class="hint">{row.activated?'按原到期时间增减，保留卡种。':'调整首次激活后可用的时长。'}</p>{/if}
    <Field id="card-note" label="备注" bind:value={note} />
    {#if result}
      <p role="status">{#if result.changed}调整后　{durationLabel(result)}　{result.expires != null ? '到期时间 '+dateOf(result.expires) : '首次激活后生效'}
        {#if result.invalidate}　将结束该卡的现有会话。{/if}
      {:else}没有变化。{/if}</p>
    {/if}
  {:else}
    <dl>
      {#each Object.entries({'软件':row.app.name,'创建时间':dateOf(row.created),'激活时间':dateOf(row.activated),'首次绑定':dateOf(row.first?.time),'首次绑定 IP':row.first?.ip||'未记录','卡密 ID':row.id,'已用设备':row.bound,'设备限制':row.max_devices??'不限制','可解绑次数':row.unbinds??0,'备注':row.note||'无'}) as [label,value]}
        <dt>{label}</dt><dd>{value}</dd>
      {/each}
    </dl>
  {/if}
</Dialog>
<style>dl {display:grid;grid-template-columns:auto 1fr;gap:10px} dt {color:var(--vscode-descriptionForeground)} code,dd {overflow-wrap:anywhere;user-select:text}</style>

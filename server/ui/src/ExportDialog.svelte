<script lang="ts">
  import { untrack } from 'svelte';
  import Choice from './Choice.svelte';
  import Toggle from './Toggle.svelte';
  import Dialog from './Dialog.svelte';
  import { download } from './files';
  import { exportCards } from './transfers';
  import type { License } from './licenses';
  let { page, selected, filtered, close }: {page:License[];selected:License[];filtered:License[];close:()=>void} = $props();
  let scope = $state(untrack(()=>selected.length?'selected':'page'));
  let format = $state('txt');
  let method = $state('clipboard');
  let details = $state(false);
  let busy = $state(false);
  let issue = $state('');
  const rows = $derived(scope==='selected'?selected:scope==='page'?page:filtered);
  async function save() {
    busy=true;
    try {
      const text=exportCards(rows,format,details);
      if(method==='clipboard') await navigator.clipboard.writeText(text);
      else download('卡密-'+rows.length+'.'+format, [format==='csv'?'\uFEFF':'', text]);
      close();
    } catch(e) { issue=String(e); } finally { busy=false; }
  }
</script>
<Dialog title="导出卡密" confirm="导出" {busy} {issue} {close} submit={save} blocked={!rows.length}>
  <div class="stack">
    <Choice label="导出范围" bind:value={scope} options={{page:'当前页 '+page.length+' 张',selected:'已选 '+selected.length+' 张',filtered:'全部筛选结果 '+filtered.length+' 张'}} />
    <Choice label="导出格式" bind:value={format} options={{txt:'TXT（纯文本）',csv:'CSV（Excel 可打开）',json:'JSON'}} />
    <Toggle label="包含详细信息" bind:checked={details} />
    <p class="hint">{details?'详细导出包含时长、设备上限、解绑次数和备注。重新导入不恢复设备绑定、封禁或冻结状态。':'只导出卡密，重新导入时需指定授权参数。'}卡密导出不能代替数据库备份。</p>
    <Choice label="导出方式" bind:value={method} options={{clipboard:'复制到剪贴板',file:'保存为文件'}} />
  </div>
</Dialog>

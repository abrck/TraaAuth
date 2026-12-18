<script lang="ts">
  import Action from './Action.svelte';
  import Choice from './Choice.svelte';
  let {page=$bindable(),size=$bindable(),total}:{page:number;size:string;total:number}=$props();
  const pages=$derived(Math.max(1,Math.ceil(total/Number(size))));
  const numbers=$derived(Array.from({length:pages},(_,i)=>i+1).filter(n=>n===1||n===pages||Math.abs(page-n)<3));
  let jump=$state<HTMLInputElement>()!;
  function go() { if(jump.value) page=Math.max(1,Math.min(pages,Math.floor(Number(jump.value))));jump.value=''; }
  $effect(()=>{if(page>pages) page=pages;});
</script>
<footer>
  <span>显示 {total?(page-1)*Number(size)+1:0}–{Math.min(total,page*Number(size))}，共 {total} 条</span>
  <Choice compact label="每页条数" bind:value={size} options={{'20':'每页 20 条','50':'每页 50 条','100':'每页 100 条'}} />
  <Action disabled={page===1} click={()=>page--}>上一页</Action>
  {#each numbers as n,i}
    {#if i&&n-numbers[i-1]>1}…{/if}
    <Action primary={n===page} click={()=>page=n}>{n}</Action>
  {/each}
  <Action disabled={page===pages} click={()=>page++}>下一页</Action>
  <input aria-label="跳转页码" type="number" min="1" max={pages} placeholder="页码" bind:this={jump} onkeydown={e=>{if(e.key==='Enter')go()}} />
  <Action click={go}>跳转</Action>
</footer>
<style>
  footer {display:flex;align-items:center;flex-wrap:wrap;gap:6px;margin:14px 0} span {margin-right:auto}
  input {width:64px;color:var(--vscode-input-foreground);background:var(--vscode-input-background);border:1px solid var(--vscode-input-border);padding:4px}
</style>

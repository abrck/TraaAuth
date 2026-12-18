<script module lang="ts">
  import {
    Chart, ArcElement, CategoryScale, DoughnutController, Legend, LinearScale,
    LineController, LineElement, PointElement, Tooltip,
  } from 'chart.js';
  Chart.register(ArcElement, CategoryScale, DoughnutController, Legend, LinearScale,
    LineController, LineElement, PointElement, Tooltip);
</script>

<script lang="ts">
  import Action from './Action.svelte';
  let series = $state('全部');
  import { statusLabels, type Overview } from './licenses';

  let { stats, dark }: { stats: Overview; dark: boolean } = $props();
  let trend: HTMLCanvasElement;
  let ring = $state<HTMLCanvasElement>();
  const states = Object.keys(statusLabels) as (keyof typeof statusLabels)[];
  const total = $derived(Object.values(stats.status).reduce((sum, n) => sum + n, 0));
  const labels = $derived(stats.created.map((_, i) => {
    const date = new Date((stats.today - 6 + i) * 86400000);
    return (date.getUTCMonth() + 1) + '/' + date.getUTCDate();
  }));

  $effect(() => {
    // 主题切换时重新解析 VS Code 色值，Canvas 不会自动继承 CSS 变量。
    void dark;
    const css = getComputedStyle(document.documentElement);
    const token = (name: string) => css.getPropertyValue('--vscode-' + name).trim();
    const color = token('charts-foreground');
    const grid = { color: token('chart-guide') };
    const palette = ['blue', 'green', 'orange', 'red', 'purple'].map(name => token('charts-' + name));
    const legend = { labels: { color, usePointStyle: true, boxHeight: 7, boxWidth: 7, padding: 15 },
      position: 'bottom' as const, onClick: () => {} };
    const line = new Chart(trend, {
      type: 'line', data: { labels, datasets: [
        { label: '新增', hidden: series === '激活', data: stats.created, borderColor: palette[0], backgroundColor: palette[0] },
        { label: '激活', hidden: series === '新增', data: stats.activated, borderColor: palette[1], backgroundColor: palette[1] },
      ] },
      options: {
        animation: false, maintainAspectRatio: false, plugins: { legend },
        interaction: { mode: 'index', intersect: false },
        elements: { line: { borderWidth: 2 }, point: { radius: 3 } },
        scales: {
          x: { grid: { display: false }, ticks: { color } },
          y: { grid, beginAtZero: true, suggestedMax: 1, ticks: { color, precision: 0, maxTicksLimit: 6 } },
        },
      },
    });
    const pie = total && ring ? new Chart(ring, {
      type: 'doughnut', data: {
        labels: states.map(state => statusLabels[state] + ' ' + stats.status[state]),
        datasets: [{ data: states.map(state => stats.status[state]), backgroundColor: palette,
          borderWidth: 2, borderColor: token('editor-background') }],
      },
      options: { animation: false, maintainAspectRatio: false, cutout: '70%',
        plugins: { legend, tooltip: { callbacks: { label: item =>
          item.label + ' (' + (item.parsed * 100 / total).toFixed(1) + '%)' } } } },
    }) : undefined;
    return () => { line.destroy(); pie?.destroy(); };
  });
</script>

<div class="charts">
  <div>
    <div class="series"><h3>近 7 天趋势</h3>{#each ['新增','激活','全部'] as name}<Action primary={series===name} click={() => series=name}>{name}</Action>{/each}</div>
    <div class="plot">
      <canvas bind:this={trend} aria-label={labels.map((date, i) => date + ' 新增 ' + stats.created[i] + ' 激活 ' + stats.activated[i]).join('，')}></canvas>
    </div>
  </div>
  <div>
    <h3>卡密状态</h3>
    <div class="plot">
      {#if total}
        <canvas bind:this={ring} aria-label={states.map(s => statusLabels[s] + ' ' + stats.status[s]).join('，')}></canvas>
      {:else}
        <p>暂无卡密</p>
      {/if}
    </div>
  </div>
</div>

<style>
  .series { display:flex; align-items:center; gap:6px; flex-wrap:wrap } .series h3 { margin-right:auto }
  .charts { display: grid; grid-template-columns: minmax(0, 1.6fr) minmax(260px, 1fr); gap: 28px; }
  .plot { position: relative; height: 242px; min-width: 0; }
  p { text-align: center; padding-top: 85px; color: var(--vscode-descriptionForeground); }
  @container (max-width: 650px) { .charts { grid-template-columns: minmax(0, 1fr); gap: 8px; } }
</style>

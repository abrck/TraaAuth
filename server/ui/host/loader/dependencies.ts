import { commonDependencies } from '../shared/dependencies';
import * as workspace from '../workspace.svelte';
import * as charts from 'chart.js';
import Check from '@lucide/svelte/icons/check';
import KeyRound from '@lucide/svelte/icons/key-round';
import Ellipsis from '@lucide/svelte/icons/ellipsis';
import LayoutGrid from '@lucide/svelte/icons/layout-grid';
import LayoutDashboard from '@lucide/svelte/icons/layout-dashboard';
import Database from '@lucide/svelte/icons/database';

const dependencies = new Map<string, object>(Object.entries({
  ...commonDependencies,
  '@lucide/svelte/icons/layout-grid': LayoutGrid, '@lucide/svelte/icons/layout-dashboard': LayoutDashboard,
  '@lucide/svelte/icons/database': Database, '@lucide/svelte/icons/check': Check,
  '@lucide/svelte/icons/key-round': KeyRound, '@lucide/svelte/icons/ellipsis': Ellipsis,
  'chart.js': charts,
}));

// 工作区也调用加载器，在模块初始化完成后再解析它的导出。
export function dependency(name: string) {
  return name === '/ui/host/workspace.svelte' ? workspace : dependencies.get(name);
}

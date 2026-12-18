import { commonDependencies } from '../shared/dependencies';
import * as sources from '../sources';
import * as desktop from '../window';
import * as session from '../session.svelte';
import Home from '@lucide/svelte/icons/house';

export const dependencies = new Map<string, object>(Object.entries({
  ...commonDependencies,
  '@lucide/svelte/icons/house': Home,
  '/host/window': desktop, '/host/sources': sources, '/host/session.svelte': session,
}));

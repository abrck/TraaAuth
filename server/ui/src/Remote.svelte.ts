export type Settings = { description: string; verify_device?: boolean; free_mode: boolean; session_timeout?: number; verify_interval?: number; auto_update?: boolean; version?: string; update_url?: string; unbind_policy?: string; unbind_hours?: number };
export type Software = { settings: Settings; id: string; name: string; revision: number; enabled: boolean };
export type Document = Software & { source: string };
type Listing = { apps: Software[]; software?: string };

export type ActivityPath = 'app:activity' | 'app:devices' | 'app:audit';
export type ActivityScope = { software:string; license?:string; key?:string; device?:string };
export type OpenActivity = (path:ActivityPath, scope:ActivityScope) => void;

export const sections: Record<string,string> = {
  'app:page': '自定义页面', 'app:dashboard': '仪表盘', 'app:cards': '卡密管理',
  'app:activity': '会话', 'app:devices': '绑定设备', 'app:audit': '操作记录', 'app:data': '自定义数据',
  'app:diagnostics': '运行诊断',
};

export function pagePath(id: string) {
  return 'app:' + id;
}

export function licensesPath(id: string) {
  return pagePath(id) + '/licenses';
}

export function sourcePath(id: string) {
  return resourceRoot(id) + 'backend/main.lua';
}

export function resourceRoot(id: string) {
  return '/resources/' + id + '/';
}

export function softwareId(path: string) {
  return path.slice(4).split('/')[0];
}

export async function request<T>(op: string, fields: { app?: Pick<Software, 'id' | 'revision'>; settings?: Settings; path?: string; binary?: boolean; offset?: number; size?: number; transfer?: string; version?: string; incremental?: boolean; watch?: boolean; expected?: string; parent?: string; folder?: boolean; action?: string; input?: string | Record<string, unknown>; name?: string; source?: string; enabled?: boolean } = {}, signal?: AbortSignal) {
  const { app, ...args } = fields;
  const response = await fetch('/api/manage', {
    method: 'POST', signal, headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ op, id: app?.id, revision: app?.revision, ...args }),
  });
  if (response.status === 503) throw '连接已中断，请重新打开服务器';
  if (op === 'diagnostics_list' && (response.status === 401 || response.status === 403)) throw '没有查看运行诊断的权限';
  const reply = await response.json();
  if (!response.ok && op === 'diagnostics_list') {
    if (response.status === 400 && reply.error === '未知操作') throw '此服务器不支持运行诊断';
    if (response.status === 422) throw '无法检查运行诊断权限';
    if (response.status === 409) {
      if (reply.error === '软件已更新，请刷新后重新打开源码') throw '软件已更新，请刷新后重试';
      throw '当前策略不允许查看运行诊断';
    }
    throw '无法读取运行诊断，请稍后重试';
  }
  if (!response.ok) throw reply.error;
  if (reply.protocol !== 'traaauth/1') throw '不兼容的服务器';
  return reply.data;
}

export async function manageActions(app: Software) {
  const { manage } = await request<{ manage: string[] }>('actions', { app });
  return manage;
}

export function call<T>(app: Software, action: string, input: Record<string, unknown> = {}) {
  return request<T>('invoke', { app, action, input });
}

export async function* actionPages<T extends { after?: string }>(app: Software, action: string, input: Record<string, unknown>) {
  let after: string | undefined;
  do {
    const page: T = await call<T>(app, action, { ...input, after });
    if (page.after && page.after === after) throw '分页位置未更新';
    yield page;
    after = page.after;
  } while (after);
}

export async function collect<T>(app: Software, action: string, input: Record<string, unknown> = {}, current = () => true) {
  const rows: T[] = [];
  for await (const page of actionPages<{ items: T[]; after?: string }>(app, action, input)) {
    if (!current()) return [];
    if (Array.isArray(page.items)) rows.push(...page.items);
  }
  return rows;
}

export class Remote {
  apps = $state.raw<Software[]>([]);
  error = $state('');
  scope = $state<string>();
  private refreshing = false;

  constructor(private readonly sync: (apps: Software[]) => Promise<void>) {}

  find(path: string) {
    const id = softwareId(path);
    return this.apps.find(app => app.id === id);
  }

  resourceOwner(path: string) {
    if (!path.startsWith('/resources/')) return;
    return this.apps.find(app => path.startsWith(resourceRoot(app.id)));
  }

  label(path: string) {
    if (sections[path]) return sections[path];
    if (!path.startsWith('app:')) return path.split('/').at(-1)!;
    const name = this.find(path)?.name ?? '已删除的软件';
    if (this.scope) return path.endsWith('/licenses') ? '卡密管理' : path.endsWith('/main.lua') ? 'main.lua' : '概览';
    if (path.endsWith('/licenses')) return '卡密管理 · ' + name;
    return path.endsWith('/main.lua') ? name + ' / main.lua' : name;
  }

  async refresh() {
    if (this.refreshing) return;
    this.refreshing = true;
    let current = this.apps;
    try {
      const { apps, software } = await request<Listing>('list');
      if (this.apps !== current) return;
      this.scope = software;
      this.apps = current = apps;
      this.error = '';
      await this.sync(apps);
    } catch (reason) {
      if (this.apps === current) this.error = String(reason);
    } finally {
      this.refreshing = false;
    }
  }

  update(app: Software) {
    const others = this.apps.filter(item => item.id !== app.id);
    this.apps = [...others, app].sort((a, b) => a.name.localeCompare(b.name));
  }

  remove(id: string) {
    this.apps = this.apps.filter(item => item.id !== id);
  }
}

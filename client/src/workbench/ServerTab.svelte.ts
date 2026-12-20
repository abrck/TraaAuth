import { serverResource, type Target } from '../../host/sources';
import type SideBar from './SideBar.svelte';
import { SourceFile } from './SourceFile.svelte';

const effects = { rebuild: '重新构建后生效', restart: '重启服务后生效', new: '用于新建软件' };

type Directory = {
  coreEffect?: 'rebuild' | 'restart';
  maintenance: true; entries: string[]; writable: string[]; writableFiles: string[]; protected: string[];
};
type Preview = { size: number; image?: string; large?: boolean };

export function address(target: Target) {
  return target.host.includes(':') ? `[${target.host}]:${target.port}` : `${target.host}:${target.port}`;
}

export function displayName(target: Target) {
  return target.name || address(target);
}

// 本地路径以 / 开头。远程文件使用保存的目标和实际地址作命名空间，改地址后不能接手原草稿。
export function serverKey(target: Target) {
  return 'app:server-' + target.id + ':' + encodeURIComponent(address(target));
}

export class ServerTab {
  tree = $state<SideBar>();
  workspace = $state.raw<Directory>();
  expanded = new Set<string>();
  treeOpen = true;
  targetOpen = true;
  issue = $state('');
  loading = $state(false);
  feedback = $state<Record<string, string>>({});
  previews = $state<Record<string, Preview>>({});
  errors = $state<Record<string, string>>({});
  comparison = $state.raw<{ file: SourceFile; text: string }>();
  readonly key: string;
  readonly id: string;
  readonly title: string;

  constructor(readonly target: Target, private connected: () => boolean, private files: Record<string, SourceFile>,
    private tabs: string[], private pin: (key: string) => void, previous?: ServerTab) {
    this.key = serverKey(target);
    this.id = target.id;
    this.title = address(target);
    if (previous) {
      this.expanded = previous.expanded;
      this.treeOpen = previous.treeOpen;
      this.targetOpen = previous.targetOpen;
      this.previews = previous.previews;
    }
  }

  get online() { return this.connected(); }

  impact(path: string) {
    return this.workspace?.writableFiles.includes(path)
      ? '影响整台服务器，' + effects[this.workspace.coreEffect ?? 'rebuild'] : effects.new;
  }

  private async request<T>(op: string, args = {}) {
    if (!this.online) throw '连接已断开，请重新连接原服务器';
    return serverResource<T>(this.id, { op, ...args });
  }

  async refresh() {
    if (this.loading) return;
    this.loading = true;
    try {
      const next = await this.request<Directory>('workspace');
      if (!next.maintenance) throw '服务器未开放资源维护';
      this.workspace = next;
      this.issue = '';
      for (const key of this.tabs) {
        if (key.startsWith(this.key + '/')) void this.read(key.slice(this.key.length));
      }
    } catch (reason) {
      this.workspace = undefined;
      const text = String(reason);
      this.issue = text.includes('未启用资源维护') ? '资源维护未开启' : text;
    } finally { this.loading = false; }
  }

  edit(path: string, text: string, previous?: SourceFile) {
    const key = this.key + path;
    delete this.feedback[path];
    const ws = this.workspace;
    const readOnly = ws ? !(ws.writableFiles.includes(path) || ws.writable.some(root => path.startsWith(root))) : previous?.readOnly;
    this.files[key] = new SourceFile(path, text, () => {
      this.pin(key);
      delete this.feedback[path];
    }, readOnly, previous);
  }

  async read(path: string, compare = false) {
    const key = this.key + path;
    try {
      const result = await this.request<{ text: string } | Preview>('read_resource', { path });
      if (!this.tabs.includes(key)) return;
      delete this.errors[path];
      const file = this.files[key];
      if (file?.saving) return;
      if ('text' in result) {
        if (file?.dirty) {
          file.conflict = result.text === file.base ? '' : '服务器文件已更改，请核对后再保存';
          if (compare) this.comparison = { file, text: result.text };
        } else if (!file || file.base !== result.text) {
          this.edit(path, result.text);
          delete this.previews[path];
        }
      } else if (file?.dirty) file.conflict = '服务器文件已无法作为文本打开';
      else {
        delete this.files[key];
        this.previews[path] = result;
      }
    } catch (error) {
      if (this.tabs.includes(key)) this.errors[path] = String(error);
    }
  }

  useRemote() {
    if (!this.comparison) return;
    const { file, text } = this.comparison;
    if (!window.confirm('放弃对“' + this.title + ' ' + file.path + '”的更改？')) return;
    this.edit(file.path, text);
    this.comparison = undefined;
  }

  async save(file: SourceFile) {
    if (!this.online || !this.workspace) { file.error = this.issue || '请重新连接原服务器'; return; }
    let feedback = '';
    await file.save(async (path, expected, source) => {
      const { effect } = await this.request<{ effect: keyof typeof effects }>('save_source', { path, expected, source });
      this.issue = '';
      // 旧服务端用 restart 表示需要重建镜像。
      feedback = '已保存，' + effects[effect === 'restart' && !this.workspace?.coreEffect ? 'rebuild' : effect];
    });
    if (feedback && !file.dirty) this.feedback[file.path] = feedback;
  }

  forget(path: string) {
    delete this.previews[path];
    delete this.errors[path];
    delete this.feedback[path];
  }

  async create(parent: string, name: string, folder: boolean) {
    const { path } = await this.request<{ path: string }>('create_source', { parent, name, folder });
    if (!folder) await this.refresh();
    return path;
  }

  async change(path: string, next?: { parent: string; name: string }) {
    if (next) return (await this.request<{ path: string }>('move_source', { path, ...next })).path;
    await this.request('delete_source', { path });
  }
}

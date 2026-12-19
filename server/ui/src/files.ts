import { request } from './Remote.svelte';
import { workspace, checkSource } from '../host/workspace.svelte';

const blockSize = 256 * 1024;

function encode(block: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(block);
  });
}

export const importActions = [
  { label: '导入文件…', value: 'import' },
  { label: '导入文件夹…', value: 'import-folder' },
];

// 在本机跳过工作区隐藏项和签名凭据，避免把内容发往服务器。
const ignored = new Set([
  '.gitkeep', '.npmrc', '.cache', 'node_modules', '.git', '.deps', '.ssh', '.htpasswd', '.env',
  'key.properties', 'keystore.properties',
]);
function checkName(name: string) {
  const lower = name.toLowerCase();
  if (ignored.has(lower) || lower.startsWith('.env.') || /^id_[a-z0-9]+$/.test(lower)
    || /\.(pem|key|p12|pfx|p8|pk8|ppk|jks|keystore|mobileprovision|provisionprofile)$/.test(lower)) {
    throw '已跳过隐藏项或凭据';
  }
}

// 拖放事件返回后浏览器会清空 items，必须在第一次等待前取得所有入口。
function droppedItems(data: DataTransfer) {
  const entries: (File | FileSystemEntry)[] = [];
  for (const item of data.items) {
    if (item.kind !== 'file') continue;
    const entry = item.webkitGetAsEntry?.() ?? item.getAsFile();
    if (entry) entries.push(entry);
  }
  return entries.length ? entries : Array.from(data.files);
}

export async function importResources(root: string, source: File[] | DataTransfer, progress: (path: string) => void) {
  const selected = Array.isArray(source) ? source : droppedItems(source);
  const folders = new Set(workspace.snapshot.entries);
  const failures = new Map<string, string>();
  let last: string | undefined;

  async function visit(parent: string, item: File | FileSystemEntry) {
    const names = item instanceof File
      ? item.webkitRelativePath?.split('/').slice(0, -1) ?? []
      : item.isDirectory ? [item.name] : [];
    let path = parent;
    try {
      for (const name of names) {
        path = parent + name + '/';
        if (failures.has(path)) return;
        checkName(name);
        if (!folders.has(path)) {
          await request('create_source', { parent, name, folder: true });
          folders.add(path);
          last = path;
        }
        parent = path;
      }
      if (item instanceof File || item.isFile) {
        path = parent + item.name;
        checkName(item.name);
        const relative = path.slice(root.length);
        progress(relative);
        const file = item instanceof File ? item : await new Promise<File>((resolve, reject) =>
          (item as FileSystemFileEntry).file(resolve, reject));
        last = await importFile(parent, file, relative) ?? last;
      } else {
        const reader = (item as FileSystemDirectoryEntry).createReader();
        // 一个目录可能分多批返回，空数组才表示结束。
        while (true) {
          const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
          if (!batch.length) break;
          for (const child of batch) await visit(parent, child);
        }
      }
    } catch (error) {
      failures.set(path, path.slice(root.length) + ' · ' + String(error));
    }
  }

  for (const item of selected) await visit(root, item);
  const issues = Array.from(failures.values());
  const issue = issues.slice(0, 3).join('，') + (issues.length > 3 ? '，共 ' + issues.length + ' 项未导入' : '');
  return { last, issue };
}

export async function importFile(parent: string, file: File, label = file.name) {
  const path = parent + file.name;
  const expected = workspace.snapshot.stamps[path];
  if (file.size > 8 * 1024 * 1024) throw '文件不能超过 8 MiB';
  if (expected && !window.confirm('替换“' + label + '”？')) return;
  if (/\.(svelte|ts|css)$/.test(path)) {
    if (file.size > 512 * 1024) throw '代码不能超过 512 KiB';
    await checkSource(path, await file.text());
  }
  let transfer: string | undefined;
  for (let offset = 0; offset === 0 || offset < file.size; offset += blockSize) {
    const source = await encode(file.slice(offset, offset + blockSize));
    const result: { transfer?: string; path?: string } = await request('import_resource', {
      path, source, expected, offset, size: file.size, transfer,
    });
    if (result.path) return result.path;
    transfer = result.transfer;
  }
}

export async function downloadFile(path: string) {
  const { source } = await request<{ source: string }>('read_resource', { path, binary: true });
  if (typeof source !== 'string') throw '无法下载文件';
  const data = atob(source);
  const bytes = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) bytes[i] = data.charCodeAt(i);
  download(path.slice(path.lastIndexOf('/') + 1), [bytes]);
}

export function download(name: string, parts: BlobPart[]) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob(parts, { type: 'application/octet-stream' }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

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

export async function importFile(parent: string, file: File) {
  const path = parent + file.name;
  const expected = workspace.snapshot.stamps[path];
  if (file.size > 8 * 1024 * 1024) throw '文件不能超过 8 MiB';
  if (expected && !window.confirm('替换“' + file.name + '”？')) return;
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

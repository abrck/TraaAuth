const storageKey = 'traaauth.mobile.servers';

export function address(input: unknown) {
  if (typeof input !== 'string' || !/^https:\/\/[^/?#@\\\s]+\/?$/i.test(input.trim())) return;
  try {
    const url = new URL(input.trim());
    if (url.protocol === 'https:' && !url.username && !url.password) return url.origin;
  } catch { return; }
}

export function storeServers(servers: string[]) {
  try {
    localStorage.setItem(storageKey, JSON.stringify(servers));
  } catch { /* 存储不可用时仍允许直接连接。 */ }
}

export function recentServers(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
    const items: unknown[] = Array.isArray(saved) ? saved : [];
    return [...new Set(items.map(address).filter((item): item is string => !!item))].slice(0, 12);
  } catch { return []; }
}

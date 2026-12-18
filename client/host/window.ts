import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
export { getVersion } from '@tauri-apps/api/app';
export { default as appIcon } from '../src-tauri/icons/icon.ico?url';

export const appWindow = getCurrentWindow();

export function openManual() {
  return invoke<boolean>('open_manual');
}

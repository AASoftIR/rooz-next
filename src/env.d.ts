declare module "@tauri-apps/api/core" {
  export function invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T>;
  export function convertFileSrc(path: string): string;
}
declare module "@tauri-apps/api/event" {
  export type UnlistenFn = () => void;
  export interface Event<T> { payload: T; }
  export function listen<T>(event: string, handler: (event: Event<T>) => void): Promise<UnlistenFn>;
}
declare module "@tauri-apps/plugin-dialog" {
  export interface DialogFilter { name: string; extensions: string[]; }
  export interface OpenDialogOptions { multiple?: boolean; directory?: boolean; filters?: DialogFilter[]; }
  export function open(options?: OpenDialogOptions): Promise<string | string[] | null>;
  export interface SaveDialogOptions { defaultPath?: string; filters?: DialogFilter[]; }
  export function save(options?: SaveDialogOptions): Promise<string | null>;
}

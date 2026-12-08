/// <reference types="vite/client" />

export {};

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
    __editor?: {
      getProject: () => unknown;
    };
  }
}

/// <reference types="vite/client" />

declare module '*portals/shared/js/colormaps.js' {
  export const STOPS: Record<string, string>;
  export const VEL_STOPS: Record<string, string>;
  export const ALIASES: Record<string, string>;
  export const NAMES: readonly string[];
  export const VEL_NAMES: {
    readonly signed: readonly string[];
    readonly unsigned: readonly string[];
  };
  export function lut(name: string, n?: number): Uint8Array;
  export function cssGradient(name: string, n?: number): string;
}

declare module '*portals/shared/js/displayprefs.js' {
  export const KEY: string;
  export function readFrame(storage?: Storage): Record<string, unknown>;
  export function saveFrame(key: string, value: unknown, storage?: Storage): boolean;
  export function restoreFrame(doc: Document, storage?: Storage): void;
  export function installFramePrefs(
    doc: Document,
    opts?: { storage?: Storage; assumeTrusted?: boolean },
  ): () => void;
}

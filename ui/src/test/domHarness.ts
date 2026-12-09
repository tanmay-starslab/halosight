import { Window } from 'happy-dom';

export interface DomTestContext {
  window: Window;
  document: Document;
  teardown: () => void;
}

const GLOBAL_KEYS = [
  'window',
  'document',
  'HTMLElement',
  'HTMLInputElement',
  'HTMLSelectElement',
  'HTMLTextAreaElement',
  'HTMLButtonElement',
  'HTMLCanvasElement',
  'SVGElement',
  'Element',
  'Node',
  'DocumentFragment',
  'Event',
  'CustomEvent',
  'KeyboardEvent',
  'MouseEvent',
  'PointerEvent',
  'FocusEvent',
  'InputEvent',
  'MutationObserver',
  'DOMParser',
  'localStorage',
  'sessionStorage',
  'getComputedStyle',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'matchMedia',
  'ResizeObserver',
] as const;

class StubResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

function createStubCanvasContext2d(): Record<string, unknown> {
  const noop = () => {};
  const grad = { addColorStop: noop };
  return {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    save: noop,
    restore: noop,
    scale: noop,
    rotate: noop,
    translate: noop,
    transform: noop,
    setTransform: noop,
    resetTransform: noop,
    clearRect: noop,
    fillRect: noop,
    strokeRect: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    arc: noop,
    arcTo: noop,
    ellipse: noop,
    rect: noop,
    roundRect: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    clip: noop,
    fill: noop,
    stroke: noop,
    fillText: noop,
    strokeText: noop,
    measureText: (text: string) => ({ width: text.length * 7 }),
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    createConicGradient: () => grad,
    createPattern: () => null,
    createImageData: (w: number, h: number) => ({
      width: w,
      height: h,
      data: new Uint8ClampedArray(Math.max(0, w * h * 4)),
    }),
    getImageData: (_x: number, _y: number, w: number, h: number) => ({
      width: w,
      height: h,
      data: new Uint8ClampedArray(Math.max(0, w * h * 4)),
    }),
    putImageData: noop,
    drawImage: noop,
    setLineDash: noop,
    getLineDash: () => [],
  };
}

/**
 * Mount a fresh happy-dom Window onto `globalThis` with clean Canvas/ResizeObserver/RAF
 * shims and return a `teardown()` function that restores every original global descriptor.
 */
export function setupDom(opts?: {
  url?: string;
  width?: number;
  height?: number;
  theme?: 'dark' | 'light';
  /** Emulate `prefers-reduced-motion: reduce` in happy-dom's CSS media evaluation. */
  reducedMotion?: boolean;
}): DomTestContext {
  const win = new Window({
    url: opts?.url ?? 'http://127.0.0.1:8790/',
    width: opts?.width ?? 1440,
    height: opts?.height ?? 900,
    ...(opts?.reducedMotion ? { settings: { device: { prefersReducedMotion: 'reduce' } } } : {}),
  });

  if (opts?.theme) {
    win.document.documentElement.setAttribute('data-theme', opts.theme);
  }

  const g = globalThis as Record<string, unknown>;
  const savedDescriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const key of GLOBAL_KEYS) {
    savedDescriptors.set(key, Object.getOwnPropertyDescriptor(g, key));
  }

  const assignGlobal = (key: string, value: unknown): void => {
    const desc = Object.getOwnPropertyDescriptor(g, key);
    if (desc && !desc.configurable && !desc.writable && !desc.set) {
      return;
    }
    Object.defineProperty(g, key, {
      configurable: true,
      writable: true,
      value,
    });
  };

  const rafTimers = new Set<ReturnType<typeof setTimeout>>();

  const w = win as unknown as Record<string, unknown>;
  for (const key of GLOBAL_KEYS) {
    if (key === 'window') {
      assignGlobal('window', win);
    } else if (key === 'getComputedStyle') {
      assignGlobal('getComputedStyle', win.getComputedStyle.bind(win));
    } else if (key === 'requestAnimationFrame') {
      assignGlobal('requestAnimationFrame', (cb: (ts: number) => void) => {
        const handle = setTimeout(() => {
          rafTimers.delete(handle);
          cb(Date.now());
        }, 0);
        rafTimers.add(handle);
        return handle as unknown as number;
      });
    } else if (key === 'cancelAnimationFrame') {
      assignGlobal('cancelAnimationFrame', (id: number) => {
        const handle = id as unknown as ReturnType<typeof setTimeout>;
        clearTimeout(handle);
        rafTimers.delete(handle);
      });
    } else if (key === 'matchMedia') {
      assignGlobal('matchMedia', (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }));
    } else if (key === 'ResizeObserver') {
      assignGlobal('ResizeObserver', w.ResizeObserver ?? StubResizeObserver);
    } else if (key === 'PointerEvent') {
      assignGlobal('PointerEvent', w.PointerEvent ?? w.MouseEvent);
    } else if (w[key] !== undefined) {
      assignGlobal(key, w[key]);
    }
  }

  // Ensure Canvas 2D calls succeed without throwing in happy-dom
  const CanvasProto = win.HTMLCanvasElement?.prototype as unknown as
    | (HTMLCanvasElement & { getContext?: (...args: unknown[]) => unknown })
    | undefined;
  if (CanvasProto) {
    const origGetContext = CanvasProto.getContext;
    CanvasProto.getContext = function (
      this: HTMLCanvasElement,
      type: string,
      ...rest: unknown[]
    ): unknown {
      if (type === '2d') {
        return createStubCanvasContext2d();
      }
      return typeof origGetContext === 'function' ? origGetContext.call(this, type, ...rest) : null;
    } as typeof CanvasProto.getContext;
  }

  // Provide layout metrics fallback so elements are treated as non-zero in DOM tests
  const ElProto = win.HTMLElement?.prototype as unknown as HTMLElement | undefined;
  if (ElProto && !Object.getOwnPropertyDescriptor(ElProto, 'offsetParent')) {
    Object.defineProperty(ElProto, 'offsetParent', {
      configurable: true,
      get(this: HTMLElement) {
        return this.hidden ? null : win.document.body;
      },
    });
  }

  let closed = false;
  const teardown = (): void => {
    if (closed) return;
    closed = true;
    for (const handle of rafTimers) {
      clearTimeout(handle);
    }
    rafTimers.clear();
    try {
      void win.happyDOM.close();
    } catch {
      // Ignore close errors during teardown
    }
    for (const [key, desc] of savedDescriptors.entries()) {
      const currentDesc = Object.getOwnPropertyDescriptor(g, key);
      if (currentDesc && !currentDesc.configurable) continue;
      if (desc === undefined) {
        delete g[key];
      } else {
        Object.defineProperty(g, key, desc);
      }
    }
  };

  return {
    window: win,
    document: win.document as unknown as Document,
    teardown,
  };
}

/**
 * Run a synchronous or async test callback inside an isolated happy-dom environment,
 * always restoring globals afterward.
 */
export async function withDom<T>(
  fn: (ctx: DomTestContext) => T | Promise<T>,
  opts?: Parameters<typeof setupDom>[0],
): Promise<T> {
  const ctx = setupDom(opts);
  try {
    return await fn(ctx);
  } finally {
    ctx.teardown();
  }
}

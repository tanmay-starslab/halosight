import { API_BASE, getDesktopAuthToken, sanitizeApiErrorText } from '../api/client';
import { hasControlChars } from './backendInstall';

const MIN_PTY_COLS = 10;
const MAX_PTY_COLS = 1000;
const DEFAULT_PTY_COLS = 80;
const MIN_PTY_ROWS = 2;
const MAX_PTY_ROWS = 500;
const DEFAULT_PTY_ROWS = 24;

/** Maximum output bytes/chars accepted per WebSocket message. */
const MAX_PTY_OUTPUT_CHUNK_BYTES = 256 * 1024;
/** Maximum in-flight queued bytes passed to `term.write` before dropping burst frames. */
const MAX_PTY_PENDING_BYTES = 1024 * 1024;
/** Maximum input characters forwarded from a single xterm `onData` event. */
const MAX_PTY_INPUT_CHARS = 1024 * 1024;

const BRACKET_PASTE_START = '\x1b[200~';
const BRACKET_PASTE_END = '\x1b[201~';
const MAX_OSC_CODE_DIGITS = 1024;
const MAX_OSC8_PAYLOAD_BYTES = 16 * 1024;

const activeHostDisposers = new WeakMap<HTMLElement, () => void>();
const hostOpenSeq = new WeakMap<HTMLElement, number>();

/** Clamp terminal dimensions to match server PTY bounds (`pty_api.rs`). */
export function clampPtyDimensions(cols: number, rows: number): { cols: number; rows: number } {
  const safeCols =
    typeof cols === 'number' && Number.isFinite(cols) && cols > 0
      ? Math.min(MAX_PTY_COLS, Math.max(MIN_PTY_COLS, Math.floor(cols)))
      : DEFAULT_PTY_COLS;
  const safeRows =
    typeof rows === 'number' && Number.isFinite(rows) && rows > 0
      ? Math.min(MAX_PTY_ROWS, Math.max(MIN_PTY_ROWS, Math.floor(rows)))
      : DEFAULT_PTY_ROWS;
  return { cols: safeCols, rows: safeRows };
}

/** Validate an OSC 8 or terminal link URL, allowing only http(s) links without control chars. */
export function safePtyLinkUrl(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || hasControlChars(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : null;
  } catch {
    return null;
  }
}

function isSafeOsc8Payload(payload: string): boolean {
  const sep = payload.indexOf(';');
  if (sep < 0) return false;
  const uri = payload.slice(sep + 1);
  return uri === '' || safePtyLinkUrl(uri) !== null;
}

function isOscTargetCode(digits: readonly number[], target: readonly number[]): boolean {
  if (digits.length === 0) return false;
  let i = 0;
  while (i < digits.length && digits[i] === 0x30) i += 1;
  if (digits.length - i !== target.length) return false;
  for (let j = 0; j < target.length; j++) {
    if (digits[i + j] !== target[j]) return false;
  }
  return true;
}

function isOsc52Digits(digits: readonly number[]): boolean {
  return isOscTargetCode(digits, [0x35, 0x32]);
}

function isOsc8Digits(digits: readonly number[]): boolean {
  return isOscTargetCode(digits, [0x38]);
}

function pushOscDigit(digits: number[], digitByte: number): boolean {
  if (digitByte === 0x30 && digits.every((d) => d === 0x30)) {
    if (digits.length < 16) digits.push(digitByte);
    return true;
  }
  if (digits.length < MAX_OSC_CODE_DIGITS) {
    digits.push(digitByte);
    return true;
  }
  return false;
}

function concatUint8Arrays(chunks: Uint8Array[]): Uint8Array {
  if (chunks.length === 0) return new Uint8Array(0);
  if (chunks.length === 1) return chunks[0];
  let total = 0;
  for (const ch of chunks) total += ch.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const ch of chunks) {
    out.set(ch, offset);
    offset += ch.byteLength;
  }
  return out;
}

type OscState = 'TEXT' | 'ESC' | 'C2' | 'OSC_CODE' | 'OSC52_DROP' | 'OSC8_BUF';

function createStringOscSanitizer() {
  let state: OscState = 'TEXT';
  let subEsc = false;
  let oscIntro = '';
  let oscDigits: number[] = [];
  let oscCodeStr = '';
  let osc8Payload = '';

  const reset = () => {
    state = 'TEXT';
    subEsc = false;
    oscIntro = '';
    oscDigits = [];
    oscCodeStr = '';
    osc8Payload = '';
  };

  const push = (data: string): string => {
    if (data.length === 0) return data;
    if (state === 'TEXT' && !data.includes('\x1b') && !data.includes('\u009d')) {
      return data;
    }

    const parts: string[] = [];
    let copyStart = state === 'TEXT' ? 0 : data.length;
    let modified = state !== 'TEXT';

    const flushSlice = (end: number) => {
      if (end > copyStart) parts.push(data.slice(copyStart, end));
    };

    for (let i = 0; i < data.length; i++) {
      const code = data.charCodeAt(i);

      if (state === 'TEXT') {
        if (code === 0x1b) {
          if (i + 1 < data.length) {
            if (data.charCodeAt(i + 1) === 0x5d) {
              flushSlice(i);
              modified = true;
              oscIntro = '\x1b]';
              oscDigits = [];
              oscCodeStr = '';
              subEsc = false;
              state = 'OSC_CODE';
              i += 1;
              copyStart = data.length;
            }
          } else {
            flushSlice(i);
            modified = true;
            state = 'ESC';
            copyStart = data.length;
          }
        } else if (code === 0x9d) {
          flushSlice(i);
          modified = true;
          oscIntro = '\u009d';
          oscDigits = [];
          oscCodeStr = '';
          subEsc = false;
          state = 'OSC_CODE';
          copyStart = data.length;
        }
        continue;
      }

      if (state === 'ESC') {
        modified = true;
        if (code === 0x5d) {
          oscIntro = '\x1b]';
          oscDigits = [];
          oscCodeStr = '';
          subEsc = false;
          state = 'OSC_CODE';
        } else {
          parts.push('\x1b');
          state = 'TEXT';
          copyStart = 0;
          i -= 1;
        }
        continue;
      }

      if (state === 'OSC_CODE') {
        if (subEsc) {
          subEsc = false;
          if (code === 0x5c) {
            if (!isOsc52Digits(oscDigits) && !isOsc8Digits(oscDigits)) {
              parts.push(`${oscIntro}${oscCodeStr}\x1b\\`);
            }
            oscIntro = '';
            oscDigits = [];
            oscCodeStr = '';
            state = 'TEXT';
            copyStart = i + 1;
          } else if (code === 0x5d) {
            parts.push(`${oscIntro}${oscCodeStr}`);
            oscIntro = '\x1b]';
            oscDigits = [];
            oscCodeStr = '';
          } else {
            parts.push(`${oscIntro}${oscCodeStr}\x1b`);
            oscIntro = '';
            oscDigits = [];
            oscCodeStr = '';
            state = 'TEXT';
            copyStart = i;
            i -= 1;
          }
          continue;
        }
        if (code >= 0x30 && code <= 0x39) {
          if (pushOscDigit(oscDigits, code)) {
            if (oscCodeStr.length < MAX_OSC_CODE_DIGITS) oscCodeStr += data[i];
            continue;
          }
        }
        if (code === 0x3b) {
          if (isOsc52Digits(oscDigits)) {
            oscIntro = '';
            oscDigits = [];
            oscCodeStr = '';
            state = 'OSC52_DROP';
          } else if (isOsc8Digits(oscDigits)) {
            osc8Payload = '';
            state = 'OSC8_BUF';
          } else {
            parts.push(`${oscIntro}${oscCodeStr};`);
            oscIntro = '';
            oscDigits = [];
            oscCodeStr = '';
            state = 'TEXT';
            copyStart = i + 1;
          }
          continue;
        }
        if (code === 0x07 || code === 0x9c) {
          if (!isOsc52Digits(oscDigits) && !isOsc8Digits(oscDigits)) {
            parts.push(`${oscIntro}${oscCodeStr}${data[i]}`);
          }
          oscIntro = '';
          oscDigits = [];
          oscCodeStr = '';
          state = 'TEXT';
          copyStart = i + 1;
          continue;
        }
        if (code === 0x1b) {
          subEsc = true;
          continue;
        }
        if (code === 0x9d) {
          parts.push(`${oscIntro}${oscCodeStr}`);
          oscIntro = '\u009d';
          oscDigits = [];
          oscCodeStr = '';
          continue;
        }
        parts.push(`${oscIntro}${oscCodeStr}`);
        oscIntro = '';
        oscDigits = [];
        oscCodeStr = '';
        state = 'TEXT';
        copyStart = i;
        i -= 1;
        continue;
      }

      // state === 'OSC52_DROP' || state === 'OSC8_BUF'
      if (subEsc) {
        subEsc = false;
        if (code === 0x5c) {
          if (state === 'OSC8_BUF' && isSafeOsc8Payload(osc8Payload)) {
            parts.push(`${oscIntro}${oscCodeStr};${osc8Payload}\x1b\\`);
          }
          oscIntro = '';
          oscDigits = [];
          oscCodeStr = '';
          osc8Payload = '';
          state = 'TEXT';
          copyStart = i + 1;
        } else if (code === 0x5d) {
          oscIntro = '\x1b]';
          oscDigits = [];
          oscCodeStr = '';
          osc8Payload = '';
          state = 'OSC_CODE';
        } else if (code === 0x1b) {
          oscIntro = '';
          oscDigits = [];
          oscCodeStr = '';
          osc8Payload = '';
          state = 'ESC';
          copyStart = data.length;
        } else {
          parts.push('\x1b');
          oscIntro = '';
          oscDigits = [];
          oscCodeStr = '';
          osc8Payload = '';
          state = 'TEXT';
          copyStart = i;
          i -= 1;
        }
        continue;
      }
      if (code === 0x07 || code === 0x9c) {
        if (state === 'OSC8_BUF' && isSafeOsc8Payload(osc8Payload)) {
          parts.push(`${oscIntro}${oscCodeStr};${osc8Payload}${data[i]}`);
        }
        oscIntro = '';
        oscDigits = [];
        oscCodeStr = '';
        osc8Payload = '';
        state = 'TEXT';
        copyStart = i + 1;
        continue;
      }
      if (code === 0x18 || code === 0x1a) {
        oscIntro = '';
        oscDigits = [];
        oscCodeStr = '';
        osc8Payload = '';
        state = 'TEXT';
        copyStart = i + 1;
        continue;
      }
      if (code === 0x1b) {
        subEsc = true;
        continue;
      }
      if (code === 0x9d) {
        oscIntro = '\u009d';
        oscDigits = [];
        oscCodeStr = '';
        osc8Payload = '';
        state = 'OSC_CODE';
        continue;
      }
      if (state === 'OSC8_BUF') {
        if (osc8Payload.length < MAX_OSC8_PAYLOAD_BYTES) {
          osc8Payload += data[i];
        } else {
          oscIntro = '';
          oscDigits = [];
          oscCodeStr = '';
          osc8Payload = '';
          state = 'OSC52_DROP';
        }
      }
    }

    if (!modified) return data;
    if (state === 'TEXT' && copyStart < data.length) {
      parts.push(data.slice(copyStart));
    }
    return parts.join('');
  };

  const flush = (): string => {
    let out = '';
    if (state === 'ESC') {
      out = '\x1b';
    } else if (state === 'OSC_CODE' && !subEsc && !isOsc52Digits(oscDigits) && !isOsc8Digits(oscDigits)) {
      out = `${oscIntro}${oscCodeStr}`;
    }
    reset();
    return out;
  };

  return { push, flush, reset };
}

function createByteOscSanitizer() {
  let state: OscState = 'TEXT';
  let utf8Remaining = 0;
  let subEsc = false;
  let subC2 = false;
  let oscIntro: number[] = [];
  let oscDigits: number[] = [];
  let oscCodeRaw: number[] = [];
  let osc8Payload: number[] = [];
  const decoder = new TextDecoder();

  const reset = () => {
    state = 'TEXT';
    utf8Remaining = 0;
    subEsc = false;
    subC2 = false;
    oscIntro = [];
    oscDigits = [];
    oscCodeRaw = [];
    osc8Payload = [];
  };

  const emitOsc8IfSafe = (chunks: Uint8Array[], terminator: number[]) => {
    const payload = decoder.decode(Uint8Array.from(osc8Payload));
    if (isSafeOsc8Payload(payload)) {
      chunks.push(
        Uint8Array.from([...oscIntro, ...oscCodeRaw, 0x3b, ...osc8Payload, ...terminator]),
      );
    }
  };

  const utf8TrailCount = (b: number): number => {
    if (b >= 0xc2 && b <= 0xdf) return 1;
    if (b >= 0xe0 && b <= 0xef) return 2;
    if (b >= 0xf0 && b <= 0xf4) return 3;
    return 0;
  };

  const push = (data: Uint8Array): Uint8Array => {
    if (data.byteLength === 0) return data;

    const chunks: Uint8Array[] = [];
    let copyStart = state === 'TEXT' ? 0 : data.byteLength;
    let modified = state !== 'TEXT';

    const flushSlice = (end: number) => {
      if (end > copyStart) chunks.push(data.subarray(copyStart, end));
    };

    for (let i = 0; i < data.byteLength; i++) {
      const b = data[i];

      if (state === 'TEXT') {
        if (utf8Remaining > 0) {
          if (b >= 0x80 && b <= 0xbf) {
            utf8Remaining -= 1;
            continue;
          }
          utf8Remaining = 0;
        }
        if (b === 0x1b) {
          if (i + 1 < data.byteLength) {
            if (data[i + 1] === 0x5d) {
              flushSlice(i);
              modified = true;
              oscIntro = [0x1b, 0x5d];
              oscDigits = [];
              oscCodeRaw = [];
              subEsc = false;
              subC2 = false;
              state = 'OSC_CODE';
              i += 1;
              copyStart = data.byteLength;
            }
          } else {
            flushSlice(i);
            modified = true;
            state = 'ESC';
            copyStart = data.byteLength;
          }
          continue;
        }
        if (b === 0xc2) {
          if (i + 1 < data.byteLength) {
            if (data[i + 1] === 0x9d) {
              flushSlice(i);
              modified = true;
              oscIntro = [0xc2, 0x9d];
              oscDigits = [];
              oscCodeRaw = [];
              subEsc = false;
              subC2 = false;
              state = 'OSC_CODE';
              i += 1;
              copyStart = data.byteLength;
            } else {
              utf8Remaining = 1;
            }
          } else {
            flushSlice(i);
            modified = true;
            state = 'C2';
            copyStart = data.byteLength;
          }
          continue;
        }
        if (b === 0x9d) {
          flushSlice(i);
          modified = true;
          oscIntro = [0x9d];
          oscDigits = [];
          oscCodeRaw = [];
          subEsc = false;
          subC2 = false;
          state = 'OSC_CODE';
          copyStart = data.byteLength;
          continue;
        }
        utf8Remaining = utf8TrailCount(b);
        continue;
      }

      if (state === 'ESC') {
        modified = true;
        if (b === 0x5d) {
          oscIntro = [0x1b, 0x5d];
          oscDigits = [];
          oscCodeRaw = [];
          subEsc = false;
          subC2 = false;
          state = 'OSC_CODE';
        } else {
          chunks.push(new Uint8Array([0x1b]));
          state = 'TEXT';
          copyStart = 0;
          i -= 1;
        }
        continue;
      }

      if (state === 'C2') {
        modified = true;
        if (b === 0x9d) {
          oscIntro = [0xc2, 0x9d];
          oscDigits = [];
          oscCodeRaw = [];
          subEsc = false;
          subC2 = false;
          state = 'OSC_CODE';
        } else {
          chunks.push(new Uint8Array([0xc2]));
          state = 'TEXT';
          utf8Remaining = 1;
          copyStart = 0;
          i -= 1;
        }
        continue;
      }

      if (state === 'OSC_CODE') {
        if (subEsc) {
          subEsc = false;
          if (b === 0x5c) {
            if (!isOsc52Digits(oscDigits) && !isOsc8Digits(oscDigits)) {
              chunks.push(Uint8Array.from([...oscIntro, ...oscCodeRaw, 0x1b, 0x5c]));
            }
            oscIntro = [];
            oscDigits = [];
            oscCodeRaw = [];
            state = 'TEXT';
            copyStart = i + 1;
          } else if (b === 0x5d) {
            chunks.push(Uint8Array.from([...oscIntro, ...oscCodeRaw]));
            oscIntro = [0x1b, 0x5d];
            oscDigits = [];
            oscCodeRaw = [];
          } else {
            chunks.push(Uint8Array.from([...oscIntro, ...oscCodeRaw, 0x1b]));
            oscIntro = [];
            oscDigits = [];
            oscCodeRaw = [];
            state = 'TEXT';
            copyStart = i;
            i -= 1;
          }
          continue;
        }
        if (subC2) {
          subC2 = false;
          if (b === 0x9c) {
            if (!isOsc52Digits(oscDigits) && !isOsc8Digits(oscDigits)) {
              chunks.push(Uint8Array.from([...oscIntro, ...oscCodeRaw, 0xc2, 0x9c]));
            }
            oscIntro = [];
            oscDigits = [];
            oscCodeRaw = [];
            state = 'TEXT';
            copyStart = i + 1;
          } else if (b === 0x9d) {
            chunks.push(Uint8Array.from([...oscIntro, ...oscCodeRaw]));
            oscIntro = [0xc2, 0x9d];
            oscDigits = [];
            oscCodeRaw = [];
          } else {
            chunks.push(Uint8Array.from([...oscIntro, ...oscCodeRaw, 0xc2]));
            oscIntro = [];
            oscDigits = [];
            oscCodeRaw = [];
            state = 'TEXT';
            utf8Remaining = 1;
            copyStart = i;
            i -= 1;
          }
          continue;
        }
        if (b >= 0x30 && b <= 0x39) {
          if (pushOscDigit(oscDigits, b)) {
            if (oscCodeRaw.length < MAX_OSC_CODE_DIGITS) oscCodeRaw.push(b);
            continue;
          }
        }
        if (b === 0x3b) {
          if (isOsc52Digits(oscDigits)) {
            oscIntro = [];
            oscDigits = [];
            oscCodeRaw = [];
            utf8Remaining = 0;
            state = 'OSC52_DROP';
          } else if (isOsc8Digits(oscDigits)) {
            osc8Payload = [];
            utf8Remaining = 0;
            state = 'OSC8_BUF';
          } else {
            chunks.push(Uint8Array.from([...oscIntro, ...oscCodeRaw, 0x3b]));
            oscIntro = [];
            oscDigits = [];
            oscCodeRaw = [];
            state = 'TEXT';
            copyStart = i + 1;
          }
          continue;
        }
        if (b === 0x07 || b === 0x9c) {
          if (!isOsc52Digits(oscDigits) && !isOsc8Digits(oscDigits)) {
            chunks.push(Uint8Array.from([...oscIntro, ...oscCodeRaw, b]));
          }
          oscIntro = [];
          oscDigits = [];
          oscCodeRaw = [];
          state = 'TEXT';
          copyStart = i + 1;
          continue;
        }
        if (b === 0x1b) {
          subEsc = true;
          continue;
        }
        if (b === 0xc2) {
          subC2 = true;
          continue;
        }
        if (b === 0x9d) {
          chunks.push(Uint8Array.from([...oscIntro, ...oscCodeRaw]));
          oscIntro = [0x9d];
          oscDigits = [];
          oscCodeRaw = [];
          continue;
        }
        chunks.push(Uint8Array.from([...oscIntro, ...oscCodeRaw]));
        oscIntro = [];
        oscDigits = [];
        oscCodeRaw = [];
        state = 'TEXT';
        copyStart = i;
        i -= 1;
        continue;
      }

      // state === 'OSC52_DROP' || state === 'OSC8_BUF'
      if (subEsc) {
        subEsc = false;
        if (b === 0x5c) {
          if (state === 'OSC8_BUF') emitOsc8IfSafe(chunks, [0x1b, 0x5c]);
          oscIntro = [];
          oscDigits = [];
          oscCodeRaw = [];
          osc8Payload = [];
          utf8Remaining = 0;
          state = 'TEXT';
          copyStart = i + 1;
        } else if (b === 0x5d) {
          oscIntro = [0x1b, 0x5d];
          oscDigits = [];
          oscCodeRaw = [];
          osc8Payload = [];
          utf8Remaining = 0;
          state = 'OSC_CODE';
        } else if (b === 0x1b) {
          oscIntro = [];
          oscDigits = [];
          oscCodeRaw = [];
          osc8Payload = [];
          utf8Remaining = 0;
          state = 'ESC';
          copyStart = data.byteLength;
        } else {
          chunks.push(new Uint8Array([0x1b]));
          oscIntro = [];
          oscDigits = [];
          oscCodeRaw = [];
          osc8Payload = [];
          utf8Remaining = 0;
          state = 'TEXT';
          copyStart = i;
          i -= 1;
        }
        continue;
      }
      if (subC2) {
        subC2 = false;
        if (b === 0x9c) {
          if (state === 'OSC8_BUF') emitOsc8IfSafe(chunks, [0xc2, 0x9c]);
          oscIntro = [];
          oscDigits = [];
          oscCodeRaw = [];
          osc8Payload = [];
          utf8Remaining = 0;
          state = 'TEXT';
          copyStart = i + 1;
          continue;
        }
        if (b === 0x9d) {
          oscIntro = [0xc2, 0x9d];
          oscDigits = [];
          oscCodeRaw = [];
          osc8Payload = [];
          utf8Remaining = 0;
          state = 'OSC_CODE';
          continue;
        }
        if (state === 'OSC8_BUF') {
          if (osc8Payload.length + 2 <= MAX_OSC8_PAYLOAD_BYTES) {
            osc8Payload.push(0xc2, b);
          } else {
            oscIntro = [];
            oscDigits = [];
            oscCodeRaw = [];
            osc8Payload = [];
            state = 'OSC52_DROP';
          }
        }
        continue;
      }
      if (utf8Remaining > 0) {
        if (b >= 0x80 && b <= 0xbf) {
          utf8Remaining -= 1;
          if (state === 'OSC8_BUF') {
            if (osc8Payload.length < MAX_OSC8_PAYLOAD_BYTES) {
              osc8Payload.push(b);
            } else {
              oscIntro = [];
              oscDigits = [];
              oscCodeRaw = [];
              osc8Payload = [];
              state = 'OSC52_DROP';
            }
          }
          continue;
        }
        utf8Remaining = 0;
      }
      if (b === 0x07 || b === 0x9c) {
        if (state === 'OSC8_BUF') emitOsc8IfSafe(chunks, [b]);
        oscIntro = [];
        oscDigits = [];
        oscCodeRaw = [];
        osc8Payload = [];
        utf8Remaining = 0;
        state = 'TEXT';
        copyStart = i + 1;
        continue;
      }
      if (b === 0x18 || b === 0x1a) {
        oscIntro = [];
        oscDigits = [];
        oscCodeRaw = [];
        osc8Payload = [];
        utf8Remaining = 0;
        state = 'TEXT';
        copyStart = i + 1;
        continue;
      }
      if (b === 0x1b) {
        subEsc = true;
        continue;
      }
      if (b === 0xc2) {
        subC2 = true;
        continue;
      }
      if (b === 0x9d) {
        oscIntro = [0x9d];
        oscDigits = [];
        oscCodeRaw = [];
        osc8Payload = [];
        utf8Remaining = 0;
        state = 'OSC_CODE';
        continue;
      }
      utf8Remaining = utf8TrailCount(b);
      if (state === 'OSC8_BUF') {
        if (osc8Payload.length < MAX_OSC8_PAYLOAD_BYTES) {
          osc8Payload.push(b);
        } else {
          oscIntro = [];
          oscDigits = [];
          oscCodeRaw = [];
          osc8Payload = [];
          state = 'OSC52_DROP';
        }
      }
    }

    if (!modified) return data;
    if (state === 'TEXT' && copyStart < data.byteLength) {
      chunks.push(data.subarray(copyStart));
    }
    return concatUint8Arrays(chunks);
  };

  const flush = (): Uint8Array => {
    let out = new Uint8Array(0);
    if (state === 'ESC') {
      out = new Uint8Array([0x1b]);
    } else if (state === 'C2') {
      out = new Uint8Array([0xc2]);
    } else if (
      state === 'OSC_CODE' &&
      !subEsc &&
      !subC2 &&
      !isOsc52Digits(oscDigits) &&
      !isOsc8Digits(oscDigits)
    ) {
      out = Uint8Array.from([...oscIntro, ...oscCodeRaw]);
    }
    reset();
    return out;
  };

  return { push, flush, reset };
}

export interface PtyOutputSanitizer {
  push(data: string | Uint8Array): string | Uint8Array;
  flush(): string | Uint8Array;
  reset(): void;
}

/**
 * Create a stateful PTY output sanitizer that strips unsafe OSC 52 / non-http(s) OSC 8 sequences
 * across WebSocket chunk boundaries (covering 7-bit, 8-bit C1, UTF-8 C2 9D/9C, and leading zeros).
 */
export function createPtyOutputSanitizer(): PtyOutputSanitizer {
  const strSanitizer = createStringOscSanitizer();
  const byteSanitizer = createByteOscSanitizer();
  let lastMode: 'string' | 'bytes' | null = null;

  return {
    push(data: string | Uint8Array): string | Uint8Array {
      if (typeof data === 'string') {
        if (lastMode === 'bytes') byteSanitizer.reset();
        lastMode = 'string';
        return strSanitizer.push(data);
      }
      if (lastMode === 'string') strSanitizer.reset();
      lastMode = 'bytes';
      return byteSanitizer.push(data);
    },
    flush(): string | Uint8Array {
      if (lastMode === 'string') {
        lastMode = null;
        return strSanitizer.flush();
      }
      if (lastMode === 'bytes') {
        lastMode = null;
        return byteSanitizer.flush();
      }
      return '';
    },
    reset(): void {
      lastMode = null;
      strSanitizer.reset();
      byteSanitizer.reset();
    },
  };
}

/**
 * Strip unsafe terminal OSC sequences (OSC 52 clipboard access and non-http(s) OSC 8 hyperlinks)
 * while preserving normal ANSI formatting and UTF-8 byte streams.
 */
export function sanitizePtyOutput(data: string | Uint8Array): string | Uint8Array {
  const sanitizer = createPtyOutputSanitizer();
  const main = sanitizer.push(data);
  const tail = sanitizer.flush();
  if (typeof data === 'string') {
    const m = main as string;
    const t = tail as string;
    return t.length === 0 ? m : m + t;
  }
  const m = main as Uint8Array;
  const t = tail as Uint8Array;
  if (t.byteLength === 0) return m;
  if (m.byteLength === 0) return t;
  return concatUint8Arrays([m, t]);
}

/**
 * Cap a single `onData` payload to `maxChars` without leaving a bracketed paste unclosed.
 * Preserves `\x1b[200~` / `\x1b[201~` boundaries on oversized pastes, or rejects irregular
 * oversized inputs containing unbalanced paste markers atomically.
 */
export function capPtyInputData(data: string, maxChars = MAX_PTY_INPUT_CHARS): string {
  if (typeof data !== 'string' || data.length === 0 || maxChars <= 0) return '';
  if (data.length <= maxChars) return data;
  if (data.startsWith(BRACKET_PASTE_START) && data.endsWith(BRACKET_PASTE_END)) {
    const overhead = BRACKET_PASTE_START.length + BRACKET_PASTE_END.length;
    if (maxChars < overhead) return '';
    let end = maxChars - BRACKET_PASTE_END.length;
    if (end > BRACKET_PASTE_START.length) {
      const lastCode = data.charCodeAt(end - 1);
      if (lastCode >= 0xd800 && lastCode <= 0xdbff) end -= 1;
    }
    return data.slice(0, end) + BRACKET_PASTE_END;
  }
  if (data.includes(BRACKET_PASTE_START) || data.includes(BRACKET_PASTE_END)) {
    return '';
  }
  let end = maxChars;
  if (end > 0) {
    const lastCode = data.charCodeAt(end - 1);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) end -= 1;
  }
  return data.slice(0, end);
}

function boundPtyChunk(chunk: string | Uint8Array, maxBytes = MAX_PTY_OUTPUT_CHUNK_BYTES): string | Uint8Array {
  if (typeof chunk === 'string') {
    if (chunk.length <= maxBytes) return chunk;
    let start = chunk.length - maxBytes;
    const code = chunk.charCodeAt(start);
    if (code >= 0xdc00 && code <= 0xdfff && start + 1 < chunk.length) start += 1;
    return chunk.slice(start);
  }
  if (chunk.byteLength <= maxBytes) return chunk;
  return chunk.subarray(chunk.byteLength - maxBytes);
}

function toPtyChunk(data: unknown): string | Uint8Array | null {
  if (typeof data === 'string') return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return null;
}

function chunkSize(chunk: string | Uint8Array): number {
  return typeof chunk === 'string' ? chunk.length : chunk.byteLength;
}

/** WebSocket URL for the server PTY shell (`GET /api/terminal/pty`). */
export function buildPtySocketUrl(
  apiBase: string,
  cols: number,
  rows: number,
  token: string,
  loc: { protocol: string; host: string } = typeof window !== 'undefined'
    ? window.location
    : { protocol: 'http:', host: '' },
): string {
  const safeBase = typeof apiBase === 'string' ? apiBase.trim() : '';
  const safeProtocol = loc?.protocol === 'https:' || loc?.protocol === 'wss:' ? 'wss:' : 'ws:';
  const safeHost = typeof loc?.host === 'string' ? loc.host : '';
  const origin = safeBase
    ? safeBase.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:').replace(/\/+$/, '')
    : `${safeProtocol}//${safeHost}`;
  const dims = clampPtyDimensions(cols, rows);
  const q = new URLSearchParams({ cols: String(dims.cols), rows: String(dims.rows) });
  // A browser cannot set Authorization on a WebSocket; same-origin pages send the cookie instead.
  if (typeof token === 'string' && token.length > 0) q.set('token', token);
  return `${origin}/api/terminal/pty?${q.toString()}`;
}

const DARK_THEME = {
  background: '#171717',
  foreground: '#e5e5e5',
  cursor: '#e5e5e5',
  selectionBackground: '#3a3a3a',
};
// Darker ANSI colours so prompts and `ls --color` stay readable on the light background.
const LIGHT_THEME = {
  background: '#fbfaf8',
  foreground: '#1f1d1a',
  cursor: '#1f1d1a',
  selectionBackground: '#ddd8cf',
  black: '#1f1d1a',
  red: '#b42318',
  green: '#1a7f37',
  yellow: '#8a5a00',
  blue: '#0550ae',
  magenta: '#8250df',
  cyan: '#0e6f78',
  white: '#6e6a63',
  brightBlack: '#57534e',
  brightRed: '#a01c12',
  brightGreen: '#116329',
  brightYellow: '#7a4d00',
  brightBlue: '#0a3f8f',
  brightMagenta: '#6639ba',
  brightCyan: '#0b5960',
  brightWhite: '#44403c',
};

function currentTheme(): typeof DARK_THEME | typeof LIGHT_THEME {
  return typeof document !== 'undefined' &&
    document.documentElement?.getAttribute?.('data-theme') === 'light'
    ? LIGHT_THEME
    : DARK_THEME;
}

/**
 * Modal focus traps listen for Tab in the capture phase and would move focus out of the shell.
 * Plain Tab inside `host` goes to the shell instead (completion); Shift+Tab still leaves it, so the
 * keyboard is never trapped. Returns true when the key was sent to the shell.
 */
export function routeShellTab(ev: KeyboardEvent, host: HTMLElement, send: (data: string) => void): boolean {
  if (!ev || !host || typeof host.contains !== 'function' || typeof send !== 'function') return false;
  if (ev.key !== 'Tab' || ev.shiftKey || ev.altKey || ev.ctrlKey || ev.metaKey) return false;
  if (!ev.target || !host.contains(ev.target as Node)) return false;
  ev.preventDefault();
  ev.stopImmediatePropagation();
  send('\t');
  return true;
}

export interface PtyTerminalHandle {
  focus(): void;
  dispose(): void;
}

/**
 * Open an xterm.js view on `host` attached to a new server shell. xterm is loaded on first use so
 * the main bundle does not grow. `onExit` runs once when the socket closes for any reason.
 */
export async function openPtyTerminal(
  host: HTMLElement,
  opts: { apiBase?: string; onExit?: (message: string) => void } = {},
): Promise<PtyTerminalHandle> {
  if (!host) {
    throw new Error('PTY terminal host element is required');
  }
  const openSeq = (hostOpenSeq.get(host) ?? 0) + 1;
  hostOpenSeq.set(host, openSeq);
  activeHostDisposers.get(host)?.();

  const [{ Terminal }, { FitAddon }] = await Promise.all([
    import('@xterm/xterm'),
    import('@xterm/addon-fit'),
    import('@xterm/xterm/css/xterm.css'),
  ]);
  if (hostOpenSeq.get(host) !== openSeq) {
    return { focus() {}, dispose() {} };
  }

  const safeOpts = opts ?? {};
  const term = new Terminal({
    cursorBlink: true,
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace',
    fontSize: 13,
    scrollback: 5000,
    theme: currentTheme(),
    linkHandler: {
      activate: (_event, text) => {
        const safeUrl = safePtyLinkUrl(text);
        if (safeUrl && typeof window !== 'undefined' && typeof window.open === 'function') {
          window.open(safeUrl, '_blank', 'noopener,noreferrer');
        }
      },
    },
  });
  const fit = new FitAddon();
  let exited = false;
  let disposed = false;
  let pendingBytes = 0;
  let socket: WebSocket | null = null;
  let ro: ResizeObserver | null = null;
  let themeObs: MutationObserver | null = null;
  let inputSub: { dispose(): void } | null = null;
  let resizeSub: { dispose(): void } | null = null;
  let onTabCapture: ((ev: KeyboardEvent) => void) | null = null;
  const outputSanitizer = createPtyOutputSanitizer();

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    exited = true;
    pendingBytes = 0;
    outputSanitizer.reset();
    if (activeHostDisposers.get(host) === dispose) {
      activeHostDisposers.delete(host);
    }
    if (onTabCapture && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      try {
        window.removeEventListener('keydown', onTabCapture, true);
      } catch {
        // ignore listener cleanup errors
      }
    }
    onTabCapture = null;
    try {
      ro?.disconnect();
    } catch {
      // ignore observer cleanup errors
    }
    ro = null;
    try {
      themeObs?.disconnect();
    } catch {
      // ignore observer cleanup errors
    }
    themeObs = null;
    try {
      inputSub?.dispose();
    } catch {
      // ignore subscription cleanup errors
    }
    inputSub = null;
    try {
      resizeSub?.dispose();
    } catch {
      // ignore subscription cleanup errors
    }
    resizeSub = null;
    if (socket) {
      const ws = socket;
      socket = null;
      try {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onclose = null;
        ws.onerror = null;
      } catch {
        // ignore handler cleanup errors
      }
      try {
        const closingState = typeof WebSocket !== 'undefined' ? WebSocket.CLOSING : 2;
        const closedState = typeof WebSocket !== 'undefined' ? WebSocket.CLOSED : 3;
        if (ws.readyState !== closingState && ws.readyState !== closedState) {
          ws.close();
        }
      } catch {
        // already closed
      }
    }
    try {
      term.dispose();
    } catch {
      // ignore terminal cleanup errors
    }
  };

  try {
    term.loadAddon(fit);
    term.open(host);
  } catch (err) {
    dispose();
    throw err;
  }

  const safeFit = () => {
    if (disposed) return;
    // Fitting a hidden (zero-size) host would shrink the PTY to the 2x10 minimum.
    if (
      Number.isFinite(host.clientWidth) &&
      Number.isFinite(host.clientHeight) &&
      host.clientWidth > 0 &&
      host.clientHeight > 0
    ) {
      try {
        fit.fit();
      } catch {
        // ignore transient layout errors when container is detached or hidden
      }
    }
  };
  safeFit();

  const initialDims = clampPtyDimensions(term.cols, term.rows);
  let lastCols = initialDims.cols;
  let lastRows = initialDims.rows;
  const rawToken = getDesktopAuthToken();
  const token = typeof rawToken === 'string' ? rawToken : '';
  const wsUrl = buildPtySocketUrl(safeOpts.apiBase ?? API_BASE, initialDims.cols, initialDims.rows, token);
  try {
    socket = new WebSocket(wsUrl);
  } catch (err) {
    dispose();
    const rawMsg = err instanceof Error ? err.message : String(err);
    const cleanMsg = sanitizeApiErrorText(rawMsg, token ? [token] : []);
    throw new Error(cleanMsg || 'Failed to open PTY WebSocket');
  }
  socket.binaryType = 'arraybuffer';

  const openState = typeof WebSocket !== 'undefined' ? WebSocket.OPEN : 1;
  const send = (frame: object): boolean => {
    if (disposed || !socket || socket.readyState !== openState) return false;
    try {
      socket.send(JSON.stringify(frame));
      return true;
    } catch {
      return false;
    }
  };

  socket.onopen = () => {
    if (disposed) return;
    const dims = clampPtyDimensions(term.cols, term.rows);
    if ((dims.cols !== lastCols || dims.rows !== lastRows) && send({ t: 'r', c: dims.cols, r: dims.rows })) {
      lastCols = dims.cols;
      lastRows = dims.rows;
    }
  };
  socket.onmessage = (ev) => {
    if (disposed) return;
    const rawChunk = toPtyChunk(ev?.data);
    if (rawChunk === null) return;
    if (chunkSize(rawChunk) > MAX_PTY_OUTPUT_CHUNK_BYTES) {
      outputSanitizer.reset();
    }
    const sanitized = outputSanitizer.push(boundPtyChunk(rawChunk));
    const size = chunkSize(sanitized);
    if (size === 0 || pendingBytes + size > MAX_PTY_PENDING_BYTES) return;
    pendingBytes += size;
    try {
      term.write(sanitized, () => {
        pendingBytes = Math.max(0, pendingBytes - size);
      });
    } catch {
      pendingBytes = Math.max(0, pendingBytes - size);
    }
  };
  socket.onerror = () => {
    // WebSocket emits `close` after `error`; do not expose the socket URL or token here.
  };
  socket.onclose = () => {
    if (exited || disposed) return;
    exited = true;
    safeOpts.onExit?.('Shell closed');
  };

  // The server caps one frame at 64 KiB; JSON escaping can grow text up to 6x, so send 8K chars at a time.
  inputSub = term.onData((d) => {
    if (disposed || typeof d !== 'string' || d.length === 0) return;
    const capped = capPtyInputData(d);
    for (let i = 0; i < capped.length; i += 8192) {
      if (!send({ t: 'i', d: capped.slice(i, i + 8192) })) break;
    }
  });
  // Window capture runs before the document-level focus traps. Shift+Tab is left to the browser.
  onTabCapture = (ev: KeyboardEvent) => {
    if (!disposed) routeShellTab(ev, host, (d) => void send({ t: 'i', d }));
  };
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('keydown', onTabCapture, true);
  }
  term.attachCustomKeyEventHandler((ev) => !(ev.key === 'Tab' && ev.shiftKey));
  resizeSub = term.onResize(({ cols, rows }) => {
    if (disposed) return;
    const dims = clampPtyDimensions(cols, rows);
    if (dims.cols === lastCols && dims.rows === lastRows) return;
    if (send({ t: 'r', c: dims.cols, r: dims.rows })) {
      lastCols = dims.cols;
      lastRows = dims.rows;
    }
  });

  if (typeof ResizeObserver === 'function') {
    try {
      ro = new ResizeObserver(() => safeFit());
      ro.observe(host);
    } catch {
      try {
        ro?.disconnect();
      } catch {
        // ignore observer cleanup errors
      }
      ro = null;
    }
  }
  if (typeof MutationObserver === 'function' && typeof document !== 'undefined' && document.documentElement) {
    try {
      themeObs = new MutationObserver(() => {
        if (!disposed) term.options.theme = currentTheme();
      });
      themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    } catch {
      try {
        themeObs?.disconnect();
      } catch {
        // ignore observer cleanup errors
      }
      themeObs = null;
    }
  }

  activeHostDisposers.set(host, dispose);

  return {
    focus: () => {
      if (!disposed) term.focus();
    },
    dispose,
  };
}

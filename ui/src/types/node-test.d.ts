/**
 * Minimal ambient type declarations for Node's built-in `node:test` and
 * `node:assert/strict` modules so `tsc --noEmit` strictly typechecks
 * `ui/src/**\/__tests__/*.test.ts` without adding `@types/node` to `package.json`.
 */

declare module 'node:test' {
  export interface MockTimers {
    enable(options?: { apis?: Array<'setTimeout' | 'setInterval' | 'setImmediate' | 'Date'>; now?: number | Date }): void;
    tick(milliseconds?: number): void;
    reset(): void;
  }
  export interface MockTracker {
    readonly timers: MockTimers;
    reset(): void;
  }
  export interface TestContext {
    readonly name: string;
    readonly mock: MockTracker;
  }
  export type TestFn = (t: TestContext) => void | Promise<void>;
  export function describe(name: string, fn: () => void | Promise<void>): void;
  export function it(name: string, fn: TestFn): void;
  export function test(name: string, fn: TestFn): void;
  export function before(fn: () => void | Promise<void>): void;
  export function beforeEach(fn: () => void | Promise<void>): void;
  export function afterEach(fn: () => void | Promise<void>): void;
}

declare module 'node:assert/strict' {
  function ok(value: unknown, message?: string | Error): asserts value;
  function equal<T>(actual: unknown, expected: T, message?: string | Error): asserts actual is T;
  function notEqual(actual: unknown, expected: unknown, message?: string | Error): void;
  function deepEqual<T>(actual: unknown, expected: T, message?: string | Error): asserts actual is T;
  function match(value: string, regExp: RegExp, message?: string | Error): void;
  function doesNotMatch(value: string, regExp: RegExp, message?: string | Error): void;
  function throws(
    fn: () => unknown,
    error?: RegExp | ((err: unknown) => boolean),
    message?: string | Error,
  ): void;
  function rejects(
    asyncFn: (() => Promise<unknown>) | Promise<unknown>,
    error?: RegExp | ((err: unknown) => boolean),
    message?: string | Error,
  ): Promise<void>;

  const strictAssert: {
    (value: unknown, message?: string | Error): asserts value;
    ok: typeof ok;
    equal: typeof equal;
    notEqual: typeof notEqual;
    deepEqual: typeof deepEqual;
    match: typeof match;
    doesNotMatch: typeof doesNotMatch;
    throws: typeof throws;
    rejects: typeof rejects;
  };
  export default strictAssert;
  export { ok, equal, notEqual, deepEqual, match, doesNotMatch, throws, rejects };
}

declare module 'node:fs' {
  export function existsSync(path: string): boolean;
  export function readFileSync(path: string, encoding: 'utf-8' | 'utf8'): string;
  export function readFileSync(path: string): Uint8Array;
  export function readdirSync(path: string): string[];
  export function statSync(path: string): { isDirectory(): boolean };
}

declare module 'node:path' {
  export function resolve(...paths: string[]): string;
  export function join(...paths: string[]): string;
  export function relative(from: string, to: string): string;
}

declare const process: {
  cwd(): string;
};

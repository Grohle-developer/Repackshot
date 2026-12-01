// Types of deb.mjs, for the tests (tests/packaging-deb.test.ts).
export function ar(members: [string, Uint8Array][], mtime: Date): Uint8Array;
export function readAr(bytes: Uint8Array): { name: string; data: Uint8Array }[];
export function controlFile(fields: Record<string, string | undefined | null>): string;
export function deb(options: {
  root: string;
  control: Record<string, string>;
  mtime: Date;
  modeOf?: (rel: string) => number | null;
  scripts?: Record<string, string>;
}): Uint8Array;

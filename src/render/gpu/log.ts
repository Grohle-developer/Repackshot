// G18: what happens with the graphics card, in the browser's console and wherever the app keeps its log (the launcher's file on the desktop,
// main.ts): which card, why there is none, why one failed, how long a shader took. A person whose card renders nothing can send that file.

let sink: ((line: string) => void) | null = null;

/** Where the lines go besides the console; null: nowhere else. */
export function keepGpuLog(to: ((line: string) => void) | null): void {
  sink = to;
}

/** A line about the card; `wrong`: something failed (a warning in the console). */
export function gpuLog(line: string, wrong = false): void {
  (wrong ? console.warn : console.info)(`gpu: ${line}`);
  sink?.(`gpu: ${line}`);
}

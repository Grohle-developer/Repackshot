// The worker that reads an HDRI for the GPU tracer (G4): io/hdri.ts `decodeInWorker`.

import { decodeEnvironment, type HdrPixels } from './hdri';

const scope = self as unknown as { onmessage: (e: MessageEvent<{ bytes: Uint8Array; format: 'HDR' | 'EXR' }>) => void; postMessage(m: HdrPixels | { error: string }, transfer?: Transferable[]): void };
scope.onmessage = ({ data }) => {
  decodeEnvironment(data.bytes, data.format).then(
    (px) => scope.postMessage(px, [px.rgb.buffer]),
    (err: unknown) => scope.postMessage({ error: err instanceof Error ? err.message : String(err) }),
  );
};

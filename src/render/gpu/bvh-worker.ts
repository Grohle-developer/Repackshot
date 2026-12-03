// The worker that makes the GPU's BVH (G2): a million triangles take seconds, and the window must not wait for them.

import { buildBvh, inOrder } from './bvh';

export interface BvhRequest {
  id: number;
  raw: Float32Array<ArrayBuffer>;
  stride: number;
  count: number;
}
export interface BvhReply {
  id: number;
  nodes: ArrayBuffer;
  tris: Float32Array<ArrayBuffer>;
}

const scope = self as unknown as { onmessage: (e: MessageEvent<BvhRequest>) => void; postMessage(m: BvhReply, transfer: Transferable[]): void };
scope.onmessage = ({ data: { id, raw, stride, count } }) => {
  const bvh = buildBvh(raw, stride, count);
  const tris = inOrder(raw, stride, bvh);
  scope.postMessage({ id, nodes: bvh.nodes, tris }, [bvh.nodes, tris.buffer]);
};

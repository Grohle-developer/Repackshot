// The worker that makes what the GPU needs of the parts (G2): their triangles in the world, the BVH and (G3) their sharp
// edges. A million triangles take seconds, and the window must not wait for them.

import type { MeshEdges } from './edges';
import { packGeometry, type GeometryJob, type PackedGeometry } from './scene';

export interface BvhRequest {
  id: number;
  /** Equal keys, equal meshes: their edges are kept from one request to the next; '': not known. */
  meshKey: string;
  job: GeometryJob;
}
export interface BvhReply {
  id: number;
  geometry: PackedGeometry;
}

const scope = self as unknown as { onmessage: (e: MessageEvent<BvhRequest>) => void; postMessage(m: BvhReply, transfer: Transferable[]): void };
let kept = { key: '', edges: new Map<number, MeshEdges>() };
scope.onmessage = ({ data: { id, meshKey, job } }) => {
  if (meshKey === '' || meshKey !== kept.key) kept = { key: meshKey, edges: new Map() };
  const geometry = packGeometry(job, kept.edges);
  scope.postMessage({ id, geometry }, [geometry.nodes, geometry.tris.buffer, geometry.edges.buffer, geometry.edgesOf.buffer]);
};

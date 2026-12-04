// The worker that makes what the GPU needs of the parts (G2): their triangles in the world, the BVH and (G3) their sharp
// edges. A million triangles take seconds, and the window must not wait for them.

import type { MeshBends } from './bends';
import type { MeshEdges } from './edges';
import { packGeometry, type GeometryJob, type PackedGeometry } from './scene';
import { packImages, type GpuImage } from './textures';

/** G5: or the images with their pyramids. */
export type BvhRequest = { id: number } & (
  | {
      /** Equal keys, equal meshes: their edges are kept from one request to the next; '': not known. */
      meshKey: string;
      job: GeometryJob;
    }
  | { images: GpuImage[] }
);
export type BvhReply = { id: number } & ({ geometry: PackedGeometry } | { texels: Uint32Array<ArrayBuffer> });

const scope = self as unknown as { onmessage: (e: MessageEvent<BvhRequest>) => void; postMessage(m: BvhReply, transfer: Transferable[]): void };
let kept = { key: '', edges: new Map<number, MeshEdges>(), bends: new Map<number, MeshBends>() };
scope.onmessage = ({ data }) => {
  const { id } = data;
  if ('images' in data) {
    const texels = packImages(data.images);
    scope.postMessage({ id, texels }, [texels.buffer]);
    return;
  }
  const { meshKey, job } = data;
  if (meshKey === '' || meshKey !== kept.key) kept = { key: meshKey, edges: new Map(), bends: new Map() };
  const geometry = packGeometry(job, kept.edges, kept.bends);
  scope.postMessage({ id, geometry }, [geometry.nodes, geometry.tris.buffer, geometry.edges.buffer, geometry.edgesOf.buffer, geometry.uvsOf.buffer, geometry.bendsOf.buffer]);
};

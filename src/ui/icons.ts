// Monochrome line icons, drawn for this project on a 24 x 24 grid. Each entry
// is a list of SVG path data; "c:cx,cy,r[,f]" is a circle (f = filled).

export const ICONS = {
  menu: ['M4 7h16', 'M4 12h16', 'M4 17h16'],
  undo: ['M9 7 4 12l5 5', 'M4 12h11a5 5 0 0 1 0 10h-3'],
  redo: ['M15 7l5 5-5 5', 'M20 12H9a5 5 0 0 0 0 10h3'],
  search: ['c:11,11,6', 'M20 20l-4.5-4.5'],
  guide: ['c:12,12,9', 'M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6V14', 'M12 17.2v.1'],
  theme: ['c:12,12,8', 'M12 4a8 8 0 0 1 0 16Z'],
  eye: ['M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z', 'c:12,12,3'],
  eyeOff: ['M3 3l18 18', 'M10.6 5.1A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3 3.8', 'M6.6 6.6C3.8 8.4 2 12 2 12s3.5 7 10 7a9.6 9.6 0 0 0 5.4-1.6', 'M9.9 9.9a3 3 0 0 0 4.2 4.2'],
  /** Q1: a solid cut by a plane. */
  section: ['M12 3l8 4.5v9L12 21l-8-4.5v-9z', 'M2.5 12.5h19'],
  target: ['c:12,12,8', 'c:12,12,3', 'M12 2v4', 'M12 18v4', 'M2 12h4', 'M18 12h4'],
  /** N5: a recording: a filled disc in a ring. */
  record: ['c:12,12,9', 'c:12,12,4,f'],
  lock: ['M6 11h12v9H6z', 'M8.5 11V8a3.5 3.5 0 0 1 7 0v3'],
  unlock: ['M6 11h12v9H6z', 'M8.5 11V8a3.5 3.5 0 0 1 6.8-1.2'],
  chevronRight: ['M9 6l6 6-6 6'],
  chevronDown: ['M6 9l6 6 6-6'],
  chevronLeft: ['M15 6l-6 6 6 6'],
  chevronUp: ['M6 15l6-6 6 6'],
  model: ['M12 3l8 4.5v9L12 21l-8-4.5v-9z', 'M4 7.5l8 4.5 8-4.5', 'M12 12v9'],
  group: ['M4 8l8-4 8 4-8 4z', 'M4 12l8 4 8-4', 'M4 16l8 4 8-4'],
  part: ['M5 6h14v12H5z', 'M5 10h14'],
  faces: ['M12 4l8 15H4z'],
  camera: ['M3 8h4l2-3h6l2 3h4v11H3z', 'c:12,13,3.5'],
  present: ['M3 4h18v12H3z', 'M8 20h8', 'M12 16v4'],
  light: ['M9 18h6', 'M10 21h4', 'M12 3a6 6 0 0 0-3.5 10.9V16h7v-2.1A6 6 0 0 0 12 3Z'],
  studio: ['M4 20V8l8-4 8 4v12', 'M8 20v-6h8v6'],
  /** V1: the variants of a product: two swatches, one over the other. */
  variants: ['c:9,9,5.5', 'M11.2 14.2a5.5 5.5 0 1 0 3-3'],
  select: ['M6 4l12 7-5.5 1.5L10 18z'],
  orbit: ['c:12,12,2.5', 'M3.5 12a8.5 4 0 1 0 17 0 8.5 4 0 1 0-17 0', 'M18.5 7.5l2 4.5-4.5 1'],
  /** E7c: the brush. */
  brush: ['M14.5 4.5l5 5-8.2 8.2-5-5z', 'M6.3 12.7C4.4 13.4 4 15.3 3.2 17.4 3 18.4 2.6 19.4 2 20c2.6.3 5.1-.4 6.4-2.2.9-1.3 1-2.4.3-3.1', 'M17 7l-5 5'],
  /** Y10: the UV editor: the unit square with an island in it. */
  uv: ['M4 4h16v16H4z', 'M8 8h5l3 3v5H8z', 'M13 8v3h3'],
  pan: ['M12 3v18', 'M3 12h18', 'M12 3l-2.5 2.5', 'M12 3l2.5 2.5', 'M12 21l-2.5-2.5', 'M12 21l2.5-2.5', 'M3 12l2.5-2.5', 'M3 12l2.5 2.5', 'M21 12l-2.5-2.5', 'M21 12l-2.5 2.5'],
  zoom: ['c:10.5,10.5,6', 'M20 20l-5-5', 'M8 10.5h5', 'M10.5 8v5'],
  move: ['M7 17V4', 'M4 7l3-3 3 3', 'M7 17h13', 'M17 14l3 3-3 3', 'M7 17l-3.5 3.5', 'c:7,17,1.6,f'],
  frame: ['M4 9V4h5', 'M15 4h5v5', 'M20 15v5h-5', 'M9 20H4v-5'],
  views: ['M12 3l8 4.5v9L12 21l-8-4.5v-9z', 'M12 12l8-4.5', 'M12 12v9', 'M12 12 4 7.5'],
  perspective: ['M4 6l16-2v16L4 18z', 'M4 12h16'],
  ortho: ['M5 5h14v14H5z', 'M5 12h14'],
  play: ['M8 5l11 7-11 7z'],
  pause: ['M8 5v14', 'M16 5v14'],
  stop: ['M6 6h12v12H6z'],
  drop: ['c:12,7,3.5', 'M12 13v4', 'M9.5 15l2.5 2.5 2.5-2.5', 'M4 20.5h16'],
  rewind: ['M6 5v14', 'M18 5 9 12l9 7z'],
  // N6: the timeline's transport and the kinds of its rows.
  toEnd: ['M18 5v14', 'M6 5l9 7-9 7z'],
  loop: ['M4 11V9a3 3 0 0 1 3-3h11', 'M15 3l3 3-3 3', 'M20 13v2a3 3 0 0 1-3 3H6', 'M9 21l-3-3 3-3'],
  explode: ['M9.5 9.5h5v5h-5z', 'M4 4l3 3', 'M4 4h3', 'M4 4v3', 'M20 4l-3 3', 'M20 4h-3', 'M20 4v3', 'M4 20l3-3', 'M4 20h3', 'M4 20v-3', 'M20 20l-3-3', 'M20 20h-3', 'M20 20v-3'],
  spin: ['M20 12a8 8 0 1 1-2.3-5.7', 'M20 4v4h-4'],
  curve: ['M4 20C10 20 14 4 20 4', 'M4 4v16h16'],
  plus: ['M12 5v14', 'M5 12h14'],
  minus: ['M5 12h14'],
  edit: ['M4 20h4L19 9l-4-4L4 16z', 'M13.5 6.5l4 4'],
  trash: ['M4 7h16', 'M10 11v6', 'M14 11v6', 'M6 7l1 13h10l1-13', 'M9 7V4h6v3'],
  duplicate: ['M8 8h12v12H8z', 'M4 16V4h12'],
  close: ['M6 6l12 12', 'M18 6 6 18'],
  check: ['M5 12.5l4.5 4.5L19 7'],
  dot: ['c:12,12,4,f'],
  ring: ['c:12,12,4'],
  film: ['M4 4h16v16H4z', 'M8 4v16', 'M16 4v16', 'M4 8h4', 'M4 16h4', 'M16 8h4', 'M16 16h4'],
  queue: ['M4 6h16', 'M4 12h16', 'M4 18h10'],
  panelLeft: ['M4 4h16v16H4z', 'M9 4v16'],
  panelRight: ['M4 4h16v16H4z', 'M15 4v16'],
  download: ['M12 4v11', 'M7 10l5 5 5-5', 'M5 20h14'],
  upload: ['M12 20V9', 'M7 14l5-5 5 5', 'M5 4h14'],
  folder: ['M3 6h6l2 2h10v11H3z'],
  save: ['M5 4h11l3 3v13H5z', 'M8 4v5h7V4', 'M8 20v-6h8v6'],
  file: ['M6 3h8l4 4v14H6z', 'M14 3v4h4'],
  doctor: ['M12 4v16', 'M4 12h16'],
  reflect: ['M4 18h16', 'M7 6l5 8 5-8'],
  focus: ['c:12,12,3', 'M4 8V4h4', 'M16 4h4v4', 'M20 16v4h-4', 'M8 20H4v-4'],
  sphere: ['c:12,12,8', 'M4 12c2 2.5 14 2.5 16 0'],
  grip: ['c:9,7,1,f', 'c:15,7,1,f', 'c:9,12,1,f', 'c:15,12,1,f', 'c:9,17,1,f', 'c:15,17,1,f'],
  arrowUp: ['M12 19V5', 'M6 11l6-6 6 6'],
  arrowDown: ['M12 5v14', 'M6 13l6 6 6-6'],
  keyboard: ['M3 7h18v10H3z', 'M7 11h.01', 'M11 11h.01', 'M15 11h.01', 'M8 14h8'],
  info: ['c:12,12,9', 'M12 11v6', 'M12 7.5v.1'],
  refresh: ['M20 12a8 8 0 0 0-14.3-4.9', 'M5 3.5v4h4', 'M4 12a8 8 0 0 0 14.3 4.9', 'M19 20.5v-4h-4'],
  settings: ['c:12,12,3', 'M12 3v3', 'M12 18v3', 'M3 12h3', 'M18 12h3', 'M5.6 5.6l2.1 2.1', 'M16.3 16.3l2.1 2.1', 'M5.6 18.4l2.1-2.1', 'M16.3 7.7l2.1-2.1'],
  // The scale tool (U9): a small square grown into a large one along the diagonal.
  scale: ['M4 14h6v6H4z', 'M4 10V4h16v16h-6', 'M12 12l7-7', 'M14.5 5H19v4.5'],
  // The primitives of Add ▸ Primitive (U9).
  primBox: ['M5 9h10v11H5z', 'M5 9l4-4h10l-4 4', 'M15 20l4-4V5'],
  primPlane: ['M3 16l5-6h13l-5 6z'],
  primDisc: ['M3 13a9 4 0 1 0 18 0a9 4 0 1 0-18 0'],
  primCylinder: ['M5 6.5a7 2.5 0 1 0 14 0a7 2.5 0 1 0-14 0', 'M5 6.5v11', 'M19 6.5v11', 'M5 17.5a7 2.5 0 0 0 14 0'],
  primPedestal: ['M3.5 10a8.5 3 0 1 0 17 0a8.5 3 0 1 0-17 0', 'M3.5 10v5', 'M20.5 10v5', 'M3.5 15a8.5 3 0 0 0 17 0'],
  primSphere: ['c:12,12,8', 'M4 12a8 2.8 0 0 0 16 0'],
  primCone: ['M12 3.5 19 17', 'M12 3.5 5 17', 'M5 17a7 2.5 0 0 0 14 0'],
  primTorus: ['M2.5 12a9.5 5 0 1 0 19 0a9.5 5 0 1 0-19 0', 'M8.5 11.5a3.5 1.4 0 1 0 7 0a3.5 1.4 0 1 0-7 0'],
  primCapsule: ['M8 8a4 4 0 0 1 8 0v8a4 4 0 0 1-8 0z'],
  primTube: ['M5 6.5a7 2.5 0 1 0 14 0a7 2.5 0 1 0-14 0', 'M9.5 6.5a2.5 0.9 0 1 0 5 0a2.5 0.9 0 1 0-5 0', 'M5 6.5v11', 'M19 6.5v11', 'M5 17.5a7 2.5 0 0 0 14 0'],
  primSteps: ['M3 20v-4h5v-4h5V8h5V4h3v16z'],
  primSweep: ['M3 19h8a7 7 0 0 0 7-7V4', 'M3 21h18'],
  // Add ▸ Room (K2): a room seen in section, with its window.
  room: ['M3 20V4h18v16z', 'M8 9h8v5H8z', 'M3 17h18'],
  // Phase L4: the kinds of Add light ▸, the Lights and cameras button and Look through.
  lightRect: ['M4 7h16v10H4z', 'M12 17v4'],
  lightDisc: ['c:12,11,7', 'M12 18v3'],
  lightSphere: ['c:12,12,7', 'M5 12a7 2.8 0 0 0 14 0'],
  lightPoint: ['c:12,12,2.5,f', 'M12 3v3', 'M12 18v3', 'M3 12h3', 'M18 12h3', 'M5.6 5.6l2.1 2.1', 'M16.3 16.3l2.1 2.1', 'M5.6 18.4l2.1-2.1', 'M16.3 7.7l2.1-2.1'],
  lightSpot: ['c:12,5,1.6,f', 'M12 5 5 19h14z', 'M8 15.5h8'],
  lightSun: ['c:12,12,4', 'M12 2v3', 'M12 19v3', 'M2 12h3', 'M19 12h3', 'M4.9 4.9 7 7', 'M17 17l2.1 2.1', 'M4.9 19.1 7 17', 'M17 7l2.1-2.1'],
  lightIes: ['M6 4h12', 'M12 4v4', 'M5 20c2-9 12-9 14 0', 'M8.5 20c1-5 6-5 7 0'],
  glyphs: ['M3 5h7v5H3z', 'M10 6.5l3-1.5v5l-3-1.5', 'c:17,13.5,1.4,f', 'M17 13.5l-4 7h8z'],
  /** Y5: the composition guides of the view bar: a frame with its thirds. */
  guides: ['M3 3h18v18H3z', 'M9 3v18', 'M15 3v18', 'M3 9h18', 'M3 15h18'],
  lookThrough: ['M3 8V4h4', 'M21 8V4h-4', 'M3 16v4h4', 'M21 16v4h-4', 'M6 12s2.3-4 6-4 6 4 6 4-2.3 4-6 4-6-4-6-4Z', 'c:12,12,1.6,f'],
  /** L7: the size of the light catalogue's thumbnails (the section's header): small, medium, large. */
  thumbsS: ['M3 3h3.375v3.375h-3.375z', 'M7.875 3h3.375v3.375h-3.375z', 'M12.75 3h3.375v3.375h-3.375z', 'M17.62 3h3.375v3.375h-3.375z', 'M3 7.875h3.375v3.375h-3.375z', 'M7.875 7.875h3.375v3.375h-3.375z', 'M12.75 7.875h3.375v3.375h-3.375z', 'M17.62 7.875h3.375v3.375h-3.375z', 'M3 12.75h3.375v3.375h-3.375z', 'M7.875 12.75h3.375v3.375h-3.375z', 'M12.75 12.75h3.375v3.375h-3.375z', 'M17.62 12.75h3.375v3.375h-3.375z', 'M3 17.62h3.375v3.375h-3.375z', 'M7.875 17.62h3.375v3.375h-3.375z', 'M12.75 17.62h3.375v3.375h-3.375z', 'M17.62 17.62h3.375v3.375h-3.375z'],
  thumbsM: ['M3 3h5v5h-5z', 'M9.5 3h5v5h-5z', 'M16 3h5v5h-5z', 'M3 9.5h5v5h-5z', 'M9.5 9.5h5v5h-5z', 'M16 9.5h5v5h-5z', 'M3 16h5v5h-5z', 'M9.5 16h5v5h-5z', 'M16 16h5v5h-5z'],
  thumbsL: ['M3 3h8.25v8.25h-8.25z', 'M12.75 3h8.25v8.25h-8.25z', 'M3 12.75h8.25v8.25h-8.25z', 'M12.75 12.75h8.25v8.25h-8.25z'],
  // WS2: the joints of the product animator (a lid on its hinge, a part leaving along a rail, a cap turning as it rises)
  // and the Video workspace's tools.
  hinge: ['M4 19h16', 'M4 19 14 6', 'M10 19a6 6 0 0 0-2.3-4.7', 'c:4,19,1.3,f'],
  slide: ['M3 8h9v8H3z', 'M14 12h7', 'M18 9l3 3-3 3'],
  screw: ['M12 21V4', 'M9 7l3-3 3 3', 'M6.5 12a5.5 2 0 1 0 11 0', 'M6.5 17a5.5 2 0 1 0 11 0'],
  scissors: ['c:6,7,2.5', 'c:6,17,2.5', 'M8.2 8.3 20 18', 'M8.2 15.7 20 6'],
  sound: ['M4 9.5h4l5-4.5v14l-5-4.5H4z', 'M16 9a4.5 4.5 0 0 1 0 6', 'M18.5 6.5a8 8 0 0 1 0 11'],
  soundOff: ['M4 9.5h4l5-4.5v14l-5-4.5H4z', 'M16.5 9.5l5 5', 'M21.5 9.5l-5 5'],
  // N3: the camera walk: a path from a start point to an arrow.
  walk: ['c:5,18,1.6,f', 'M6.5 16.5C10 14 7.5 10 11.5 8.5S16 8 18.5 6', 'M15.5 5l3.5.5-.5 3.5'],
  results: ['M4 5h16v14H4z', 'M4 9h16', 'M10 12.5l4 2.3-4 2.3z'],
} as const satisfies Record<string, readonly string[]>;

export type IconName = keyof typeof ICONS;

/**
 * The app's mark, as docs/media/logo.svg draws it (a black tile with the material sphere on the studio floor,
 * its highlight and contact shadow in white), on the logo's 256 × 256 grid: achromatic in both themes. The
 * header's application-menu button shows it (UI.md §2.1).
 */
export const LOGO_MARK = {
  viewBox: '0 0 256 256',
  tile: { rx: 51.2, fill: '#141414' },
  strokes: ['M62 112a66 66 0 1 0 132 0a66 66 0 1 0 -132 0', 'M44 208h168', 'M98 78a40 40 0 0 1 38-22'],
  strokeWidth: 14,
  stroke: '#ffffff',
  shadow: { cx: 128, cy: 208, rx: 52, ry: 7, fill: '#ffffff', opacity: 0.35 },
} as const;

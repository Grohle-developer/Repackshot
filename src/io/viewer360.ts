// The package of a 360° viewer (phase R2, ARCHITECTURE §5.4): the pictures of a viewer job and the page that shows them,
// as a ZIP a shop unpacks on its web space, and as one HTML file with the pictures inside when that is not too big.
//
//   <folder>/index.html       the page: our own small viewer (viewer360/player.js and .css), inline
//   <folder>/frames/000.jpg…  the pictures, ring by ring from the camera's own height, each in the order of the turn
//   <folder>/embed.txt        the iframe to paste in the shop's page, and how
//
// A product page (Y1) is the same package with every variant of the product in it: the pictures go in
// `frames/<variant>/000.jpg…`, each variant has its full-size still in `stills/<variant>.jpg`, and the page has a picker
// of the variants (swatches) and a Photo button that opens the variant's still.
//
// The page asks nothing of any other address and keeps nothing: a Content-Security-Policy allows its own pictures and
// the one script and the one style it was written with (by their hashes) and refuses everything else, so even a text
// that got through as markup could not run. No text does: every text from the project is escaped (`escapeHtml`, and
// `jsonBlock` for the data the script reads). Both are written with LF line ends whatever the checkout has: a browser
// turns CRLF into LF before it hashes.

import type { ViewerLang } from '../core/viewer-output';
import { SINGLE_HTML_MAX } from '../core/viewer-output';
import { Sha256 } from '../core/sha256';
import { bytesToBase64 } from './base64';
import playerCss from './viewer360/player.css?raw';
import playerJs from './viewer360/player.js?raw';
import { zipStore, type ZipEntry } from './zip';

/** What a package is made of. */
/** Y1: one variant of a product page. */
export interface ViewerVariant {
  /** The variant's name: any text. */
  name: string;
  /** The colour of its main material, `#rrggbb`; null when it has none (the thumbnail stands in). */
  swatch: string | null;
  /** A small picture of the variant (a `data:image/…` address), for the swatch when it has no colour. */
  thumb?: string | null;
  /** Its pictures, ring by ring, `views` each. */
  pictures: readonly Blob[];
  /** Its full-size still, the Photo. */
  still: Blob;
}

export interface ViewerPackage {
  /** The product's name as the project has it: any text. */
  title: string;
  lang: ViewerLang;
  /** The pictures, ring by ring, `views` each: JPEG or PNG. With `variants` they are the variants' own (this is empty). */
  pictures: readonly Blob[];
  /** Y1: the variants of a product page, in order; absent: a viewer of one look. */
  variants?: readonly ViewerVariant[];
  views: number;
  width: number;
  height: number;
  autoRotate: boolean;
  /** The name of the folder inside the ZIP (made plain: `viewerFolder`). */
  folder: string;
  /** Also the single HTML file, when it fits `SINGLE_HTML_MAX`. */
  single: boolean;
  date?: Date;
}

export interface ViewerFiles {
  zip: Blob;
  /** The single HTML file; null when it was not asked for or would be too big (`singleBytes` says how big). */
  html: Blob | null;
  singleBytes: number;
  /** The iframe to paste in the shop's page. */
  embed: string;
  folder: string;
}

interface PlayerText {
  view: string;
  height: string;
  stage: string;
  hint: string;
  controls: string;
  loading: string;
  failed: string;
  left: string;
  right: string;
  up: string;
  down: string;
  play: string;
  pause: string;
  zoomIn: string;
  zoomOut: string;
  full: string;
  exit: string;
  noScript: string;
  embed: string;
  variants: string;
  photo: string;
  photoOf: string;
  closePhoto: string;
}

/** The viewer's labels: they are the page's, not the interface's, so they live with it (both languages, like the interface's). */
export const PLAYER_TEXT: Readonly<Record<ViewerLang, PlayerText>> = {
  en: {
    view: 'View {i} of {n}',
    height: 'height {i} of {n}',
    stage: '{title}: 360° view',
    hint: 'Arrow keys turn it, plus and minus zoom, space starts and stops the turn',
    controls: 'Viewer controls',
    loading: 'Loading the views',
    failed: '{n} views could not be loaded',
    left: 'Turn left',
    right: 'Turn right',
    up: 'See from higher',
    down: 'See from lower',
    play: 'Start turning',
    pause: 'Stop turning',
    zoomIn: 'Zoom in',
    zoomOut: 'Zoom out',
    full: 'Full screen',
    exit: 'Leave full screen',
    noScript: 'Turn on JavaScript to turn the product.',
    embed: 'Upload the folder {folder} to your web space and paste this where the viewer goes (change the address to where the folder is):',
    variants: 'Variants',
    photo: 'Photo',
    photoOf: 'Photo of {name}',
    closePhoto: 'Close the photo',
  },
  es: {
    view: 'Vista {i} de {n}',
    height: 'altura {i} de {n}',
    stage: '{title}: vista de 360°',
    hint: 'Las flechas lo giran, más y menos acercan y alejan, la barra espaciadora inicia y detiene el giro',
    controls: 'Controles del visor',
    loading: 'Cargando las vistas',
    failed: 'No se pudieron cargar {n} vistas',
    left: 'Girar a la izquierda',
    right: 'Girar a la derecha',
    up: 'Ver desde más arriba',
    down: 'Ver desde más abajo',
    play: 'Empezar a girar',
    pause: 'Dejar de girar',
    zoomIn: 'Acercar',
    zoomOut: 'Alejar',
    full: 'Pantalla completa',
    exit: 'Salir de pantalla completa',
    noScript: 'Activa JavaScript para girar el producto.',
    embed: 'Sube la carpeta {folder} a tu espacio web y pega esto donde va el visor (cambia la dirección por la de la carpeta):',
    variants: 'Variantes',
    photo: 'Foto',
    photoOf: 'Foto de {name}',
    closePhoto: 'Cerrar la foto',
  },
};

/** A text as HTML content or as a double-quoted attribute: nothing of it is markup, and no control character is left. */
export function escapeHtml(text: string): string {
  return (
    text
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
  );
}

/** Data as JSON inside a `<script type="application/json">`: no `<` is left, so nothing in it can end the block. */
export function jsonBlock(data: unknown): string {
  return JSON.stringify(data).replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

/** A name as a folder of any web space: plain letters, digits and hyphens, in lower case. */
export function viewerFolder(name: string): string {
  const plain = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/g, '');
  return plain || 'viewer-360';
}

const fill = (text: string, values: Readonly<Record<string, string>>): string => text.replace(/\{(\w+)\}/g, (m, k: string) => values[k] ?? m);
const lf = (text: string): string => text.replace(/\r\n?/g, '\n');

/** The hash of an inline script or style as a Content-Security-Policy names it. */
function cspHash(text: string): string {
  const sha = new Sha256();
  sha.update(new TextEncoder().encode(text));
  return `'sha256-${bytesToBase64(sha.digestBytes())}'`;
}

/** The iframe a shop pastes in its page: as wide as its place there, with the pictures' proportions. */
export function embedSnippet(src: string, title: string, lang: ViewerLang, width: number, height: number): string {
  return `<iframe src="${escapeHtml(src)}" title="${escapeHtml(fill(PLAYER_TEXT[lang].stage, { title }))}" style="width: 100%; aspect-ratio: ${Math.round(width)} / ${Math.round(height)}; border: 0" loading="lazy" allow="fullscreen" allowfullscreen></iframe>`;
}

const ICONS = {
  left: '<path d="M14 6l-6 6 6 6"/>',
  right: '<path d="M10 6l6 6-6 6"/>',
  up: '<path d="M6 14l6-6 6 6"/>',
  down: '<path d="M6 10l6 6 6-6"/>',
  play: '<path class="v360-go" d="M8 5l11 7-11 7z"/><path class="v360-stop" d="M8 5v14M16 5v14"/>',
  out: '<path d="M6 12h12"/>',
  in: '<path d="M6 12h12M12 6v12"/>',
  full: '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>',
  photo: '<path d="M4 6h16v12H4zM4 16l5-5 4 4 3-3 4 4"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
} as const;

/** Y1: a variant as the page has it: its swatch, and the address of each of its pictures and of its still. */
export interface PageVariant {
  name: string;
  swatch: string | null;
  thumb: string | null;
  files: readonly string[];
  still: string;
}

/** A swatch colour as the page may take it: `#rrggbb`, nothing else. */
const colourOf = (v: string | null | undefined): string | null => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : null);
/** A thumbnail as the page may take it: an image as a `data:` address. */
const thumbOf = (v: string | null | undefined): string | null => (typeof v === 'string' && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(v) ? v : null);

/**
 * The viewer's page. `files`: the address of each picture (beside the page, or `data:`); `poster`: a small picture of
 * the first. `variants` (Y1): a product page, with the pictures of each variant (`files` are the first one's).
 */
export function viewerHtml(p: Pick<ViewerPackage, 'title' | 'lang' | 'views' | 'width' | 'height' | 'autoRotate'>, files: readonly string[], poster: string | null, variants?: readonly PageVariant[]): string {
  const text = PLAYER_TEXT[p.lang];
  const css = lf(playerCss);
  const js = lf(playerJs);
  const rings = Math.max(1, Math.round(files.length / p.views));
  const label = escapeHtml(fill(text.stage, { title: p.title }));
  const button = (icon: keyof typeof ICONS, name: string, id: string = icon) => `<button type="button" id="v360-${id}" aria-label="${name}" title="${name}"><svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[icon]}</svg></button>`;
  const data = {
    views: p.views,
    rings,
    auto: p.autoRotate,
    text: { view: text.view, height: text.height, loading: text.loading, failed: text.failed, play: text.play, pause: text.pause, full: text.full, exit: text.exit, photoOf: text.photoOf },
    files,
    ...(variants ? { variants: variants.map((v) => ({ name: v.name, swatch: colourOf(v.swatch), thumb: thumbOf(v.thumb), files: v.files, still: v.still })) } : {}),
  };
  const csp = `default-src 'none'; img-src 'self' data:; style-src ${cspHash(css)}; script-src ${cspHash(js)}; base-uri 'none'; form-action 'none'`;
  return `<!doctype html>
<html lang="${p.lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="referrer" content="no-referrer">
<link rel="icon" href="data:,">
<title>${label}</title>
<style>${css}</style>
</head>
<body>
<main class="v360" id="v360">
<div class="v360-stage" id="v360-stage" role="slider" tabindex="0" aria-label="${label}" aria-describedby="v360-hint" aria-valuemin="1" aria-valuemax="${p.views}" aria-valuenow="1">
${poster ? `<img id="v360-poster" src="${escapeHtml(poster)}" alt="">\n` : ''}<canvas id="v360-view" width="${Math.round(p.width)}" height="${Math.round(p.height)}" aria-hidden="true"></canvas>
</div>
${variants ? `<div class="v360-variants" id="v360-variants" role="radiogroup" aria-label="${text.variants}" hidden></div>\n` : ''}
<p class="v360-sr" id="v360-hint">${text.hint}</p>
<p class="v360-sr" id="v360-status" role="status"></p>
<progress class="v360-bar" id="v360-bar" value="0" max="${files.length}" aria-label="${text.loading}"></progress>
<div class="v360-controls" id="v360-controls" role="group" aria-label="${text.controls}" hidden>
${[
  button('left', text.left),
  button('play', text.play),
  button('right', text.right),
  ...(rings > 1 ? [button('up', text.up), button('down', text.down)] : []),
  ...(variants ? [button('photo', text.photo, 'photo-open')] : []),
  button('out', text.zoomOut),
  button('in', text.zoomIn),
  button('full', text.full),
].join('\n')}
</div>
${variants ? `<div class="v360-photo" id="v360-photo" role="dialog" aria-modal="true" aria-label="${text.photo}" hidden>\n<img id="v360-photo-img" alt="">\n${button('close', text.closePhoto, 'photo-close')}\n</div>\n` : ''}<noscript>${text.noScript}</noscript>
</main>
<script type="application/json" id="v360-data">${jsonBlock(data)}</script>
<script>${js}</script>
</body>
</html>
`;
}

/** A small copy of a picture as a `data:` address, for the moment before the first view is there; null where it cannot be drawn. */
async function posterOf(picture: Blob): Promise<string | null> {
  try {
    if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') return null;
    const bmp = await createImageBitmap(picture);
    const c = document.createElement('canvas');
    c.width = Math.min(240, bmp.width);
    c.height = Math.max(1, Math.round((bmp.height / bmp.width) * c.width));
    c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close?.();
    // A PNG keeps what is transparent in the picture.
    return picture.type === 'image/png' ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', 0.7);
  } catch {
    return null;
  }
}

/** Y1: a name for each variant that is plain in any web space and is not another's (`blue`, `blue-2`), in the order given. */
export function variantSlugs(names: readonly string[]): string[] {
  const taken = new Set<string>();
  return names.map((name) => {
    const named = viewerFolder(name);
    const plain = named === 'viewer-360' && !/viewer.?360/i.test(name) ? 'variant' : named;
    let slug = plain;
    for (let n = 2; taken.has(slug); n++) slug = `${plain}-${n}`;
    taken.add(slug);
    return slug;
  });
}

const extension = (b: Blob | undefined): 'png' | 'jpg' => (b?.type === 'image/png' ? 'png' : 'jpg');
const digitsFor = (n: number): number => Math.max(3, String(n - 1).length);

/**
 * The files of a package. The pictures go as they are, JPEG or PNG by their type. A product page (`variants`) has each
 * variant's pictures under `frames/<variant>/` and its still as `stills/<variant>.jpg|png`.
 */
export async function buildViewer(p: ViewerPackage): Promise<ViewerFiles> {
  const folder = viewerFolder(p.folder);
  const bytes = (s: string) => new TextEncoder().encode(s);
  const embed = embedSnippet(`${folder}/index.html`, p.title, p.lang, p.width, p.height);
  const slugs = p.variants ? variantSlugs(p.variants.map((v) => v.name)) : [];
  // The name of every picture and still inside the folder, and the blob it holds, in the order of the ZIP.
  const named = (list: readonly Blob[], dir: string) => list.map((blob, i) => ({ name: `frames/${dir}${String(i).padStart(digitsFor(list.length), '0')}.${extension(list[0])}`, blob }));
  const frames = p.variants ? p.variants.map((v, k) => named(v.pictures, `${slugs[k]}/`)) : [named(p.pictures, '')];
  const stills = p.variants ? p.variants.map((v, k) => ({ name: `stills/${slugs[k]}.${extension(v.still)}`, blob: v.still })) : [];
  const all = [...frames.flat(), ...stills];
  const first = frames[0]?.[0]?.blob;
  const poster = first ? await posterOf(first) : null;
  const page = (address: (blob: Blob, name: string) => string): string =>
    viewerHtml(
      p,
      (frames[0] ?? []).map((f) => address(f.blob, f.name)),
      poster,
      p.variants?.map((v, k) => ({ name: v.name, swatch: v.swatch, thumb: v.thumb ?? null, files: frames[k].map((f) => address(f.blob, f.name)), still: address(stills[k].blob, stills[k].name) })),
    );
  const entries: ZipEntry[] = [
    { name: `${folder}/index.html`, data: bytes(page((_, name) => name)) },
    { name: `${folder}/embed.txt`, data: bytes(`${fill(PLAYER_TEXT[p.lang].embed, { folder })}\n\n${embed}\n`) },
    ...all.map((f) => ({ name: `${folder}/${f.name}`, data: f.blob })),
  ];
  const zip = await zipStore(entries, p.date ? { date: p.date } : {});
  // Base64 is four bytes for every three; the page round the pictures is a few thousand.
  const singleBytes = all.reduce((n, f) => n + 4 * Math.ceil(f.blob.size / 3), 0);
  let html: Blob | null = null;
  if (p.single && singleBytes <= SINGLE_HTML_MAX) {
    const uri = new Map<Blob, string>();
    for (const f of all) uri.set(f.blob, `data:${f.blob.type === 'image/png' ? 'image/png' : 'image/jpeg'};base64,${bytesToBase64(new Uint8Array(await f.blob.arrayBuffer()))}`);
    html = new Blob([page((blob) => uri.get(blob)!)], { type: 'text/html' });
  }
  return { zip, html, singleBytes, embed, folder };
}

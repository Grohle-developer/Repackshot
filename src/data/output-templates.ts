// Output templates (phase R1, UI.md §2.7 *Output for*): a whole output in one choice: the image's size, its background,
// how much of the frame the product fills, the file and its size limit. Keys are stable: they are added, never renamed,
// because projects and queue jobs save them.
//
// Two kinds of number live here and are not mixed:
//   - the output itself (`width`, `height`, `fill`, `format`…): what Repackshot makes. It is our choice.
//   - `rules`: what the shop's own page asks for, and nothing else. Every entry with rules carries `source`: the address
//     of the official page and the day it was read. A number that was not on that page is not here (rule 10), and a shop
//     whose page could not be read has no entry. `must` is what the page requires; `advice` is what it recommends.
//
// Fill is the larger of the product's width over the image's width and its height over the image's height: 0.85 is a
// product whose outline's box touches the two sides of a frame of 85 % of the image (◆ R1: the pages say "85 % of the
// frame" without saying how it is measured).
//
// Sizes in MB are decimal (1 MB = 1 000 000 bytes), the stricter reading of a page that only says "MB". No logos.

import type { Label } from './types';

/** WHITE: pure white (255, 255, 255) behind the product. SCENE: the background the project has. */
export type TemplateBackground = 'WHITE' | 'TRANSPARENT' | 'SCENE';
export type TemplateFormat = 'PNG' | 'JPEG';
export type TemplateGroup = 'GENERIC' | 'MARKETPLACE';

/** What a shop's page asks of an image. Every field is optional: what the page does not say is not checked. */
export interface OutputRules {
  /** Least pixels of both sides. */
  minSide?: number;
  /** Least and most pixels of the longest side. */
  minLongest?: number;
  maxLongest?: number;
  /** Most pixels in all. */
  maxPixels?: number;
  minBytes?: number;
  maxBytes?: number;
  /** The formats of the page that Repackshot writes. */
  formats?: readonly string[];
  /** The image is square. */
  square?: boolean;
  /** Pure white around the product. */
  white?: boolean;
  /** No visible shadow. */
  noShadow?: boolean;
  /** No transparent parts. */
  opaque?: boolean;
  /** The share of the frame the product fills. */
  minFill?: number;
  maxFill?: number;
}

export interface TemplateSource {
  /** The official page. */
  url: string;
  /** The day it was read, `YYYY-MM-DD`. */
  consulted: string;
}

/** What an output is, for a catalogue entry and for a person's own template alike. */
export interface OutputSpec {
  width: number;
  height: number;
  background: TemplateBackground;
  /** The share of the frame the product fills, 0..1; its margin is what is left. */
  fill: number;
  format: TemplateFormat;
  /** JPEG quality, 1..100; with `maxBytes` it goes down until the file fits. */
  jpegQuality: number;
  /** The most bytes the file may take (null: no limit). */
  maxBytes: number | null;
  /** Written into the file; null: the window's. */
  dpi: number | null;
}

export interface OutputTemplateEntry extends OutputSpec {
  key: string;
  group: TemplateGroup;
  label: Label;
  must?: OutputRules;
  advice?: OutputRules;
  source?: TemplateSource;
}

const MB = 1_000_000;
const READ = '2026-12-03';

export const OUTPUT_TEMPLATES: readonly OutputTemplateEntry[] = [
  {
    key: 'SQUARE_WHITE',
    group: 'GENERIC',
    label: { es: 'Cuadrada, fondo blanco', en: 'Square, white background' },
    width: 2000, height: 2000, background: 'WHITE', fill: 0.85, format: 'JPEG', jpegQuality: 92, maxBytes: null, dpi: null,
  },
  {
    key: 'CUTOUT',
    group: 'GENERIC',
    label: { es: 'Recorte transparente', en: 'Transparent cut-out' },
    width: 2000, height: 2000, background: 'TRANSPARENT', fill: 0.9, format: 'PNG', jpegQuality: 92, maxBytes: null, dpi: null,
  },
  {
    key: 'SOCIAL_4_5',
    group: 'GENERIC',
    label: { es: 'Redes 4:5', en: 'Social 4:5' },
    width: 1080, height: 1350, background: 'SCENE', fill: 0.75, format: 'JPEG', jpegQuality: 92, maxBytes: null, dpi: null,
  },
  {
    key: 'SOCIAL_SQUARE',
    group: 'GENERIC',
    label: { es: 'Redes cuadrada', en: 'Social square' },
    width: 1080, height: 1080, background: 'SCENE', fill: 0.75, format: 'JPEG', jpegQuality: 92, maxBytes: null, dpi: null,
  },
  {
    key: 'STORY_9_16',
    group: 'GENERIC',
    label: { es: 'Historia 9:16', en: 'Story 9:16' },
    width: 1080, height: 1920, background: 'SCENE', fill: 0.7, format: 'JPEG', jpegQuality: 92, maxBytes: null, dpi: null,
  },
  {
    key: 'BANNER_3_1',
    group: 'GENERIC',
    label: { es: 'Banner 3:1', en: 'Banner 3:1' },
    width: 2400, height: 800, background: 'SCENE', fill: 0.8, format: 'JPEG', jpegQuality: 92, maxBytes: null, dpi: null,
  },
  {
    // "In most cases, product shots should be taken against a white background (RGB color values: 255, 255, 255)" ·
    // "Have the product fill 85% or more of the frame" · "We prefer images larger than 1,000 pixels on each side" ·
    // "500 to 10,000 pixels on their longest side" · "JPEG, TIFF, PNG, or non-animated GIF". Amazon's own selling blog:
    // the help page it points to (Seller Central G1881) asks to sign in and was not read.
    key: 'AMAZON_MAIN',
    group: 'MARKETPLACE',
    label: { es: 'Amazon, imagen principal', en: 'Amazon, main image' },
    width: 2000, height: 2000, background: 'WHITE', fill: 0.9, format: 'JPEG', jpegQuality: 92, maxBytes: null, dpi: null,
    must: { minLongest: 500, maxLongest: 10000, formats: ['JPEG', 'TIFF', 'PNG'], white: true, minFill: 0.85 },
    advice: { minSide: 1000 },
    source: { url: 'https://sell.amazon.com/blog/product-photos', consulted: READ },
  },
  {
    // "minimum resolution of 500 x 500 pixels but we recommend images that are about 1600 x 1600" · "up to 12MB in size" ·
    // "White backgrounds are generally best" (said as an advice with exceptions: not checked).
    key: 'EBAY',
    group: 'MARKETPLACE',
    label: { es: 'eBay', en: 'eBay' },
    width: 1600, height: 1600, background: 'WHITE', fill: 0.85, format: 'JPEG', jpegQuality: 92, maxBytes: 12 * MB, dpi: null,
    must: { minSide: 500, maxBytes: 12 * MB, formats: ['JPEG', 'PNG', 'TIFF'] },
    advice: { minSide: 1600 },
    source: { url: 'https://www.ebay.com/help/selling/listings/adding-pictures-listings?id=4148', consulted: READ },
  },
  {
    // "At least 500 x 500 pixels" · "around 1500x1500 pixels or above" · "No image larger than 64 megapixels" · "No image
    // file larger than 16MB" · "takes up no less than 75%, but not more than 90%, of the full image" (a best practice).
    key: 'GOOGLE_MERCHANT',
    group: 'MARKETPLACE',
    label: { es: 'Google Merchant Center', en: 'Google Merchant Center' },
    width: 1500, height: 1500, background: 'WHITE', fill: 0.85, format: 'JPEG', jpegQuality: 92, maxBytes: 16 * MB, dpi: null,
    must: { minSide: 500, maxPixels: 64_000_000, maxBytes: 16 * MB, formats: ['JPEG', 'PNG', 'TIFF'] },
    advice: { minSide: 1500, minFill: 0.75, maxFill: 0.9 },
    source: { url: 'https://support.google.com/merchants/answer/6324350?hl=en', consulted: READ },
  },
  {
    // "a width and height of at least 2000 pixels or more" · "at least 635 pixels to avoid showing up lower in searches" ·
    // "Images larger than 1MB in file size may not finish uploading" · "transparent .png files are not supported" ·
    // "The first photo in a listing should be horizontal (landscape) or square", with a horizontal one preferred.
    key: 'ETSY_LISTING',
    group: 'MARKETPLACE',
    label: { es: 'Etsy, foto del anuncio', en: 'Etsy, listing photo' },
    width: 2500, height: 2000, background: 'SCENE', fill: 0.75, format: 'JPEG', jpegQuality: 92, maxBytes: MB, dpi: null,
    must: { formats: ['JPEG', 'PNG'], opaque: true },
    advice: { minSide: 2000, maxBytes: MB },
    source: { url: 'https://help.etsy.com/hc/en-us/articles/115015663347', consulted: READ },
  },
  {
    // "any size up to 5000 x 5000 px, or 25 megapixels" · "2048 x 2048 px usually displays best" · "a file size smaller than
    // 20 MB" · "The best file type for most product images is PNG, followed by JPEG". The background is the shop's choice.
    key: 'SHOPIFY_PRODUCT',
    group: 'MARKETPLACE',
    label: { es: 'Shopify, producto', en: 'Shopify, product' },
    width: 2048, height: 2048, background: 'WHITE', fill: 0.85, format: 'PNG', jpegQuality: 92, maxBytes: 20 * MB, dpi: null,
    must: { maxLongest: 5000, maxPixels: 25_000_000, maxBytes: 20 * MB, formats: ['PNG', 'JPEG', 'TIFF'] },
    source: { url: 'https://help.shopify.com/en/manual/products/product-media/product-media-types', consulted: READ },
  },
  {
    // The Marketplace Learn guide of Walmart Canada (the United States' one could not be read). "Pixel Dimensions: 2200px x
    // 2200px" · "Minimum Pixel Dimensions for Zoom: 1000px x 1000px" · "Resolution: 300 ppi" · "Maximum File Size: 5MB" ·
    // "JPEG (.jpg), JPG, PNG, BMP" · "Aspect Ratio: 1:1 (Square)" · Silo: "seamless white background (R:255, G:255, B:255)
    // where product does not touch the edge of the frame, leaving a 2.5% white border" (2.5 % on each side: 95 %).
    key: 'WALMART_CA_SILO',
    group: 'MARKETPLACE',
    label: { es: 'Walmart Canadá, silueta', en: 'Walmart Canada, silo' },
    width: 2200, height: 2200, background: 'WHITE', fill: 0.9, format: 'JPEG', jpegQuality: 92, maxBytes: 5 * MB, dpi: 300,
    must: { minSide: 2200, maxBytes: 5 * MB, formats: ['JPEG', 'PNG'], square: true, white: true, maxFill: 0.95 },
    source: { url: 'https://marketplacelearn.walmart.com/ca/guides/product-content-page-image-guidelines-requirements', consulted: READ },
  },
  {
    // "at least 30 KB and a maximum of 10 MB" · "at least 500×500 pixels and a maximum of 6000×6000 pixels" · zoom from
    // "1200×1200 pixels" · "a white, neutral background with no visible shadows". The page adds that since 1 July 2025 bol
    // no longer enforces its image guidelines: all of it is kept as an advice but the limits of the file.
    key: 'BOL_MAIN',
    group: 'MARKETPLACE',
    label: { es: 'bol, imagen principal', en: 'bol, main image' },
    width: 2000, height: 2000, background: 'WHITE', fill: 0.9, format: 'JPEG', jpegQuality: 92, maxBytes: 10 * MB, dpi: null,
    must: { minSide: 500, maxLongest: 6000, minBytes: 30_000, maxBytes: 10 * MB },
    advice: { minSide: 1200, white: true, noShadow: true },
    source: { url: 'https://partnerplatform.bol.com/en/idp/rules-for-images', consulted: READ },
  },
  {
    // The developers' page (Argentina). "imágenes de hasta 10 MB" · "Sube imágenes de 1200 x 1200 px" · "el mínimo es 500px x
    // 500px" (a bigger one is resized by the site) · "JPG, JPEG y PNG" · "debe ocupar el 95% del espacio".
    key: 'MERCADO_LIBRE',
    group: 'MARKETPLACE',
    label: { es: 'Mercado Libre', en: 'Mercado Libre' },
    width: 1200, height: 1200, background: 'WHITE', fill: 0.95, format: 'JPEG', jpegQuality: 92, maxBytes: 10 * MB, dpi: null,
    must: { minSide: 500, maxBytes: 10 * MB, formats: ['JPEG', 'PNG'], minFill: 0.95 },
    advice: { minSide: 1200 },
    source: { url: 'https://developers.mercadolibre.com.ar/trabajar-con-imagenes', consulted: READ },
  },
];

/** The catalogue entry a key names. */
export function outputTemplate(key: string): OutputTemplateEntry | undefined {
  return OUTPUT_TEMPLATES.find((x) => x.key === key);
}

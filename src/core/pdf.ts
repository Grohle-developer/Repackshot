// A minimal PDF writer (phase Y9): one page holding one picture, a JPEG embedded as it is (DCTDecode), and, over it, text that
// is there to be found and copied, not seen (text render mode 3: invisible), so a catalogue page made of a picture can be
// searched by the names on it. Standard Helvetica, no font is embedded; text outside Latin-1 becomes "?". No dependencies.
// The file is: header, seven objects (catalog, page tree, page, image, content stream, font, info), the cross-reference table
// with the exact byte offset of each, and a trailer that points at the catalog and the info.

/** A run of invisible text: where its baseline starts, in pixels of the picture (y down), and its size. */
export interface PdfText {
  x: number;
  y: number;
  size: number;
  text: string;
}

export interface PdfPage {
  /** The picture's size in pixels; the page is that many CSS pixels, 96 to the inch. */
  width: number;
  height: number;
  /** The JPEG file, as it is, and its own size in pixels. */
  jpeg: Uint8Array;
  jpegWidth: number;
  jpegHeight: number;
  title?: string;
  text?: readonly PdfText[];
}

/** Points per pixel: the page is the picture at 96 pixels to the inch. */
export const PDF_PT_PER_PX = 0.75;

/** The string as the PDF writes it: literal, Latin-1 only, with its parentheses and backslashes escaped. */
export function pdfString(s: string): string {
  let out = '(';
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (ch === '\\' || ch === '(' || ch === ')') out += '\\' + ch;
    else if (c < 32) out += ' ';
    else if (c > 255) out += '?';
    else out += ch;
  }
  return out + ')';
}

/** Numbers as short decimals (no exponents, no trailing zeros). */
const num = (v: number): string => (Math.round(v * 1000) / 1000).toString();

function latin1(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}

/** The bytes of a PDF with the page. */
export function writePdf(page: PdfPage): Uint8Array {
  const w = page.width * PDF_PT_PER_PX;
  const h = page.height * PDF_PT_PER_PX;
  let content = `q ${num(w)} 0 0 ${num(h)} 0 0 cm /Im0 Do Q\n`;
  const runs = (page.text ?? []).filter((r) => r.text.length > 0);
  if (runs.length > 0) {
    content += 'BT 3 Tr\n';
    for (const r of runs) content += `/F1 ${num(r.size * PDF_PT_PER_PX)} Tf 1 0 0 1 ${num(r.x * PDF_PT_PER_PX)} ${num(h - r.y * PDF_PT_PER_PX)} Tm ${pdfString(r.text)} Tj\n`;
    content += 'ET\n';
  }
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const push = (b: Uint8Array | string): void => {
    const bytes = typeof b === 'string' ? latin1(b) : b;
    chunks.push(bytes);
    length += bytes.length;
  };
  const object = (n: number, body: string, stream?: Uint8Array): void => {
    offsets[n] = length;
    push(`${n} 0 obj\n${body}`);
    if (stream) {
      push('\nstream\n');
      push(stream);
      push('\nendstream');
    }
    push('\nendobj\n');
  };
  // The second line has bytes above 127, so that a transfer that treats the file as text knows it is not.
  push('%PDF-1.4\n%âãÏÓ\n');
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  object(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(w)} ${num(h)}] /Resources << /XObject << /Im0 4 0 R >> /Font << /F1 6 0 R >> >> /Contents 5 0 R >>`);
  object(4, `<< /Type /XObject /Subtype /Image /Width ${page.jpegWidth} /Height ${page.jpegHeight} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpeg.length} >>`, page.jpeg);
  const body = latin1(content);
  object(5, `<< /Length ${body.length} >>`, body);
  object(6, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  object(7, `<< /Producer ${pdfString('Repackshot')}${page.title ? ` /Title ${pdfString(page.title)}` : ''} >>`);
  const xref = length;
  let table = `xref\n0 8\n0000000000 65535 f \n`;
  for (let n = 1; n <= 7; n++) table += `${String(offsets[n]).padStart(10, '0')} 00000 n \n`;
  table += `trailer\n<< /Size 8 /Root 1 0 R /Info 7 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  push(table);
  const out = new Uint8Array(length);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/** The text of the PDF's page as a string, for tools and tests that want to look at its structure (not the JPEG). */
export function pdfHead(bytes: Uint8Array): string {
  return new TextDecoder('latin1').decode(bytes);
}

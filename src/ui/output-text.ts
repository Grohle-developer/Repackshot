// The words of an output template (phase R1): what it makes, and what an image does not meet of it. The numbers are the
// template's, the page's or the image's (rule 10); nothing is rounded up to look met.

import type { OutputIssue } from '../core/outputs';
import type { OutputSpec } from '../data/output-templates';
import { dyn } from './names';
import { formatNumber, getLang, t } from './strings';

/** A share as a percentage. A small one keeps its digits: "0.02 %" is not "0 %". */
export function percentText(share: number, digits = 0): string {
  const p = share * 100;
  const d = p > 0 && p < 1 ? Math.min(4, Math.max(2, 1 - Math.floor(Math.log10(p)))) : digits;
  return `${formatNumber(p, getLang(), d)} %`;
}

/** Bytes as the pages say them: decimal MB, or kB under one. */
export function bytesText(bytes: number): string {
  return bytes >= 1_000_000 ? `${formatNumber(bytes / 1_000_000, getLang(), 2)} MB` : `${formatNumber(bytes / 1000, getLang(), 0)} kB`;
}

/** "2000 × 2000 · JPEG 92 · white background · product 85 % of the frame · at most 5 MB". */
export function outputSpecText(s: OutputSpec): string {
  return [
    `${s.width} × ${s.height}`,
    s.format === 'JPEG' ? `JPEG ${s.jpegQuality}` : 'PNG',
    t(dyn(`out.bgText.${s.background}`)),
    t('out.fillText', { p: percentText(s.fill, 1) }),
    ...(s.maxBytes !== null ? [t('out.limitText', { size: bytesText(s.maxBytes) })] : []),
  ].join(' · ');
}

/** What an image does not meet, in words, and who asks for it. */
export function outputIssueText(x: OutputIssue): string {
  const px = (v: number) => formatNumber(v, getLang(), 0);
  const params = ((): Record<string, string> => {
    switch (x.code) {
      case 'PIXELS_MANY':
        return { is: formatNumber(x.is / 1e6, getLang(), 1), want: formatNumber(x.want / 1e6, getLang(), 1) };
      case 'PRODUCT_SMALL':
      case 'PRODUCT_BIG':
        return { is: percentText(x.is, 1), want: percentText(x.want, 1) };
      case 'NOT_WHITE':
        return { is: percentText(x.is, 1), want: '' };
      case 'FILE_BIG':
      case 'FILE_SMALL':
        return { is: bytesText(x.is), want: bytesText(x.want) };
      default:
        return { is: px(x.is), want: px(x.want) };
    }
  })();
  const text = t(dyn(x.code === 'NOT_WHITE' && x.is >= 1 ? 'out.issue.NOT_WHITE_ALL' : `out.issue.${x.code}`), params);
  return x.level === 'ADVICE' ? t('out.advice', { text }) : text;
}

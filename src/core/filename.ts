/** Filename heuristics used when no PDF/DOI metadata is available. */
import { nfc, stripExtension } from './paths';

export interface ParsedFilename {
  base: string;
  title: string;
  doi: string | null;
  arxiv: string | null;
  year: string | null;
  authorHint: string | null;
  confidence: 'high' | 'medium' | 'low';
}

const DOI_RE = /(10\.\d{4,9}\/[-._;()/:a-zA-Z0-9]+)/;
// Zotero's file renamer replaces "/" with "_" on file systems that forbid slashes,
// so accept `10.1234_abc` as an encoded form of `10.1234/abc`.
const DOI_UNDERSCORE_RE = /(10\.\d{4,9})_([-._;()/:a-zA-Z0-9]+)/;
const ARXIV_NEW_RE = /arxiv[:\s._-]*(\d{4}\.\d{4,5})(?:v\d+)?/i;
const ARXIV_OLD_RE = /arxiv[:\s._-]*([a-z-]+(?:\.[a-z]{2})?\/\d{7})(?:v\d+)?/i;
const YEAR_PAREN_RE = /[([{]\s*((?:19|20)\d{2})\s*[)\]}]\s*$/;
const YEAR_ANYWHERE_RE = /\b((?:19|20)\d{2})\b/;
const RENAME_RE = /^(.+?)\s+-\s+((?:19|20)\d{2})\s+-\s+(.+)$/;

/** Extract a DOI from arbitrary text (filename, PDF text, metadata). */
export function extractDoi(text: string): string | null {
  const value = nfc(text ?? '');
  const match = DOI_RE.exec(value);
  let doi: string | null = match ? match[1] : null;
  if (!doi) {
    const encoded = DOI_UNDERSCORE_RE.exec(value);
    if (encoded) doi = `${encoded[1]}/${encoded[2]}`;
  }
  if (!doi) return null;
  doi = doi.replace(/[.,;:)\]}'"]+$/g, '');
  // Trim a trailing `.pdf`-style artefact and empty suffixes
  doi = doi.replace(/\.pdf$/i, '');
  return doi.length > 4 ? doi : null;
}

export function extractArxiv(text: string): string | null {
  const value = nfc(text ?? '');
  const modern = ARXIV_NEW_RE.exec(value);
  if (modern) return modern[1];
  const legacy = ARXIV_OLD_RE.exec(value);
  return legacy ? legacy[1] : null;
}

function cleanFragment(value: string): string {
  return value
    .replace(/[_]+/g, ' ')
    .replace(/\s*[[{]\s*(?:pdf|full ?text|preprint|accepted|draft|postprint)\s*[\]}]\s*/gi, ' ')
    .replace(
      /\s*[-–—]\s*(?:arxiv|doi)\s*[:.]?\s*(?:10\.\d{4,9}\/\S+|\d{4}\.\d{4,5}(?:v\d+)?)\s*/gi,
      ' ',
    )
    .replace(/\s*[-–—]\s*$/, '')
    .replace(/^[\s\-–—_.]+/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripIdentifierText(value: string): string {
  return value
    .replace(/(?:https?:\/\/)?(?:dx\.)?doi\.org\/10\.\d{4,9}\/[-._;()/:a-zA-Z0-9]+/gi, ' ')
    .replace(DOI_RE, ' ')
    .replace(DOI_UNDERSCORE_RE, ' ')
    .replace(ARXIV_NEW_RE, ' ')
    .replace(ARXIV_OLD_RE, ' ');
}

/**
 * Parse a PDF filename into a title guess plus identifier hints.
 *
 * Handles common conventions:
 *   - `10.1000/xyz123.pdf`
 *   - `Smith - 2020 - A study of things.pdf`
 *   - `A study of things (2020).pdf`
 *   - `A_study_of_things_2020.pdf`
 */
export function parseFilename(filename: string): ParsedFilename {
  const base = stripExtension(nfc(filename));
  const doi = extractDoi(base);
  const arxiv = extractArxiv(base);
  let working = cleanFragment(stripIdentifierText(base));
  let title = '';
  let year: string | null = null;
  let authorHint: string | null = null;
  let confidence: ParsedFilename['confidence'] = 'low';

  const leadingYear = /^((?:19|20)\d{2})\s*[-–—_.]\s*(.+)$/.exec(working);
  const rename = RENAME_RE.exec(working);
  if (leadingYear) {
    year = leadingYear[1];
    title = cleanFragment(leadingYear[2]);
    confidence = 'medium';
  } else if (rename) {
    authorHint = cleanFragment(rename[1]);
    year = rename[2];
    title = cleanFragment(rename[3]);
    confidence = 'medium';
  } else {
    const yearParen = YEAR_PAREN_RE.exec(working);
    if (yearParen) {
      year = yearParen[1];
      working = working.slice(0, yearParen.index).trim();
    } else {
      const anyYear = YEAR_ANYWHERE_RE.exec(working);
      if (anyYear) {
        year = anyYear[1];
        // Only strip a year that sits at the end of the name
        working = cleanFragment(working.replace(/(?:19|20)\d{2}\s*[)\]}]?\s*$/, ' '));
      }
    }
    title = cleanFragment(working);
    confidence = year ? 'medium' : 'low';
  }

  if (doi || arxiv) {
    confidence = 'high';
  }

  if (!title) {
    // Last resort: keep the base name minus identifiers so the item still has a title.
    title = cleanFragment(stripIdentifierText(base)) || base || 'Untitled';
  }

  return {
    base,
    title,
    doi,
    arxiv,
    year,
    authorHint: authorHint || null,
    confidence,
  };
}

/** Lowercase, accent-stripped, punctuation-free title used for comparison. */
export function normalizeTitle(title: string): string {
  let value = nfc(title ?? '').toLowerCase();
  if (value.normalize) {
    value = value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  }
  return value
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Jaccard token similarity between two titles, 0..1. */
export function titleSimilarity(a: string, b: string): number {
  const left = new Set(normalizeTitle(a).split(' ').filter(Boolean));
  const right = new Set(normalizeTitle(b).split(' ').filter(Boolean));
  if (!left.size || !right.size) return 0;
  let intersection = 0;
  for (const token of left) {
    if (right.has(token)) intersection++;
  }
  return intersection / (left.size + right.size - intersection);
}

/** Extract a 4-digit publication year from a Zotero date string. */
export function yearFromDate(date: string): string {
  const match = /\b((?:19|20)\d{2})\b/.exec(date ?? '');
  return match ? match[1] : '';
}

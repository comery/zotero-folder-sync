import { describe, expect, it } from 'vitest';
import {
  extractArxiv,
  extractDoi,
  normalizeTitle,
  parseFilename,
  titleSimilarity,
} from '../src/core/filename';

describe('filename parsing', () => {
  it('extracts DOIs from filenames and text', () => {
    expect(extractDoi('10.1234/abc.2020.pdf')).toBe('10.1234/abc.2020');
    expect(extractDoi('see https://doi.org/10.5555/xyz-1')).toBe('10.5555/xyz-1');
    expect(extractDoi('doi 10.1000/182.')).toBe('10.1000/182');
    expect(extractDoi('no identifier here')).toBeNull();
  });

  it('recognizes Zotero-style renamed files', () => {
    const parsed = parseFilename('Smith - 2020 - A Study of Things.pdf');
    expect(parsed.authorHint).toBe('Smith');
    expect(parsed.year).toBe('2020');
    expect(parsed.title).toBe('A Study of Things');
    expect(parsed.confidence).toBe('medium');
  });

  it('strips trailing years and separators', () => {
    expect(parseFilename('A study of things (2020).pdf').title).toBe('A study of things');
    expect(parseFilename('A study of things (2020).pdf').year).toBe('2020');
    expect(parseFilename('A_study_of_things_2021.pdf').title).toBe('A study of things');
    expect(parseFilename('A_study_of_things_2021.pdf').year).toBe('2021');
  });

  it('extracts arXiv identifiers', () => {
    expect(extractArxiv('arxiv 2401.12345v2 Something.pdf')).toBe('2401.12345');
    expect(parseFilename('arXiv_2401.12345_-_Title.pdf').title).toContain('Title');
  });

  it('does not treat "-doi-" inside a title as an identifier suffix', () => {
    expect(parseFilename('same-doi-different.pdf').title).toBe('same-doi-different');
    expect(parseFilename('The - DOI 10.1000/xyz.pdf').doi).toBe('10.1000/xyz');
  });

  it('keeps a usable title for opaque filenames', () => {
    const parsed = parseFilename('a1b2c3d4e5.pdf');
    expect(parsed.title).toBe('a1b2c3d4e5');
    expect(parsed.confidence).toBe('low');
  });

  it('normalizes titles for comparison', () => {
    expect(normalizeTitle('Café & Science: A Study!')).toBe('cafe and science a study');
    expect(titleSimilarity('A Study of Things', 'A Study of Things')).toBe(1);
    expect(titleSimilarity('A Study of Things', 'A Study of Other Things')).toBeGreaterThan(0.5);
    expect(titleSimilarity('A Study of Things', 'Quantum Mechanics')).toBe(0);
  });
});

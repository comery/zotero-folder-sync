/**
 * Metadata adapter.
 *
 * Mirrors Zotero's own "Retrieve Metadata for PDF" pipeline:
 *   1. `Zotero.PDFWorker.getRecognizerData()` extracts layout + text from the PDF
 *      (it does not recognize identifiers by itself).
 *   2. Zotero's recognizer service returns DOIs / arXiv / ISBN / title / authors.
 *   3. Identifiers are resolved through Zotero's translators (Crossref, arXiv, …).
 *   4. Without an identifier, the returned title/authors are used so the item is
 *      still searchable instead of being a bare filename item.
 *
 * If the network is unavailable, local DOI/arXiv regexes over the extracted text
 * are used as a fallback.
 */
import { extractArxiv, extractDoi } from '../core/filename';
import type { MetadataPort, RecognizeInput } from '../core/ports';
import type { RecognizedMetadata } from '../core/types';

interface RecognizerResponse {
  doi?: string;
  arxiv?: string;
  isbn?: string;
  title?: string;
  type?: string;
  authors?: { firstName?: string; lastName?: string }[];
  abstract?: string;
  year?: string | number;
  pages?: string | number;
  volume?: string | number;
  issue?: string | number;
  url?: string;
  language?: string;
  ISSN?: string;
  container?: string;
  publisher?: string;
}

function recognizerBaseURL(): string {
  let url = '';
  try {
    url = Zotero.Prefs.get('recognize.url') || '';
  } catch {
    url = '';
  }
  if (url) return url.endsWith('/') ? url : `${url}/`;
  let services = '';
  try {
    const { ZOTERO_CONFIG } = ChromeUtils.importESModule('resource://zotero/config.mjs');
    services = Zotero.Prefs.get('services.url') || ZOTERO_CONFIG.SERVICES_URL || '';
  } catch {
    services = Zotero.Prefs.get('services.url') || 'https://services.zotero.org/';
  }
  if (!services.endsWith('/')) services += '/';
  return `${services}recognizer/`;
}

/** Collect all text fragments from the recognizer layout JSON. */
function textFromRecognizerData(data: any): string {
  const parts: string[] = [];
  const walk = (value: unknown): void => {
    if (typeof value === 'string') {
      parts.push(value);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }
    if (value && typeof value === 'object') {
      for (const item of Object.values(value)) walk(item);
    }
  };
  walk(data?.pages);
  walk(data?.metadata);
  return parts.join(' ');
}

function extractIsbn(text: string): string | null {
  if (!/isbn/i.test(text)) return null;
  const match = /isbn(?:-1[03])?\s*:?\s*([0-9Xx][0-9Xx\-\s]{8,20})/i.exec(text);
  if (!match) return null;
  try {
    const cleaned = Zotero.Utilities.cleanISBN(match[1]);
    return cleaned ? String(cleaned) : null;
  } catch {
    return null;
  }
}

export class ZoteroMetadata implements MetadataPort {
  private libraryID: number;

  constructor(libraryID: number) {
    this.libraryID = libraryID;
  }

  async recognize(input: RecognizeInput): Promise<RecognizedMetadata | null> {
    const attachment = Zotero.Items.getByLibraryAndKey(this.libraryID, input.attachmentKey);
    if (!attachment) return null;

    let data: any = null;
    try {
      data = await Zotero.PDFWorker.getRecognizerData(attachment.id, true);
    } catch (error) {
      Zotero.debug(`Folder Sync: recognizer data failed: ${error}`);
    }

    let text = data ? textFromRecognizerData(data) : '';

    if (!data) {
      try {
        text = await Zotero.PDFWorker.getFullText(attachment.id, 5);
      } catch (error) {
        Zotero.debug(`Folder Sync: PDF text extraction failed: ${error}`);
        text = '';
      }
    }

    // --- Ask Zotero's recognizer service (same endpoint as "Retrieve Metadata") ---
    let response: RecognizerResponse | null = null;
    if (data) {
      response = await this.queryService({ ...data, fileName: input.filename });
    }

    if (response) {
      const doi = response.doi ? extractDoi(response.doi) || response.doi.trim() : null;
      const arxiv = response.arxiv ? response.arxiv.trim() : null;
      const isbn = response.isbn ? response.isbn.trim() : null;
      try {
        if (doi) {
          const metadata = await this.byIdentifier({ DOI: doi }, 'doi', doi);
          if (metadata) return this.augment(metadata, response);
        }
        if (arxiv) {
          const metadata = await this.byIdentifier({ arXiv: arxiv }, 'arxiv', arxiv);
          if (metadata) return this.augment(metadata, response);
        }
        if (isbn) {
          const metadata = await this.byISBN(isbn);
          if (metadata) return this.augment(metadata, response);
        }
      } catch (error) {
        Zotero.debug(`Folder Sync: metadata lookup failed for ${input.filename}: ${error}`);
      }
      if (response.title) {
        return { source: 'pdf', itemJSON: this.fallbackItemJSON(response) };
      }
    }

    // --- Offline / service failure: local identifier extraction ---
    const compact = text.replace(/\s+/g, '');
    const doi = extractDoi(text) || extractDoi(compact) || extractDoi(input.filename);
    if (doi) {
      const metadata = await this.tryIdentifier({ DOI: doi }, 'doi', doi);
      if (metadata) return metadata;
    }
    const arxiv = extractArxiv(text) || extractArxiv(input.filename);
    if (arxiv) {
      const metadata = await this.tryIdentifier({ arXiv: arxiv }, 'arxiv', arxiv);
      if (metadata) return metadata;
    }
    const isbn = extractIsbn(text);
    if (isbn) {
      const metadata = await this.tryIdentifierISBN(isbn);
      if (metadata) return metadata;
    }
    return null;
  }

  // ---------------------------------------------------------------------
  // Zotero recognizer service
  // ---------------------------------------------------------------------

  private async queryService(json: Record<string, unknown>): Promise<RecognizerResponse | null> {
    try {
      const client = Zotero.Sync.Runner.getAPIClient();
      const request = await client.makeRequest('POST', `${recognizerBaseURL()}recognize`, {
        successCodes: [200],
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(json),
        noAPIKey: true,
      });
      return JSON.parse(request.responseText) as RecognizerResponse;
    } catch (error) {
      Zotero.debug(`Folder Sync: recognizer service unavailable: ${error}`);
      return null;
    }
  }

  // ---------------------------------------------------------------------
  // Translators
  // ---------------------------------------------------------------------

  private metadataFromItem(
    item: any,
    source: RecognizedMetadata['source'],
    identifier?: string,
  ): RecognizedMetadata {
    return {
      source,
      identifier,
      itemJSON: typeof item.toJSON === 'function' ? item.toJSON() : item,
    };
  }

  private async tryIdentifier(
    identifier: Record<string, string>,
    source: RecognizedMetadata['source'],
    label: string,
  ): Promise<RecognizedMetadata | null> {
    try {
      return await this.byIdentifier(identifier, source, label);
    } catch (error) {
      Zotero.debug(`Folder Sync: identifier lookup failed for ${label}: ${error}`);
      return null;
    }
  }

  private async tryIdentifierISBN(isbn: string): Promise<RecognizedMetadata | null> {
    try {
      return await this.byISBN(isbn);
    } catch (error) {
      Zotero.debug(`Folder Sync: ISBN lookup failed for ${isbn}: ${error}`);
      return null;
    }
  }

  private async byIdentifier(
    identifier: Record<string, string>,
    source: RecognizedMetadata['source'],
    label: string,
  ): Promise<RecognizedMetadata | null> {
    const translate = new Zotero.Translate.Search();
    translate.setIdentifier(identifier);
    const translators = await translate.getTranslators();
    if (!translators || !translators.length) return null;
    translate.setTranslator(translators);
    translate.setHandler('select', (_translate: any, items: any[], callback: (result: any) => void) => {
      const first = items && items.length ? items[0] : null;
      callback(first ? { 0: first } : {});
    });
    const items = await translate.translate({ libraryID: false, saveAttachments: false });
    if (!items || !items.length) return null;
    return this.metadataFromItem(items[0], source, label);
  }

  private async byISBN(isbn: string): Promise<RecognizedMetadata | null> {
    const translate = new Zotero.Translate.Search();
    translate.setSearch({ itemType: 'book', ISBN: isbn });
    const items = await translate.translate({ libraryID: false, saveAttachments: false });
    if (!items || !items.length) return null;
    return this.metadataFromItem(items[0], 'isbn', isbn);
  }

  /** Fill abstract/language gaps from the recognizer response (Zotero does the same). */
  private augment(metadata: RecognizedMetadata, response: RecognizerResponse): RecognizedMetadata {
    const json = metadata.itemJSON as Record<string, any>;
    if (!json.abstractNote && response.abstract) json.abstractNote = response.abstract;
    if (!json.language && response.language) json.language = response.language;
    if (!json.title && response.title) json.title = response.title;
    return metadata;
  }

  private fallbackItemJSON(response: RecognizerResponse): Record<string, unknown> {
    const itemType = response.type === 'book-chapter' ? 'bookSection' : 'journalArticle';
    const json: Record<string, any> = {
      itemType,
      title: response.title || '',
      libraryCatalog: 'Zotero',
    };
    if (Array.isArray(response.authors) && response.authors.length) {
      json.creators = response.authors
        .filter((author) => author && (author.firstName || author.lastName))
        .map((author) => ({
          firstName: author.firstName || '',
          lastName: author.lastName || '',
          creatorType: 'author',
        }));
    }
    if (response.doi) json.DOI = response.doi;
    if (response.abstract) json.abstractNote = response.abstract;
    if (response.year) json.date = String(response.year);
    if (response.pages) json.pages = String(response.pages);
    if (response.volume) json.volume = String(response.volume);
    if (response.url) json.url = response.url;
    if (response.language) json.language = response.language;
    if (itemType === 'journalArticle') {
      if (response.issue) json.issue = String(response.issue);
      if (response.ISSN) json.ISSN = String(response.ISSN);
      if (response.container) json.publicationTitle = response.container;
    } else {
      if (response.container) json.bookTitle = response.container;
      if (response.publisher) json.publisher = response.publisher;
    }
    return json;
  }
}

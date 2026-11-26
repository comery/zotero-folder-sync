/** Zotero library adapter: collections, items and attachments. */
import { normalizeTitle, yearFromDate } from '../core/filename';
import type {
  AttachFileInput,
  CreateItemFromAttachmentInput,
  EnsureCollectionInput,
  ImportFileInput,
  LibraryPort,
} from '../core/ports';
import type {
  AttachmentInfo,
  CollectionInfo,
  ItemInfo,
  LibraryInfo,
} from '../core/types';

function field(item: any, name: string): string {
  try {
    const value = item.getField(name);
    return typeof value === 'string' ? value : '';
  } catch {
    return '';
  }
}

export class ZoteroLibrary implements LibraryPort {
  private libraryID: number;
  private collections: CollectionInfo[] | null = null;
  private byKey = new Map<string, CollectionInfo>();
  private byParentAndName = new Map<string, CollectionInfo>();

  constructor(libraryID: number) {
    this.libraryID = libraryID;
  }

  // ---------------------------------------------------------------------
  // Libraries and collections
  // ---------------------------------------------------------------------

  async listLibraries(): Promise<LibraryInfo[]> {
    const libraries = Zotero.Libraries.getAll() || [];
    return libraries
      .filter((library: any) => library.editable)
      .map((library: any) => ({
        id: library.libraryID,
        name: library.name,
        type: library.libraryType || (library.libraryID === Zotero.Libraries.userLibraryID ? 'user' : 'group'),
        editable: !!library.editable,
        filesEditable: !!library.filesEditable,
      }));
  }

  async listCollections(libraryID: number): Promise<CollectionInfo[]> {
    this.refreshCollections();
    return (this.collections || [])
      .filter((collection) => collection.libraryID === libraryID)
      .map((collection) => ({ ...collection, path: [...collection.path] }));
  }

  private refreshCollections(): void {
    if (this.collections) return;
    let raw: any[] = [];
    try {
      raw = Zotero.Collections.getByLibrary(this.libraryID, true) || [];
    } catch (error) {
      Zotero.logError(`Folder Sync: could not load collections: ${error}`);
      raw = [];
    }
    const rawByKey = new Map<string, any>(raw.map((collection) => [collection.key, collection]));
    this.collections = raw.map((collection) => this.toCollectionInfo(collection, rawByKey));
    this.byKey = new Map(this.collections.map((collection) => [collection.key, collection]));
    this.byParentAndName = new Map(
      this.collections.map((collection) => [
        `${collection.parentKey ?? ''}\u0000${collection.name.toLowerCase()}`,
        collection,
      ]),
    );
  }

  private toCollectionInfo(collection: any, rawByKey: Map<string, any>): CollectionInfo {
    const path: string[] = [];
    const seen = new Set<string>();
    let current = collection;
    while (current && !seen.has(current.key)) {
      seen.add(current.key);
      path.unshift(current.name);
      current = current.parentKey ? rawByKey.get(current.parentKey) : null;
    }
    return {
      key: collection.key,
      id: collection.id,
      name: collection.name,
      parentKey: collection.parentKey || null,
      libraryID: collection.libraryID,
      path,
    };
  }

  async getCollection(key: string): Promise<CollectionInfo | null> {
    this.refreshCollections();
    const collection = this.byKey.get(key);
    return collection ? { ...collection, path: [...collection.path] } : null;
  }

  async countCollectionItems(collectionKey: string): Promise<number> {
    const collection = Zotero.Collections.getByLibraryAndKey(this.libraryID, collectionKey);
    if (!collection) return -1;
    try {
      // Direct members only; descendant items live in their own collections.
      return collection.getChildItems(true, true).length;
    } catch (error) {
      Zotero.logError(`Folder Sync: could not count collection items: ${error}`);
      return -1;
    }
  }

  async deleteCollection(collectionKey: string): Promise<void> {
    const collection = Zotero.Collections.getByLibraryAndKey(this.libraryID, collectionKey);
    if (!collection) return;
    // deleteItems:false — callers only delete collections that contain no items.
    await collection.eraseTx({ deleteItems: false });
    this.removeCachedCollection(collectionKey);
  }

  private removeCachedCollection(key: string): void {
    const cached = this.byKey.get(key);
    if (!cached) return;
    this.byKey.delete(key);
    if (this.collections) {
      this.collections = this.collections.filter((collection) => collection.key !== key);
    }
    for (const [lookup, collection] of this.byParentAndName) {
      if (collection.key === key) this.byParentAndName.delete(lookup);
    }
  }

  async ensureCollectionPath(input: EnsureCollectionInput): Promise<CollectionInfo> {
    this.refreshCollections();
    let parent: CollectionInfo | null = null;
    for (const segment of input.path) {
      parent = await this.ensureCollectionChild(parent, segment);
    }
    if (!parent) throw new Error('collection path cannot be empty');
    return { ...parent, path: [...parent.path] };
  }

  private async ensureCollectionChild(
    parent: CollectionInfo | null,
    rawName: string,
  ): Promise<CollectionInfo> {
    const name = rawName.trim() || 'Untitled';
    const lookup = `${parent ? parent.key : ''}\u0000${name.toLowerCase()}`;
    const existing = this.byParentAndName.get(lookup);
    if (existing) return existing;

    const collection = new Zotero.Collection();
    collection.libraryID = this.libraryID;
    collection.name = name;
    if (parent) collection.parentID = parent.id;
    await collection.saveTx();

    const info: CollectionInfo = {
      key: collection.key,
      id: collection.id,
      name,
      parentKey: parent ? parent.key : null,
      libraryID: this.libraryID,
      path: [...(parent ? parent.path : []), name],
    };
    this.collections?.push(info);
    this.byKey.set(info.key, info);
    this.byParentAndName.set(lookup, info);
    return info;
  }

  // ---------------------------------------------------------------------
  // Items
  // ---------------------------------------------------------------------

  private getItemByKey(itemKey: string): any {
    if (!itemKey) return null;
    try {
      const item = Zotero.Items.getByLibraryAndKey(this.libraryID, itemKey);
      return item && !item.deleted ? item : null;
    } catch {
      return null;
    }
  }

  private toItemInfo(item: any): ItemInfo {
    const collectionKeys: string[] = [];
    try {
      for (const collectionID of item.getCollections() || []) {
        const collection = Zotero.Collections.get(collectionID);
        if (collection) collectionKeys.push(collection.key);
      }
    } catch {
      // Ignore.
    }
    const attachments: AttachmentInfo[] = [];
    try {
      for (const attachmentID of item.getAttachments() || []) {
        const attachment = Zotero.Items.get(attachmentID);
        if (!attachment || attachment.deleted) continue;
        attachments.push({
          key: attachment.key,
          id: attachment.id,
          title: field(attachment, 'title'),
          contentType: attachment.attachmentContentType || '',
        });
      }
    } catch {
      // Ignore.
    }
    return {
      key: item.key,
      id: item.id,
      itemType: item.itemType,
      title: field(item, 'title'),
      doi: field(item, 'DOI'),
      year: yearFromDate(field(item, 'date')),
      collections: collectionKeys,
      attachments,
    };
  }

  async getItem(itemKey: string): Promise<ItemInfo | null> {
    const item = this.getItemByKey(itemKey);
    if (!item || !item.isRegularItem()) return null;
    return this.toItemInfo(item);
  }

  async findItemByDOI(libraryID: number, doi: string): Promise<ItemInfo | null> {
    if (!doi) return null;
    try {
      const search = new Zotero.Search();
      search.libraryID = libraryID;
      search.addCondition('DOI', 'is', doi);
      const ids: number[] = await search.search();
      for (const id of ids) {
        const item = Zotero.Items.get(id);
        if (!item || item.deleted || !item.isRegularItem()) continue;
        return this.toItemInfo(item);
      }
    } catch (error) {
      Zotero.debug(`Folder Sync: DOI search failed: ${error}`);
    }
    return null;
  }

  async findItemsByTitle(
    libraryID: number,
    title: string,
    year?: string | null,
  ): Promise<ItemInfo[]> {
    if (!title) return [];
    const target = normalizeTitle(title);
    let ids: number[] = [];
    try {
      const search = new Zotero.Search();
      search.libraryID = libraryID;
      search.addCondition('title', 'contains', title);
      ids = await search.search();
    } catch (error) {
      Zotero.debug(`Folder Sync: title search failed: ${error}`);
      return [];
    }
    const results: ItemInfo[] = [];
    for (const id of ids.slice(0, 100)) {
      const item = Zotero.Items.get(id);
      if (!item || item.deleted || !item.isRegularItem()) continue;
      const itemTitle = field(item, 'title');
      if (normalizeTitle(itemTitle) !== target) continue;
      const itemYear = yearFromDate(field(item, 'date'));
      if (year && itemYear && year !== itemYear) continue;
      results.push(this.toItemInfo(item));
    }
    return results;
  }

  // ---------------------------------------------------------------------
  // Attachments
  // ---------------------------------------------------------------------

  private attachmentInfo(item: any): AttachmentInfo {
    return {
      key: item.key,
      id: item.id,
      title: field(item, 'title'),
      contentType: item.attachmentContentType || 'application/pdf',
    };
  }

  async importFile(input: ImportFileInput): Promise<AttachmentInfo> {
    const item =
      input.mode === 'link'
        ? await Zotero.Attachments.linkFromFile({ file: input.absPath, libraryID: input.libraryID })
        : await Zotero.Attachments.importFromFile({ file: input.absPath, libraryID: input.libraryID });
    return this.attachmentInfo(item);
  }

  async attachFileToItem(input: AttachFileInput): Promise<AttachmentInfo> {
    const item = this.getItemByKey(input.itemKey);
    if (!item) throw new Error(`parent item ${input.itemKey} not found`);
    const attachment =
      input.mode === 'link'
        ? await Zotero.Attachments.linkFromFile({
            file: input.absPath,
            parentItemID: item.id,
            title: input.title,
          })
        : await Zotero.Attachments.importFromFile({
            file: input.absPath,
            parentItemID: item.id,
            title: input.title,
          });
    return this.attachmentInfo(attachment);
  }

  async attachStandaloneToItem(input: {
    attachmentKey: string;
    itemKey: string;
    collectionKey: string;
  }): Promise<AttachmentInfo> {
    const item = this.getItemByKey(input.itemKey);
    if (!item) throw new Error(`parent item ${input.itemKey} not found`);
    const attachment = Zotero.Items.getByLibraryAndKey(this.libraryID, input.attachmentKey);
    if (!attachment) throw new Error(`attachment ${input.attachmentKey} not found`);

    attachment.parentID = item.id;
    try {
      attachment.setAutoAttachmentTitle();
    } catch {
      // Older Zotero versions may not have auto titles for every type.
    }
    await attachment.saveTx();

    if (input.collectionKey) {
      item.addToCollection(input.collectionKey);
      await item.saveTx();
    }
    return this.attachmentInfo(attachment);
  }

  async createItemFromAttachment(input: CreateItemFromAttachmentInput): Promise<ItemInfo> {
    const attachment = Zotero.Items.getByLibraryAndKey(this.libraryID, input.attachmentKey);
    if (!attachment) throw new Error(`attachment ${input.attachmentKey} not found`);

    const metadata = input.metadata?.itemJSON;
    let item: any;
    const requestedType = metadata && typeof metadata.itemType === 'string' ? metadata.itemType : '';
    const itemType = requestedType && Zotero.ItemTypes.getID(requestedType) ? requestedType : 'document';
    item = new Zotero.Item(itemType);
    item.libraryID = this.libraryID;

    if (metadata) {
      const json: Record<string, any> = { ...metadata, itemType };
      for (const key of [
        'key',
        'version',
        'libraryID',
        'collections',
        'attachments',
        'notes',
        'seeAlso',
        'deleted',
        'dateAdded',
        'dateModified',
        'uniqueFields',
        'relations',
      ]) {
        delete json[key];
      }
      try {
        item.fromJSON(json);
      } catch (error) {
        Zotero.logError(`Folder Sync: could not apply metadata: ${error}`);
      }
    }
    if (!field(item, 'title')) item.setField('title', input.fallbackTitle || 'Untitled');
    if (input.collectionKey) item.setCollections([input.collectionKey]);
    await item.saveTx();

    attachment.parentID = item.id;
    try {
      attachment.setAutoAttachmentTitle();
    } catch {
      // Ignore.
    }
    await attachment.saveTx();

    return this.toItemInfo(item);
  }

  async replaceAttachment(input: {
    attachmentKey: string;
    parentItemKey: string;
    absPath: string;
    mode: 'copy' | 'link';
  }): Promise<AttachmentInfo> {
    const parent = this.getItemByKey(input.parentItemKey);
    if (!parent) throw new Error(`parent item ${input.parentItemKey} not found`);
    const oldAttachment = Zotero.Items.getByLibraryAndKey(this.libraryID, input.attachmentKey);

    // Import the replacement before trashing the old attachment so a failed
    // import cannot lose the file.
    const newAttachment =
      input.mode === 'link'
        ? await Zotero.Attachments.linkFromFile({ file: input.absPath, parentItemID: parent.id })
        : await Zotero.Attachments.importFromFile({ file: input.absPath, parentItemID: parent.id });

    if (oldAttachment) {
      await Zotero.Items.trashTx([oldAttachment.id]);
    }
    return this.attachmentInfo(newAttachment);
  }

  async trashAttachments(attachmentKeys: string[]): Promise<void> {
    const ids: number[] = [];
    for (const key of attachmentKeys) {
      if (!key) continue;
      const attachment = Zotero.Items.getByLibraryAndKey(this.libraryID, key);
      if (attachment && !attachment.deleted) ids.push(attachment.id);
    }
    if (ids.length) await Zotero.Items.trashTx(ids);
  }

  async getAttachmentHash(attachmentKey: string): Promise<string | null> {
    const attachment = Zotero.Items.getByLibraryAndKey(this.libraryID, attachmentKey);
    if (!attachment) return null;
    let path: string | false;
    try {
      path = await attachment.getFilePathAsync();
    } catch {
      return null;
    }
    if (!path) return null;
    try {
      if (!(await IOUtils.exists(path))) return null;
      const hash = await Zotero.Utilities.Internal.md5Async(path);
      return hash ? String(hash) : null;
    } catch {
      return null;
    }
  }

  async relinkAttachment(attachmentKey: string, absPath: string): Promise<void> {
    const attachment = Zotero.Items.getByLibraryAndKey(this.libraryID, attachmentKey);
    if (!attachment) return;
    if (attachment.attachmentLinkMode !== Zotero.Attachments.LINK_MODE_LINKED_FILE) return;
    if (attachment.attachmentPath === absPath) return;
    try {
      attachment.attachmentPath = absPath;
      await attachment.saveTx();
    } catch (error) {
      Zotero.logError(`Folder Sync: could not relink attachment ${attachmentKey}: ${error}`);
    }
  }

  async moveItemCollections(
    itemKey: string,
    removeCollectionKeys: string[],
    addCollectionKey: string,
  ): Promise<void> {
    const item = this.getItemByKey(itemKey);
    if (!item) throw new Error(`item ${itemKey} not found`);
    let changed = false;
    for (const key of removeCollectionKeys) {
      if (!key) continue;
      const collection = Zotero.Collections.getByLibraryAndKey(this.libraryID, key);
      if (!collection) continue;
      item.removeFromCollection(collection.id);
      changed = true;
    }
    if (addCollectionKey) {
      const collection = Zotero.Collections.getByLibraryAndKey(this.libraryID, addCollectionKey);
      if (collection) {
        item.addToCollection(collection.id);
        changed = true;
      }
    }
    if (changed) await item.saveTx();
  }
}

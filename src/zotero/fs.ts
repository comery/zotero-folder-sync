/** Filesystem adapter backed by Zotero's privileged IOUtils / PathUtils. */
import { CancelledError } from '../core/errors';
import { extnameOf, normalizeRelPath } from '../core/paths';
import type { FsPort, ScanOptions } from '../core/ports';
import type { LocalFile } from '../core/types';

const MAX_HASH_RETRIES = 1;

export class ZoteroFs implements FsPort {
  async scan(options: ScanOptions): Promise<LocalFile[]> {
    const ignoredExtensions = new Set(
      options.ignoreExtensions.map((ext) => ext.toLowerCase().replace(/^\./, '')),
    );
    const visitedDirs = new Set<string>();
    const files: LocalFile[] = [];
    let visited = 0;

    const walk = async (absDir: string, relDir: string, depth: number): Promise<void> => {
      if (options.shouldCancel?.()) throw new CancelledError();
      if (visitedDirs.has(absDir)) return;
      visitedDirs.add(absDir);

      let children: string[];
      try {
        children = await IOUtils.getChildren(absDir);
      } catch (error) {
        Zotero.debug(`Folder Sync: cannot read directory ${absDir}: ${error}`);
        return;
      }
      children.sort((a, b) => a.localeCompare(b));

      for (const child of children) {
        const name = PathUtils.filename(child);
        if (!name || name.startsWith('.')) continue;

        let stat: { type: string; size?: number; lastModified?: number };
        try {
          stat = await IOUtils.stat(child);
        } catch {
          continue;
        }

        if (stat.type === 'directory') {
          if (!options.recursive) continue;
          if (options.maxDepth > 0 && depth + 1 > options.maxDepth) continue;
          const childRel = relDir ? `${relDir}/${name}` : name;
          await walk(child, childRel, depth + 1);
          continue;
        }
        if (stat.type !== 'regular') continue;

        const ext = extnameOf(name);
        if (ignoredExtensions.has(ext)) continue;
        if (options.extensions.length && !options.extensions.includes(ext)) continue;

        const relPath = normalizeRelPath(relDir ? `${relDir}/${name}` : name);
        files.push({
          relPath,
          dirRelPath: relDir,
          name,
          ext,
          size: stat.size ?? 0,
          mtimeMs: stat.lastModified ?? 0,
          absPath: child,
        });

        visited++;
        if (visited % 25 === 0) options.onProgress?.(visited);
      }
    };

    await walk(options.rootDir, '', 0);
    options.onProgress?.(files.length);
    return files.sort((a, b) => a.relPath.localeCompare(b.relPath));
  }

  async hashFile(absPath: string): Promise<string> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= MAX_HASH_RETRIES; attempt++) {
      try {
        const hash = await Zotero.Utilities.Internal.md5Async(absPath);
        if (hash) return String(hash);
        throw new Error('empty hash');
      } catch (error) {
        lastError = error;
      }
    }
    throw new Error(`could not hash ${absPath}: ${String((lastError as Error)?.message || lastError)}`);
  }

  async exists(absPath: string): Promise<boolean> {
    try {
      const stat = await IOUtils.stat(absPath);
      return stat.type === 'regular' || stat.type === 'directory';
    } catch {
      return false;
    }
  }

  joinPath(rootDir: string, relPath: string): string {
    const segments = normalizeRelPath(relPath).split('/').filter(Boolean);
    return PathUtils.join(rootDir, ...segments);
  }
}

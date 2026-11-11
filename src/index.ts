/**
 * Plugin entry point.
 *
 * The bundled script runs inside Zotero's privileged plugin sandbox (see
 * `bootstrap.js`), so `Zotero` is a global. The preferences pane and the
 * bootstrap methods talk to the plugin through `Zotero.FolderSync`.
 */
import { FolderSyncPlugin } from './plugin';

const plugin = new FolderSyncPlugin();
(Zotero as any).FolderSync = plugin;

/**
 * Ambient declarations for the privileged globals that Zotero exposes to plugin
 * sandboxes. The adapter layer intentionally treats the Zotero API as `any`:
 * it is large, partially documented, and changes between Zotero versions. The
 * strict typing lives in `src/core`, which is Zotero-independent.
 */

declare const Zotero: any;
declare const IOUtils: any;
declare const PathUtils: any;
declare const Services: any;
declare const ChromeUtils: any;
declare const Components: any;
declare const Cc: any;
declare const Ci: any;
declare const Localization: any;
declare const __PLUGIN_VERSION__: string;

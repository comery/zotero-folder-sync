/* eslint-disable no-undef */
/**
 * Zotero bootstrapped-plugin entry point.
 *
 * Zotero loads this file into a privileged sandbox, then calls install/startup
 * and forwards main-window events. All real code lives in the bundled
 * content/scripts/foldersync.js (TypeScript sources under src/).
 */

var chromeHandle;

function install(data, reason) {}

async function startup({ id, version, rootURI }, reason) {
	await Zotero.initializationPromise;

	var ctx = {
		rootURI: rootURI,
		_globalThis: null
	};
	ctx._globalThis = ctx;

	var scriptURI = rootURI + "content/scripts/foldersync.js";
	try {
		Services.scriptloader.loadSubScript(scriptURI, ctx);
	}
	catch (e) {
		Zotero.logError(e);
		Zotero.logError("Folder Sync: failed to load " + scriptURI);
		return;
	}

	if (!Zotero.FolderSync) {
		Zotero.logError("Folder Sync: bundle did not initialise Zotero.FolderSync");
		return;
	}

	try {
		await Zotero.FolderSync.startup({ id: id, version: version, rootURI: rootURI });
	}
	catch (e) {
		Zotero.logError(e);
	}
}

async function onMainWindowLoad({ window }, reason) {
	try {
		if (Zotero.FolderSync) Zotero.FolderSync.onMainWindowLoad(window);
	}
	catch (e) {
		Zotero.logError(e);
	}
}

async function onMainWindowUnload({ window }, reason) {
	try {
		if (Zotero.FolderSync) Zotero.FolderSync.onMainWindowUnload(window);
	}
	catch (e) {
		Zotero.logError(e);
	}
}

function shutdown({ id, version, rootURI }, reason) {
	if (reason === APP_SHUTDOWN) {
		return;
	}
	try {
		if (Zotero.FolderSync) Zotero.FolderSync.shutdown();
	}
	catch (e) {
		Zotero.logError(e);
	}
	try {
		if (typeof Cu !== "undefined" && rootURI) {
			Cu.unload(rootURI + "content/scripts/foldersync.js");
		}
	}
	catch (e) {
		// The sandbox is discarded anyway.
	}
	try {
		delete Zotero.FolderSync;
	}
	catch (e) {
		Zotero.FolderSync = undefined;
	}
}

function uninstall(data, reason) {}

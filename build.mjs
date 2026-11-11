#!/usr/bin/env node
/**
 * Build pipeline for the Zotero Folder Sync plugin.
 *
 *   node build.mjs                 production build (minified) + .xpi
 *   node build.mjs --dev           unminified build with inline sourcemaps
 *   node build.mjs --watch         rebuild bundles on source change
 *   node build.mjs --validate-only validate an existing dist/ without rebuilding
 */
import { build, context } from 'esbuild';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.join(root, 'dist');
const addonSrc = path.join(root, 'addon');
const addonOut = path.join(distDir, 'addon');

const args = new Set(process.argv.slice(2));
const isDev = args.has('--dev');
const isWatch = args.has('--watch');
const validateOnly = args.has('--validate-only');

const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));

const REQUIRED_FILES = [
  'manifest.json',
  'bootstrap.js',
  'prefs.js',
  'content/preferences.xhtml',
  'content/preferences.css',
  'content/icons/foldersync.svg',
  'content/icons/foldersync-small.svg',
  'content/scripts/foldersync.js',
  'content/scripts/foldersync-prefs.js',
];

const bundleCommon = {
  bundle: true,
  format: 'iife',
  platform: 'neutral',
  // Zotero 7 is Firefox 115; targeting it keeps us compatible with 7/8/9/10.
  target: ['firefox115'],
  legalComments: 'none',
  logLevel: 'warning',
};

const entries = [
  { in: path.join(root, 'src/index.ts'), out: 'foldersync.js' },
  { in: path.join(root, 'src/ui/prefs.ts'), out: 'foldersync-prefs.js' },
];

async function copyStatic() {
  await fs.cp(addonSrc, addonOut, { recursive: true });
  const manifestPath = path.join(addonOut, 'manifest.json');
  const manifest = await fs.readFile(manifestPath, 'utf8');
  await fs.writeFile(manifestPath, manifest.replaceAll('{{VERSION}}', pkg.version));
}

async function buildBundles() {
  const results = [];
  for (const entry of entries) {
    const options = {
      ...bundleCommon,
      entryPoints: [entry.in],
      outfile: path.join(addonOut, 'content/scripts', entry.out),
      minify: !isDev,
      sourcemap: isDev ? 'inline' : false,
      define: { __PLUGIN_VERSION__: JSON.stringify(pkg.version) },
    };
    if (isWatch) {
      const ctx = await context(options);
      await ctx.watch();
      results.push(ctx);
    } else {
      const result = await build(options);
      for (const file of result.outputFiles ?? []) {
        results.push({ bytes: file.contents.length, path: file.path });
      }
    }
  }
  return results;
}

async function validate() {
  const problems = [];
  const warnings = [];

  for (const rel of REQUIRED_FILES) {
    if (!existsSync(path.join(addonOut, rel))) {
      problems.push(`missing file: ${rel}`);
    }
  }

  // --- manifest ---
  let manifest;
  try {
    manifest = JSON.parse(await fs.readFile(path.join(addonOut, 'manifest.json'), 'utf8'));
  } catch (e) {
    problems.push(`manifest.json is not valid JSON: ${e.message}`);
  }
  if (manifest) {
    if (manifest.manifest_version !== 2) problems.push('manifest_version must be 2');
    if (!manifest.name) problems.push('manifest.name missing');
    if (!/^\d+\.\d+\.\d+/.test(String(manifest.version))) problems.push(`bad version: ${manifest.version}`);
    if (!manifest.applications?.zotero?.id) problems.push('applications.zotero.id missing');
    if (!manifest.applications?.zotero?.strict_min_version) {
      problems.push('applications.zotero.strict_min_version missing');
    }
    if (!manifest.applications?.zotero?.strict_max_version) {
      problems.push('applications.zotero.strict_max_version missing');
    }
    // Zotero 10 silently discards sideloaded plugins whose manifest has no
    // https update_url, so shipping without one makes the xpi uninstallable.
    const updateUrl = manifest.applications?.zotero?.update_url;
    if (!updateUrl || !/^https:\/\//.test(updateUrl)) {
      problems.push('applications.zotero.update_url must be an https URL (required by Zotero 10)');
    }
  }

  // --- XHTML fragments must be well-formed XML ---
  try {
    const { DOMParser } = await import('@xmldom/xmldom');
    const xml = await fs.readFile(path.join(addonOut, 'content/preferences.xhtml'), 'utf8');
    const errors = [];
    const doc = new DOMParser({
      onError: (level, msg) => {
        if (level === 'error' || level === 'fatalError') errors.push(msg);
      },
    }).parseFromString(xml, 'application/xml');
    if (!doc?.documentElement) errors.push('no document element');
    if (doc?.documentElement?.tagName === 'parsererror') errors.push('parsererror root');
    if (errors.length) {
      problems.push(`preferences.xhtml is not well-formed: ${errors.slice(0, 3).join(' | ')}`);
    }
  } catch (e) {
    problems.push(`XHTML validation failed: ${e.message}`);
  }

  // --- compiled bundles should be plain classic scripts ---
  for (const name of ['foldersync.js', 'foldersync-prefs.js']) {
    const file = path.join(addonOut, 'content/scripts', name);
    if (!existsSync(file)) continue;
    const src = await fs.readFile(file, 'utf8');
    if (/\bimport\s*\(/.test(src)) warnings.push(`${name} contains dynamic import()`);
    if (/^\s*(import|export)\s/m.test(src)) problems.push(`${name} contains ESM syntax (must be a classic script)`);
    if (src.length > 2_000_000) problems.push(`${name} is unexpectedly large (${src.length} bytes)`);
  }

  const xpiCandidates = (await fs.readdir(distDir).catch(() => []))
    .filter((f) => f.endsWith('.xpi'));
  if (!xpiCandidates.length) warnings.push('no .xpi produced yet');

  return { problems, warnings };
}

async function zipXpi() {
  const name = `zotero-folder-sync-${pkg.version}.xpi`;
  const target = path.join(distDir, name);
  await fs.rm(target, { force: true });
  try {
    execFileSync('zip', ['-q', '-r', '-X', target, '.'], { cwd: addonOut });
  } catch (e) {
    throw new Error(`zip failed (is the "zip" command installed?): ${e.message}`);
  }
  // Verify the archive and make sure bootstrap.js is at the root
  const listing = execFileSync('unzip', ['-l', target], { encoding: 'utf8' });
  const hasBootstrap = / bootstrap\.js\s*$/m.test(listing);
  const hasManifest = / manifest\.json\s*$/m.test(listing);
  if (!hasBootstrap || !hasManifest) {
    throw new Error('xpi is missing bootstrap.js or manifest.json at its root');
  }
  const fixed = path.join(distDir, 'zotero-folder-sync.xpi');
  await fs.copyFile(target, fixed);
  const { size } = await fs.stat(target);
  return { target, size };
}

async function main() {
  if (!validateOnly) {
    console.log(`Building zotero-folder-sync ${pkg.version}${isDev ? ' (dev)' : ''}…`);
    await fs.rm(distDir, { recursive: true, force: true });
    await fs.mkdir(addonOut, { recursive: true });
    await copyStatic();
    await buildBundles();
    if (!isWatch) {
      const xpi = await zipXpi();
      console.log(`  xpi: ${path.relative(root, xpi.target)} (${(xpi.size / 1024).toFixed(1)} KiB)`);
    }
  }

  const { problems, warnings } = await validate();
  for (const w of warnings) console.warn(`  warning: ${w}`);
  if (problems.length) {
    console.error('Validation failed:');
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log('Validation passed.');

  if (isWatch) {
    console.log('Watching for changes (static addon files are only copied once)…');
  }
}

await main();

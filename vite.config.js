import { defineConfig, loadEnv } from 'vite';
import { prunePosterSources } from './scripts/prune-build-sources.mjs';
import { browserSourceDigest } from './scripts/browser-source-digest.mjs';
import { browserReleaseIdentity } from './browser-release-identity.js';
import { normalizeDevnetMetadataOrigin } from './devnet-metadata.js';

// Split the shell by area; route enhancements keep dynamic entrypoints.
const slashPath = id => String(id).replaceAll('\\', '/');
export function appOnlyModule(id, getModuleInfo, seen = new Map()) {
  if (seen.has(id)) return seen.get(id);
  seen.set(id, true); // a cycle back into the app shell does not disqualify a module
  const info = getModuleInfo?.(id);
  const result = Boolean(info) && !info.isEntry && !info.dynamicImporters?.length && info.importers.length > 0
    && info.importers.every(importer => slashPath(importer).endsWith('/app.js') && !slashPath(importer).includes('/src/')
      || appOnlyModule(importer, getModuleInfo, seen));
  seen.set(id, result);
  return result;
}
export function appSourceGroup(id, getModuleInfo) {
  const file = slashPath(id);
  // Stylesheets keep their original bundling so the cascade order is unchanged.
  if (!/\.js$/.test(file)) return undefined;
  const area = /\/src\/(app\/(?:controllers|startup)|features)\/([^/]+)/.exec(file);
  if (!area || !appOnlyModule(id, getModuleInfo)) return undefined;
  const [, root, name] = area;
  if (root === 'app/startup') return 'app-startup';
  if (root === 'app/controllers') return 'app-controllers';
  if (/^(?:coin|trade|callouts|chart|home|explore|leaderboard|analytics|portfolio)$/.test(name)) return 'app-pages';
  if (/^(?:launch|fees|payments|funded|rewards|growth|marketing|listing)$/.test(name)) return 'app-growth';
  return 'app-shared';
}

export function browserBuildSettings(fileEnv = {}, runtimeEnv = process.env) {
  const env = { ...fileEnv, ...runtimeEnv };
  const enabled = name => String(env[name] || '').toLowerCase() === 'true';
  const cluster = String(env.VITE_SOLANA_CLUSTER || 'devnet').trim();
  const exploreCluster = String(env.VITE_EXPLORE_CLUSTER || cluster).trim();
  if (!['devnet', 'mainnet-beta'].includes(cluster) || exploreCluster !== cluster) throw new Error('Build requires matching supported application and Explore networks.');
  if (cluster === 'mainnet-beta' && enabled('VITE_MAINNET_READ_ONLY') && enabled('VITE_ALLOW_MAINNET')) throw new Error('Read-only staging cannot enable Mainnet writes.');
  return { schemaVersion: 1, cluster, exploreCluster, mainnetEnabled: enabled('VITE_ALLOW_MAINNET'),
    mainnetReadOnly: cluster === 'mainnet-beta' && enabled('VITE_MAINNET_READ_ONLY'),
    readOnlyPreview: enabled('VITE_READ_ONLY_PREVIEW'),
    devWalletEnabled: cluster === 'devnet' && enabled('VITE_DEV_MODE'),
    ...(cluster === 'devnet' ? { devnetMetadataOrigin: normalizeDevnetMetadataOrigin(env.VITE_DEVNET_METADATA_ORIGIN || undefined) } : {}),
    publicIdentity: browserReleaseIdentity(env) };
}

export function browserMetadataDefines(settings) {
  return settings.cluster === 'devnet'
    ? { __FUNDED_DEVNET_METADATA_ORIGIN__: JSON.stringify(settings.devnetMetadataOrigin) } : {};
}

export default defineConfig(({ mode }) => {
  // The preview intentionally has no production identity yet. Even an explicit
  // Vite envDir:false does not protect our own loadEnv() call from .env.local.
  const isolatedPreview = mode === 'mainnet-preview';
  const env = isolatedPreview ? {} : loadEnv(mode, process.cwd(), '');
  const settings = browserBuildSettings(env);
  const mainnetReadOnly = settings.mainnetReadOnly;
  let resolvedOutput;
  let sourceDigest;
  const apiTarget = String(process.env.API_PROXY_TARGET || env.API_PROXY_TARGET || '').trim();
  const apiProxy = apiTarget && !mainnetReadOnly ? {
    '/api': { target: apiTarget, changeOrigin: false },
    '^/devnet-metadata/': { target: apiTarget, changeOrigin: false },
    '/devnet-images': { target: apiTarget, changeOrigin: false },
    '/devnet-banners': { target: apiTarget, changeOrigin: false },
  } : undefined;
  return {
    ...(isolatedPreview ? { envDir: false } : {}),
    define: browserMetadataDefines(settings),
    cacheDir: process.env.VITE_CACHE_DIR || undefined,
    plugins: [{ name: 'funded-build-settings',
      transformIndexHtml(html) {
        if (!mainnetReadOnly) return html;
        return html.replaceAll('Solana Devnet uses test SOL with no monetary value.', 'Solana Mainnet preview: transactions are disabled.')
          .replaceAll('Devnet · test SOL</span>', 'Mainnet · read only</span>');
      },
      configResolved(config) { resolvedOutput = { root: config.root, outDir: config.build.outDir }; },
      async buildStart() { sourceDigest = await browserSourceDigest(resolvedOutput.root); },
      async generateBundle() {
        if (sourceDigest !== await browserSourceDigest(resolvedOutput.root)) throw new Error('Browser source changed during build. Build again from a stable checkout.');
        this.emitFile({ type: 'asset', fileName: 'build-settings.json', source: JSON.stringify({ ...settings, sourceDigest }, null, 2) + '\n' });
      }
    }, { name: 'funded-artwork-delivery', apply: 'build',
      async closeBundle() { const report = await prunePosterSources(resolvedOutput); console.log(`Omitted ${report.omittedFiles} unused poster source PNGs (${report.omittedBytes} bytes) from release output.`); }
    }],
    optimizeDeps: { entries: ['index.html'] },
    server: {
      // Trace HTML and generated evidence must not reload an active app or test page.
      // Sibling worktrees, build output and audit dumps are not app source; watching them stalls startup.
      watch: { ignored:['**/tmp/**', '**/test-results/**', '**/playwright-report/**', '**/.worktrees/**', '**/.claude/worktrees/**', '**/.tmp-*/**', '**/dist/**', '**/dist-mainnet-readonly/**', '**/audit-records/**', '**/.secrets/**', '**/contracts/**', '**/data/**'] },
      // Keep the browser Host so OAuth callback inference and exact-origin POST checks
      // use the Vite origin that owns the session cookie.
      proxy: apiProxy,
    },
    preview: { proxy: apiProxy },
    build: {
      rolldownOptions: {
        preserveEntrySignatures: 'allow-extension',
        input: { main:'index.html', admin:'admin.html', welcome:'welcome.html', feeWithdrawals:'fee-withdrawals.html' },
        output: {
          strictExecutionOrder: true,
          codeSplitting: { includeDependenciesRecursively: false, groups: [{ debugName: 'application-areas-and-sdks', name(id, ctx) {
            if (!id.includes('node_modules')) return appSourceGroup(id, ctx?.getModuleInfo?.bind(ctx));
            // The browser entry installs Buffer before importing the Solana SDK.
            // Keep its implementation outside the SDK chunk so importing Buffer
            // cannot evaluate SDK module code first.
            if (id.replaceAll('\\', '/').includes('/node_modules/buffer/')) return 'buffer-polyfill';
            if (id.includes('@pump-fun/pump-swap-sdk')) return 'pump-swap-sdk';
            if (id.includes('@pump-fun/pump-sdk')) return 'pump-sdk';
            if (id.includes('@solana/spl-token')) return 'solana-spl-token';
            if (id.includes('@solana/web3.js')) return 'solana-web3';
            return undefined;
          } }] },
        },
      },
    },
  };
});

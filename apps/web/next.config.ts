import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const config: NextConfig = {
  // the workspace packages ship TypeScript source with ESM `.js` specifiers
  transpilePackages: [
    '@checkweigh/sdk',
    '@checkweigh/demo',
    '@checkweigh/facilitator',
    '@checkweigh/merchants',
    '@checkweigh/agent',
  ],
  webpack: (cfg) => {
    cfg.resolve.extensionAlias = { '.js': ['.ts', '.tsx', '.js'], '.mjs': ['.mts', '.mjs'] };
    return cfg;
  },
  outputFileTracingRoot: root,
  poweredByHeader: false,
  devIndicators: false,
  agentRules: false,
  experimental: { agentUpgrade: false },
};

export default config;

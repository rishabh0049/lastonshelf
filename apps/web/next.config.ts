import type { NextConfig } from 'next';

const config: NextConfig = {
    output: 'export',
    trailingSlash: true,
    poweredByHeader: false,
    transpilePackages: ['@lastonshelf/domain', '@lastonshelf/protocol', '@lastonshelf/simulator'],
    experimental: { cpus: 2, useTypeScriptCli: false },
};

export default config;

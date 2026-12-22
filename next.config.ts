import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  async rewrites() {
    // OAuth discovery documents live under /.well-known. The route handler restores the path.
    return [{ source: '/.well-known/:path*', destination: '/api/well-known/:path*' }];
  },
};

export default nextConfig;

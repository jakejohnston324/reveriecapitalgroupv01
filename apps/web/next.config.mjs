/** @type {import('next').NextConfig} */
const nextConfig = {
  transpilePackages: ['@inboxpilot/core'],
  serverExternalPackages: ['@prisma/client', 'bullmq', 'ioredis'],
};

export default nextConfig;

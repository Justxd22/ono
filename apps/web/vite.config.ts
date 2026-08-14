import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { nodePolyfills } from 'vite-plugin-node-polyfills';

export default defineConfig({
  plugins: [
    react(),
    nodePolyfills({
      include: ['buffer', 'events', 'process', 'stream'],
      globals: { Buffer: true, global: false, process: true },
      protocolImports: true,
    }),
  ],
  build: { target: 'es2022', sourcemap: true },
});

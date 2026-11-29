import { execSync } from 'node:child_process';
import { defineConfig } from 'vite';

// 12D-1a: the bench report carries the build's commit (`__STRAND_COMMIT__`, read with a typeof guard).
let sha = 'dev';
try {
  sha = execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() || 'dev';
} catch {
  sha = 'dev';
}

export default defineConfig({
  base: './',
  define: {
    __STRAND_COMMIT__: JSON.stringify(sha),
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 2048,
  },
});

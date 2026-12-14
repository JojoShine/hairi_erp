import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig(({ command }) => ({
  base: command === 'build' ? '/hairi_erp/' : '/',
  plugins: [react()],
  server: { proxy: { '/api': 'http://127.0.0.1:3188' } },
}));

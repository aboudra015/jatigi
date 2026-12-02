import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// En développement, les appels /api et /health partent vers l'API locale (port 3000).
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { '/api': 'http://localhost:3000', '/health': 'http://localhost:3000' },
  },
});

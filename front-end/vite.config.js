import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Vite proxy: chuyển /api và /socket.io sang backend Node.js (cổng 3000) khi dev.
// Khi build production, frontend thường được serve qua nginx cùng host nên proxy không cần.
// Đổi backend đích khi dev bằng biến môi trường, VD: VITE_API_TARGET=http://localhost:3100
const API_TARGET = process.env.VITE_API_TARGET || 'http://localhost:3000';

export default defineConfig({
  plugins: [react()],
  server: {
    host: true,
    port: 5173,
    proxy: {
      '/api': {
        target: API_TARGET,
        changeOrigin: true,
      },
      '/socket.io': {
        target: API_TARGET,
        ws: true,
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
});

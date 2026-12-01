import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// Vite: сборщик фронтенда. Плагин react — JSX, плагин tailwindcss — утилиты стилей.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    // Туннель ngrok проксирует фронтенд со своего домена: без этого Vite
    // отклоняет запросы с чужим Host-заголовком.
    allowedHosts: true,
    // /api и /static уходят на локальный бэкенд. Браузер общается только
    // с доменом фронтенда (один туннель ngrok), запросы остаются same-origin,
    // поэтому домен ngrok в CORS_ORIGINS бэкенда добавлять не нужно.
    proxy: {
      '/api': { target: 'http://localhost:8000', changeOrigin: true },
      '/static': { target: 'http://localhost:8000', changeOrigin: true },
    },
  },
})

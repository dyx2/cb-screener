import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// 部署在子路径（GitHub Pages 的 /<repo>/）时，用 VITE_BASE 覆盖
export default defineConfig({
  base: process.env.VITE_BASE || "/",
  plugins: [react()],
  server: { port: 5173, host: "127.0.0.1" },
  preview: {
    port: 4173,
    host: "127.0.0.1",
    // 用内网穿透（cloudflared / ngrok 等）访问时，Host 不是 localhost，
    // Vite 默认会 403；这里放开，仅影响本地 preview 服务。
    allowedHosts: true,
  },
});

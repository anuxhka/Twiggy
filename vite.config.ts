import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// The web app lives in web/. In dev, Vite serves it on :5173 and proxies API
// calls to the Express server on :3000. The build goes to public/, which Vercel
// puts behind its CDN; Express serves it everywhere (server/app.ts).
export default defineConfig({
  root: "web",
  plugins: [react(), tailwindcss()],
  build: { outDir: "../public", emptyOutDir: true },
  server: {
    proxy: {
      "/api": "http://localhost:3000",
      "/mcp": "http://localhost:3000",
    },
  },
});

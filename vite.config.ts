import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The web app lives in web/ and builds into dist/, which Cloudflare Pages serves next to functions/.
export default defineConfig({
  root: "web",
  plugins: [react()],
  build: { outDir: "../dist", emptyOutDir: true },
  server: { proxy: { "^/(match|clinicians|book|audit|meta|health)": "http://localhost:8788" } },
});

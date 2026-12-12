import { brotliCompressSync, gzipSync } from "node:zlib";
import { readFileSync, writeFileSync } from "node:fs";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";
import { version } from "./package.json";

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(version),
  },
  server: {
    host: "::",
    port: 8080,
    hmr: {
      overlay: false,
    },
  },
  plugins: [
    react(),
    {
      name: "docklite-static-compression",
      apply: "build",
      writeBundle(options, bundle) {
        if (!options.dir) return;
        for (const name of Object.keys(bundle)) {
          if (!/\.(js|css)$/.test(name)) continue;
          const file = path.join(options.dir, name);
          const bytes = readFileSync(file);
          if (bytes.length < 2048) continue;
          writeFileSync(file + ".br", brotliCompressSync(bytes));
          writeFileSync(file + ".gz", gzipSync(bytes, { level: 9 }));
        }
      },
    },
  ],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
    dedupe: ["react", "react-dom", "react/jsx-runtime", "react/jsx-dev-runtime"],
  },
});

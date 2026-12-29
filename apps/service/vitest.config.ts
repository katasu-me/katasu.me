import path from "node:path";
import react from "@vitejs/plugin-react";
import svgr from "vite-plugin-svgr";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    tsconfigPaths: true,
    alias: {
      // Workersの実行環境にしか存在しないモジュールのため差し替える
      "cloudflare:workers": path.resolve(import.meta.dirname, "test/cloudflare-workers.ts"),
    },
  },
  plugins: [
    react(),
    svgr({
      svgrOptions: {
        exportType: "default",
      },
    }),
  ],
  test: {
    environment: "happy-dom",
    globals: true,
    // ローカルのD1・R2を起動するテストは、CIでは既定の5秒を超えることがある
    testTimeout: 30_000,
    setupFiles: ["./vitest.setup.ts"],
  },
});

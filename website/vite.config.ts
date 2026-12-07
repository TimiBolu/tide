import { defineConfig } from "vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { nitro } from "nitro/vite";

const SECURITY_HEADERS = {
  "strict-transport-security": "max-age=31536000",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "SAMEORIGIN",
  "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=()",
};

export default defineConfig({
  plugins: [
    tailwindcss(),
    nitro({
      serverDir: ".",
      compressPublicAssets: true,
      routeRules: {
        "/**": { headers: { ...SECURITY_HEADERS, "cache-control": "no-cache" } },
        "/assets/**": { headers: { ...SECURITY_HEADERS, "cache-control": "public, max-age=31536000, immutable" } },
        "/install.sh": { headers: { ...SECURITY_HEADERS, "content-type": "text/plain; charset=utf-8", "cache-control": "no-cache" } },
        "/health-check": { headers: { "cache-control": "no-store", "x-robots-tag": "noindex, nofollow, noarchive" } },
      },
    }),
    tanstackStart(),
    viteReact(),
  ],
});

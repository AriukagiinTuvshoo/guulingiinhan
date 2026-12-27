import { bindings, defineConfig, defineWorker } from "cf/config";

export default defineConfig({
  worker: defineWorker({
    name: process.env.CF_WORKER_NAME?.trim() || "guulingiinhan-staging",
    entrypoint: "./cloudflare-worker.ts",
    compatibilityDate: "2026-09-28",
    compatibilityFlags: ["nodejs_compat"],
    observability: { enabled: true, redactQueryString: true },
    assets: { notFoundHandling: "none" },
    triggers: [{ type: "scheduled", schedule: "*/10 * * * *" }],
    env: {
      ASSETS: bindings.assets(),
    },
  }),
});

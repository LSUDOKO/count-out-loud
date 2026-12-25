import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [cloudflareTest({ 
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          TWILIO_AUTH_TOKEN: "test-auth-token",
          TWILIO_ACCOUNT_SID: "AC1",
          TWILIO_API_KEY_SID: "SK1",
          TWILIO_API_KEY_SECRET: "secret",
          TWILIO_APP_SID: "AP1",
          TWILIO_NUMBER: "+15550001111",
        },
      },
     })],
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 20_000, // The first test in a file also loads the Worker.
    fileParallelism: false,
    // Loading the SDK file by file stalls the test Worker, so bundle it first.
    deps: { optimizer: { ssr: { enabled: true, include: ["@anthropic-ai/sdk"] } } },
  },
});

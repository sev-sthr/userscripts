import fmt from "@sev-sthr/oxlint-config/fmt";
import { defineConfig } from "oxfmt";

export default defineConfig({
  ...fmt,
  ignorePatterns: ["lib/*.min.js", "lib/build/pnpm-lock.yaml"],
});

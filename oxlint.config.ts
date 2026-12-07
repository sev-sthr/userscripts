import lint from "@sev-sthr/oxlint-config/lint";
import { defineConfig } from "oxlint";

export default defineConfig({
  env: {
    ...lint.env,
    greasemonkey: true,
  },
  extends: [lint],
  ignorePatterns: [...lint.ignorePatterns, ".tmp/**", "data/**"],
  overrides: [
    {
      files: ["scripts/**"],
      rules: {
        "no-console": "off",
      },
    },
    {
      files: ["src/media-quick-actions.user.js"],
      globals: {
        $$IMU_EXPORT$$: "readonly",
      },
    },
  ],
});

import lint from "@sev-sthr/oxlint-config/lint";
import { defineConfig } from "oxlint";

export default defineConfig({
  env: {
    ...lint.env,
    greasemonkey: true,
  },
  extends: [lint],
  ignorePatterns: [...lint.ignorePatterns, "data/**", "lib/*.min.js"],
  overrides: [
    {
      files: ["scripts/**", "lib/build/**"],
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
    {
      files: ["src/youtube-native-download.user.js"],
      globals: {
        GoogleVideoSabr: "readonly",
        Mediabunny: "readonly",
      },
    },
  ],
});

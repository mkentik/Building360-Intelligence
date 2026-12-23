import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";
import jsxA11y from "eslint-plugin-jsx-a11y";

export default tseslint.config(
  { ignores: ["**/dist/**", "**/node_modules/**", "**/coverage/**", "reference/**", "tests/**", "scripts/*.cjs", "packaging/**"] }, // scripts/*.cjs: manual Node + browser scripts, run outside the app build
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{ts,tsx}"],
    languageOptions: { globals: { ...globals.browser } },
    rules: {
      // Money is integer minor units only. Flag floating-point arithmetic helpers in app code.
      "no-restricted-properties": [
        "error",
        { object: "Math", property: "round", message: "No float rounding for money: use integer minor-unit allocation (see FINANCE.md)." },
        { object: "Math", property: "floor", message: "No float rounding for money: use integer minor-unit allocation (see FINANCE.md)." },
        { object: "Math", property: "ceil", message: "No float rounding for money: use integer minor-unit allocation (see FINANCE.md)." },
      ],
    },
  },
  {
    files: ["apps/web/**/*.{ts,tsx}"],
    ...reactHooks.configs.flat.recommended,
  },
  {
    files: ["apps/web/**/*.{ts,tsx}"],
    ...jsxA11y.flatConfigs.recommended,
  },
  {
    files: ["**/*.mjs", "**/*.js", "**/*.config.ts"],
    languageOptions: { globals: { ...globals.node } },
  },
);

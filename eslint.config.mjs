import eslint from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
	{
		ignores: ["com.lawrensen.hwinfo.sdPlugin/bin/**", "node_modules/**", "release/**"]
	},
	eslint.configs.recommended,
	...tseslint.configs.recommended,
	{
		languageOptions: {
			globals: globals.node
		}
	},
	{
		rules: {
			"@typescript-eslint/no-explicit-any": "error",
			"@typescript-eslint/explicit-module-boundary-types": "error",
			"no-console": ["error", { allow: ["error"] }]
		}
	},
	{
		// The probe is a console tool and the build scripts are plain Node.
		files: ["src/probe.ts", "scripts/**"],
		rules: {
			"no-console": "off"
		}
	},
	{
		// Plain-JS script modules cannot carry TypeScript boundary types.
		files: ["scripts/**/*.mjs"],
		rules: {
			"@typescript-eslint/explicit-module-boundary-types": "off"
		}
	},
	{
		// The settings panels are classic browser scripts, one IIFE each, that
		// share five names through the page: a name nobody defines is the fault
		// this finds (no-undef), before anyone opens the panel.
		files: ["com.lawrensen.hwinfo.sdPlugin/ui/*.js"],
		languageOptions: {
			sourceType: "script",
			globals: { ...globals.browser, SDPIComponents: "readonly", hwModel: "readonly", hwShell: "readonly", hwStripModel: "readonly", hwT: "readonly" }
		},
		rules: {
			"@typescript-eslint/explicit-module-boundary-types": "off",
			"no-console": "off",
			"no-redeclare": ["error", { builtinGlobals: false }]
		}
	}
);

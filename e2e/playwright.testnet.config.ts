import { defineConfig, devices } from "@playwright/test"

/**
 * The real app, server and Stellar Testnet. Needs the keys in `.env`; spends free test XLM only.
 * Set E2E_BASE_URL to test a deployed site instead of a local one.
 */
const PORT = 4180
const deployed = process.env.E2E_BASE_URL

export default defineConfig({
	testDir: "./testnet",
	outputDir: "./test-results/testnet",
	reporter: [["list"], ["html", { outputFolder: "playwright-report/testnet", open: "never" }]],
	timeout: 300_000,
	expect: { timeout: 60_000 },
	workers: 1,
	use: {
		...devices["Desktop Chrome"],
		baseURL: deployed ?? `http://localhost:${PORT}`,
		launchOptions: { executablePath: process.env.CHROMIUM_PATH || undefined },
		video: { mode: "on", size: { width: 1280, height: 720 } },
		screenshot: "on",
	},
	webServer: deployed
		? undefined
		: {
				command: "npm run build && npm run server",
				cwd: "..",
				url: `http://localhost:${PORT}/health`,
				timeout: 120_000,
				reuseExistingServer: false,
				// Its own port and history. No AI key unless E2E_AI=1, so a normal run never spends AI credit.
				env: { PORT: String(PORT), DATA_DIR: "../e2e/.playwright/data", ...(process.env.E2E_AI ? {} : { OPENROUTER_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "" }) },
			},
})

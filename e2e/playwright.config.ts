import { defineConfig, devices } from "@playwright/test"

const PORT = 5180
/** Its own build, so it can run next to the Testnet journey. */
const DIST = "../e2e/.playwright/dist"

// Safari's engine has no graphics chip on Linux and stalls while layers move. There it draws with the CPU, and the
// tests ask for reduced motion. The other browsers run with full motion.
process.env.WEBKIT_SKIA_ENABLE_CPU_RENDERING ??= "1"
const still = { contextOptions: { reducedMotion: "reduce" as const } }

export default defineConfig({
	testDir: "./tests",
	reporter: "list",
	fullyParallel: true,
	forbidOnly: !!process.env.CI,
	// Five browsers drawing without a graphics chip need more time, not looser checks.
	...(process.env.ALL_BROWSERS ? { timeout: 90_000, expect: { timeout: 15_000 } } : {}),
	use: {
		...devices["Desktop Chrome"],
		baseURL: `http://localhost:${PORT}`,
		// Set this to use a Chromium that is already installed.
		launchOptions: { executablePath: process.env.CHROMIUM_PATH || undefined },
	},
	// Chromium by default. `npm run test:browsers` adds Firefox, Safari's engine and two phones.
	projects: [
		{ name: "chromium", use: devices["Desktop Chrome"] },
		...(process.env.ALL_BROWSERS
			? [
					{ name: "firefox", use: devices["Desktop Firefox"] },
					{ name: "safari", use: { ...devices["Desktop Safari"], ...still } },
					{ name: "android", use: devices["Pixel 7"] },
					{ name: "iphone", use: { ...devices["iPhone 15"], ...still } },
				]
			: []),
	],
	webServer: {
		// The production build: what visitors load, without the dev server's slow first page.
		command: `npx vite build --outDir ${DIST} --emptyOutDir && npx vite preview --outDir ${DIST} --port ${PORT} --strictPort`,
		cwd: "../app",
		url: `http://localhost:${PORT}`,
		reuseExistingServer: false,
	},
})

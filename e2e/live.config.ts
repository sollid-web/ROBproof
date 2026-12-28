import { defineConfig, devices } from "@playwright/test"

export default defineConfig({ testDir: "./live", reporter: "list", workers: 1, timeout: 120_000, use: { ...devices["Desktop Chrome"], baseURL: process.env.LIVE } })

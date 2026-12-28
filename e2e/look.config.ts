import base from "./playwright.config"

export default { ...base, testDir: "./look", fullyParallel: false, workers: 1 }

import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { chromium } from "@playwright/test"
const SITE = "https://robproof.up.railway.app", sha = (b) => createHash("sha256").update(b).digest("hex").slice(0, 12)
for (const n of ["pay", "pay-phone", "locked", "vault", "demo", "demo-phone", "attack"]) {
	const r = await fetch(`${SITE}/images/guide/${n}.jpg`), live = sha(Buffer.from(await r.arrayBuffer()))
	console.log("RESULT", n, r.status, live === sha(readFileSync(`../app/public/images/guide/${n}.jpg`)) ? "same as main" : "DIFFERENT")
}
const b = await chromium.launch()
for (const width of [1280, 390]) {
	const p = await b.newPage({ viewport: { width, height: 844 }, deviceScaleFactor: 1 })
	await p.goto(SITE + "/guide/")
	const all = await p.locator("main .g-shot img").all()
	for (const i of all) { await i.scrollIntoViewIfNeeded(); await p.waitForTimeout(1200); console.log("RESULT", width, await i.evaluate((e) => `${e.currentSrc.split("/").pop()} ${e.complete && e.naturalWidth > 0 ? "loaded" : "NOT LOADED"} ${e.clientWidth}x${e.clientHeight}`)) }
	console.log("RESULT", width, all.length, "pictures; sideways scroll:", await p.evaluate(() => document.documentElement.scrollWidth > innerWidth))
}
await b.close()

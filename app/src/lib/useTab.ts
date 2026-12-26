import { useEffect, useSyncExternalStore } from "react"

/** The views. "locked" shows only when the server has signed payments. The URL hash is the only state, so a view can be linked to (`/#proof`). */
export const TABS = ["demo", "locked", "guards", "vault", "proof"] as const
export type Tab = (typeof TABS)[number]

const read = (): Tab => TABS.find((t) => `#${t}` === window.location.hash) ?? "demo"
const listen = (onChange: () => void) => {
	window.addEventListener("hashchange", onChange)
	return () => window.removeEventListener("hashchange", onChange)
}
const toTop = () => window.scrollTo(0, 0)

export function useTab(): Tab {
	// Reads the hash again once it is listening, so a tab tapped while the page was still starting is not missed.
	const tab = useSyncExternalStore(listen, read)
	useEffect(() => listen(toTop), [])
	return tab
}

export const goTo = (tab: Tab) => {
	window.location.hash = tab
}

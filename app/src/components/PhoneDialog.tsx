import { create } from "qrcode"
import { useEffect, useMemo, useRef } from "react"
import { type PhoneView } from "../lib/phoneLink"
import { Spinner } from "./ui"
import "../phone.css"

/** The computer's side: the code to scan, and later "approve on your phone". */
export function PhoneDialog({ view }: { view: PhoneView | null }) {
	const ref = useRef<HTMLDialogElement>(null)
	const open = !!view
	useEffect(() => {
		if (open) ref.current?.showModal()
		else ref.current?.close()
	}, [open])
	return (
		<dialog
			ref={ref}
			className="sheet"
			aria-labelledby="phone-title"
			onCancel={(e) => {
				// Escape asks to stop. The dialog closes when the request has really been taken back.
				e.preventDefault()
				view?.cancel()
			}}
		>
			{view?.stage === "scan" && (
				<div className="sheet-body phone-scan">
					<h2 id="phone-title">Scan with your phone</h2>
					<p className="muted">Use the phone you made your RobProof passkey on. Its camera or any QR scanner works.</p>
					<QrCode text={view.url} />
					<p>
						Your phone must show this number:
						<strong className="phone-code num">{view.code}</strong>
					</p>
					<button className="btn" type="button" onClick={view.cancel}>
						Cancel
					</button>
				</div>
			)}
			{view?.stage === "ask" && (
				<div className="sheet-body phone-scan">
					<h2 id="phone-title">Approve on your phone</h2>
					<p className="row" role="status">
						<Spinner /> {view.signing ? "Approved. Sending it now…" : view.awake ? "Your phone shows what you’re approving." : "Open the RobProof page on your phone. It’s closed or asleep."}
					</p>
					{!view.signing && (
						<button className="btn" type="button" onClick={view.cancel}>
							Cancel
						</button>
					)}
				</div>
			)}
		</dialog>
	)
}

/** Dark on white with an empty edge, as scanners need it, whatever the page's colours are. */
function QrCode({ text }: { text: string }) {
	const { size, path } = useMemo(() => {
		const { modules } = create(text, { errorCorrectionLevel: "M" })
		let path = ""
		for (let y = 0; y < modules.size; y++) for (let x = 0; x < modules.size; x++) if (modules.get(y, x)) path += `M${x} ${y}h1v1h-1z`
		return { size: modules.size, path }
	}, [text])
	return (
		<svg className="phone-qr" viewBox={`-4 -4 ${size + 8} ${size + 8}`} role="img" aria-label="QR code that opens RobProof on your phone" shapeRendering="crispEdges">
			<rect x={-4} y={-4} width={size + 8} height={size + 8} fill="#fff" />
			<path d={path} fill="#000" />
		</svg>
	)
}

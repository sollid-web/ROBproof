import { morseWords } from "../lib/morse"

/** A message drawn as Morse code. With `label` a screen reader hears what it says; without one it is decoration. */
export function Morse({ text, label, className = "" }: { text: string; label?: string; className?: string }) {
	return (
		<div className={`morse ${className}`} role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
			{morseWords(text).map((word, w) => (
				<span key={w} className="morse-word">
					{word.map(({ letter, code, before }, l) => (
						<span key={l} className="morse-letter">
							<i>
								{[...code].map((sign, i) => (
									<b key={i} className={sign === "-" ? "is-dash" : undefined} style={{ animationDelay: `${(before + i) * 42 + 350}ms` }} />
								))}
							</i>
							<em>{letter}</em>
						</span>
					))}
				</span>
			))}
		</div>
	)
}

const ICON = {
	prompt: <path d="M4 5h16v11H11l-4.5 3.5V16H4zM8 9h8M8 12h5" />,
	shield: <path d="M12 2.5 20 5.5v6c0 5-3.4 8.3-8 10-4.6-1.7-8-5-8-10v-6zM9 9l6 6M15 9l-6 6" />,
	robot: <path d="M12 3v3M6 8.5h12v9H6zM3.5 12v3M20.5 12v3M9.5 12v1.5M14.5 12v1.5" />,
	clock: <path d="M20.5 12a8.5 8.5 0 1 1-17 0 8.5 8.5 0 0 1 17 0M12 7v5l3.5 2" />,
}

export type IconName = keyof typeof ICON
export function Icon({ name }: { name: IconName }) {
	return (
		<svg className="flow-icon" viewBox="0 0 24 24" aria-hidden>
			{ICON[name]}
		</svg>
	)
}

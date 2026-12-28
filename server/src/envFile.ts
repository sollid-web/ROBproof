/** Reads and fills in the KEY=value lines of a `.env` file. Comments, order and everything else stay as they are. */
const LINE = /^([A-Z][A-Z0-9_]*)=(.*)$/;

export function parseEnv(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = LINE.exec(line.trim());
    if (m) values[m[1]!] = m[2]!.trim().replace(/^"(.*)"$/, "$1");
  }
  return values;
}

/** Sets each value on its own line, or adds the line at the end when the file has none. */
export function fillEnv(text: string, values: Record<string, string>): string {
  const left = new Map(Object.entries(values));
  const lines = text.split(/\r?\n/).map((line) => {
    const name = LINE.exec(line.trim())?.[1];
    if (!name || !left.has(name)) return line;
    const value = left.get(name)!;
    left.delete(name);
    return `${name}=${value}`;
  });
  const added = [...left].map(([name, value]) => `${name}=${value}`);
  if (!added.length) return lines.join("\n");
  if (lines.at(-1) === "") lines.pop();
  return [...lines, ...added, ""].join("\n");
}

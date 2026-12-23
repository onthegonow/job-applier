type Line = { text: string; list: boolean }
export function collect(article: unknown): Line[]
export function extract(lines: Line[]): Array<Line & { group: string; number: number }>

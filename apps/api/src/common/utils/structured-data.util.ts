export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const isProjectRecord = isRecord;

export const compareLexicalText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

export const compareProjectText = compareLexicalText;

export async function yieldEventLoopBatch(signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  await new Promise<void>((resolve) => setImmediate(resolve));
  signal.throwIfAborted();
}

export const yieldProjectBatch = yieldEventLoopBatch;

// Check depth before JSON.parse; quoted braces never change nesting.
export function jsonDepthWithinLimit(text: string): boolean {
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (const character of text) {
    if (quoted) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') quoted = false;
    } else if (character === '"') quoted = true;
    else if (character === '{' || character === '[') {
      if (++depth > 100) return false;
    } else if (character === '}' || character === ']') depth--;
  }
  return true;
}

// Preflight block/flow depth before the parser builds its AST. Conservative
// rejection is preferable to accepting a format whose depth cannot be bounded.
export function yamlDepthWithinLimit(text: string): boolean {
  const indents: number[] = [];
  let flow = 0;
  let quote = '';
  let escaped = false;
  for (const line of text.split(/\r?\n/)) {
    if (!quote && /^\s*(?:#.*)?$/.test(line)) continue;
    const leading = /^\s*/.exec(line)?.[0] ?? '';
    if (leading.includes('\t')) return false;
    const indent = leading.length;
    while (indents.length && indents[indents.length - 1] > indent)
      indents.pop();
    if (!indents.length || indents[indents.length - 1] < indent)
      indents.push(indent);
    if (indents.length + flow > 100) return false;
    for (let index = leading.length; index < line.length; index++) {
      const character = line[index];
      if (quote) {
        if (quote === '"' && escaped) escaped = false;
        else if (quote === '"' && character === '\\') escaped = true;
        else if (character === quote) {
          if (quote === "'" && line[index + 1] === "'") index++;
          else quote = '';
        }
      } else if (
        character === '#' &&
        (index === 0 || /\s/.test(line[index - 1]))
      )
        break;
      else if (character === '"' || character === "'") quote = character;
      else if (character === '[' || character === '{') {
        if (++flow + indents.length > 100) return false;
      } else if (character === ']' || character === '}')
        flow = Math.max(0, flow - 1);
    }
  }
  return true;
}

// Deterministic JSON representation independent of object key insertion order
// and explicit `undefined` properties (matching JSON.stringify semantics).
export function canonicalJson(value: unknown): string {
  const normalize = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(normalize);
    if (item !== null && typeof item === 'object') {
      return Object.fromEntries(
        Object.entries(item)
          .filter(([, entry]) => entry !== undefined)
          .sort(([a], [b]) => compareLexicalText(a, b))
          .map(([key, entry]) => [key, normalize(entry)]),
      );
    }
    return item;
  };
  return JSON.stringify(normalize(value));
}

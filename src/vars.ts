const PLACEHOLDER = /\{\{\s*([A-Za-z_][A-Za-z0-9_.]*)\s*\}\}/g;

export function render<T>(value: T, vars: Record<string, unknown>): T {
  if (typeof value === 'string') return renderText(value, vars) as T;
  if (Array.isArray(value)) return value.map((v) => render(v, vars)) as T;
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = render(v, vars);
    return out as T;
  }
  return value;
}

function renderText(text: string, vars: Record<string, unknown>): unknown {
  // A text that is one placeholder and nothing else keeps the saved value's type, so a snippet gets a number or an object.
  const whole = /^\{\{\s*([A-Za-z_][A-Za-z0-9_.]*)\s*\}\}$/.exec(text);
  if (whole) return lookup(whole[1], vars);
  for (const [whole, inner] of text.matchAll(/\{\{(.*?)\}\}/g)) {
    if (!/^\s*[A-Za-z_][A-Za-z0-9_.]*\s*$/.test(inner)) {
      throw new Error(`"${whole}" is not a saved name; use letters, digits, underscores and dots`);
    }
  }
  return text.replace(PLACEHOLDER, (_, path: string) => {
    const v = lookup(path, vars);
    return typeof v === 'object' ? JSON.stringify(v) : String(v);
  });
}

function lookup(path: string, vars: Record<string, unknown>): unknown {
  let current: unknown = vars;
  for (const part of path.split('.')) {
    if (current === null || typeof current !== 'object' || !(part in (current as object))) {
      if (path.startsWith('env.')) throw new Error(`the environment has no ${path.slice(4)}; set it in the terminal before the run`);
      throw new Error(`no earlier step saved "${path}"`);
    }
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

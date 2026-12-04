export interface ExtractionError {
  line: number;
  message: string;
}

export interface ExtractedValue {
  line: number;
  value: unknown;
  display: string;
}

export interface ExtractionResult {
  path: string;
  output: string;
  total: number;
  success: number;
  errors: ExtractionError[];
  values: ExtractedValue[];
}

interface PathToken {
  type: "key" | "index" | "wildcard" | "deep";
  value?: string | number;
}

function displayValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined) return "";
  return JSON.stringify(value) ?? String(value);
}

function parsePaths(paths: string | string[]): string[] {
  const raw = Array.isArray(paths) ? paths : paths.split(/[\n,，]/);
  return [...new Set(raw.map((path) => path.trim()).filter(Boolean))];
}

function parsePath(path: string): PathToken[] | null {
  const trimmed = path.trim();
  const normalized = trimmed.startsWith("$..")
    ? trimmed.slice(1)
    : trimmed.replace(/^\$\.?/, "");
  if (!normalized) return [];

  const tokens: PathToken[] = [];
  let position = 0;
  while (position < normalized.length) {
    if (normalized.startsWith("..", position)) {
      const match = /^\.\.([\w$-]+)/.exec(normalized.slice(position));
      if (!match) return null;
      tokens.push({ type: "deep", value: match[1] });
      position += match[0].length;
    } else if (normalized[position] === ".") {
      position += 1;
    } else if (normalized.startsWith("[]", position)) {
      tokens.push({ type: "wildcard" });
      position += 2;
    } else if (normalized[position] === "[") {
      const match = /^\[(?:(\d+)|\*|"([^"]+)"|'([^']+)')\]/.exec(
        normalized.slice(position),
      );
      if (!match) return null;
      tokens.push(
        match[1]
          ? { type: "index", value: Number(match[1]) }
          : match[2] || match[3]
            ? { type: "key", value: match[2] ?? match[3] }
            : { type: "wildcard" },
      );
      position += match[0].length;
    } else {
      const match = /^[\w$-]+/.exec(normalized.slice(position));
      if (!match) return null;
      tokens.push({ type: "key", value: match[0] });
      position += match[0].length;
    }
  }
  return tokens;
}

function deepValues(value: unknown, key: string): unknown[] {
  if (!value || typeof value !== "object") return [];
  const record = value as Record<string, unknown>;
  const found = Object.prototype.hasOwnProperty.call(record, key)
    ? [record[key]]
    : [];
  return [
    ...found,
    ...Object.values(record).flatMap((child) => deepValues(child, key)),
  ];
}

function evaluatePath(value: unknown, tokens: PathToken[]): unknown[] {
  return tokens.reduce<unknown[]>((current, token) => {
    if (token.type === "deep") {
      return current.flatMap((item) => deepValues(item, String(token.value)));
    }
    return current.flatMap((item) => {
      if (token.type === "wildcard") {
        return Array.isArray(item)
          ? item
          : item && typeof item === "object"
            ? Object.values(item)
            : [];
      }
      if (token.type === "index") {
        return Array.isArray(item) && item[token.value as number] !== undefined
          ? [item[token.value as number]]
          : [];
      }
      return item && typeof item === "object" &&
        Object.prototype.hasOwnProperty.call(item, String(token.value))
        ? [(item as Record<string, unknown>)[String(token.value)]]
        : [];
    });
  }, [value]);
}

function levenshtein(left: string, right: string): number {
  const previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let row = 1; row <= left.length; row += 1) {
    const current = [row];
    for (let column = 1; column <= right.length; column += 1) {
      current[column] = Math.min(
        current[column - 1] + 1,
        previous[column] + 1,
        previous[column - 1] + (left[row - 1] === right[row - 1] ? 0 : 1),
      );
    }
    previous.splice(0, previous.length, ...current);
  }
  return previous[right.length];
}

function availablePaths(value: unknown, prefix = "$"): string[] {
  if (!value || typeof value !== "object") return [];
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => availablePaths(item, `${prefix}[${index}]`));
  }
  return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) => {
    const path = `${prefix}.${key}`;
    return [path, ...availablePaths(child, path)];
  });
}

function nearestPath(value: unknown, target: string): string | null {
  const paths = availablePaths(value);
  if (!paths.length) return null;
  const normalizedTarget = target.replace(/^\$\.?/, "");
  const nearest = paths.reduce((best, path) =>
    levenshtein(path.replace(/^\$\.?/, ""), normalizedTarget) <
    levenshtein(best.replace(/^\$\.?/, ""), normalizedTarget)
      ? path
      : best,
  );
  return levenshtein(nearest.replace(/^\$\.?/, ""), normalizedTarget) <=
    Math.max(3, Math.ceil(normalizedTarget.length * 0.55))
    ? nearest
    : null;
}

function extractOne(source: string, path: string): ExtractionResult {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const tokens = parsePath(path);
  const errors: ExtractionError[] = [];
  const values: ExtractedValue[] = [];
  const output: string[] = [];

  if (tokens === null) {
    return {
      path,
      output: "",
      total: lines.length,
      success: 0,
      values,
      errors: [{ line: 0, message: "路径语法无效，请检查点号、方括号或通配符" }],
    };
  }

  lines.forEach((rawLine, index) => {
    const line = rawLine.trim();
    const lineNumber = index + 1;
    if (!line) {
      errors.push({ line: lineNumber, message: "空行，已跳过" });
      output.push("");
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (error) {
      const detail = error instanceof Error ? error.message : "无法解析";
      errors.push({ line: lineNumber, message: `JSON 格式错误：${detail}` });
      output.push("");
      return;
    }
    const found = evaluatePath(parsed, tokens);
    if (!found.length) {
      const suggestion = nearestPath(parsed, path);
      errors.push({
        line: lineNumber,
        message: suggestion ? `未找到路径“${path}”，你是否想要“${suggestion}”？` : `未找到路径“${path}”`,
      });
      output.push("");
      return;
    }
    const display = found.length === 1 ? displayValue(found[0]) : JSON.stringify(found);
    values.push({ line: lineNumber, value: found.length === 1 ? found[0] : found, display });
    output.push(display);
  });

  return { path, output: output.join("\n"), total: lines.length, success: values.length, errors, values };
}

/** Extract one or more JSON paths from JSON Lines text. Paths may be comma/newline-separated. */
export function extractJsonValues(source: string, paths: string | string[]): ExtractionResult[] {
  return parsePaths(paths).map((path) => extractOne(source, path));
}

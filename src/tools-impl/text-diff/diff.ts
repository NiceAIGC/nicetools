export interface DiffOptions {
  ignoreWhitespace: boolean;
  ignoreCase: boolean;
}

export interface DiffOp {
  type: "equal" | "delete" | "insert";
  aIndex?: number;
  bIndex?: number;
}

export interface HighlightPart {
  text: string;
  changed: boolean;
}

export interface DiffRow {
  type: "equal" | "modify" | "delete" | "insert";
  leftNo?: number;
  rightNo?: number;
  left?: string;
  right?: string;
  leftParts?: HighlightPart[];
  rightParts?: HighlightPart[];
}

export interface DiffResult {
  rows: DiffRow[];
  additions: number;
  deletions: number;
  unchanged: number;
  identical: boolean;
  totalLines: number;
}

const LINE_DIFF_CELL_LIMIT = 1_000_000;
const TOKEN_DIFF_CELL_LIMIT = 200_000;

function diffSequence<T>(
  a: T[],
  b: T[],
  equals: (left: T, right: T) => boolean,
): DiffOp[] {
  const n = a.length;
  const m = b.length;
  if (n === 0) return b.map((_, index) => ({ type: "insert" as const, bIndex: index }));
  if (m === 0) return a.map((_, index) => ({ type: "delete" as const, aIndex: index }));

  const max = n + m;
  let v = new Map<number, number>();
  v.set(1, 0);
  const trace: Map<number, number>[] = [];
  let foundD = -1;

  for (let d = 0; d <= max && foundD < 0; d++) {
    trace.push(new Map(v));
    for (let k = -d; k <= d; k += 2) {
      const prev = v.get(k - 1) ?? -Infinity;
      const next = v.get(k + 1) ?? -Infinity;
      const down = k === -d || (k !== d && prev < next);
      let x = down ? (next === -Infinity ? 0 : next) : (prev === -Infinity ? 0 : prev) + 1;
      let y = x - k;
      while (x < n && y < m && x >= 0 && y >= 0 && equals(a[x], b[y])) {
        x += 1;
        y += 1;
      }
      v.set(k, x);
      if (x >= n && y >= m) {
        foundD = d;
        break;
      }
    }
  }

  const ops: DiffOp[] = [];
  let x = n;
  let y = m;
  for (let d = foundD; d >= 0; d--) {
    const previousV = trace[d];
    const k = x - y;
    const prev = previousV.get(k - 1) ?? -Infinity;
    const next = previousV.get(k + 1) ?? -Infinity;
    const down = k === -d || (k !== d && prev < next);
    const prevK = down ? k + 1 : k - 1;
    const prevX = previousV.get(prevK) ?? 0;
    const prevY = prevX - prevK;

    while (x > prevX && y > prevY && x > 0 && y > 0) {
      x -= 1;
      y -= 1;
      ops.push({ type: "equal", aIndex: x, bIndex: y });
    }
    if (d > 0) {
      if (x === prevX) {
        y -= 1;
        ops.push({ type: "insert", bIndex: y });
      } else {
        x -= 1;
        ops.push({ type: "delete", aIndex: x });
      }
    }
  }
  ops.reverse();
  return ops;
}

function diffWithFallback<T>(
  a: T[],
  b: T[],
  equals: (left: T, right: T) => boolean,
  maxCells: number,
): DiffOp[] {
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && equals(a[prefix], b[prefix])) prefix += 1;
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    equals(a[a.length - 1 - suffix], b[b.length - 1 - suffix])
  ) {
    suffix += 1;
  }
  const aMid = a.slice(prefix, a.length - suffix);
  const bMid = b.slice(prefix, b.length - suffix);
  const ops: DiffOp[] = [];
  for (let index = 0; index < prefix; index += 1) {
    ops.push({ type: "equal", aIndex: index, bIndex: index });
  }
  if (aMid.length * bMid.length > maxCells) {
    for (let index = 0; index < aMid.length; index += 1) {
      ops.push({ type: "delete", aIndex: prefix + index });
    }
    for (let index = 0; index < bMid.length; index += 1) {
      ops.push({ type: "insert", bIndex: prefix + index });
    }
  } else {
    const middle = diffSequence(aMid, bMid, equals);
    for (const op of middle) {
      ops.push({
        type: op.type,
        aIndex: op.aIndex === undefined ? undefined : op.aIndex + prefix,
        bIndex: op.bIndex === undefined ? undefined : op.bIndex + prefix,
      });
    }
  }
  const aSuffixStart = a.length - suffix;
  const bSuffixStart = b.length - suffix;
  for (let index = 0; index < suffix; index += 1) {
    ops.push({
      type: "equal",
      aIndex: aSuffixStart + index,
      bIndex: bSuffixStart + index,
    });
  }
  return ops;
}

function toLines(text: string): string[] {
  if (!text) return [];
  const normalized = text.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function lineKey(line: string, options: DiffOptions): string {
  let next = options.ignoreWhitespace ? line.replace(/\s+/g, " ").trim() : line;
  if (options.ignoreCase) next = next.toLowerCase();
  return next;
}

function tokenizeLine(line: string): string[] {
  return (
    line.match(/(\s+|[\u4e00-\u9fff]|[A-Za-z0-9_]+|[^\sA-Za-z0-9_\u4e00-\u9fff])/g) ??
    (line ? [line] : [])
  );
}

function mergeParts(parts: HighlightPart[]): HighlightPart[] {
  const merged: HighlightPart[] = [];
  for (const part of parts) {
    if (!part.text) continue;
    const last = merged[merged.length - 1];
    if (last && last.changed === part.changed) last.text += part.text;
    else merged.push({ ...part });
  }
  return merged;
}

function highlightPair(left: string, right: string): {
  leftParts: HighlightPart[];
  rightParts: HighlightPart[];
} {
  const leftTokens = tokenizeLine(left);
  const rightTokens = tokenizeLine(right);
  const ops = diffWithFallback(
    leftTokens,
    rightTokens,
    (a, b) => a === b,
    TOKEN_DIFF_CELL_LIMIT,
  );
  const leftRaw: HighlightPart[] = [];
  const rightRaw: HighlightPart[] = [];
  for (const op of ops) {
    if (op.type === "equal" && op.aIndex !== undefined && op.bIndex !== undefined) {
      leftRaw.push({ text: leftTokens[op.aIndex] ?? "", changed: false });
      rightRaw.push({ text: rightTokens[op.bIndex] ?? "", changed: false });
    } else if (op.type === "delete" && op.aIndex !== undefined) {
      leftRaw.push({ text: leftTokens[op.aIndex] ?? "", changed: true });
    } else if (op.type === "insert" && op.bIndex !== undefined) {
      rightRaw.push({ text: rightTokens[op.bIndex] ?? "", changed: true });
    }
  }
  return { leftParts: mergeParts(leftRaw), rightParts: mergeParts(rightRaw) };
}

export function computeDiff(
  leftText: string,
  rightText: string,
  options: DiffOptions,
): DiffResult {
  const leftLines = toLines(leftText);
  const rightLines = toLines(rightText);
  const ops = diffWithFallback(
    leftLines,
    rightLines,
    (a, b) => lineKey(a, options) === lineKey(b, options),
    LINE_DIFF_CELL_LIMIT,
  );

  const rows: DiffRow[] = [];
  let additions = 0;
  let deletions = 0;
  let unchanged = 0;
  let index = 0;

  while (index < ops.length) {
    const op = ops[index];
    if (op.type === "equal") {
      if (op.aIndex !== undefined && op.bIndex !== undefined) {
        rows.push({
          type: "equal",
          leftNo: op.aIndex + 1,
          rightNo: op.bIndex + 1,
          left: leftLines[op.aIndex],
          right: rightLines[op.bIndex],
        });
        unchanged += 1;
      }
      index += 1;
      continue;
    }

    const deletes: DiffOp[] = [];
    const inserts: DiffOp[] = [];
    while (index < ops.length && ops[index].type !== "equal") {
      const current = ops[index];
      if (current.type === "delete") deletes.push(current);
      else if (current.type === "insert") inserts.push(current);
      index += 1;
    }
    additions += inserts.length;
    deletions += deletes.length;

    const blockSize = Math.max(deletes.length, inserts.length);
    for (let offset = 0; offset < blockSize; offset += 1) {
      const deletion = deletes[offset];
      const insertion = inserts[offset];
      if (deletion && insertion && deletion.aIndex !== undefined && insertion.bIndex !== undefined) {
        const left = leftLines[deletion.aIndex];
        const right = rightLines[insertion.bIndex];
        const highlights = highlightPair(left, right);
        rows.push({
          type: "modify",
          leftNo: deletion.aIndex + 1,
          rightNo: insertion.bIndex + 1,
          left,
          right,
          leftParts: highlights.leftParts,
          rightParts: highlights.rightParts,
        });
      } else if (deletion && deletion.aIndex !== undefined) {
        rows.push({
          type: "delete",
          leftNo: deletion.aIndex + 1,
          left: leftLines[deletion.aIndex],
        });
      } else if (insertion && insertion.bIndex !== undefined) {
        rows.push({
          type: "insert",
          rightNo: insertion.bIndex + 1,
          right: rightLines[insertion.bIndex],
        });
      }
    }
  }

  return {
    rows,
    additions,
    deletions,
    unchanged,
    identical: additions === 0 && deletions === 0,
    totalLines: Math.max(leftLines.length, rightLines.length),
  };
}

export function diffRowsToText(rows: DiffRow[]): string {
  const lines: string[] = [];
  for (const row of rows) {
    if (row.type === "equal") lines.push(`  ${row.left ?? ""}`);
    else if (row.type === "delete") lines.push(`- ${row.left ?? ""}`);
    else if (row.type === "insert") lines.push(`+ ${row.right ?? ""}`);
    else {
      lines.push(`- ${row.left ?? ""}`);
      lines.push(`+ ${row.right ?? ""}`);
    }
  }
  return lines.join("\n");
}

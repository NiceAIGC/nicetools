export type MaskMode = "batch" | "mixed";
export type BatchType = "phone" | "idcard" | "name" | "email" | "bankcard";
export type MixedRule = "phone" | "idcard" | "email" | "bankcard";
export type MaskKey = BatchType;

export interface MaskOptions {
  mode: MaskMode;
  batchType: BatchType;
  rules: Record<MixedRule, boolean>;
}

export interface MaskResult {
  output: string;
  counts: Record<MaskKey, number>;
  total: number;
  changedLines: number;
  totalLines: number;
}

export const BATCH_TYPES: { key: BatchType; label: string; example: string }[] = [
  { key: "phone", label: "手机号码", example: "13800138000 → 138****8000" },
  { key: "idcard", label: "身份证号", example: "11010519491231002X → 110105********002X" },
  { key: "name", label: "真实姓名", example: "张三丰 → 张*丰，张三 → 张*" },
  { key: "email", label: "邮箱地址", example: "zhangsan@example.com → z***n@example.com" },
  { key: "bankcard", label: "银行卡号", example: "6222021234567890123 → 6222***********0123" },
];

export const MIXED_RULES: { key: MixedRule; label: string; example: string }[] = [
  { key: "phone", label: "手机号码", example: "138****8000" },
  { key: "idcard", label: "身份证号", example: "110105********002X" },
  { key: "email", label: "邮箱地址", example: "z***n@example.com" },
  { key: "bankcard", label: "银行卡号", example: "6222***********0123" },
];

export function emptyCounts(): Record<MaskKey, number> {
  return { phone: 0, idcard: 0, name: 0, email: 0, bankcard: 0 };
}

function maskEmailLocal(local: string): string {
  const chars = Array.from(local);
  if (chars.length <= 1) return "*";
  if (chars.length === 2) return `${chars[0]}*`;
  return `${chars[0]}***${chars[chars.length - 1]}`;
}

function maskNameToken(token: string): string {
  const chars = Array.from(token);
  if (chars.length <= 1) return "*";
  if (chars.length === 2) return `${chars[0]}*`;
  return `${chars[0]}${"*".repeat(chars.length - 2)}${chars[chars.length - 1]}`;
}

function maskNameLine(line: string): { line: string; count: number } {
  const match = /^(\s*)(.*?)(\s*)$/.exec(line);
  if (!match || !match[2]) return { line, count: 0 };
  const core = match[2];
  let count = 0;
  const masked = core
    .split(/(\s+)/)
    .map((part) => {
      if (!part || /^\s+$/.test(part)) return part;
      count += 1;
      return maskNameToken(part);
    })
    .join("");
  return { line: `${match[1]}${masked}${match[3]}`, count };
}

export function maskPhones(text: string): { text: string; count: number } {
  let count = 0;
  const output = text.replace(
    /(?<!\d)(\+?86[-\s]?)?(1[3-9]\d)\d{4}(\d{4})(?!\d)/g,
    (_match: string, country: string | undefined, prefix: string, suffix: string) => {
      count += 1;
      return `${country ?? ""}${prefix}****${suffix}`;
    },
  );
  return { text: output, count };
}

export function maskIdCards(text: string): { text: string; count: number } {
  let count = 0;
  const output = text.replace(
    /(?<![0-9A-Za-z])(\d{6})\d{8}(\d{3}[\dXx])(?![0-9A-Za-z])/g,
    (_match: string, prefix: string, suffix: string) => {
      count += 1;
      return `${prefix}********${suffix}`;
    },
  );
  return { text: output, count };
}

export function maskEmails(text: string): { text: string; count: number } {
  let count = 0;
  const output = text.replace(
    /([A-Za-z0-9._%+-]+)@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g,
    (_match: string, local: string, domain: string) => {
      count += 1;
      return `${maskEmailLocal(local)}@${domain}`;
    },
  );
  return { text: output, count };
}

export function maskBankCards(text: string): { text: string; count: number } {
  let count = 0;
  const output = text.replace(
    /(?<!\d)(\d{4})(\d{8,11})(\d{4})(?!\d)/g,
    (_match: string, prefix: string, middle: string, suffix: string) => {
      count += 1;
      return `${prefix}${"*".repeat(middle.length)}${suffix}`;
    },
  );
  return { text: output, count };
}

export function maskBatchLine(
  line: string,
  type: BatchType,
): { line: string; count: number } {
  switch (type) {
    case "phone": {
      const result = maskPhones(line);
      return { line: result.text, count: result.count };
    }
    case "idcard": {
      const result = maskIdCards(line);
      return { line: result.text, count: result.count };
    }
    case "email": {
      const result = maskEmails(line);
      return { line: result.text, count: result.count };
    }
    case "bankcard": {
      const result = maskBankCards(line);
      return { line: result.text, count: result.count };
    }
    case "name":
      return maskNameLine(line);
  }
}

export function maskText(text: string, options: MaskOptions): MaskResult {
  const counts = emptyCounts();
  if (!text) {
    return { output: "", counts, total: 0, changedLines: 0, totalLines: 0 };
  }
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const originalLines = text.split(/\r?\n/);
  if (options.mode === "batch") {
    let count = 0;
    let changedLines = 0;
    const outputLines = originalLines.map((line) => {
      const result = maskBatchLine(line, options.batchType);
      count += result.count;
      if (result.line !== line) changedLines += 1;
      return result.line;
    });
    counts[options.batchType] = count;
    return {
      output: outputLines.join(newline),
      counts,
      total: count,
      changedLines,
      totalLines: originalLines.length,
    };
  }

  let output = text;
  if (options.rules.idcard) {
    const result = maskIdCards(output);
    output = result.text;
    counts.idcard = result.count;
  }
  if (options.rules.email) {
    const result = maskEmails(output);
    output = result.text;
    counts.email = result.count;
  }
  if (options.rules.phone) {
    const result = maskPhones(output);
    output = result.text;
    counts.phone = result.count;
  }
  if (options.rules.bankcard) {
    const result = maskBankCards(output);
    output = result.text;
    counts.bankcard = result.count;
  }
  const outputLines = output.split(/\r?\n/);
  const changedLines = outputLines.reduce(
    (total, line, index) => total + (line !== originalLines[index] ? 1 : 0),
    0,
  );
  return {
    output,
    counts,
    total: counts.idcard + counts.email + counts.phone + counts.bankcard,
    changedLines,
    totalLines: originalLines.length,
  };
}

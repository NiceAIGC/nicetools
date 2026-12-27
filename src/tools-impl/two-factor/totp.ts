export type OtpType = "totp" | "hotp";
export type OtpAlgorithm = "SHA1" | "SHA256" | "SHA512";
export type OtpDigits = 6 | 8;

export interface OtpConfig {
  label: string;
  issuer: string;
  secret: string;
  type: OtpType;
  algorithm: OtpAlgorithm;
  digits: OtpDigits;
  period: number;
  counter: number;
}

export interface OtpEntry extends OtpConfig {
  id: string;
}

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const ALGORITHMS: OtpAlgorithm[] = ["SHA1", "SHA256", "SHA512"];

export function normalizeSecret(input: string): string {
  return input.toUpperCase().replace(/[\s-]+/g, "").replace(/=+$/g, "");
}

export function decodeBase32(secret: string): Uint8Array {
  const normalized = normalizeSecret(secret);
  if (!normalized) throw new Error("请输入 Base32 密钥");
  if (!/^[A-Z2-7]+$/.test(normalized)) {
    throw new Error("密钥只能包含 Base32 字符 A–Z、2–7（可含空格、连字符和末尾 =）");
  }
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const char of normalized) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index < 0) throw new Error("密钥包含无效的 Base32 字符");
    buffer = (buffer << 5) | index;
    bits += 5;
    while (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >>> bits) & 0xff);
      if (bits > 0) buffer &= (1 << bits) - 1;
      else buffer = 0;
    }
  }
  if (bytes.length === 0) throw new Error("密钥长度不足");
  return new Uint8Array(bytes);
}

export function encodeBase32(bytes: Uint8Array): string {
  let buffer = 0;
  let bits = 0;
  let out = "";
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += BASE32_ALPHABET[(buffer >>> bits) & 31];
      if (bits > 0) buffer &= (1 << bits) - 1;
      else buffer = 0;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(buffer << (5 - bits)) & 31];
  return out;
}

export function generateRandomSecret(byteLength = 20): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return encodeBase32(bytes);
}

function parseInteger(value: string | null, fallback: number, min: number, max: number, field: string): number {
  if (value === null || value.trim() === "") return fallback;
  if (!/^\d+$/.test(value.trim())) throw new Error(`${field}必须是整数`);
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < min || number > max) {
    throw new Error(`${field}超出范围（${min}–${max}）`);
  }
  return number;
}

export function parseOtpAuthUri(uri: string): OtpConfig {
  let url: URL;
  try {
    url = new URL(uri.trim());
  } catch {
    throw new Error("otpauth:// 链接格式不正确");
  }
  if (url.protocol.toLowerCase() !== "otpauth:") {
    throw new Error("链接必须以 otpauth:// 开头");
  }
  const type = url.hostname.toLowerCase();
  if (type !== "totp" && type !== "hotp") {
    throw new Error("仅支持 totp 或 hotp 类型的 otpauth:// 链接");
  }
  const params = url.searchParams;
  const secret = normalizeSecret(params.get("secret") ?? "");
  if (!secret) throw new Error("链接缺少 secret 参数");
  decodeBase32(secret);

  const algorithmRaw = (params.get("algorithm") ?? "SHA1").trim().toUpperCase().replace(/[-_]/g, "");
  if (!ALGORITHMS.includes(algorithmRaw as OtpAlgorithm)) {
    throw new Error(`不支持的算法：${params.get("algorithm") || "未知"}`);
  }
  const algorithm = algorithmRaw as OtpAlgorithm;

  const digitsRaw = params.get("digits") ?? "6";
  if (digitsRaw !== "6" && digitsRaw !== "8") {
    throw new Error("digits 仅支持 6 或 8");
  }
  const period = parseInteger(params.get("period"), 30, 1, 3600, "周期");
  const counter = parseInteger(params.get("counter"), 0, 0, Number.MAX_SAFE_INTEGER, "计数器");

  let pathLabel = url.pathname.replace(/^\/+/, "");
  try {
    pathLabel = decodeURIComponent(pathLabel);
  } catch {
    // 保留原值，避免个别未编码链接直接报错。
  }
  const colon = pathLabel.indexOf(":");
  const pathIssuer = colon >= 0 ? pathLabel.slice(0, colon).trim() : "";
  const account = colon >= 0 ? pathLabel.slice(colon + 1).trim() : pathLabel.trim();
  const issuer = (params.get("issuer") ?? pathIssuer).trim();
  const label = account || issuer || "未命名账户";

  return {
    label,
    issuer,
    secret,
    type,
    algorithm,
    digits: Number(digitsRaw) as OtpDigits,
    period,
    counter: type === "hotp" ? counter : 0,
  };
}

export function parseOtpInput(
  input: string,
  fallback: Omit<OtpConfig, "secret">,
): { config: OtpConfig; isUri: boolean } {
  const trimmed = input.trim();
  if (!trimmed) throw new Error("");
  if (/^otpauth:\/\//i.test(trimmed)) {
    return { config: parseOtpAuthUri(trimmed), isUri: true };
  }
  const secret = normalizeSecret(trimmed);
  decodeBase32(secret);
  return {
    isUri: false,
    config: {
      ...fallback,
      secret,
      label: fallback.label.trim() || "快速验证码",
      issuer: fallback.issuer.trim(),
      counter: fallback.type === "hotp" ? fallback.counter : 0,
    },
  };
}

export async function generateHotp(
  secret: string | Uint8Array,
  counter: number,
  digits: OtpDigits,
  algorithm: OtpAlgorithm,
): Promise<string> {
  if (!Number.isSafeInteger(counter) || counter < 0) {
    throw new Error("HOTP 计数器无效");
  }
  if (!globalThis.crypto?.subtle) {
    throw new Error("当前环境不支持 Web Crypto，请使用 HTTPS 或 localhost 打开");
  }
  const keyBytes = typeof secret === "string" ? decodeBase32(secret) : secret;
  const keyBuffer = new ArrayBuffer(keyBytes.byteLength);
  new Uint8Array(keyBuffer).set(keyBytes);
  const hashName = algorithm === "SHA1" ? "SHA-1" : algorithm === "SHA256" ? "SHA-256" : "SHA-512";
  const key = await crypto.subtle.importKey(
    "raw",
    keyBuffer,
    { name: "HMAC", hash: hashName },
    false,
    ["sign"],
  );
  const message = new Uint8Array(8);
  const view = new DataView(message.buffer);
  const high = Math.floor(counter / 0x100000000);
  view.setUint32(0, high >>> 0);
  view.setUint32(4, counter >>> 0);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, message));
  const offset = signature[signature.length - 1] & 0x0f;
  const binary =
    ((signature[offset] & 0x7f) << 24) |
    ((signature[offset + 1] & 0xff) << 16) |
    ((signature[offset + 2] & 0xff) << 8) |
    (signature[offset + 3] & 0xff);
  const code = binary % 10 ** digits;
  return String(code).padStart(digits, "0");
}

export async function generateTotp(
  secret: string | Uint8Array,
  period: number,
  digits: OtpDigits,
  algorithm: OtpAlgorithm,
  timestamp = Date.now(),
): Promise<string> {
  if (!Number.isSafeInteger(period) || period < 1) throw new Error("TOTP 周期无效");
  const counter = Math.floor(timestamp / 1000 / period);
  return generateHotp(secret, counter, digits, algorithm);
}

export function totpRemaining(period: number, nowMs: number): { counter: number; remaining: number; progress: number } {
  const nowSeconds = Math.floor(nowMs / 1000);
  const counter = Math.floor(nowSeconds / period);
  const elapsed = (nowSeconds % period) + (nowMs % 1000) / 1000;
  const remaining = Math.max(0, period - elapsed);
  return { counter, remaining, progress: Math.max(0, Math.min(100, (remaining / period) * 100)) };
}

export function formatOtpCode(code: string): string {
  if (code.length === 6) return `${code.slice(0, 3)} ${code.slice(3)}`;
  if (code.length === 8) return `${code.slice(0, 4)} ${code.slice(4)}`;
  return code;
}

export function algorithmLabel(algorithm: OtpAlgorithm): string {
  return algorithm === "SHA1" ? "SHA-1" : algorithm === "SHA256" ? "SHA-256" : "SHA-512";
}

export function makeEntryId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function coerceEntry(value: unknown): OtpEntry | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const rawType = typeof raw.type === "string" ? raw.type.toLowerCase() : "";
  const type = rawType === "hotp" ? "hotp" : rawType === "totp" ? "totp" : null;
  const rawAlgorithm =
    typeof raw.algorithm === "string"
      ? raw.algorithm.trim().toUpperCase().replace(/[-_]/g, "")
      : "";
  const algorithm = ALGORITHMS.includes(rawAlgorithm as OtpAlgorithm)
    ? (rawAlgorithm as OtpAlgorithm)
    : null;
  const digitsNumber = Number(raw.digits);
  const digits = digitsNumber === 6 || digitsNumber === 8 ? (digitsNumber as OtpDigits) : null;
  const periodNumber = raw.period === undefined ? 30 : Number(raw.period);
  const counterNumber = raw.counter === undefined ? 0 : Number(raw.counter);
  if (!type || !algorithm || !digits) return null;
  if (!Number.isSafeInteger(periodNumber) || periodNumber < 1 || periodNumber > 3600) return null;
  if (!Number.isSafeInteger(counterNumber) || counterNumber < 0) return null;
  const secretRaw = typeof raw.secret === "string" ? raw.secret : "";
  const secret = normalizeSecret(secretRaw);
  try {
    decodeBase32(secret);
  } catch {
    return null;
  }
  const label = typeof raw.label === "string" ? raw.label.trim() : "";
  const issuer = typeof raw.issuer === "string" ? raw.issuer.trim() : "";
  return {
    id: typeof raw.id === "string" && raw.id.trim() ? raw.id : makeEntryId(),
    label: label || issuer || "未命名账户",
    issuer,
    secret,
    type,
    algorithm,
    digits,
    period: periodNumber,
    counter: type === "hotp" ? counterNumber : 0,
  };
}

export function entryKey(entry: OtpConfig): string {
  return [entry.secret, entry.type, entry.algorithm, entry.digits, entry.type === "totp" ? entry.period : entry.counter].join("|");
}

export type ObfuscationPreset = "light" | "standard" | "strong";

export interface ObfuscationOptions {
  preset: ObfuscationPreset;
  allowedDomains?: string[];
  redirectUrl?: string;
}

export interface ObfuscationResult {
  code: string;
  inputBytes: number;
  outputBytes: number;
  keyLength: number;
  chunks: number;
}

const encoder = new TextEncoder();

function jsString(value: string): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function makeIdentifier(prefix = "_0x"): string {
  const bytes = new Uint8Array(3);
  crypto.getRandomValues(bytes);
  return `${prefix}${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

function randomKey(length: number): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join("");
}

function xorBytes(bytes: Uint8Array, key: Uint8Array): Uint8Array {
  const output = new Uint8Array(bytes.length);
  for (let index = 0; index < bytes.length; index += 1) {
    output[index] = bytes[index] ^ key[index % key.length];
  }
  return output;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    const chunk = bytes.subarray(index, index + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function fnv1a(bytes: Uint8Array): number {
  let hash = 0x811c9dc5;
  for (const byte of bytes) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

function splitChunks(value: string, size = 64): string[] {
  const chunks: string[] = [];
  for (let index = 0; index < value.length; index += size) {
    chunks.push(value.slice(index, index + size));
  }
  return chunks.length > 0 ? chunks : [""];
}

export function parseAllowedDomains(input: string): {
  domains: string[];
  invalid: string[];
} {
  const tokens = input
    .split(/[\s,;]+/)
    .map((token) => token.trim().toLowerCase())
    .filter(Boolean);
  const domains: string[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  for (const token of tokens) {
    const valid =
      token === "localhost" ||
      /^(\*\.)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/.test(
        token,
      );
    if (!valid) {
      invalid.push(token);
      continue;
    }
    if (!seen.has(token)) {
      seen.add(token);
      domains.push(token);
    }
  }
  return { domains, invalid };
}

function normalizeRedirect(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (!/^(https?:\/\/[^\s]+|\/(?!\/)[^\s]*)$/i.test(trimmed)) {
    throw new Error("非白名单跳转地址必须以 http(s):// 或单个 / 开头");
  }
  return trimmed;
}

function buildDomainGuard(domains: string[], redirectUrl: string): string {
  if (domains.length === 0) return "";
  const list = domains.map((domain) => jsString(domain)).join(",");
  const redirect = redirectUrl ? `location.replace(${jsString(redirectUrl)});` : "";
  return `var _gd=[${list}],_gh=location.hostname.toLowerCase(),_go=false;for(var _gi=0;_gi<_gd.length;_gi++){var _gp=_gd[_gi];if(_gp.indexOf("*.")===0){var _gs=_gp.slice(2);if(_gh===_gs||_gh.slice(-_gs.length-1)==="."+_gs)_go=true;}else if(_gh===_gp)_go=true;if(_go)break;}if(!_go){${redirect}return;}`;
}

export function obfuscateJavaScript(
  source: string,
  options: ObfuscationOptions,
): ObfuscationResult {
  if (!source.trim()) throw new Error("请输入需要混淆加密的 JS 代码");
  const sourceBytes = encoder.encode(source);
  const domains = options.allowedDomains ?? [];
  const redirectUrl = normalizeRedirect(options.redirectUrl ?? "");
  const guard = buildDomainGuard(domains, redirectUrl);

  if (options.preset === "light") {
    const payloadVar = makeIdentifier();
    const bytesVar = makeIdentifier();
    const code = `(function(){${guard}var ${payloadVar}=${jsString(bytesToBase64(sourceBytes))};var ${bytesVar}=Uint8Array.from(atob(${payloadVar}),function(c){return c.charCodeAt(0)});(0,eval)(new TextDecoder().decode(${bytesVar}));})();\n`;
    return {
      code,
      inputBytes: sourceBytes.length,
      outputBytes: encoder.encode(code).length,
      keyLength: 0,
      chunks: 1,
    };
  }

  const key = randomKey(options.preset === "strong" ? 24 : 12);
  const keyBytes = encoder.encode(key);
  const encrypted = xorBytes(sourceBytes, keyBytes);
  const base64 = bytesToBase64(encrypted);
  const chunks = splitChunks(base64, options.preset === "strong" ? 48 : 64);
  const storedChunks = options.preset === "strong" ? [...chunks].reverse() : chunks;

  const payloadVar = makeIdentifier();
  const bytesVar = makeIdentifier();
  const keyVar = makeIdentifier();
  const indexVar = makeIdentifier();
  const checksumVar = makeIdentifier();
  const keyArray = `[${Array.from(keyBytes).join(",")}]`;
  const chunkArray = `[${storedChunks.map(jsString).join(",")}]`;
  const payloadExpr =
    options.preset === "strong"
      ? `${chunkArray}.reverse().join("")`
      : `${chunkArray}.join("")`;

  if (options.preset === "standard") {
    const code = `(function(){${guard}var ${payloadVar}=${payloadExpr};var ${bytesVar}=Uint8Array.from(atob(${payloadVar}),function(c){return c.charCodeAt(0)});var ${keyVar}=${keyArray};for(var ${indexVar}=0;${indexVar}<${bytesVar}.length;${indexVar}++){${bytesVar}[${indexVar}]^=${keyVar}[${indexVar}%${keyVar}.length];}(0,eval)(new TextDecoder().decode(${bytesVar}));})();\n`;
    return {
      code,
      inputBytes: sourceBytes.length,
      outputBytes: encoder.encode(code).length,
      keyLength: key.length,
      chunks: chunks.length,
    };
  }

  const checksum = fnv1a(sourceBytes);
  const code = `(function(){${guard}var ${payloadVar}=${payloadExpr};var ${bytesVar}=Uint8Array.from(atob(${payloadVar}),function(c){return c.charCodeAt(0)});var ${keyVar}=${keyArray};for(var ${indexVar}=0;${indexVar}<${bytesVar}.length;${indexVar}++){${bytesVar}[${indexVar}]^=${keyVar}[${indexVar}%${keyVar}.length];}var ${checksumVar}=2166136261;for(var ${indexVar}=0;${indexVar}<${bytesVar}.length;${indexVar}++){${checksumVar}^=${bytesVar}[${indexVar}];${checksumVar}=Math.imul(${checksumVar},16777619)>>>0;}if(${checksumVar}!==${checksum})return;(0,eval)(new TextDecoder().decode(${bytesVar}));})();\n`;
  return {
    code,
    inputBytes: sourceBytes.length,
    outputBytes: encoder.encode(code).length,
    keyLength: key.length,
    chunks: chunks.length,
  };
}

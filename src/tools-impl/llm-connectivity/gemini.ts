export function isCredentialName(name: string): boolean {
  return /(?:^key$|auth|(?:api|access)[-_]?key|token|secret|password|cookie|signature)/i.test(name);
}

export function geminiEndpoint(base: string, model: string, stream: boolean): string {
  const id = model.trim().replace(/^models\//, "");
  if (!/^[\w.-]+$/.test(id) || id === "." || id === "..") return "";
  try {
    const url = new URL(base);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return "";
    const prefix = url.pathname.replace(/\/+$/, "")
      .replace(/\/models\/[^/]+:(?:streamGenerateContent|generateContent)$/, "")
      .replace(/\/(?:chat\/completions|messages|models)$/, "")
      .replace(/\/v1beta\/openai$/, "/v1beta")
      .replace(/\/v1(?:beta|alpha)?$/, "");
    url.pathname = `${prefix}/v1beta/models/${id}:${stream ? "streamGenerateContent" : "generateContent"}`;
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) {
      if (isCredentialName(key) || key === "alt") url.searchParams.delete(key);
    }
    if (stream) url.searchParams.set("alt", "sse");
    return url.toString();
  } catch {
    return "";
  }
}

interface Candidate {
  index?: number;
  content?: { parts?: { text?: string; thought?: boolean }[] };
  finishReason?: string;
}

export function geminiCompletion(container: Record<string, unknown>) {
  const candidates: Candidate[] = Array.isArray(container.candidates) ? container.candidates : [];
  const candidate = candidates.find((item) => item?.index === 0) ?? candidates[0];
  const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
  const text = parts.map((part) => typeof part?.text === "string" && part.thought !== true ? part.text : "").join("");
  const finishReason = typeof candidate?.finishReason === "string" ? candidate.finishReason : undefined;
  const feedback = container.promptFeedback as Record<string, unknown> | undefined;
  const error = typeof feedback?.blockReason === "string" ? `Gemini 提示词被拦截（${feedback.blockReason}）` : null;
  return { text, finishReason, error, hasCandidate: !!candidate };
}

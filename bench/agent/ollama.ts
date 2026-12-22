// Minimal client for a local Ollama server (http://127.0.0.1:11434). No network beyond localhost.

export interface ChatMessage { role: string; content: string }
/**
 * json: constrain output to JSON — true for any object, or a JSON schema the reply must match (qwen3:4b only
 * thinks out loud otherwise, even with think:false). num_predict: cap on output tokens.
 */
export interface ChatOptions { temperature?: number; num_ctx?: number; seed?: number; json?: boolean | Record<string, unknown>; num_predict?: number }
export interface ChatResult { text: string; prompt_tokens: number; completion_tokens: number }

export const OLLAMA_URL = process.env.OLLAMA_HOST ? `http://${process.env.OLLAMA_HOST.replace(/^https?:\/\//, "")}` : "http://127.0.0.1:11434";

export async function chat(model: string, messages: ChatMessage[], opts: ChatOptions = {}): Promise<ChatResult> {
  const res = await fetch(`${OLLAMA_URL}/api/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model,
      messages,
      stream: false,
      think: false,
      ...(opts.json ? { format: opts.json === true ? "json" : opts.json } : {}),
      options: { temperature: opts.temperature ?? 0, seed: opts.seed ?? 1, num_ctx: opts.num_ctx ?? 8192, ...(opts.num_predict ? { num_predict: opts.num_predict } : {}) },
    }),
  });
  if (!res.ok) throw new Error(`Ollama ${res.status}: ${await res.text()}`);
  const body = (await res.json()) as { message?: { content?: string }; prompt_eval_count?: number; eval_count?: number };
  return { text: (body.message?.content ?? "").trim(), prompt_tokens: body.prompt_eval_count ?? 0, completion_tokens: body.eval_count ?? 0 };
}

/** The local Ollama version, or undefined if no server answers. */
export async function ollamaVersion(): Promise<string | undefined> {
  try {
    const res = await fetch(`${OLLAMA_URL}/api/version`);
    return res.ok ? ((await res.json()) as { version: string }).version : undefined;
  } catch {
    return undefined;
  }
}

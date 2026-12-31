import { Injectable, Logger } from '@nestjs/common';

export interface LlmGenerateOptions {
  prompt: string;
  system?: string;
  temperature?: number;
  maxTokens?: number;
}

@Injectable()
export class LlmService {
  private readonly logger = new Logger(LlmService.name);
  private readonly llmUrl = process.env.LLM_URL || 'http://localhost:11434';
  private readonly model = process.env.LLM_MODEL || 'llama3.1:8b';
  private readonly enabled = process.env.LLM_ENABLED !== 'false';
  private readonly CACHE_TTL = 5 * 60 * 1000;
  private readonly MAX_CONTEXT_CHARS = 15000;

  private readonly cache = new Map<
    string,
    { value: string; expires: number }
  >();

  async generate(opts: LlmGenerateOptions): Promise<string | null> {
    if (!this.enabled) return null;

    const key = this.hash(
      `${this.model}::${opts.system ?? ''}::${opts.prompt}`,
    );
    const hit = this.cache.get(key);
    if (hit && hit.expires > Date.now()) return hit.value;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60_000);

    try {
      const res = await fetch(`${this.llmUrl}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          model: this.model,
          prompt: opts.prompt.slice(0, this.MAX_CONTEXT_CHARS),
          system: opts.system,
          stream: false,
          options: {
            temperature: opts.temperature ?? 0.4,
            num_predict: opts.maxTokens ?? 800,
          },
        }),
      });

      if (!res.ok) {
        this.logger.error(`LLM HTTP ${res.status}: ${await res.text()}`);
        return null;
      }

      const data = (await res.json()) as { response?: string };
      const text = (data.response ?? '').trim();
      if (!text) return null;

      this.cache.set(key, {
        value: text,
        expires: Date.now() + this.CACHE_TTL,
      });
      this.evict();
      return text;
    } catch (err) {
      this.logger.error('LLM request failed', err as Error);
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private evict() {
    const now = Date.now();
    for (const [k, v] of this.cache) if (v.expires <= now) this.cache.delete(k);
  }

  private hash(s: string): string {
    let h = 0;
    for (let i = 0; i < s.length; i++)
      h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
    return h.toString(36);
  }
}

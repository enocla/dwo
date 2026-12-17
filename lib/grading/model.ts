import Anthropic from '@anthropic-ai/sdk'
import { ApiError } from '../errors.ts'

// OpenCode's gateway speaks the OpenAI chat completions API. Free models come first; when a
// model is over its free limit (or the balance is empty for a paid one), the next one is tried.
export const defaultModels = ['big-pickle', 'deepseek-v4.1-flash-free', 'mimo-v2.6-flash-free']

export interface Model {
  json<T>(request: {
    name: string
    system: string
    user: string
    schema: object
  }): Promise<{ value: T; model: string }>
}

export class ModelError extends ApiError {}

// Usage limits, empty balances and gateway trouble move on to the next model. Anything else
// (a bad request or key) would fail the same way on every model.
const skippable = (status: number, type: string) =>
  status === 429 ||
  status === 402 ||
  status >= 500 ||
  /limit|quota|balance|rate|unavailable|overloaded|not.?found/i.test(type)

// Some models wrap JSON in a code fence or add a sentence around it.
export function parseJson(text: string) {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/)
  const body = fenced ? fenced[1] : text
  try {
    return JSON.parse(body)
  } catch {
    const start = body.indexOf('{')
    const end = body.lastIndexOf('}')
    if (start < 0 || end <= start) throw new Error('no_json')
    return JSON.parse(body.slice(start, end + 1))
  }
}

export function openCodeModel({
  key,
  base = 'https://opencode.ai/zen/v1',
  models = defaultModels,
  fetch = globalThis.fetch,
  timeoutMs = 180000,
}: {
  key: string | undefined
  base?: string
  models?: string[]
  fetch?: typeof globalThis.fetch
  timeoutMs?: number
}): Model {
  return {
    async json<T>({
      name,
      system,
      user,
      schema,
    }: {
      name: string
      system: string
      user: string
      schema: object
    }) {
      if (!key) throw new ModelError('model_not_configured', 503, 'OPENCODE_API_KEY is not set.')
      const failures: string[] = []
      for (const model of models) {
        let response: Response
        try {
          response = await fetch(`${base}/chat/completions`, {
            method: 'POST',
            redirect: 'error',
            signal: AbortSignal.timeout(timeoutMs),
            headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
            body: JSON.stringify({
              model,
              temperature: 0,
              max_tokens: 16000,
              messages: [
                { role: 'system', content: system },
                { role: 'user', content: user },
              ],
              response_format: {
                type: 'json_schema',
                json_schema: { name, strict: true, schema },
              },
            }),
          })
        } catch (error) {
          failures.push(`${model}: ${(error as Error).name}`)
          continue
        }
        const data = await response.json().catch(() => null)
        if (!response.ok || data?.error) {
          const type = String(data?.error?.type ?? data?.error?.code ?? response.status)
          failures.push(`${model}: ${type}`)
          if (skippable(response.status, `${type} ${data?.error?.message ?? ''}`)) continue
          break
        }
        const content = data?.choices?.[0]?.message?.content
        try {
          return { value: parseJson(String(content ?? '')) as T, model }
        } catch {
          failures.push(`${model}: invalid_json`)
        }
      }
      console.info('model unavailable:', failures.join(', '))
      throw new ModelError(
        'model_unavailable',
        503,
        `No model could read this right now (${failures.join(', ')}). Retry later.`,
        1800,
      )
    },
  }
}

export const defaultClaudeModel = 'claude-haiku-5-5'

// Claude through the Anthropic API, with the answer held to the JSON schema by structured outputs.
export function claudeModel({
  key,
  model = defaultClaudeModel,
  client = new Anthropic({ apiKey: key, timeout: 120000, maxRetries: 1 }),
}: {
  key: string | undefined
  model?: string
  client?: Pick<Anthropic, 'messages'>
}): Model {
  return {
    async json<T>({
      system,
      user,
      schema,
    }: {
      name: string
      system: string
      user: string
      schema: object
    }) {
      if (!key) throw new ModelError('model_not_configured', 503, 'ANT_API_KEY is not set.')
      let response: Anthropic.Message
      try {
        response = await client.messages.create({
          model,
          max_tokens: 16000,
          system,
          output_config: {
            effort: 'medium',
            format: { type: 'json_schema', schema: schema as Record<string, unknown> },
          },
          messages: [{ role: 'user', content: user }],
        })
      } catch (error) {
        const busy =
          error instanceof Anthropic.RateLimitError ||
          error instanceof Anthropic.InternalServerError ||
          error instanceof Anthropic.APIConnectionError
        const kind = error instanceof Anthropic.APIError ? `${error.status ?? 'network'}` : 'error'
        console.info('claude failed:', model, kind)
        if (busy)
          throw new ModelError(
            'model_unavailable',
            503,
            'Claude is busy right now. Retry later.',
            300,
          )
        throw new ModelError('model_failed', 502, `Claude couldn't read this (${kind}).`)
      }
      if (response.stop_reason !== 'end_turn')
        throw new ModelError(
          'model_failed',
          502,
          `Claude stopped early (${response.stop_reason ?? 'unknown'}).`,
        )
      const text = response.content
        .flatMap((block) => (block.type === 'text' ? [block.text] : []))
        .join('')
      try {
        return { value: parseJson(text) as T, model }
      } catch {
        throw new ModelError('model_failed', 502, 'Claude returned something other than JSON.')
      }
    },
  }
}

// ANT_API_KEY selects Claude (DWO_GRADE_MODEL to change it); otherwise OpenCode's models.
export function modelFromEnv(env: NodeJS.ProcessEnv = process.env): Model {
  if (env.ANT_API_KEY)
    return claudeModel({ key: env.ANT_API_KEY, model: env.DWO_GRADE_MODEL || undefined })
  const models = env.DWO_GRADE_MODELS?.split(',')
    .map((m) => m.trim())
    .filter(Boolean)
  return openCodeModel({
    key: env.OPENCODE_API_KEY,
    base: env.OPENCODE_BASE_URL || undefined,
    models: models?.length ? models : undefined,
  })
}

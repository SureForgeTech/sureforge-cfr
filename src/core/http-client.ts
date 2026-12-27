/**
 * Small HTTP client with the safety properties we want everywhere:
 * fixed caller-controlled URLs, timeouts, size caps, bounded retries with
 * backoff, and sanitized error messages (no stack traces, no raw bodies).
 */

/** Subset of `fetch` we depend on (injectable for tests). */
export type FetchLike = (url: string | URL, init?: RequestInit) => Promise<Response>;

export interface HttpClientOptions {
  fetchFn?: FetchLike;
  userAgent?: string;
  /** Per-request timeout in milliseconds (default 15 000). */
  timeoutMs?: number;
  /** Maximum accepted response size in bytes (default 50 MiB). */
  maxBytes?: number;
  /** Retries after the first attempt for retryable failures (default 2). */
  retries?: number;
  /** Base backoff delay in milliseconds (default 250). */
  retryDelayMs?: number;
  /** Sleep implementation, injectable for tests. */
  sleep?: (ms: number) => Promise<void>;
}

export interface RequestOptions {
  timeoutMs?: number;
  retries?: number;
  headers?: Record<string, string>;
  /** Follow only same-origin enhanced-renderer redirects. */
  redirect?: 'same-origin-renderer';
  maxBytes?: number;
  /**
   * For a request a person is waiting on: how long, in milliseconds, all the
   * attempts that get NO ANSWER may take together. A failure in the first
   * third of it is tried again, inside what is left; a later one is final, so
   * an unreachable eCFR is reported instead of being waited for once per
   * attempt. An answer, a 5xx included, keeps the usual retries and timeout.
   */
  noAnswerBudgetMs?: number;
}

/**
 * How an upstream request failed.
 *
 * - `transport` — no answer: the connection failed.
 * - `timeout` — no complete answer inside the time allowed.
 * - `interrupted` — the answer began, and the connection broke part way.
 * - `status` — eCFR answered and refused.
 * - `parse` — eCFR answered, but the body was not what was expected.
 * - `size` — eCFR answered, but the body was over the cap.
 *
 * The kind matters because the reader's next move depends on it, and a
 * status alone cannot tell them apart. eCFR answered 200 with a page of
 * HTML is not a network failure — the reader's router is fine, and
 * telling them to check it sends them after the wrong thing. A body over
 * the cap is not a success either, even though it carries a status.
 */
export type HttpFailureKind = 'transport' | 'timeout' | 'interrupted' | 'status' | 'parse' | 'size';

/** HTTP failure with a sanitized, log-safe message. */
export class HttpError extends Error {
  override readonly name = 'HttpError';
  readonly status: number | undefined;
  /** Which kind of failure this is. */
  readonly kind: HttpFailureKind;
  /** Pathname only — never the query string (may contain user input). */
  readonly url: string;

  constructor(message: string, url: string, status?: number, kind?: HttpFailureKind) {
    super(message);
    this.url = url;
    this.status = status;
    // No status means no answer, and an answer means eCFR spoke; the two
    // kinds that carry a status but are not a refusal say so explicitly.
    this.kind = kind ?? (status === undefined ? 'transport' : 'status');
  }
}

/**
 * What happened, in one clause, when eCFR gave no complete answer; null for
 * any other kind of failure. The CLI, the HTTP API and the MCP tools share it.
 */
export function noAnswerReason(kind: HttpFailureKind): string | null {
  if (kind === 'transport') return 'eCFR could not be reached';
  if (kind === 'timeout') return 'eCFR did not answer in time';
  if (kind === 'interrupted') return 'eCFR began to answer, but the connection broke';
  return null;
}

/** True when eCFR gave no complete answer: see {@link noAnswerReason}. */
function isNoAnswer(error: unknown): error is HttpError {
  return error instanceof HttpError && noAnswerReason(error.kind) !== null;
}

/**
 * What to tell a client whose request needed eCFR and got no complete answer,
 * or null for any other failure. One wording for the HTTP API and the MCP
 * tools; it names no address and carries nothing of the raw error.
 */
export function noAnswerMessage(error: unknown): string | null {
  if (!isNoAnswer(error)) return null;
  return (
    `${noAnswerReason(error.kind)}. This request reads dated text from eCFR, so it needs an ` +
    'internet connection: check it and try again. Searches and section reads from the local ' +
    'index work without one.'
  );
}

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_BYTES = 50 * 1024 * 1024;
const DEFAULT_RETRIES = 2;
const DEFAULT_RETRY_DELAY_MS = 250;
/** Max characters of an upstream error body embedded in a message. */
const MAX_ERROR_BODY_CHARS = 200;
const RENDERER_PATH_PREFIX = '/api/renderer/v1/content/enhanced/';
const MAX_RENDERER_REDIRECTS = 2;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function isTimeout(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
}

/** A failure below HTTP: before the answer, or while its body arrived. */
function noAnswerError(
  error: unknown,
  pathname: string,
  broken: 'transport' | 'interrupted',
): HttpError {
  return new HttpError(
    `request failed for ${pathname}: ${errorMessage(error)}`,
    pathname,
    undefined,
    isTimeout(error) ? 'timeout' : broken,
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Stream a response body while enforcing the byte cap: an oversized payload
 * is rejected *as it arrives*, instead of being buffered into memory first
 * and checked afterwards (delivery log §12 #28).
 */
async function readBodyCapped(
  response: Response,
  maxBytes: number,
  pathname: string,
): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        throw new HttpError(
          `response from ${pathname} exceeds ${maxBytes} bytes`,
          pathname,
          response.status,
          'size',
        );
      }
      chunks.push(value);
    }
  } finally {
    // Release the connection whether we finished or bailed out early.
    await reader.cancel().catch(() => undefined);
  }
  return Buffer.concat(chunks, total).toString('utf8');
}

/**
 * Read at most the first `MAX_ERROR_BODY_CHARS` bytes of an error body —
 * enough for a useful message, never an unbounded read (delivery log §12 #29).
 */
async function readErrorSnippet(response: Response): Promise<string> {
  if (!response.body) return '';
  try {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (total < MAX_ERROR_BODY_CHARS) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        total += value.byteLength;
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
    return Buffer.concat(chunks, total).subarray(0, MAX_ERROR_BODY_CHARS).toString('utf8');
  } catch {
    return '';
  }
}

/** Retry only transient failures: network errors, timeouts, 429 and 5xx. */
function isRetryable(error: unknown): boolean {
  // No answer at all is worth another try. A body that was not JSON and
  // a body over the cap are not: the same answer will arrive again.
  if (isNoAnswer(error)) return true;
  if (!(error instanceof HttpError) || error.kind !== 'status') return false;
  return error.status !== undefined && (error.status >= 500 || error.status === 429);
}

/**
 * How long the next attempt may take, or null when there should be none: see
 * {@link RequestOptions.noAnswerBudgetMs}.
 */
function nextAttemptMs(
  error: unknown,
  timeoutMs: number,
  budgetMs: number | undefined,
  startedAt: number,
  delayMs: number,
): number | null {
  if (budgetMs === undefined || !isNoAnswer(error)) return timeoutMs;
  const spentMs = Date.now() - startedAt;
  return spentMs >= budgetMs / 3 ? null : Math.min(timeoutMs, budgetMs - spentMs - delayMs);
}

function rendererRedirectTarget(
  response: Response,
  requestUrl: URL,
  origin: string,
  hop: number,
  redirect: RequestOptions['redirect'],
): URL | null {
  if (
    redirect !== 'same-origin-renderer' ||
    ![301, 302, 303, 307, 308].includes(response.status) ||
    hop >= MAX_RENDERER_REDIRECTS ||
    !requestUrl.pathname.startsWith(RENDERER_PATH_PREFIX)
  ) {
    return null;
  }
  const location = response.headers.get('location');
  if (location === null) return null;
  try {
    const next = new URL(location, requestUrl);
    return next.origin === origin && next.pathname.startsWith(RENDERER_PATH_PREFIX) ? next : null;
  } catch {
    return null;
  }
}

async function requestResponse(
  fetchFn: FetchLike,
  requestUrl: URL,
  pathname: string,
  remainingMs: number,
  userAgent: string | undefined,
  extraHeaders?: Record<string, string>,
): Promise<Response> {
  try {
    return await fetchFn(requestUrl, {
      signal: AbortSignal.timeout(remainingMs),
      // Redirects are manual by default. The one opt-in validates every hop.
      redirect: 'manual',
      headers: {
        accept: 'application/xml, application/json;q=0.9, text/plain;q=0.8, */*;q=0.1',
        'user-agent': userAgent ?? 'cfr-free',
        ...extraHeaders,
      },
    });
  } catch (error) {
    throw noAnswerError(error, pathname, 'transport');
  }
}

async function successfulBody(
  response: Response,
  pathname: string,
  maxBytes: number,
): Promise<string> {
  const declaredLength = response.headers.get('content-length');
  if (declaredLength !== null && Number.parseInt(declaredLength, 10) > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new HttpError(
      `response from ${pathname} exceeds ${maxBytes} bytes`,
      pathname,
      response.status,
      'size',
    );
  }
  try {
    return await readBodyCapped(response, maxBytes, pathname);
  } catch (error) {
    // The answer began and then stopped: the deadline passed, or the
    // connection broke. Left raw, neither would read as an eCFR failure.
    throw error instanceof HttpError ? error : noAnswerError(error, pathname, 'interrupted');
  }
}

export class HttpClient {
  private readonly options: HttpClientOptions;

  constructor(options: HttpClientOptions = {}) {
    this.options = options;
  }

  /** GET a URL and return the response body as text. */
  async getText(url: URL, opts: RequestOptions = {}): Promise<string> {
    return (await this.fetchText(url, opts)).text;
  }

  /** The body of the answer and the status it came with. */
  private async fetchText(
    url: URL,
    opts: RequestOptions = {},
  ): Promise<{ text: string; status: number }> {
    const timeoutMs = opts.timeoutMs ?? this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const attempts = (opts.retries ?? this.options.retries ?? DEFAULT_RETRIES) + 1;
    const retryDelayMs = this.options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
    const sleep = this.options.sleep ?? defaultSleep;

    const startedAt = Date.now();
    let attemptMs = Math.min(timeoutMs, opts.noAnswerBudgetMs ?? timeoutMs);
    let lastError: unknown;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        return await this.fetchOnce(url, attemptMs, opts.headers, opts.redirect, opts.maxBytes);
      } catch (error) {
        lastError = error;
        if (attempt === attempts || !isRetryable(error)) break;
        const delayMs = retryDelayMs * attempt;
        const nextMs = nextAttemptMs(error, timeoutMs, opts.noAnswerBudgetMs, startedAt, delayMs);
        if (nextMs === null) break;
        attemptMs = nextMs;
        await sleep(delayMs);
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new HttpError(`request failed for ${url.pathname}`, url.pathname);
  }

  /** GET a URL, parse JSON, then validate it with the provided parser. */
  async getJson<T>(url: URL, parse: (raw: unknown) => T, opts: RequestOptions = {}): Promise<T> {
    const { text, status } = await this.fetchText(url, opts);
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      // eCFR ANSWERED — with something that is not its data. The status is
      // kept, because "HTTP 200" and "no status at all" mean different
      // things in the log, and the advice the reader gets depends on which
      // of the two this is.
      throw new HttpError(
        `invalid JSON response from ${url.pathname}`,
        url.pathname,
        status,
        'parse',
      );
    }
    return parse(raw);
  }

  private async fetchOnce(
    url: URL,
    timeoutMs: number,
    extraHeaders?: Record<string, string>,
    redirect?: RequestOptions['redirect'],
    requestMaxBytes?: number,
  ): Promise<{ text: string; status: number }> {
    const fetchFn: FetchLike = this.options.fetchFn ?? fetch;
    const deadline = Date.now() + timeoutMs;
    let requestUrl = url;
    for (let hop = 0; ; hop += 1) {
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        throw new HttpError(
          `request timed out for ${url.pathname}`,
          url.pathname,
          undefined,
          'timeout',
        );
      }
      const response = await requestResponse(
        fetchFn,
        requestUrl,
        url.pathname,
        remainingMs,
        this.options.userAgent,
        extraHeaders,
      );

      if (response.status >= 300 && response.status < 400) {
        const nextUrl = rendererRedirectTarget(response, requestUrl, url.origin, hop, redirect);
        await response.body?.cancel().catch(() => undefined);
        if (nextUrl !== null) {
          requestUrl = nextUrl;
          continue;
        }
        throw new HttpError(
          `upstream redirect refused for ${url.pathname}`,
          url.pathname,
          response.status,
        );
      }

      if (!response.ok) {
        const detail = (await readErrorSnippet(response)).replace(/\s+/g, ' ');
        const suffix = detail ? `: ${detail}` : '';
        throw new HttpError(
          `HTTP ${response.status} for ${url.pathname}${suffix}`,
          url.pathname,
          response.status,
        );
      }

      const maxBytes = requestMaxBytes ?? this.options.maxBytes ?? DEFAULT_MAX_BYTES;
      return {
        text: await successfulBody(response, url.pathname, maxBytes),
        status: response.status,
      };
    }
  }
}

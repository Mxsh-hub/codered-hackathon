import { env, resolveApiBaseUrl } from "@/config/env";

export class ApiError extends Error {
  readonly status: number;
  readonly detail: unknown;
  readonly url: string;
  readonly isNetworkError: boolean;

  constructor(
    message: string,
    opts: {
      status?: number;
      detail?: unknown;
      url: string;
      isNetworkError?: boolean;
    },
  ) {
    super(message);
    this.name = "ApiError";
    this.status = opts.status ?? 0;
    this.detail = opts.detail;
    this.url = opts.url;
    this.isNetworkError = opts.isNetworkError ?? false;
  }
}

export interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: unknown;
  query?: Record<string, string | number | boolean | null | undefined>;
  timeoutMs?: number;
  signal?: AbortSignal;
}

function buildUrl(
  path: string,
  query?: Record<string, string | number | boolean | null | undefined>,
): string {
  const base = resolveApiBaseUrl();
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const full = `${base}${normalizedPath}`;
  if (!query) return full;

  const params = new URLSearchParams();
  for (const [key, val] of Object.entries(query)) {
    if (val !== undefined && val !== null && val !== "") {
      params.set(key, String(val));
    }
  }
  const qs = params.toString();
  return qs ? `${full}?${qs}` : full;
}

function extractErrorMessage(payload: unknown, fallback: string): string {
  if (payload && typeof payload === "object") {
    const rec = payload as Record<string, unknown>;
    if (typeof rec.detail === "string" && rec.detail.trim()) {
      return rec.detail;
    }
    if (Array.isArray(rec.detail) && rec.detail.length > 0) {
      return rec.detail
        .map((item) =>
          typeof item === "object" && item !== null && "msg" in item
            ? String((item as Record<string, unknown>).msg)
            : JSON.stringify(item),
        )
        .join("; ");
    }
    if (typeof rec.message === "string" && rec.message.trim()) {
      return rec.message;
    }
  }
  return fallback;
}

async function executeFetch(
  path: string,
  options: RequestOptions = {},
): Promise<{ response: Response; url: string }> {
  const url = buildUrl(path, options.query);
  const timeoutMs = options.timeoutMs ?? env.apiTimeoutMs;
  const controller = new AbortController();
  const timeoutId = globalThis.setTimeout(() => controller.abort(), timeoutMs);

  const onExternalAbort = () => controller.abort();
  if (options.signal) {
    if (options.signal.aborted) {
      controller.abort();
    } else {
      options.signal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  try {
    const headers: Record<string, string> = {
      Accept: "application/json",
    };
    let serializedBody: string | undefined;
    if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
      serializedBody = JSON.stringify(options.body);
    }

    const response = await fetch(url, {
      method: options.method ?? "GET",
      headers,
      body: serializedBody,
      signal: controller.signal,
      cache: "no-store",
    });

    return { response, url };
  } catch (err) {
    const message =
      err instanceof Error && err.name === "AbortError"
        ? `Request timed out after ${timeoutMs}ms (${path})`
        : err instanceof Error
          ? err.message
          : "Network request failed";
    throw new ApiError(message, {
      status: 0,
      detail: err,
      url,
      isNetworkError: true,
    });
  } finally {
    globalThis.clearTimeout(timeoutId);
    options.signal?.removeEventListener("abort", onExternalAbort);
  }
}

export async function requestJson<T>(
  path: string,
  options: RequestOptions = {},
): Promise<T> {
  const { response, url } = await executeFetch(path, options);
  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }

  if (!response.ok) {
    throw new ApiError(
      extractErrorMessage(
        parsed,
        `HTTP ${response.status} ${response.statusText}`,
      ),
      {
        status: response.status,
        detail: parsed,
        url,
      },
    );
  }

  return parsed as T;
}

export async function requestText(
  path: string,
  options: RequestOptions = {},
): Promise<string> {
  const { response, url } = await executeFetch(path, options);
  const text = await response.text();
  if (!response.ok) {
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // plain text error
    }
    throw new ApiError(
      extractErrorMessage(
        parsed,
        `HTTP ${response.status} ${response.statusText}`,
      ),
      {
        status: response.status,
        detail: parsed,
        url,
      },
    );
  }
  return text;
}

import { RequestTimeoutError, TribunlError } from "./errors.js";
import type { FetchLike } from "./types.js";

interface AbortControllerLike {
  signal: unknown;
  abort(): void;
}

/** Resolve the host fetch, or throw a clear error when there is none. */
export function defaultFetch(): FetchLike {
  const host = globalThis as { fetch?: unknown };
  if (typeof host.fetch !== "function") {
    throw new TribunlError(
      "no global fetch in this runtime: use Node 18 or newer, or pass a fetch implementation in the client options",
    );
  }
  return host.fetch as FetchLike;
}

/** TRIBUNL_API_KEY from the environment, in Node. Undefined elsewhere. */
export function envApiKey(): string | undefined {
  const host = globalThis as {
    process?: { env?: Record<string, string | undefined> };
  };
  const value = host.process?.env?.["TRIBUNL_API_KEY"];
  return value && value.trim() ? value : undefined;
}

/** A random UUID from the host crypto, with a plain fallback. */
export function randomUuid(): string {
  const host = globalThis as {
    crypto?: { randomUUID?: () => string };
  };
  if (typeof host.crypto?.randomUUID === "function") {
    return host.crypto.randomUUID();
  }
  const hex = (n: number): string =>
    Math.floor(Math.random() * 16 ** n)
      .toString(16)
      .padStart(n, "0");
  return `${hex(8)}-${hex(4)}-4${hex(3)}-${hex(4)}-${hex(12)}`;
}

export interface HttpResult {
  status: number;
  /** Parsed JSON body, or null when the body was empty or not JSON. */
  json: unknown;
  text: string;
}

/**
 * One HTTP request with an AbortController timeout. Network failures
 * and aborts become typed errors. HTTP error statuses are returned,
 * not thrown, so callers can map them with endpoint context.
 */
export async function httpRequest(
  fetchImpl: FetchLike,
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
  timeoutMs: number,
): Promise<HttpResult> {
  const host = globalThis as { AbortController?: new () => AbortControllerLike };
  const controller =
    typeof host.AbortController === "function" ? new host.AbortController() : undefined;
  let timedOut = false;
  const timer =
    controller && timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : undefined;
  try {
    const response = await fetchImpl(url, {
      method: init.method,
      headers: init.headers,
      ...(init.body !== undefined ? { body: init.body } : {}),
      ...(controller ? { signal: controller.signal } : {}),
    });
    const text = await response.text();
    let json: unknown = null;
    if (text) {
      try {
        json = JSON.parse(text) as unknown;
      } catch {
        json = null;
      }
    }
    return { status: response.status, json, text };
  } catch (error) {
    if (timedOut) {
      throw new RequestTimeoutError(
        `request to ${url} timed out after ${timeoutMs} ms`,
        { cause: error },
      );
    }
    const detail = error instanceof Error ? error.message : String(error);
    throw new TribunlError(`request to ${url} failed: ${detail}`, { cause: error });
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Sleep for polling. */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

import { isTauri } from "./tauri";
import { isGatewayWeb } from "./webMode";

export type TavilyErrorCode =
  | "not_configured"
  | "invalid_key"
  | "rate_limited"
  | "unavailable"
  | "invalid_query"
  | "invalid_response"
  | "credential_store_unavailable"
  | "desktop_only";

export interface TavilyStatus {
  configured: boolean;
  enabled?: boolean;
}

export interface TavilyTestResult {
  resultCount: number;
}

export class TavilyServiceError extends Error {
  constructor(readonly code: TavilyErrorCode) {
    super(code);
    this.name = "TavilyServiceError";
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorCode(value: unknown): TavilyErrorCode | null {
  switch (value) {
    case "not_configured":
    case "invalid_key":
    case "rate_limited":
    case "unavailable":
    case "invalid_query":
    case "invalid_response":
    case "credential_store_unavailable":
    case "desktop_only":
      return value;
    default:
      return null;
  }
}

export function tavilyErrorCode(error: unknown): TavilyErrorCode {
  if (error instanceof TavilyServiceError) return error.code;
  if (record(error)) {
    return errorCode(error.code) ?? (record(error.error) ? errorCode(error.error.code) : null) ?? "unavailable";
  }
  if (typeof error === "string" && error.length < 1024) {
    try {
      const parsed: unknown = JSON.parse(error);
      if (record(parsed)) return errorCode(parsed.code) ?? "unavailable";
    } catch { /* Discard opaque transport error text */ }
  }
  return "unavailable";
}

function invalid(): never {
  throw new TavilyServiceError("invalid_response");
}

function parseStatus(value: unknown): TavilyStatus {
  if (!record(value) || typeof value.configured !== "boolean") return invalid();
  if (value.enabled === false) return { configured: value.configured, enabled: false };
  return { configured: value.configured };
}

function parseTestResult(value: unknown): TavilyTestResult {
  if (!record(value) || typeof value.resultCount !== "number" || !Number.isInteger(value.resultCount) || value.resultCount < 0) {
    return invalid();
  }
  return { resultCount: value.resultCount };
}

async function invokeDesktop<T>(command: string, parse: (value: unknown) => T, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri || isGatewayWeb) throw new TavilyServiceError("desktop_only");
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return parse(await invoke<unknown>(command, args));
  } catch (error) {
    throw new TavilyServiceError(tavilyErrorCode(error));
  }
}

export function tavilyStatus(): Promise<TavilyStatus> {
  return invokeDesktop("tavily_status", parseStatus);
}

export function setTavilyKey(key: string): Promise<TavilyStatus> {
  return invokeDesktop("set_tavily_key", parseStatus, { key });
}

export function deleteTavilyKey(): Promise<TavilyStatus> {
  return invokeDesktop("delete_tavily_key", parseStatus);
}

export function setTavilyEnabled(enabled: boolean): Promise<TavilyStatus> {
  return invokeDesktop("set_tavily_enabled", parseStatus, { enabled });
}

export function tavilyTest(query: string): Promise<TavilyTestResult> {
  const trimmed = query.trim();
  if (!trimmed || trimmed.length > 256) throw new TavilyServiceError("invalid_query");
  return invokeDesktop("tavily_test", parseTestResult, { query: trimmed });
}

export type DispatchErrorCode =
  | "UNKNOWN_ERROR"
  | "INVALID_TAB"
  | "INVALID_REQUEST_PAYLOAD"
  | "INVALID_API_RESPONSE"
  | "API_REQUEST_FAILED"
  | "API_STATUS_FAILED"
  | "PAGE_REQUEST_FAILED"
  | "HOST_PERMISSION_MISSING"
  | "AUTH_COOKIE_READ_FAILED"
  | "AUTH_COOKIE_MISSING"
  | "AUTH_TOKEN_EXPIRED"
  | "AUTH_CONTEXT_REJECTED"
  | "AUTH_PROFILE_FAILED"
  | "AUTH_STATE_CHANGED"
  | "INVALID_PROFILE_RESPONSE"
  | "INVALID_PHONE"
  | "INVALID_TNO"
  | "INVALID_CONTACT_QUERY"
  | "INVALID_ORDER_ID"
  | "INVALID_PIN"
  | "INVALID_DESTINATION"
  | "INVALID_WEIGHT"
  | "INVALID_WEIGHT_UOM"
  | "INVALID_ORDER_UPDATE"
  | "INVALID_DATE"
  | "INVALID_OPERATION_LOG"
  | "GOOGLE_AUTH_TIMEOUT"
  | "GOOGLE_AUTH_FAILED"
  | "EXTERNAL_REQUEST_FAILED"
  | "INVALID_WEIGHT_IMAGE"
  | "INVALID_EXTERNAL_RESPONSE"
  | "INVALID_DRIVE_RESPONSE"
  | "INVALID_SHEET_ROW"
  | "INVALID_SHEET_RESPONSE"
  | "WEIGHT_SHEET_NOT_FOUND"
  | "INVALID_ORDER_DETAIL"
  | "INVALID_FROM_DRIVER"
  | "INVALID_ORDER_SN"
  | "INVALID_SHEET_TARGET"
  | "DELIVERY_RELOGIN_REQUIRED"
  | "BATCH_ALREADY_RUNNING";

export class DispatchError extends Error {
  constructor(
    public readonly code: DispatchErrorCode,
    message: string,
    public readonly httpStatus: number | null = null
  ) {
    super(message);
    this.name = "DispatchError";
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function toDispatchError(
  error: unknown,
  fallbackCode: DispatchErrorCode = "UNKNOWN_ERROR"
): DispatchError | DOMException {
  if (error instanceof DispatchError || error instanceof DOMException && error.name === "AbortError") {
    return error;
  }
  return new DispatchError(fallbackCode, errorMessage(error));
}

export function apiErrorMessage(payload: unknown, fallback: string): string {
  if (payload && typeof payload === "object") {
    const value = payload as Record<string, unknown>;
    const detail = value.ret_msg ?? value.message;
    if (typeof detail === "string" && detail) return `${fallback}: ${detail}`;
    if (value.err_code !== undefined) return `${fallback}（错误码 ${String(value.err_code)}）`;
  }
  return fallback;
}

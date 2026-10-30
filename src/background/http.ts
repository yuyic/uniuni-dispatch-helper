import { DispatchError } from "../shared/errors.js";

export async function readJsonResponse<T = Record<string, unknown>>(
  response: Response,
  fallbackMessage: string
): Promise<T> {
  const text = await response.text();
  let payload: unknown = null;
  try {
    payload = text ? JSON.parse(text) as unknown : null;
  } catch {
    throw new DispatchError(
      "EXTERNAL_REQUEST_FAILED",
      `${fallbackMessage}：HTTP ${response.status} 返回的不是有效 JSON`,
      response.status
    );
  }
  if (!response.ok) {
    const object = payload && typeof payload === "object"
      ? payload as Record<string, unknown>
      : null;
    const nestedError = object?.error && typeof object.error === "object"
      ? object.error as Record<string, unknown>
      : null;
    const detail = nestedError?.message ?? object?.message ?? `HTTP ${response.status}`;
    throw new DispatchError(
      "EXTERNAL_REQUEST_FAILED",
      `${fallbackMessage}：${String(detail)}`,
      response.status
    );
  }
  return payload as T;
}

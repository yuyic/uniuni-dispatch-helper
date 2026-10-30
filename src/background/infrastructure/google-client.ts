import type { GoogleClient } from "../ports.js";
import { DispatchError, errorMessage } from "../../shared/errors.js";

const GOOGLE_AUTH_TIMEOUT_MS = 60_000;

export function createGoogleClient(
  chromeApi: typeof chrome = chrome,
  fetchImpl: typeof fetch = fetch
): GoogleClient {
  let pendingAccessToken: Promise<string> | null = null;

  async function requestAccessToken(interactive: boolean): Promise<string> {
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        chromeApi.identity.getAuthToken({ interactive }),
        new Promise<never>((_, reject) => {
          timeoutId = setTimeout(() => {
            reject(new DispatchError(
              "GOOGLE_AUTH_TIMEOUT",
              "Google 授权等待超时，请关闭遗留的授权窗口后重试"
            ));
          }, GOOGLE_AUTH_TIMEOUT_MS);
        })
      ]);
      const token = typeof result === "string" ? result : result?.token;
      if (!token) throw new DispatchError("GOOGLE_AUTH_FAILED", "Google 授权没有返回访问令牌");
      return token;
    } catch (error) {
      if (error instanceof DispatchError) throw error;
      throw new DispatchError("GOOGLE_AUTH_FAILED", `Google 授权失败：${errorMessage(error)}`);
    } finally {
      if (timeoutId !== undefined) clearTimeout(timeoutId);
    }
  }

  function getAccessToken(): Promise<string> {
    if (pendingAccessToken) return pendingAccessToken;
    const request = requestAccessToken(true);
    pendingAccessToken = request;
    const clear = () => {
      if (pendingAccessToken === request) pendingAccessToken = null;
    };
    void request.then(clear, clear);
    return request;
  }

  async function request(input: string, init: RequestInit = {}, allowAuthRetry = true): Promise<Response> {
    const token = await getAccessToken();
    const response = await fetchImpl(input, {
      ...init,
      headers: {
        ...(init.headers ?? {}),
        Authorization: `Bearer ${token}`
      }
    });
    if (response.status === 401 && allowAuthRetry) {
      await chromeApi.identity.removeCachedAuthToken({ token });
      return request(input, init, false);
    }
    return response;
  }

  return { fetch: request };
}

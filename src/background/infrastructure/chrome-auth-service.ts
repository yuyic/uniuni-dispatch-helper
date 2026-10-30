import type {
  AuthService,
  AuthState,
  Clock,
  DispatchClient,
  DispatchRequest,
  ProfileStore
} from "../ports.js";
import { systemClock } from "../ports.js";
import type { Profile } from "../../shared/protocol.js";
import { DispatchError, toDispatchError, errorMessage } from "../../shared/errors.js";

const PROFILE_URL = "https://dispatch-api.uniuni.ca/auth/users/profile";

function getJwtExpiration(token: string): number | null {
  try {
    const encodedPayload = token.split(".")[1];
    if (!encodedPayload) return null;
    const normalized = encodedPayload.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
    const payload = JSON.parse(atob(padded)) as { exp?: unknown };
    return typeof payload.exp === "number" && Number.isFinite(payload.exp) ? payload.exp : null;
  } catch {
    return null;
  }
}

export function createChromeAuthService({
  chromeApi = chrome,
  dispatchClient,
  profileStore,
  clock = systemClock
}: {
  chromeApi?: typeof chrome;
  dispatchClient: DispatchClient;
  profileStore: ProfileStore;
  clock?: Clock;
}): AuthService {
  async function getCookieStoreId(tabId: number): Promise<string | undefined> {
    const stores = await chromeApi.cookies.getAllCookieStores();
    return stores.find((store) => store.tabIds.includes(tabId))?.id;
  }

  async function readCurrentToken(tabId: number): Promise<string> {
    const hasPermission = await chromeApi.permissions.contains({
      permissions: ["cookies"],
      origins: ["https://dispatch-api.uniuni.ca/*"]
    });
    if (!hasPermission) {
      throw new DispatchError(
        "HOST_PERMISSION_MISSING",
        "扩展没有读取 Dispatch API Cookie 的权限，请在扩展详情中允许站点访问"
      );
    }

    let cookie: chrome.cookies.Cookie | null | undefined;
    try {
      const storeId = await getCookieStoreId(tabId);
      cookie = await chromeApi.cookies.get({
        url: "https://dispatch-api.uniuni.ca/",
        name: "auth_token",
        ...(storeId ? { storeId } : {})
      });
    } catch (error) {
      throw new DispatchError("AUTH_COOKIE_READ_FAILED", `无法读取 auth_token：${errorMessage(error)}`);
    }

    if (!cookie?.value) {
      throw new DispatchError("AUTH_COOKIE_MISSING", "未找到 auth_token，请重新登录并刷新 Dispatch 页面后重试");
    }
    const expiration = getJwtExpiration(cookie.value);
    if (expiration !== null && expiration <= Math.floor(clock.now().getTime() / 1000) + 60) {
      throw new DispatchError("AUTH_TOKEN_EXPIRED", "auth_token 已过期或即将过期，请重新登录并刷新 Dispatch 页面");
    }
    return cookie.value;
  }

  async function fetchProfile(tabId: number, authToken: string) {
    const payload = await dispatchClient.request<Profile>(tabId, {
      url: PROFILE_URL,
      method: "GET",
      body: null,
      authToken
    });
    if (!payload.data || typeof payload.data !== "object") {
      throw new DispatchError("INVALID_PROFILE_RESPONSE", "Profile 接口没有返回有效的用户数据");
    }
    return profileStore.save(payload.data, tabId);
  }

  async function validate(tabId: number): Promise<AuthState> {
    let authToken = await readCurrentToken(tabId);
    try {
      return { authToken, profileState: await fetchProfile(tabId, authToken) };
    } catch (error) {
      const firstError = toDispatchError(error, "AUTH_PROFILE_FAILED");
      if (!(firstError instanceof DispatchError) || firstError.httpStatus !== 401) throw firstError;
      const refreshedToken = await readCurrentToken(tabId);
      if (refreshedToken === authToken) throw firstError;
      authToken = refreshedToken;
      return { authToken, profileState: await fetchProfile(tabId, authToken) };
    }
  }

  return {
    validate,
    readCurrentToken,

    async clearCurrentToken(tabId: number): Promise<void> {
      const storeId = await getCookieStoreId(tabId);
      await chromeApi.cookies.remove({
        url: "https://dispatch-api.uniuni.ca/",
        name: "auth_token",
        ...(storeId ? { storeId } : {})
      });
      await profileStore.clear();
    },

    async requestReadOnly<T>(
      tabId: number,
      authState: AuthState,
      request: Omit<DispatchRequest, "authToken">
    ) {
      try {
        return await dispatchClient.request<T>(tabId, { ...request, authToken: authState.authToken });
      } catch (error) {
        const firstError = toDispatchError(error);
        if (
          !(firstError instanceof DispatchError) ||
          firstError.httpStatus !== 401 ||
          authState.hasRefreshed
        ) {
          throw firstError;
        }
        const refreshedToken = await readCurrentToken(tabId);
        authState.hasRefreshed = true;
        if (refreshedToken === authState.authToken) throw firstError;
        authState.authToken = refreshedToken;
        return dispatchClient.request<T>(tabId, { ...request, authToken: authState.authToken });
      }
    },

    requireUsername(authState: AuthState): string {
      const username = String(authState.profileState.profile.username ?? "").trim();
      if (!username) {
        throw new DispatchError("INVALID_PROFILE_RESPONSE", "Profile 接口没有返回有效的 username");
      }
      return username;
    }
  };
}

// Legacy behavior baseline for migration tests. New code lives under src/background/.
const DISPATCH_ORIGIN = "https://dispatch.uniuni.ca";
const PROFILE_URL = "https://dispatch-api.uniuni.ca/auth/users/profile";
const SAVED_STATE_KEY = "uniuniDispatchState";

class DispatchError extends Error {
  constructor(code, message, httpStatus = null) {
    super(message);
    this.name = "DispatchError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

function toDispatchError(error, fallbackCode = "UNKNOWN_ERROR") {
  if (error instanceof DispatchError) return error;
  if (error?.name === "AbortError") return error;
  return new DispatchError(fallbackCode, error?.message || String(error));
}

function apiErrorMessage(payload, fallback) {
  if (payload && typeof payload === "object") {
    const detail = payload.ret_msg || payload.message;
    if (detail) return `${fallback}: ${detail}`;
    if (payload.err_code !== undefined) {
      return `${fallback}（错误码 ${payload.err_code}）`;
    }
  }
  return fallback;
}

function authErrorForStatus(status, payload, fallback) {
  if (status === 401) {
    return new DispatchError(
      "AUTH_TOKEN_EXPIRED",
      apiErrorMessage(payload, "登录状态已失效，请重新登录并刷新 Dispatch 页面"),
      status
    );
  }
  if (status === 403) {
    return new DispatchError(
      "AUTH_CONTEXT_REJECTED",
      apiErrorMessage(payload, "请求被服务端拒绝，请确认登录权限和页面状态"),
      status
    );
  }
  return null;
}

async function getCookieStoreIdForTab(tabId) {
  const stores = await chrome.cookies.getAllCookieStores();
  return stores.find((store) => store.tabIds.includes(tabId))?.id;
}

function getJwtExpiration(token) {
  try {
    const encodedPayload = token.split(".")[1];
    if (!encodedPayload) return null;
    const normalized = encodedPayload.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
    const payload = JSON.parse(atob(padded));
    return Number.isFinite(payload.exp) ? payload.exp : null;
  } catch {
    return null;
  }
}

async function readCurrentAuthToken(tabId) {
  const hasPermission = await chrome.permissions.contains({
    permissions: ["cookies"],
    origins: ["https://dispatch-api.uniuni.ca/*"]
  });
  if (!hasPermission) {
    throw new DispatchError(
      "HOST_PERMISSION_MISSING",
      "扩展没有读取 Dispatch API Cookie 的权限，请在扩展详情中允许站点访问"
    );
  }

  let cookie;
  try {
    const storeId = await getCookieStoreIdForTab(tabId);
    cookie = await chrome.cookies.get({
      url: "https://dispatch-api.uniuni.ca/",
      name: "auth_token",
      ...(storeId ? { storeId } : {})
    });
  } catch (error) {
    throw new DispatchError(
      "AUTH_COOKIE_READ_FAILED",
      `无法读取 auth_token：${error.message || String(error)}`
    );
  }

  if (!cookie?.value) {
    throw new DispatchError(
      "AUTH_COOKIE_MISSING",
      "未找到 auth_token，请重新登录并刷新 Dispatch 页面后重试"
    );
  }

  const expiration = getJwtExpiration(cookie.value);
  if (expiration !== null && expiration <= Math.floor(Date.now() / 1000) + 60) {
    throw new DispatchError(
      "AUTH_TOKEN_EXPIRED",
      "auth_token 已过期或即将过期，请重新登录并刷新 Dispatch 页面"
    );
  }

  return cookie.value;
}

async function executePageApiRequest(tabId, {
  url,
  method,
  body,
  authToken,
  bodyType = "json",
  validateApiStatus = true
}) {
  const tab = await chrome.tabs.get(tabId);
  if (!tab.url?.startsWith(`${DISPATCH_ORIGIN}/`)) {
    throw new DispatchError("INVALID_TAB", "当前页面不是 UniUni Dispatch 页面");
  }

  let bodyJson = null;
  if (!["json", "form"].includes(bodyType)) {
    throw new DispatchError("INVALID_REQUEST_PAYLOAD", "请求体编码方式无效");
  }
  if (body !== null && body !== undefined) {
    try {
      bodyJson = JSON.stringify(body);
    } catch (error) {
      throw new DispatchError(
        "INVALID_REQUEST_PAYLOAD",
        `请求体无法序列化：${error.message || String(error)}`
      );
    }
  }

  let injectionResults;
  try {
    injectionResults = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      world: "MAIN",
      func: async (request) => {
        const allowedRequests = new Map([
          ["/auth/users/profile", ["GET"]],
          ["/incident/search", ["POST"]],
          ["/incident/batch/progress", ["PUT"]],
          ["/incident/batch/close", ["PUT"]],
          ["/map/getorderdetail", ["GET"]],
          ["/map/getorderinfobypartnerandkey", ["GET"]],
          ["/map/editorder", ["POST"]],
          ["/map/assignorderstodriver", ["POST"]],
          ["/driver/insertoperationlog", ["POST"]],
          ["/driver/updateshippingstatus", ["POST"]]
        ]);

        if (window.location.origin !== "https://dispatch.uniuni.ca") {
          return { transportError: "请求页面来源无效" };
        }
        let requestUrl;
        try {
          requestUrl = new URL(request.url);
        } catch {
          return { transportError: "请求接口地址无效" };
        }
        const normalizedPath = requestUrl.pathname.replace(/\/$/, "");
        const isDispatchRequest =
          requestUrl.origin === "https://dispatch-api.uniuni.ca" &&
          allowedRequests.get(normalizedPath)?.includes(request.method);
        const isUniExpressExceptionRequest =
          requestUrl.origin === "https://app.uniexpress.ca" &&
          normalizedPath === "/business/editexception" &&
          request.method === "POST";
        const isDeliverySecureRequest =
          requestUrl.origin === "https://delivery-service-api.uniuni.ca" &&
          normalizedPath === "/delivery/secure" &&
          request.method === "POST";
        if (!isDispatchRequest && !isUniExpressExceptionRequest && !isDeliverySecureRequest) {
          return { transportError: "请求接口或方法不在允许列表中" };
        }

        try {
          const headers = {
            "Accept": "application/json"
          };
          if (isUniExpressExceptionRequest) {
            // This endpoint is intentionally called without the Dispatch bearer token.
            // Its CORS policy allows Content-Type but does not allow Authorization.
            headers["Content-Type"] = "application/json";
          } else {
            headers["Authorization"] = `Bearer ${request.authToken}`;
          }
          if (request.bodyJson !== null && request.bodyType === "json" && !headers["Content-Type"]) {
            headers["Content-Type"] = "application/json";
          }
          let requestBody;
          if (request.bodyJson !== null) {
            if (request.bodyType === "form") {
              const values = JSON.parse(request.bodyJson);
              const formData = new FormData();
              for (const [key, value] of Object.entries(values)) {
                formData.set(key, String(value ?? ""));
              }
              requestBody = formData;
            } else {
              requestBody = request.bodyJson;
            }
          }
          const response = await fetch(request.url, {
            method: request.method,
            headers,
            // Serialize before crossing execution worlds so explicit null fields are preserved.
            ...(requestBody === undefined ? {} : { body: requestBody }),
            credentials: isUniExpressExceptionRequest ? "omit" : "include",
            referrer: `${window.location.origin}/`,
            referrerPolicy: "strict-origin-when-cross-origin"
          });

          const text = await response.text();
          let payload = null;
          try {
            payload = text ? JSON.parse(text) : null;
          } catch {
            return { ok: false, status: response.status, nonJson: true };
          }

          return { ok: response.ok, status: response.status, payload };
        } catch (error) {
          return { transportError: error?.message || String(error) };
        }
      },
      args: [{ url, method, bodyJson, authToken, bodyType }]
    });
  } catch (error) {
    throw new DispatchError(
      "PAGE_REQUEST_FAILED",
      `无法在 Dispatch 页面中执行请求：${error.message || String(error)}`
    );
  }

  const result = injectionResults?.[0]?.result;
  if (!result) {
    throw new DispatchError("PAGE_REQUEST_FAILED", "Dispatch 页面没有返回接口执行结果");
  }
  if (result.transportError) {
    throw new DispatchError("PAGE_REQUEST_FAILED", result.transportError);
  }
  if (result.nonJson) {
    throw new DispatchError(
      "INVALID_API_RESPONSE",
      `HTTP ${result.status}，接口响应不是有效 JSON`,
      result.status
    );
  }
  if (!result.ok) {
    const authError = authErrorForStatus(result.status, result.payload, `HTTP ${result.status}`);
    if (authError) throw authError;
    throw new DispatchError(
      "API_REQUEST_FAILED",
      apiErrorMessage(result.payload, `HTTP ${result.status}`),
      result.status
    );
  }
  if (validateApiStatus && result.payload?.status !== "SUCCESS") {
    throw new DispatchError(
      "API_STATUS_FAILED",
      apiErrorMessage(result.payload, "接口返回失败状态"),
      result.status
    );
  }

  return result.payload;
}

async function clearCurrentAuthToken(tabId) {
  const storeId = await getCookieStoreIdForTab(tabId);
  await chrome.cookies.remove({
    url: "https://dispatch-api.uniuni.ca/",
    name: "auth_token",
    ...(storeId ? { storeId } : {})
  });
  await chrome.storage.session.remove(SAVED_STATE_KEY);
}

async function saveProfileState(profile, tabId) {
  const state = {
    profile,
    capturedAt: new Date().toISOString(),
    sourceTabId: tabId
  };
  await chrome.storage.session.set({ [SAVED_STATE_KEY]: state });
  return state;
}

function requireProfileUsername(authState) {
  const username = String(authState?.profileState?.profile?.username ?? "").trim();
  if (!username) {
    throw new DispatchError(
      "INVALID_PROFILE_RESPONSE",
      "Profile 接口没有返回有效的 username"
    );
  }
  return username;
}

async function validateAuthentication(tabId) {
  let authToken = await readCurrentAuthToken(tabId);

  const saveValidatedProfile = async (profilePayload) => {
    if (!profilePayload.data || typeof profilePayload.data !== "object") {
      throw new DispatchError(
        "INVALID_PROFILE_RESPONSE",
        "Profile 接口没有返回有效的用户数据"
      );
    }
    return saveProfileState(profilePayload.data, tabId);
  };

  try {
    const profilePayload = await executePageApiRequest(tabId, {
      url: PROFILE_URL,
      method: "GET",
      body: null,
      authToken
    });
    const profileState = await saveValidatedProfile(profilePayload);
    return { authToken, profileState };
  } catch (error) {
    const firstError = toDispatchError(error, "AUTH_PROFILE_FAILED");
    if (firstError.httpStatus !== 401) throw firstError;

    const refreshedToken = await readCurrentAuthToken(tabId);
    if (refreshedToken === authToken) throw firstError;
    authToken = refreshedToken;

    const profilePayload = await executePageApiRequest(tabId, {
      url: PROFILE_URL,
      method: "GET",
      body: null,
      authToken
    });
    const profileState = await saveValidatedProfile(profilePayload);
    return { authToken, profileState };
  }
}

async function requestReadOnlyWithOneAuthRefresh(tabId, authState, request) {
  try {
    return await executePageApiRequest(tabId, { ...request, authToken: authState.authToken });
  } catch (error) {
    const firstError = toDispatchError(error);
    if (firstError.httpStatus !== 401 || authState.hasRefreshed) throw firstError;

    const refreshedToken = await readCurrentAuthToken(tabId);
    authState.hasRefreshed = true;
    if (refreshedToken === authState.authToken) throw firstError;
    authState.authToken = refreshedToken;
    return executePageApiRequest(tabId, { ...request, authToken: authState.authToken });
  }
}

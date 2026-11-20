import type { DeliverySecureClient, DeliverySecureResponse } from "../ports.js";
import { DispatchError, apiErrorMessage, errorMessage } from "../../shared/errors.js";
import { DISPATCH_ORIGIN } from "../config.js";

interface SerializedSecureRequest {
  orderId: number;
  deliveryResult: number;
  failedReason: number;
}

interface PageResult {
  ok?: boolean;
  status?: number;
  payload?: unknown;
  nonJson?: boolean;
  transportError?: string;
}

async function executeSecureRequestInPage(request: SerializedSecureRequest): Promise<PageResult> {
  if (window.location.origin !== "https://dispatch.uniuni.ca") {
    return { transportError: "请求页面来源无效" };
  }

  try {
    interface WebpackModule {
      exports?: unknown;
    }

    interface WebpackRequire {
      (moduleId: string): unknown;
      c?: Record<string, WebpackModule>;
      m?: Record<string, unknown>;
    }

    interface NodeRsaConstructor {
      new (privateKey: string): {
        encryptPrivate(value: unknown, encoding: "base64"): string;
      };
      prototype?: { encryptPrivate?: unknown };
    }

    function getDispatchNodeRsa(): NodeRsaConstructor {
      const pageWindow = window as unknown as Record<string, unknown>;
      const webpackJsonp = pageWindow["webpackJsonpuni-express-map"];
      if (!Array.isArray(webpackJsonp)) {
        throw new Error("Dispatch 页面没有可用的 Webpack 运行时，请刷新页面后重试");
      }

      let webpackRequire: WebpackRequire | undefined;
      const probeId = `__uniuni_dispatch_helper_${Date.now()}_${Math.random().toString(36).slice(2)}`;
      const probeFactory = (_module: unknown, _exports: unknown, require: WebpackRequire) => {
        webpackRequire = require;
      };
      webpackJsonp.push([[], { [probeId]: probeFactory }, [[probeId]]]);
      if (!webpackRequire) {
        throw new Error("无法连接 Dispatch 的 Webpack 运行时");
      }

      delete webpackRequire.m?.[probeId];
      delete webpackRequire.c?.[probeId];
      for (const loadedModule of Object.values(webpackRequire.c ?? {})) {
        const moduleExports = loadedModule.exports as {
          default?: unknown;
          a?: unknown;
        } | NodeRsaConstructor | undefined;
        const candidates = [
          moduleExports,
          typeof moduleExports === "object" && moduleExports !== null ? moduleExports.default : undefined,
          typeof moduleExports === "object" && moduleExports !== null ? moduleExports.a : undefined
        ];
        for (const candidate of candidates) {
          if (
            typeof candidate === "function" &&
            typeof (candidate as NodeRsaConstructor).prototype?.encryptPrivate === "function"
          ) {
            return candidate as NodeRsaConstructor;
          }
        }
      }
      throw new Error("Dispatch 页面尚未加载 NodeRSA，请刷新页面后重试");
    }

    function formatTimestamp(date: Date) {
      const pad = (value: number) => String(value).padStart(2, "0");
      return [
        date.getFullYear(),
        "-",
        pad(date.getMonth() + 1),
        "-",
        pad(date.getDate()),
        " ",
        pad(date.getHours()),
        ":",
        pad(date.getMinutes()),
        ":",
        pad(date.getSeconds())
      ].join("");
    }

    const privateKey = window.localStorage.getItem("rsa_privacy_key") ?? "";
    if (!privateKey.trim()) {
      return { transportError: "Dispatch 页面缺少 RSA 签名私钥，请刷新页面后重试" };
    }
    const rawUserCity = window.localStorage.getItem("user_city");
    if (!rawUserCity) {
      return { transportError: "Dispatch 页面缺少 user_city，请重新登录并刷新页面" };
    }
    let warehouseId: unknown;
    try {
      warehouseId = JSON.parse(rawUserCity) as unknown;
    } catch {
      return { transportError: "Dispatch 页面的 user_city 格式无效，请重新登录并刷新页面" };
    }
    const NodeRsa = getDispatchNodeRsa();
    const rsa = new NodeRsa(
      `-----BEGIN PRIVATE KEY-----\n${privateKey}\n-----END PRIVATE KEY-----`
    );
    const signature = rsa.encryptPrivate({
      timestamp: formatTimestamp(new Date()),
      client_id: "UMMN",
      warehouse_id: warehouseId
    }, "base64");

    const formData = new FormData();
    formData.set("order_id", String(request.orderId));
    formData.set("delivery_result", String(request.deliveryResult));
    formData.set("failed_reason", String(request.failedReason));
    const response = await fetch("https://delivery-service-api.uniuni.ca/delivery/secure", {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Client-id": "UMMN",
        "Sig-token": signature
      },
      body: formData,
      credentials: "include",
      referrer: `${window.location.origin}/`,
      referrerPolicy: "strict-origin-when-cross-origin"
    });
    const text = await response.text();
    let payload: unknown = null;
    try {
      payload = text ? JSON.parse(text) as unknown : null;
    } catch {
      return { ok: false, status: response.status, nonJson: true };
    }
    return { ok: response.ok, status: response.status, payload };
  } catch (error) {
    return { transportError: error instanceof Error ? error.message : String(error) };
  }
}

export function createChromeDeliverySecureClient(
  chromeApi: typeof chrome = chrome
): DeliverySecureClient {
  return {
    async submit(tabId, fields) {
      const tab = await chromeApi.tabs.get(tabId);
      if (!tab.url?.startsWith(`${DISPATCH_ORIGIN}/`)) {
        throw new DispatchError("INVALID_TAB", "当前页面不是 UniUni Dispatch 页面");
      }

      let injectionResults: chrome.scripting.InjectionResult<PageResult>[];
      try {
        injectionResults = await chromeApi.scripting.executeScript({
          target: { tabId, frameIds: [0] },
          world: "MAIN",
          func: executeSecureRequestInPage,
          args: [{
            orderId: fields.orderId,
            deliveryResult: fields.deliveryResult,
            failedReason: fields.failedReason
          }]
        });
      } catch (error) {
        throw new DispatchError(
          "PAGE_REQUEST_FAILED",
          `无法在 Dispatch 页面中执行 Delivery Secure 请求：${errorMessage(error)}`
        );
      }

      const result = injectionResults[0]?.result;
      if (!result) throw new DispatchError("PAGE_REQUEST_FAILED", "Dispatch 页面没有返回接口执行结果");
      if (result.transportError) throw new DispatchError("PAGE_REQUEST_FAILED", result.transportError);
      const status = result.status ?? 0;
      if (result.nonJson) {
        throw new DispatchError("INVALID_API_RESPONSE", `HTTP ${status}，接口响应不是有效 JSON`, status);
      }
      if (!result.ok) {
        if (status === 401) {
          throw new DispatchError(
            "AUTH_TOKEN_EXPIRED",
            apiErrorMessage(result.payload, "登录状态已失效，请重新登录并刷新 Dispatch 页面"),
            status
          );
        }
        if (status === 403) {
          throw new DispatchError(
            "AUTH_CONTEXT_REJECTED",
            apiErrorMessage(result.payload, "请求被服务端拒绝，请确认登录权限和页面状态"),
            status
          );
        }
        throw new DispatchError(
          "API_REQUEST_FAILED",
          apiErrorMessage(result.payload, `HTTP ${status}`),
          status
        );
      }
      return (result.payload ?? {}) as DeliverySecureResponse;
    }
  };
}

import { DispatchError, apiErrorMessage, errorMessage } from "../../shared/errors.js";
import { DISPATCH_ORIGIN } from "../config.js";
async function executeRequestInPage(request) {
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
    }
    catch {
        return { transportError: "请求接口地址无效" };
    }
    const normalizedPath = requestUrl.pathname.replace(/\/$/, "");
    const isDispatchRequest = requestUrl.origin === "https://dispatch-api.uniuni.ca" &&
        allowedRequests.get(normalizedPath)?.includes(request.method) === true;
    const isUniExpressExceptionRequest = requestUrl.origin === "https://app.uniexpress.ca" &&
        normalizedPath === "/business/editexception" &&
        request.method === "POST";
    if (!isDispatchRequest && !isUniExpressExceptionRequest) {
        return { transportError: "请求接口或方法不在允许列表中" };
    }
    try {
        const headers = { Accept: "application/json" };
        if (isUniExpressExceptionRequest) {
            headers["Content-Type"] = "application/json";
        }
        else {
            headers.Authorization = `Bearer ${request.authToken}`;
        }
        if (request.bodyJson !== null && !headers["Content-Type"]) {
            headers["Content-Type"] = "application/json";
        }
        const response = await fetch(request.url, {
            method: request.method,
            headers,
            ...(request.bodyJson === null ? {} : { body: request.bodyJson }),
            credentials: isUniExpressExceptionRequest ? "omit" : "include",
            referrer: `${window.location.origin}/`,
            referrerPolicy: "strict-origin-when-cross-origin"
        });
        const text = await response.text();
        let payload = null;
        try {
            payload = text ? JSON.parse(text) : null;
        }
        catch {
            return { ok: false, status: response.status, nonJson: true };
        }
        return { ok: response.ok, status: response.status, payload };
    }
    catch (error) {
        return { transportError: error instanceof Error ? error.message : String(error) };
    }
}
function errorForStatus(status, payload) {
    if (status === 401) {
        return new DispatchError("AUTH_TOKEN_EXPIRED", apiErrorMessage(payload, "登录状态已失效，请重新登录并刷新 Dispatch 页面"), status);
    }
    if (status === 403) {
        return new DispatchError("AUTH_CONTEXT_REJECTED", apiErrorMessage(payload, "请求被服务端拒绝，请确认登录权限和页面状态"), status);
    }
    return new DispatchError("API_REQUEST_FAILED", apiErrorMessage(payload, `HTTP ${status}`), status);
}
export function createChromeDispatchClient(chromeApi = chrome) {
    return {
        async request(tabId, request) {
            const tab = await chromeApi.tabs.get(tabId);
            if (!tab.url?.startsWith(`${DISPATCH_ORIGIN}/`)) {
                throw new DispatchError("INVALID_TAB", "当前页面不是 UniUni Dispatch 页面");
            }
            let bodyJson = null;
            if (request.body !== null && request.body !== undefined) {
                try {
                    bodyJson = JSON.stringify(request.body);
                }
                catch (error) {
                    throw new DispatchError("INVALID_REQUEST_PAYLOAD", `请求体无法序列化：${errorMessage(error)}`);
                }
            }
            let injectionResults;
            try {
                injectionResults = await chromeApi.scripting.executeScript({
                    target: { tabId, frameIds: [0] },
                    world: "MAIN",
                    func: executeRequestInPage,
                    args: [{
                            url: request.url,
                            method: request.method,
                            bodyJson,
                            authToken: request.authToken
                        }]
                });
            }
            catch (error) {
                throw new DispatchError("PAGE_REQUEST_FAILED", `无法在 Dispatch 页面中执行请求：${errorMessage(error)}`);
            }
            const result = injectionResults[0]?.result;
            if (!result)
                throw new DispatchError("PAGE_REQUEST_FAILED", "Dispatch 页面没有返回接口执行结果");
            if (result.transportError)
                throw new DispatchError("PAGE_REQUEST_FAILED", result.transportError);
            const status = result.status ?? 0;
            if (result.nonJson) {
                throw new DispatchError("INVALID_API_RESPONSE", `HTTP ${status}，接口响应不是有效 JSON`, status);
            }
            if (!result.ok)
                throw errorForStatus(status, result.payload);
            const payload = result.payload;
            if (payload?.status !== "SUCCESS") {
                throw new DispatchError("API_STATUS_FAILED", apiErrorMessage(payload, "接口返回失败状态"), status);
            }
            return payload;
        }
    };
}

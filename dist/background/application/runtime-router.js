import { DispatchError, toDispatchError } from "../../shared/errors.js";
function getSenderTabId(sender) {
    const tabId = sender.tab?.id;
    if (!Number.isInteger(tabId))
        throw new DispatchError("INVALID_TAB", "无法识别当前 Dispatch 页面");
    return tabId;
}
function sendFailure(error, sendResponse, fallback = "UNKNOWN_ERROR") {
    const dispatchError = toDispatchError(error, fallback);
    sendResponse({
        ok: false,
        code: dispatchError instanceof DispatchError ? dispatchError.code : fallback,
        error: dispatchError.message
    });
}
function sendPromiseResponse(promise, sendResponse, selectData = (value) => value) {
    void promise.then((value) => {
        sendResponse({ ok: true, data: selectData(value) });
    }).catch((error) => sendFailure(error, sendResponse));
    return true;
}
export function createRuntimeMessageHandler(application) {
    return (rawMessage, sender, sendResponse) => {
        if (!rawMessage || typeof rawMessage !== "object")
            return false;
        const message = rawMessage;
        if (message.type === "GET_STATE") {
            void application.profileStore.get().then((state) => {
                sendResponse({ ok: true, state });
            }).catch((error) => sendFailure(error, sendResponse));
            return true;
        }
        if (message.type === "REFRESH_PROFILE") {
            let tabId;
            try {
                tabId = getSenderTabId(sender);
            }
            catch (error) {
                sendFailure(error, sendResponse);
                return false;
            }
            void application.authService.validate(tabId).then((authState) => {
                sendResponse({ ok: true, state: authState.profileState });
            }).catch(async (error) => {
                try {
                    await application.profileStore.clear();
                }
                catch { /* Current error remains authoritative. */ }
                sendFailure(error, sendResponse, "AUTH_PROFILE_FAILED");
            });
            return true;
        }
        if (message.type === "MISROUTE_RELOGIN") {
            let tabId;
            try {
                tabId = getSenderTabId(sender);
            }
            catch (error) {
                sendFailure(error, sendResponse);
                return false;
            }
            return sendPromiseResponse(application.authService.clearCurrentToken(tabId), sendResponse);
        }
        if (message.type === "CONTACT_LOOKUP" || message.type === "CONTACT_UPDATE") {
            let tabId;
            try {
                tabId = getSenderTabId(sender);
            }
            catch (error) {
                sendFailure(error, sendResponse);
                return false;
            }
            const operation = message.type === "CONTACT_LOOKUP"
                ? application.contactService.lookup(tabId, message)
                : application.contactService.update(tabId, message);
            return sendPromiseResponse(operation, sendResponse, (payload) => payload.data);
        }
        if (message.type === "WEIGHT_DRIVE_UPLOAD") {
            return sendPromiseResponse(application.weightArchiveService.uploadImage(message), sendResponse);
        }
        if (message.type === "WEIGHT_SHEETS_APPEND") {
            return sendPromiseResponse(application.weightArchiveService.appendAuditRow(message), sendResponse);
        }
        if (message.type === "MISROUTE_REGISTER") {
            let tabId;
            try {
                tabId = getSenderTabId(sender);
            }
            catch (error) {
                sendFailure(error, sendResponse);
                return false;
            }
            return sendPromiseResponse(application.misrouteService.register(tabId, message), sendResponse);
        }
        return false;
    };
}

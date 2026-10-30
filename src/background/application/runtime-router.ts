import type { Application } from "./container.js";
import type {
  ContactLookupRequest,
  ContactUpdateRequest,
  MisrouteRegisterRequest,
  RuntimeRequest,
  WeightDriveUploadRequest,
  WeightSheetAppendRequest
} from "../../shared/protocol.js";
import {
  DispatchError,
  toDispatchError,
  type DispatchErrorCode
} from "../../shared/errors.js";

type SendResponse = (response: unknown) => void;

function getSenderTabId(sender: chrome.runtime.MessageSender): number {
  const tabId = sender.tab?.id;
  if (!Number.isInteger(tabId)) throw new DispatchError("INVALID_TAB", "无法识别当前 Dispatch 页面");
  return tabId as number;
}

function sendFailure(
  error: unknown,
  sendResponse: SendResponse,
  fallback: DispatchErrorCode = "UNKNOWN_ERROR"
): void {
  const dispatchError = toDispatchError(error, fallback);
  sendResponse({
    ok: false,
    code: dispatchError instanceof DispatchError ? dispatchError.code : fallback,
    error: dispatchError.message
  });
}

function sendPromiseResponse<T>(
  promise: Promise<T>,
  sendResponse: SendResponse,
  selectData: (value: T) => unknown = (value) => value
): true {
  void promise.then((value) => {
    sendResponse({ ok: true, data: selectData(value) });
  }).catch((error: unknown) => sendFailure(error, sendResponse));
  return true;
}

export function createRuntimeMessageHandler(application: Application) {
  return (
    rawMessage: unknown,
    sender: chrome.runtime.MessageSender,
    sendResponse: SendResponse
  ): boolean => {
    if (!rawMessage || typeof rawMessage !== "object") return false;
    const message = rawMessage as RuntimeRequest;

    if (message.type === "GET_STATE") {
      void application.profileStore.get().then((state) => {
        sendResponse({ ok: true, state });
      }).catch((error: unknown) => sendFailure(error, sendResponse));
      return true;
    }

    if (message.type === "REFRESH_PROFILE") {
      let tabId: number;
      try {
        tabId = getSenderTabId(sender);
      } catch (error) {
        sendFailure(error, sendResponse);
        return false;
      }
      void application.authService.validate(tabId).then((authState) => {
        sendResponse({ ok: true, state: authState.profileState });
      }).catch(async (error: unknown) => {
        try { await application.profileStore.clear(); } catch { /* Current error remains authoritative. */ }
        sendFailure(error, sendResponse, "AUTH_PROFILE_FAILED");
      });
      return true;
    }

    if (message.type === "MISROUTE_RELOGIN") {
      let tabId: number;
      try {
        tabId = getSenderTabId(sender);
      } catch (error) {
        sendFailure(error, sendResponse);
        return false;
      }
      return sendPromiseResponse(application.authService.clearCurrentToken(tabId), sendResponse);
    }

    if (message.type === "CONTACT_LOOKUP" || message.type === "CONTACT_UPDATE") {
      let tabId: number;
      try {
        tabId = getSenderTabId(sender);
      } catch (error) {
        sendFailure(error, sendResponse);
        return false;
      }
      const operation = message.type === "CONTACT_LOOKUP"
        ? application.contactService.lookup(tabId, message as ContactLookupRequest)
        : application.contactService.update(tabId, message as ContactUpdateRequest);
      return sendPromiseResponse(operation, sendResponse, (payload) => payload.data);
    }

    if (message.type === "WEIGHT_DRIVE_UPLOAD") {
      return sendPromiseResponse(
        application.weightArchiveService.uploadImage(message as WeightDriveUploadRequest),
        sendResponse
      );
    }

    if (message.type === "WEIGHT_SHEETS_APPEND") {
      return sendPromiseResponse(
        application.weightArchiveService.appendAuditRow(message as WeightSheetAppendRequest),
        sendResponse
      );
    }

    if (message.type === "MISROUTE_REGISTER") {
      let tabId: number;
      try {
        tabId = getSenderTabId(sender);
      } catch (error) {
        sendFailure(error, sendResponse);
        return false;
      }
      return sendPromiseResponse(
        application.misrouteService.register(tabId, message as MisrouteRegisterRequest),
        sendResponse
      );
    }

    return false;
  };
}

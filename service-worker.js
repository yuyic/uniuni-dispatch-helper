// Legacy behavior baseline for migration tests. Chrome loads dist/background/service-worker.js.
importScripts(
  "service-worker-core.js",
  "operation-log-service.js",
  "contact-service.js",
  "google-weight-service.js",
  "misroute-service.js",
  "incident-batch-service.js"
);

// Remove credentials saved by versions before 0.3.0. Current versions only use session storage.
void chrome.storage.local.remove(SAVED_STATE_KEY);

async function togglePanelInTab(tabId, source) {
  if (!Number.isInteger(tabId)) return;
  try {
    await chrome.tabs.sendMessage(tabId, { type: "TOGGLE_PANEL", source });
  } catch {
    // The content script is intentionally absent on non-dispatch pages.
  }
}

function getSenderTabId(sender) {
  const tabId = sender.tab?.id;
  if (!Number.isInteger(tabId)) {
    throw new DispatchError("INVALID_TAB", "无法识别当前 Dispatch 页面");
  }
  return tabId;
}

function sendPromiseResponse(promise, sendResponse, selectData = (value) => value) {
  void promise.then((value) => {
    sendResponse({ ok: true, data: selectData(value) });
  }).catch((error) => {
    const dispatchError = toDispatchError(error);
    sendResponse({
      ok: false,
      code: dispatchError.code || "UNKNOWN_ERROR",
      error: dispatchError.message
    });
  });
  return true;
}

chrome.action.onClicked.addListener((tab) => {
  if (tab.url?.startsWith(`${DISPATCH_ORIGIN}/`)) {
    void togglePanelInTab(tab.id, "action");
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== "toggle-dispatch-panel") return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.url?.startsWith(`${DISPATCH_ORIGIN}/`)) {
    await togglePanelInTab(tab.id, "command");
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "GET_STATE") {
    void chrome.storage.session.get(SAVED_STATE_KEY).then((result) => {
      sendResponse({ ok: true, state: result[SAVED_STATE_KEY] || null });
    }).catch((error) => {
      sendResponse({ ok: false, error: error.message });
    });
    return true;
  }

  if (message?.type === "REFRESH_PROFILE") {
    let tabId;
    try {
      tabId = getSenderTabId(sender);
    } catch (error) {
      const dispatchError = toDispatchError(error);
      sendResponse({ ok: false, code: dispatchError.code, error: dispatchError.message });
      return false;
    }

    void validateAuthentication(tabId).then((authState) => {
      sendResponse({ ok: true, state: authState.profileState });
    }).catch(async (error) => {
      const profileError = toDispatchError(error, "AUTH_PROFILE_FAILED");
      try {
        await chrome.storage.session.remove(SAVED_STATE_KEY);
      } catch {
        // The active request result is still authoritative if session cleanup fails.
      }
      sendResponse({
        ok: false,
        code: profileError.code || "AUTH_PROFILE_FAILED",
        error: profileError.message
      });
    });
    return true;
  }

  if (message?.type === "CONTACT_LOOKUP" || message?.type === "CONTACT_UPDATE") {
    let tabId;
    try {
      tabId = getSenderTabId(sender);
    } catch (error) {
      const dispatchError = toDispatchError(error);
      sendResponse({ ok: false, code: dispatchError.code, error: dispatchError.message });
      return false;
    }

    const operation = message.type === "CONTACT_LOOKUP"
      ? lookupContactInformation(tabId, message)
      : updateContactInformation(tabId, message);
    return sendPromiseResponse(operation, sendResponse, (payload) => payload.data);
  }

  if (message?.type === "WEIGHT_DRIVE_UPLOAD") {
    return sendPromiseResponse(uploadWeightImageToDrive(message), sendResponse);
  }

  if (message?.type === "WEIGHT_SHEETS_APPEND") {
    return sendPromiseResponse(appendWeightAuditRow(message), sendResponse);
  }

  if (message?.type === "MISROUTE_REGISTER") {
    let tabId;
    try {
      tabId = getSenderTabId(sender);
    } catch (error) {
      const dispatchError = toDispatchError(error);
      sendResponse({ ok: false, code: dispatchError.code, error: dispatchError.message });
      return false;
    }
    return sendPromiseResponse(registerMisroute(tabId, message), sendResponse);
  }

  if (message?.type === "MISROUTE_RELOGIN") {
    let tabId;
    try {
      tabId = getSenderTabId(sender);
    } catch (error) {
      const dispatchError = toDispatchError(error);
      sendResponse({ ok: false, code: dispatchError.code, error: dispatchError.message });
      return false;
    }
    return sendPromiseResponse(clearCurrentAuthToken(tabId), sendResponse);
  }

  return false;
});

chrome.runtime.onConnect.addListener(handleIncidentBatchPort);

chrome.cookies.onChanged.addListener((changeInfo) => {
  const cookie = changeInfo.cookie;
  if (
    cookie.name !== "auth_token" ||
    !(cookie.domain === "dispatch-api.uniuni.ca" || cookie.domain.endsWith(".uniuni.ca"))
  ) return;

  void chrome.tabs.query({ url: `${DISPATCH_ORIGIN}/*` }).then((tabs) => {
    for (const tab of tabs) {
      if (Number.isInteger(tab.id)) {
        void chrome.tabs.sendMessage(tab.id, {
          type: "AUTH_STATE_CHANGED",
          removed: changeInfo.removed
        }).catch(() => { });
      }
    }
  });
});

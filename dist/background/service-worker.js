import { createApplication } from "./application/container.js";
import { createRuntimeMessageHandler } from "./application/runtime-router.js";
import { DISPATCH_ORIGIN } from "./config.js";
import { SAVED_STATE_KEY } from "./infrastructure/chrome-profile-store.js";
const application = createApplication();
const handleRuntimeMessage = createRuntimeMessageHandler(application);
// Versions before 0.3.0 used local storage. Current versions only use session storage.
void chrome.storage.local.remove(SAVED_STATE_KEY);
async function togglePanelInTab(tabId, source) {
    if (!Number.isInteger(tabId))
        return;
    try {
        await chrome.tabs.sendMessage(tabId, { type: "TOGGLE_PANEL", source });
    }
    catch {
        // The content script is intentionally absent on non-dispatch pages.
    }
}
chrome.action.onClicked.addListener((tab) => {
    if (tab.url?.startsWith(`${DISPATCH_ORIGIN}/`))
        void togglePanelInTab(tab.id, "action");
});
chrome.commands.onCommand.addListener(async (command) => {
    if (command !== "toggle-dispatch-panel")
        return;
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.url?.startsWith(`${DISPATCH_ORIGIN}/`))
        await togglePanelInTab(tab.id, "command");
});
chrome.runtime.onMessage.addListener(handleRuntimeMessage);
chrome.runtime.onConnect.addListener((port) => application.incidentBatchService.handlePort(port));
chrome.cookies.onChanged.addListener((changeInfo) => {
    const cookie = changeInfo.cookie;
    if (cookie.name !== "auth_token" ||
        !(cookie.domain === "dispatch-api.uniuni.ca" || cookie.domain.endsWith(".uniuni.ca")))
        return;
    void chrome.tabs.query({ url: `${DISPATCH_ORIGIN}/*` }).then((tabs) => {
        for (const tab of tabs) {
            if (Number.isInteger(tab.id)) {
                void chrome.tabs.sendMessage(tab.id, {
                    type: "AUTH_STATE_CHANGED",
                    removed: changeInfo.removed
                }).catch(() => undefined);
            }
        }
    });
});

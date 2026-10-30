import { systemClock } from "../ports.js";
export const SAVED_STATE_KEY = "uniuniDispatchState";
export function createChromeProfileStore(storage = chrome.storage.session, clock = systemClock) {
    return {
        async get() {
            const result = await storage.get(SAVED_STATE_KEY);
            return result[SAVED_STATE_KEY] ?? null;
        },
        async save(profile, tabId) {
            const state = {
                profile,
                capturedAt: clock.now().toISOString(),
                sourceTabId: tabId
            };
            await storage.set({ [SAVED_STATE_KEY]: state });
            return state;
        },
        async clear() {
            await storage.remove(SAVED_STATE_KEY);
        }
    };
}

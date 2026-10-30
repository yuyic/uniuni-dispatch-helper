import type { Clock, ProfileStore } from "../ports.js";
import { systemClock } from "../ports.js";
import type { Profile, SavedProfileState } from "../../shared/protocol.js";

export const SAVED_STATE_KEY = "uniuniDispatchState";

export function createChromeProfileStore(
  storage: chrome.storage.StorageArea = chrome.storage.session,
  clock: Clock = systemClock
): ProfileStore {
  return {
    async get(): Promise<SavedProfileState | null> {
      const result = await storage.get(SAVED_STATE_KEY);
      return (result[SAVED_STATE_KEY] as SavedProfileState | undefined) ?? null;
    },

    async save(profile: Profile, tabId: number): Promise<SavedProfileState> {
      const state: SavedProfileState = {
        profile,
        capturedAt: clock.now().toISOString(),
        sourceTabId: tabId
      };
      await storage.set({ [SAVED_STATE_KEY]: state });
      return state;
    },

    async clear(): Promise<void> {
      await storage.remove(SAVED_STATE_KEY);
    }
  };
}

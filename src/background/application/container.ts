import type { Clock } from "../ports.js";
import { systemClock } from "../ports.js";
import { createChromeProfileStore } from "../infrastructure/chrome-profile-store.js";
import { createChromeDispatchClient } from "../infrastructure/chrome-dispatch-client.js";
import { createChromeDeliverySecureClient } from "../infrastructure/chrome-delivery-secure-client.js";
import { createChromeAuthService } from "../infrastructure/chrome-auth-service.js";
import { createGoogleClient } from "../infrastructure/google-client.js";
import { createOperationLogService } from "../features/operation-log/index.js";
import { createContactService } from "../features/contact/index.js";
import { createWeightArchiveService } from "../features/weight-archive/index.js";
import { createMisrouteService } from "../features/misroute/index.js";
import { createIncidentBatchService } from "../features/incident/index.js";

export function createApplication({
  chromeApi = chrome,
  fetchImpl = fetch,
  clock = systemClock
}: {
  chromeApi?: typeof chrome;
  fetchImpl?: typeof fetch;
  clock?: Clock;
} = {}) {
  const profileStore = createChromeProfileStore(chromeApi.storage.session, clock);
  const dispatchClient = createChromeDispatchClient(chromeApi);
  const deliverySecureClient = createChromeDeliverySecureClient(chromeApi);
  const authService = createChromeAuthService({ chromeApi, dispatchClient, profileStore, clock });
  const googleClient = createGoogleClient(chromeApi, fetchImpl);
  const operationLogService = createOperationLogService({ authService, dispatchClient });
  const contactService = createContactService({ authService, dispatchClient, operationLogService });
  const weightArchiveService = createWeightArchiveService({ googleClient, clock });
  const misrouteService = createMisrouteService({
    authService,
    dispatchClient,
    deliverySecureClient,
    googleClient,
    operationLogService,
    clock
  });
  const incidentBatchService = createIncidentBatchService({ authService, dispatchClient });

  return {
    profileStore,
    authService,
    contactService,
    weightArchiveService,
    misrouteService,
    incidentBatchService
  };
}

export type Application = ReturnType<typeof createApplication>;

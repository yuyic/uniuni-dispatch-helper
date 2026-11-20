const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const vm = require("node:vm");
const { constants, generateKeyPairSync, privateEncrypt, publicDecrypt } = require("node:crypto");

const root = path.join(__dirname, "..");
const distUrl = (relativePath) => pathToFileURL(path.join(root, "dist", relativePath));

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

function authServiceStub() {
  const authState = {
    authToken: "dispatch-test-token",
    profileState: {
      profile: { username: "Dispatcher" },
      capturedAt: "2026-10-27T12:00:00.000Z",
      sourceTabId: 1
    }
  };
  return {
    authState,
    service: {
      async validate() { return authState; },
      async readCurrentToken() { return authState.authToken; },
      async clearCurrentToken() {},
      async requestReadOnly() { throw new Error("not configured"); },
      requireUsername(state) { return state.profileState.profile.username; }
    }
  };
}

async function testContactFeature() {
  const {
    createContactLookupUrl,
    createContactLookupUrls,
    createOrderUpdatePayload,
    createContactService
  } = await import(distUrl("background/features/contact/index.js"));

  const detailUrl = createContactLookupUrl({
    type: "CONTACT_LOOKUP",
    lookupType: "detail",
    tno: " TNO-1 "
  });
  assert.equal(detailUrl.searchParams.get("tno"), "TNO-1");

  const historyUrl = createContactLookupUrl({
    type: "CONTACT_LOOKUP",
    lookupType: "history",
    queryBy: "phone",
    value: "(204) 555-1234",
    zipcode: "R3C 0V8"
  });
  assert.equal(historyUrl.searchParams.get("mobile"), "+12045551234");
  assert.equal(historyUrl.searchParams.get("zipcode"), "R3C 0V8");
  assert.deepEqual(
    createContactLookupUrls({
      type: "CONTACT_LOOKUP",
      lookupType: "history",
      queryBy: "phone",
      value: "(204) 555-1234",
      zipcode: "R3C0V8"
    }).map((url) => url.searchParams.get("zipcode")),
    ["R3C 0V8", "R3C0V8"]
  );

  assert.deepEqual(createOrderUpdatePayload({
    type: "CONTACT_UPDATE",
    field: "pin",
    orderId: 185306146,
    address: "14 Aspen Hill Pl, Winnipeg, MB R3Y 0E6",
    zipcode: "R3Y 0E6",
    lat: "49.78645",
    lng: "-97.18744"
  }), {
    order_id: 185306146,
    address: "14 Aspen Hill Pl, Winnipeg, MB R3Y 0E6",
    lng: "-97.18744",
    lat: "49.78645",
    zipcode: "R3Y 0E6"
  });

  assert.deepEqual(createOrderUpdatePayload({
    type: "CONTACT_UPDATE",
    field: "weight",
    orderId: 42,
    totalWeight: "1.250",
    weightUom: "KGS"
  }), { order_id: 42, total_weight: "1.250", weight_uom: "KGS" });

  const { service: authService } = authServiceStub();
  const lookupRequests = [];
  const lookupService = createContactService({
    authService,
    dispatchClient: {
      async request(_tabId, request) {
        lookupRequests.push(request);
        const zipcode = new URL(request.url).searchParams.get("zipcode");
        return {
          status: "SUCCESS",
          data: {
            data: zipcode === "R3C 0V8"
              ? [{ order_id: 1 }, { order_id: 2 }]
              : [{ order_id: 1 }, { order_id: 3 }]
          }
        };
      }
    },
    operationLogService: { async insert() { assert.fail("lookup must not insert a log"); } }
  });
  const lookupPayload = await lookupService.lookup(1, {
    type: "CONTACT_LOOKUP",
    lookupType: "history",
    queryBy: "phone",
    value: "2045551234",
    zipcode: "R3C 0V8"
  });
  assert.equal(lookupRequests.length, 2);
  assert.deepEqual(lookupPayload.data.data.map((item) => item.order_id), [1, 2, 3]);

  const requests = [];
  const logs = [];
  const contactService = createContactService({
    authService,
    dispatchClient: {
      async request(tabId, request) {
        requests.push({ tabId, request });
        return { status: "SUCCESS", data: { updated: true } };
      }
    },
    operationLogService: {
      async insert(tabId, authState, options) {
        logs.push({ tabId, authState, options });
        return { status: "SUCCESS", data: {} };
      }
    }
  });

  await contactService.update(1, {
    type: "CONTACT_UPDATE",
    field: "address",
    orderId: 42,
    value: "123 Main St"
  });
  assert.equal(requests[0].request.url, "https://dispatch-api.uniuni.ca/map/editorder");
  assert.deepEqual(requests[0].request.body, { order_id: 42, address: "123 Main St" });
  assert.deepEqual(logs[0].options, {
    orderId: 42,
    operationType: 1,
    description: "EDIT_DESTINATION"
  });

  const failedService = createContactService({
    authService,
    dispatchClient: { async request() { throw new Error("edit failed"); } },
    operationLogService: { async insert() { assert.fail("log must not run after failed edit"); } }
  });
  await assert.rejects(() => failedService.update(1, {
    type: "CONTACT_UPDATE",
    field: "address",
    orderId: 42,
    value: "456 Other St"
  }), /edit failed/);
}

async function testOperationLogFeature() {
  const { createOperationLogPayload } = await import(
    distUrl("background/features/operation-log/index.js")
  );
  const { service: authService, authState } = authServiceStub();
  assert.deepEqual(createOperationLogPayload(authService, authState, {
    orderId: 12,
    operationCode: 219,
    operationType: 0
  }), {
    order_id: 12,
    operator: "Dispatcher",
    operation_code: 219,
    operation_type: 0,
    description: "",
    memo: ""
  });
}

async function testIncidentFeature() {
  const {
    isIncidentEligible,
    createIncidentProgressPayloads,
    createIncidentBatchService
  } = await import(distUrl("background/features/incident/index.js"));

  assert.equal(isIncidentEligible({ id: 1, status: 1, incident_type: 2, pathInfo: "DELIVERED" }), true);
  assert.equal(isIncidentEligible({
    id: 2,
    status: 1,
    incident_type: 2,
    pathInfo: "GATEWAY_TRANSIT",
    current_location: 16
  }), false);
  assert.equal(isIncidentEligible({
    id: 3,
    status: 1,
    incident_type: 2,
    pathInfo: "WRONG_ROUTE_PARCEL"
  }), true);

  const grouped = createIncidentProgressPayloads([
    { id: 1, trackingNo: "A", pathInfo: "DELIVERED" },
    { id: 2, trackingNo: "B", pathInfo: "DELIVERED" },
    { id: 3, trackingNo: "C", pathInfo: "TRANSSHIPMENT_COMPLETE" }
  ]);
  assert.equal(grouped.length, 2);
  assert.deepEqual(grouped[0].incident_ids, [1, 2]);
  assert.equal(grouped[0].caused_by_detail, null);

  const listeners = {};
  const posted = [];
  const requests = [];
  const auth = authServiceStub();
  let page = 0;
  auth.service.requestReadOnly = async () => {
    page += 1;
    return {
      status: "SUCCESS",
      data: {
        data: page === 1
          ? [{ id: 10, status: 1, incident_type: 2, tracking_no: "T10", pathInfo: "DELIVERED" }]
          : [{ id: 11, status: 1, incident_type: 2, tracking_no: "T11", pathInfo: "OTHER" }],
        current_page: page,
        last_page: 2
      }
    };
  };
  const service = createIncidentBatchService({
    authService: auth.service,
    dispatchClient: {
      async request(_tabId, request) {
        requests.push(request);
        if (request.url.endsWith("/progress")) {
          return { status: "SUCCESS", data: [{ id: 10, success: true }] };
        }
        return { status: "SUCCESS", data: {} };
      }
    }
  });
  service.handlePort({
    name: "incident-batch",
    sender: { tab: { id: 1, url: "https://dispatch.uniuni.ca/" } },
    postMessage(message) { posted.push(message); },
    disconnect() {},
    onMessage: { addListener(listener) { listeners.message = listener; } },
    onDisconnect: { addListener(listener) { listeners.disconnect = listener; } }
  });

  listeners.message({ type: "START_BATCH_SEARCH", fromTimestamp: 1, toTimestamp: 2 });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(posted.at(-1).type, "BATCH_CONFIRMATION_REQUIRED");
  assert.equal(posted.at(-1).count, 1);
  listeners.message({ type: "CONFIRM_BATCH" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(posted.at(-1).type, "BATCH_COMPLETE");
  assert.equal(posted.at(-1).results[0].success, true);
  assert.equal(requests.filter((request) => request.method === "PUT").length, 2);
}

function createMisrouteGoogleClient(events, marker = "OTHER") {
  return {
    async fetch(url, options = {}) {
      if (url.includes("values:batchGetByDataFilter")) {
        events.push({ kind: "sheet-read", url, options });
        return jsonResponse({ valueRanges: [{ valueRange: { values: [[marker]] } }] });
      }
      const spreadsheetId = /\/spreadsheets\/([^:]+):batchUpdate/.exec(url)?.[1];
      events.push({ kind: "sheet-write", spreadsheetId, options });
      return jsonResponse({ spreadsheetId });
    }
  };
}

async function testMisrouteFeature() {
  const { createMisrouteService, getOrderTypeText } = await import(
    distUrl("background/features/misroute/index.js")
  );
  assert.equal(getOrderTypeText(0), "Local delivery");
  assert.equal(getOrderTypeText("2"), "Local delivery");
  assert.equal(getOrderTypeText(1), "GV B2C");
  assert.equal(getOrderTypeText(10), "GV B2B");
  assert.equal(getOrderTypeText(null), "N/A");
  assert.equal(getOrderTypeText(99), "N/A");
  const auth = authServiceStub();
  const events = [];
  const operationLogs = [];
  const service = createMisrouteService({
    authService: auth.service,
    dispatchClient: {
      async request(_tabId, request) {
        const url = new URL(request.url);
        events.push({ kind: "dispatch", path: url.pathname, request });
        if (url.pathname === "/map/getorderdetail") {
          return {
            status: "SUCCESS",
            data: {
              tracking: {
                order_id: 180950606,
                order_sn: "20261013180950606",
                tno: "JY26CAA0U075475749",
                segment: "YYZ-YWG"
              },
              orders: {
                order_id: 180950607,
                type: 2,
                latest_status: 100,
                shipping_staff_id: 55517,
                partner_name: "Partner A",
                zipcode: "R3C 0V8",
                address: "123 Main St"
              }
            }
          };
        }
        return { status: "SUCCESS", data: {} };
      }
    },
    deliverySecureClient: {
      async submit() { assert.fail("delivery secure must not run for a non-YWG segment"); }
    },
    googleClient: createMisrouteGoogleClient(events),
    operationLogService: {
      async insert(_tabId, _authState, options) {
        operationLogs.push(options);
        return { status: "SUCCESS", data: {} };
      }
    },
    clock: { now: () => new Date(2026, 9, 27) }
  });

  const result = await service.register(1, {
    type: "MISROUTE_REGISTER",
    tno: " JY26CAA0U075475749 "
  });
  assert.deepEqual(result, {
    orderId: 180950606,
    trackingNo: "JY26CAA0U075475749",
    segment: "YYZ-YWG",
    orderTypeText: "Local delivery",
    driverTransferProcessed: false,
    deliverySecureProcessed: false,
    wrongCityProcessed: true
  });
  assert.deepEqual(events.filter((event) => event.kind === "dispatch").map((event) => event.path), [
    "/map/getorderdetail",
    "/driver/updateshippingstatus",
    "/business/editexception"
  ]);
  assert.deepEqual(operationLogs.map((log) => log.description), [
    "OPERATION_EXCEPTION",
    undefined
  ]);
  const sheetWrites = events.filter((event) => event.kind === "sheet-write");
  assert.equal(sheetWrites.length, 2);
  const firstBody = JSON.parse(sheetWrites[0].options.body);
  assert.equal(firstBody.requests.filter((request) => request.insertDimension).length, 2);
  assert.deepEqual(
    firstBody.requests.at(-1).updateCells.rows[0].values.slice(0, 6)
      .map((cell) => cell.userEnteredValue?.stringValue),
    ["2026-10-27", "Marcus", "JY26CAA0U075475749", "Partner A", "YWG", "R3C 0V8"]
  );
}

async function testMisrouteDeliverySecureFlow() {
  const { createMisrouteService } = await import(distUrl("background/features/misroute/index.js"));
  const auth = authServiceStub();
  const sequence = [];
  const operationLogs = [];
  const googleEvents = [];
  const service = createMisrouteService({
    authService: auth.service,
    dispatchClient: {
      async request(_tabId, request) {
        const path = new URL(request.url).pathname;
        sequence.push(path);
        if (path === "/map/getorderdetail") {
          return {
            status: "SUCCESS",
            data: {
              tracking: {
                order_id: 182779841,
                order_sn: "ORDER-182779841",
                tno: "TNO-SECURE",
                segment: "YWG-YYZ"
              },
              orders: {
                order_id: 182779842,
                latest_status: 202,
                shipping_staff_id: 55517,
                partner_name: "Partner Secure",
                zipcode: "R3C 0V8",
                address: "123 Secure St"
              }
            }
          };
        }
        return { status: "SUCCESS", data: {} };
      }
    },
    deliverySecureClient: {
      async submit(_tabId, fields) {
        sequence.push("delivery-secure");
        assert.deepEqual(fields, {
          orderId: 182779842,
          deliveryResult: 1,
          failedReason: 3
        });
        return { biz_code: "DELIVERY.SUBMIT.SUCCESS", biz_message: "ok" };
      }
    },
    googleClient: createMisrouteGoogleClient(googleEvents, "YWG"),
    operationLogService: {
      async insert(_tabId, _authState, options) {
        sequence.push(`log-${options.operationCode ?? 0}-${options.operationType}`);
        operationLogs.push(options);
        return { status: "SUCCESS", data: {} };
      }
    },
    clock: { now: () => new Date(2026, 9, 30) }
  });

  const result = await service.register(1, { type: "MISROUTE_REGISTER", tno: "TNO-SECURE" });
  assert.equal(result.deliverySecureProcessed, true);
  assert.deepEqual(sequence.slice(0, 5), [
    "/map/getorderdetail",
    "delivery-secure",
    "log-211-0",
    "/map/assignorderstodriver",
    "log-0-4"
  ]);
  assert.deepEqual(operationLogs[0], {
    orderId: 182779841,
    operationCode: 211,
    operationType: 0
  });

  const failingService = createMisrouteService({
    authService: auth.service,
    dispatchClient: {
      async request(_tabId, request) {
        if (new URL(request.url).pathname !== "/map/getorderdetail") {
          assert.fail("assignment must not run after a failed delivery secure response");
        }
        return {
          status: "SUCCESS",
          data: {
            tracking: {
              order_id: 182779841,
              order_sn: "ORDER-182779841",
              tno: "TNO-SECURE",
              segment: "YWG-YYZ"
            },
            orders: {
              order_id: 182779842,
              latest_status: 231,
              shipping_staff_id: 55517,
              partner_name: "Partner Secure",
              zipcode: "R3C 0V8",
              address: "123 Secure St"
            }
          }
        };
      }
    },
    deliverySecureClient: {
      async submit() {
        return { biz_code: "DELIVERY.AUTH.INVALID", biz_message: "Please login again" };
      }
    },
    googleClient: { async fetch() { assert.fail("Sheets must not run after delivery secure failure"); } },
    operationLogService: { async insert() { assert.fail("logs must not run after delivery secure failure"); } },
    clock: { now: () => new Date(2026, 9, 30) }
  });
  await assert.rejects(
    () => failingService.register(1, { type: "MISROUTE_REGISTER", tno: "TNO-SECURE" }),
    (error) => error.code === "DELIVERY_RELOGIN_REQUIRED" && error.message === "Please login again"
  );
}

async function testWeightArchiveFeature() {
  const {
    getWeightFolderName,
    parseWeightImageDataUrl,
    createWeightArchiveService
  } = await import(distUrl("background/features/weight-archive/index.js"));
  assert.equal(getWeightFolderName(new Date(2026, 1, 15)), "0201-0215");
  assert.equal(getWeightFolderName(new Date(2024, 1, 16)), "0216-0229");
  assert.equal(parseWeightImageDataUrl("data:image/png;base64,YQ==").byteLength, 1);

  const requests = [];
  const service = createWeightArchiveService({
    googleClient: {
      async fetch(url, options = {}) {
        requests.push({ url, options });
        if (url.includes("fields=sheets.properties")) {
          return jsonResponse({ sheets: [{ properties: { sheetId: 2078538954, title: "Weight" } }] });
        }
        if (url.includes("/values/") && !options.method) {
          return jsonResponse({ values: [["header"], ["existing"]] });
        }
        if (url.includes("/values/")) {
          return jsonResponse({
            spreadsheetId: "1AaReCtojGzjpOqYSLClXZHOo8yZbt6FPrasRxNAfYZk",
            updatedRange: "'Weight'!A3:E3"
          });
        }
        throw new Error(`unexpected request: ${url}`);
      }
    },
    clock: { now: () => new Date(2026, 9, 27) }
  });
  const result = await service.appendAuditRow({
    type: "WEIGHT_SHEETS_APPEND",
    trackingNo: "TNO-1",
    originalWeight: "1",
    originalWeightUom: "KGS",
    totalWeight: "2.5",
    weightUom: "LBS"
  });
  assert.equal(result.updatedRange, "'Weight'!A3:E3");
  const updateBody = JSON.parse(requests.at(-1).options.body);
  assert.deepEqual(updateBody.values[0], ["2026-10-27", "", "TNO-1", "1KGS", "2.5LBS"]);
}

async function testGoogleClientSharesAuthRequest() {
  const { createGoogleClient } = await import(distUrl("background/infrastructure/google-client.js"));
  let authCalls = 0;
  let release;
  const client = createGoogleClient({
    identity: {
      getAuthToken() {
        authCalls += 1;
        return new Promise((resolve) => { release = () => resolve({ token: "shared-token" }); });
      },
      async removeCachedAuthToken() {}
    }
  }, async () => jsonResponse({ ok: true }));
  const first = client.fetch("https://example.test/one");
  const second = client.fetch("https://example.test/two");
  assert.equal(authCalls, 1);
  release();
  await Promise.all([first, second]);
}

async function testDispatchAndAuthAdapters() {
  const { createChromeDispatchClient } = await import(
    distUrl("background/infrastructure/chrome-dispatch-client.js")
  );
  const { createChromeAuthService } = await import(
    distUrl("background/infrastructure/chrome-auth-service.js")
  );
  const { createChromeDeliverySecureClient } = await import(
    distUrl("background/infrastructure/chrome-delivery-secure-client.js")
  );

  const pageRequests = [];
  const previousWindow = globalThis.window;
  const previousFetch = globalThis.fetch;
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const privateKeyBody = privateKey.export({ type: "pkcs8", format: "pem" })
    .replace(/-----[^-]+-----/g, "")
    .replace(/\s/g, "");
  let nodeRsaCalls = 0;
  class DispatchNodeRsa {
    constructor(pem) {
      this.pem = pem;
    }

    encryptPrivate(value, encoding) {
      nodeRsaCalls += 1;
      assert.equal(encoding, "base64");
      return privateEncrypt({
        key: this.pem,
        padding: constants.RSA_PKCS1_PADDING
      }, Buffer.from(JSON.stringify(value))).toString("base64");
    }
  }
  const webpackRequire = (moduleId) => webpackRequire.c[moduleId]?.exports;
  webpackRequire.c = { nodeRsa: { exports: DispatchNodeRsa } };
  webpackRequire.m = {};
  const webpackJsonp = [];
  webpackJsonp.push = (payload) => {
    const factories = payload[1] ?? {};
    Object.assign(webpackRequire.m, factories);
    for (const entry of payload[2] ?? []) {
      const moduleId = entry[0];
      const module = { exports: {} };
      webpackRequire.c[moduleId] = module;
      factories[moduleId](module, module.exports, webpackRequire);
    }
    return webpackJsonp.length;
  };
  globalThis.window = {
    location: { origin: "https://dispatch.uniuni.ca" },
    "webpackJsonpuni-express-map": webpackJsonp,
    localStorage: {
      getItem(key) {
        if (key === "rsa_privacy_key") return privateKeyBody;
        if (key === "user_city") return "16";
        return null;
      }
    }
  };
  globalThis.fetch = async (url, options) => {
    pageRequests.push({ url, options });
    if (String(url).includes("delivery-service-api.uniuni.ca")) {
      return jsonResponse({ biz_code: "DELIVERY.SUBMIT.SUCCESS", biz_data: {} });
    }
    return jsonResponse({ status: "SUCCESS", data: { updated: true } });
  };
  const chromeApi = {
    tabs: { async get() { return { url: "https://dispatch.uniuni.ca/" }; } },
    scripting: {
      async executeScript(injection) {
        return [{ result: await injection.func(...injection.args) }];
      }
    }
  };

  try {
    const client = createChromeDispatchClient(chromeApi);
    const body = { explicit_null: null, value: 1 };
    await client.request(1, {
      url: "https://dispatch-api.uniuni.ca/map/editorder",
      method: "POST",
      body,
      authToken: "dispatch-token"
    });
    assert.equal(pageRequests[0].options.body, JSON.stringify(body));
    assert.equal(pageRequests[0].options.headers.Authorization, "Bearer dispatch-token");

    await client.request(1, {
      url: "https://app.uniexpress.ca/business/editexception?order_id=1&exception=11018",
      method: "POST",
      body: null,
      authToken: "must-not-be-sent"
    });
    assert.equal(pageRequests[1].options.headers.Authorization, undefined);
    assert.equal(pageRequests[1].options.credentials, "omit");

    const deliveryClient = createChromeDeliverySecureClient(chromeApi);
    await deliveryClient.submit(1, {
      orderId: 182779842,
      deliveryResult: 1,
      failedReason: 3
    });
    assert.equal(pageRequests[2].options.headers.Authorization, undefined);
    assert.equal(pageRequests[2].options.headers["Client-id"], "UMMN");
    assert.equal(typeof pageRequests[2].options.headers["Sig-token"], "string");
    assert.equal(nodeRsaCalls, 1);
    const signaturePayload = JSON.parse(publicDecrypt({
      key: publicKey,
      padding: constants.RSA_PKCS1_PADDING
    }, Buffer.from(pageRequests[2].options.headers["Sig-token"], "base64")).toString("utf8"));
    assert.equal(signaturePayload.client_id, "UMMN");
    assert.equal(signaturePayload.warehouse_id, 16);
    assert.match(signaturePayload.timestamp, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    assert.equal(pageRequests[2].options.headers["Content-Type"], undefined);
    assert.equal(pageRequests[2].options.credentials, "include");
    assert.equal(pageRequests[2].options.body.get("order_id"), "182779842");
    assert.equal(pageRequests[2].options.body.get("delivery_result"), "1");
    assert.equal(pageRequests[2].options.body.get("failed_reason"), "3");
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    globalThis.fetch = previousFetch;
  }

  const authService = createChromeAuthService({
    chromeApi: {
      permissions: { async contains() { return true; } },
      cookies: {
        async getAllCookieStores() { return [{ id: "0", tabIds: [1] }]; },
        async get() { return undefined; }
      }
    },
    dispatchClient: { async request() { assert.fail("profile request must not run without a cookie"); } },
    profileStore: {
      async get() { return null; },
      async save() { throw new Error("not reached"); },
      async clear() {}
    }
  });
  await assert.rejects(
    () => authService.validate(1),
    (error) => error.code === "AUTH_COOKIE_MISSING"
  );

  let removedCookie = null;
  let profileCleared = false;
  const clearableAuthService = createChromeAuthService({
    chromeApi: {
      permissions: { async contains() { return true; } },
      cookies: {
        async getAllCookieStores() { return [{ id: "store-1", tabIds: [1] }]; },
        async get() { return undefined; },
        async remove(details) { removedCookie = details; return null; }
      }
    },
    dispatchClient: { async request() { assert.fail("not reached"); } },
    profileStore: {
      async get() { return null; },
      async save() { throw new Error("not reached"); },
      async clear() { profileCleared = true; }
    }
  });
  await clearableAuthService.clearCurrentToken(1);
  assert.deepEqual(removedCookie, {
    url: "https://dispatch-api.uniuni.ca/",
    name: "auth_token",
    storeId: "store-1"
  });
  assert.equal(profileCleared, true);
}

async function testManifestAndContentContracts() {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
  assert.equal(manifest.background.service_worker, "dist/background/service-worker.js");
  assert.equal(manifest.background.type, "module");
  assert.equal(manifest.permissions.includes("webRequest"), false);
  assert.equal(manifest.permissions.includes("scripting"), true);
  assert.equal(manifest.host_permissions.includes("https://app.uniexpress.ca/*"), true);
  assert.equal(manifest.host_permissions.includes("https://delivery-service-api.uniuni.ca/*"), true);
  assert.ok(fs.existsSync(path.join(root, manifest.background.service_worker)));

  const panelSource = fs.readFileSync(path.join(root, "content-script.js"), "utf8");
  assert.match(panelSource, /WEIGHT_DRIVE_UPLOAD/);
  assert.match(panelSource, /WEIGHT_SHEETS_APPEND/);
  assert.match(panelSource, /MISROUTE_REGISTER/);
  assert.match(panelSource, /MISROUTE_RELOGIN/);
  assert.match(panelSource, /data-action="misroute-relogin"/);
  assert.match(panelSource, /orderTypeText/);
  assert.match(panelSource, /const confirmed = window\.confirm\(/);

  const css = fs.readFileSync(path.join(root, "panel.css"), "utf8");
  const sizes = [
    ...css.matchAll(/font-size:\s*(\d+)px/g),
    ...css.matchAll(/font:\s*(\d+)px\//g)
  ].map((match) => Number(match[1]));
  for (const size of sizes) {
    assert.ok(size >= 12);
    assert.equal(size % 2, 0);
  }
}

async function testPanelBootstrap() {
  const messages = [];
  const context = {
    Date,
    Object,
    String,
    chrome: {
      runtime: {
        async sendMessage(message) {
          messages.push(message);
          return { ok: true };
        },
        connect() { return { name: "incident-batch" }; },
        onMessage: { addListener() {} },
        lastError: undefined
      }
    }
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(
    fs.readFileSync(path.join(root, "dist", "content", "panel-bootstrap.js"), "utf8"),
    context
  );
  assert.ok(context.UniUniDispatch);
  const state = context.UniUniDispatch.createPanelState(new Date(2026, 9, 27));
  assert.equal(state.batchState.startDate, "2026-10-13");
  assert.equal(state.batchState.endDate, "2026-10-27");
  state.weightState.totalWeight = "2";
  state.resetWeightState();
  assert.equal(state.weightState.totalWeight, "");
  await context.UniUniDispatch.runtime.sendMessage({ type: "GET_STATE" });
  assert.deepEqual(messages, [{ type: "GET_STATE" }]);
}

async function testServiceWorkerCompositionEntry() {
  const listeners = {};
  const event = (name) => ({
    addListener(listener) { listeners[name] = listener; }
  });
  const previousChrome = globalThis.chrome;
  globalThis.chrome = {
    action: { onClicked: event("action") },
    commands: { onCommand: event("command") },
    cookies: {
      onChanged: event("cookie"),
      async get() { return null; },
      async getAllCookieStores() { return []; }
    },
    identity: {
      async getAuthToken() { return { token: "token" }; },
      async removeCachedAuthToken() {}
    },
    permissions: { async contains() { return true; } },
    runtime: {
      onMessage: event("message"),
      onConnect: event("connect")
    },
    scripting: { async executeScript() { return []; } },
    storage: {
      local: { async remove() {} },
      session: {
        async get() { return {}; },
        async set() {},
        async remove() {}
      }
    },
    tabs: {
      async get() { return { id: 1, url: "https://dispatch.uniuni.ca/" }; },
      async query() { return []; },
      async sendMessage() {}
    }
  };
  try {
    await import(`${distUrl("background/service-worker.js").href}?integration=1`);
    for (const name of ["action", "command", "cookie", "message", "connect"]) {
      assert.equal(typeof listeners[name], "function", `${name} listener should be registered`);
    }
  } finally {
    if (previousChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = previousChrome;
  }
}

Promise.resolve()
  .then(testContactFeature)
  .then(testOperationLogFeature)
  .then(testIncidentFeature)
  .then(testMisrouteFeature)
  .then(testMisrouteDeliverySecureFlow)
  .then(testWeightArchiveFeature)
  .then(testGoogleClientSharesAuthRequest)
  .then(testDispatchAndAuthAdapters)
  .then(testManifestAndContentContracts)
  .then(testPanelBootstrap)
  .then(testServiceWorkerCompositionEntry)
  .then(() => console.log("service-worker TypeScript tests: OK"))
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });

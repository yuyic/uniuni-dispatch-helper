const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createHash, randomUUID } = require("node:crypto");

function eventStub() {
  return { addListener() {} };
}

function createContext() {
  const context = {
    AbortController,
    Blob,
    DOMException,
    Date,
    FormData,
    Map,
    Number,
    Set,
    String,
    Uint8Array,
    URL,
    clearTimeout,
    setTimeout,
    atob(value) { return Buffer.from(value, "base64").toString("binary"); },
    console,
    crypto: { randomUUID },
    fetchHandler: async () => ({
      ok: false,
      status: 500,
      async text() { return JSON.stringify({ error: { message: "unhandled fetch" } }); }
    }),
    fetch(...args) { return context.fetchHandler(...args); },
    scriptHandler: async () => ({ ok: false, status: 500, payload: null }),
    chrome: {
      action: { onClicked: eventStub() },
      commands: { onCommand: eventStub() },
      cookies: {
        onChanged: eventStub(),
        async get() { return { value: "test-token" }; },
        async getAllCookieStores() { return [{ id: "0", tabIds: [1] }]; },
        async remove() { return null; }
      },
      permissions: {
        async contains() { return true; }
      },
      identity: {
        async getAuthToken() { return { token: "google-test-token" }; },
        async removeCachedAuthToken() {}
      },
      runtime: {
        onConnect: eventStub(),
        onMessage: eventStub()
      },
      scripting: {
        async executeScript(injection) {
          return [{ result: await context.scriptHandler(injection.args[0]) }];
        }
      },
      storage: {
        local: { async remove() {} },
        session: { async get() { return {}; }, async set() {}, async remove() {} }
      },
      tabs: {
        async get() { return { id: 1, url: "https://dispatch.uniuni.ca/" }; },
        async query() { return []; },
        async sendMessage() {}
      }
    }
  };
  vm.createContext(context);
  const runScript = (filename) => {
    const source = fs.readFileSync(path.join(__dirname, "..", filename), "utf8");
    vm.runInContext(source, context, { filename });
  };
  context.importScripts = (...filenames) => {
    for (const filename of filenames) runScript(filename);
  };
  runScript("service-worker.js");
  return context;
}

function createMisrouteSheetsFetchHandler({ marker, onRead = () => {}, onWrite = () => {} }) {
  return async (url, options = {}) => {
    const requestUrl = String(url);
    if (requestUrl.includes("/values:batchGetByDataFilter")) {
      onRead(options);
      return {
        ok: true,
        status: 200,
        async text() {
          return JSON.stringify({
            valueRanges: [{ valueRange: { values: [[marker]] } }]
          });
        }
      };
    }

    const spreadsheetId = /\/spreadsheets\/([^:]+):batchUpdate/.exec(requestUrl)?.[1];
    onWrite({ spreadsheetId, options });
    return {
      ok: true,
      status: 200,
      async text() { return JSON.stringify({ spreadsheetId, replies: [] }); }
    };
  };
}

async function testPaginationAndFiltering() {
  const context = createContext();
  const requests = [];
  const progress = [];

  context.scriptHandler = async (request) => {
    requests.push(request);
    const requestBody = JSON.parse(request.bodyJson);
    const pageData = requestBody.page === 1
      ? {
          current_page: 1,
          last_page: 2,
          data: [
            { id: 11, tracking_no: "U11", pathInfo: "DELIVERED", status: 1, incident_type: 2 },
            { id: 12, tracking_no: "U12", pathInfo: "IN_TRANSIT", status: 1, incident_type: 2 }
          ]
        }
      : {
          current_page: 2,
          last_page: 2,
          data: [
            { id: 13, tracking_no: "U13", pathInfo: "DELIVERED", status: 1, incident_type: 2 },
            { id: 15, tracking_no: "U15", pathInfo: "WRONG_ROUTE_PARCEL", status: 1, incident_type: 2 },
            { id: 14, tracking_no: "U14", pathInfo: "DELIVERED", status: 0, incident_type: 2 }
          ]
        };
    return {
      ok: true,
      status: 200,
      payload: { status: "SUCCESS", data: pageData }
    };
  };

  const incidents = await context.searchIncidents({
    tabId: 1,
    fromTimestamp: 100,
    toTimestamp: 200,
    authState: { authToken: "test-token", hasRefreshed: false },
    signal: new AbortController().signal,
    postProgress(message) { progress.push(message); }
  });

  assert.deepEqual(JSON.parse(JSON.stringify(incidents)), [
    { id: 11, trackingNo: "U11", pathInfo: "DELIVERED" },
    { id: 13, trackingNo: "U13", pathInfo: "DELIVERED" },
    { id: 15, trackingNo: "U15", pathInfo: "WRONG_ROUTE_PARCEL" }
  ]);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests.map((request) => JSON.parse(request.bodyJson).page), [1, 2]);
  assert.deepEqual(JSON.parse(requests[0].bodyJson), {
    from_date: 100,
    to_date: 200,
    status: 1,
    area: [16],
    destination_warehouse: [16],
    page: 1
  });
  assert.equal(progress.at(-1).scanned, 5);
  assert.equal(progress.at(-1).matched, 3);
}

async function testBatchPayloadAndResultMapping() {
  const context = createContext();
  const captured = [];
  context.scriptHandler = async (request) => {
    captured.push(request);
    const requestBody = JSON.parse(request.bodyJson);
    return {
      ok: true,
      status: 200,
      payload: {
        status: "SUCCESS",
        data: requestBody.incident_ids.map((id) => ({ id, success: id === 11 }))
      }
    };
  };

  const results = await context.submitBatchProgress({
    tabId: 1,
    incidents: [
      { id: 11, trackingNo: "U11", pathInfo: "DELIVERED" },
      { id: 15, trackingNo: "U15", pathInfo: "DELIVERED" },
      { id: 13, trackingNo: "U13", pathInfo: "TRANSSHIPMENT_COMPLETE" },
      { id: 17, trackingNo: "U17", pathInfo: "WRONG_ROUTE_PARCEL" }
    ],
    authToken: "test-token",
    signal: new AbortController().signal
  });

  assert.equal(captured.length, 2);
  assert.ok(captured.every((request) => request.method === "PUT"));
  assert.ok(captured.every((request) => request.authToken === "test-token"));
  const expectedBodies = [{
    incident_ids: [11, 15],
    handler: "1290",
    caused_by: 1,
    caused_by_detail: null,
    root_cause: 18,
    root_cause_detail: null,
    result_type: null,
    result_detail: null,
    corrective_action: 11,
    corrective_action_detail: null,
    investigation_notes: null,
    driver_penalty: "NO",
    check_complete: "YES"
  }, {
    incident_ids: [13, 17],
    handler: "1290",
    caused_by: 2,
    caused_by_detail: null,
    root_cause: 16,
    root_cause_detail: null,
    result_type: null,
    result_detail: null,
    corrective_action: 11,
    corrective_action_detail: null,
    investigation_notes: null,
    driver_penalty: "NO",
    check_complete: "YES"
  }];
  assert.deepEqual(captured.map((request) => JSON.parse(request.bodyJson)), expectedBodies);
  for (const parsedBody of expectedBodies) {
    for (const field of [
      "caused_by_detail",
      "root_cause_detail",
      "result_type",
      "result_detail",
      "corrective_action_detail",
      "investigation_notes"
    ]) {
      assert.equal(Object.hasOwn(parsedBody, field), true, `${field} must be present`);
      assert.equal(parsedBody[field], null, `${field} must remain null`);
    }
  }
  assert.deepEqual(JSON.parse(JSON.stringify(results)), [
    { id: 11, trackingNo: "U11", pathInfo: "DELIVERED", success: true, returned: true },
    { id: 15, trackingNo: "U15", pathInfo: "DELIVERED", success: false, returned: true },
    { id: 13, trackingNo: "U13", pathInfo: "TRANSSHIPMENT_COMPLETE", success: false, returned: true },
    { id: 17, trackingNo: "U17", pathInfo: "WRONG_ROUTE_PARCEL", success: false, returned: true }
  ]);
}

async function testCloseOnlyUsesSuccessfulIncidentIds() {
  const context = createContext();
  let captured;
  context.scriptHandler = async (request) => {
    captured = request;
    return {
      ok: true,
      status: 200,
      payload: { status: "SUCCESS", data: true }
    };
  };
  const incidents = [
    { id: 11, trackingNo: "U11", success: true, returned: true },
    { id: 13, trackingNo: "U13", success: false, returned: true }
  ];

  const returned = await context.closeBatchInTab({
    tabId: 1,
    incidents,
    authToken: "test-token",
    signal: new AbortController().signal
  });

  assert.deepEqual(JSON.parse(captured.bodyJson), {
    incident_ids: [11],
    review_type: 1
  });
  assert.equal(returned, incidents);
}

async function testCloseFailureIsNotSwallowed() {
  const context = createContext();
  context.scriptHandler = async () => ({
    ok: false,
    status: 500,
    payload: { status: "FAIL", ret_msg: "close failed" }
  });

  await assert.rejects(
    context.closeBatchInTab({
      tabId: 1,
      incidents: [{ id: 11, trackingNo: "U11", success: true, returned: true }],
      authToken: "test-token",
      signal: new AbortController().signal
    }),
    (error) => error.code === "API_REQUEST_FAILED" && error.message.includes("close failed")
  );
}

async function testMissingCookieFailsClosed() {
  const context = createContext();
  context.chrome.cookies.get = async () => undefined;

  await assert.rejects(
    context.readCurrentAuthToken(1),
    (error) => error.code === "AUTH_COOKIE_MISSING"
  );
}

async function testProfileIsRequestedAndValidatedDirectly() {
  const context = createContext();
  let captured;
  context.scriptHandler = async (request) => {
    captured = request;
    return {
      ok: true,
      status: 200,
      payload: { status: "SUCCESS", data: { id: 1290, name: "Dispatcher" } }
    };
  };

  const authState = await context.validateAuthentication(1);

  assert.equal(captured.url, "https://dispatch-api.uniuni.ca/auth/users/profile");
  assert.equal(captured.method, "GET");
  assert.equal(captured.bodyJson, null);
  assert.equal(captured.authToken, "test-token");
  assert.deepEqual(JSON.parse(JSON.stringify(authState.profileState.profile)), {
    id: 1290,
    name: "Dispatcher"
  });

  context.scriptHandler = async () => ({
    ok: true,
    status: 200,
    payload: { status: "SUCCESS", data: null }
  });
  await assert.rejects(
    context.validateAuthentication(1),
    (error) => error.code === "INVALID_PROFILE_RESPONSE"
  );
}

async function testContactLookupUrls() {
  const context = createContext();
  const requests = [];
  context.scriptHandler = async (request) => {
    requests.push(request);
    const requestUrl = new URL(request.url);
    const requestPath = requestUrl.pathname;
    let data = {};
    if (requestPath === "/auth/users/profile") {
      data = { username: "Yichong_Yu" };
    } else if (requestPath === "/map/getorderinfobypartnerandkey") {
      const zipcode = requestUrl.searchParams.get("zipcode");
      data = {
        data: zipcode === "R0G1T0"
          ? [{ order_id: 1, tno: "DUPLICATE" }, { order_id: 3, tno: "COMPACT" }]
          : zipcode === "R0G 1T0"
            ? [{ order_id: 1, tno: "DUPLICATE" }, { order_id: 2, tno: "SPACED" }]
            : []
      };
    }
    return {
      ok: true,
      status: 200,
      payload: {
        status: "SUCCESS",
        data
      }
    };
  };

  await context.lookupContactInformation(1, {
    lookupType: "detail",
    tno: " N26T1D8335496001 "
  });
  let url = new URL(requests.at(-1).url);
  assert.equal(url.pathname, "/map/getorderdetail");
  assert.equal(url.searchParams.get("tno"), "N26T1D8335496001");

  const historyRequestStart = requests.length;
  const historyPayload = await context.lookupContactInformation(1, {
    lookupType: "history",
    queryBy: "phone",
    value: "(204) 312-0817",
    zipcode: "R0G 1T0"
  });
  const historyRequests = requests.slice(historyRequestStart)
    .filter((request) => new URL(request.url).pathname === "/map/getorderinfobypartnerandkey");
  assert.equal(historyRequests.length, 2);
  assert.deepEqual(
    historyRequests.map((request) => new URL(request.url).searchParams.get("zipcode")),
    ["R0G 1T0", "R0G1T0"]
  );
  url = new URL(historyRequests[0].url);
  assert.equal(url.searchParams.get("mobile"), "+12043120817");
  assert.equal(url.searchParams.get("branch[]"), "16");
  assert.equal(url.searchParams.get("page_size"), "80");
  assert.deepEqual(Array.from(historyPayload.data.data, (item) => Number(item.order_id)), [1, 2, 3]);

  await context.lookupContactInformation(1, {
    lookupType: "history",
    queryBy: "name",
    value: "Tina Mulholland",
    zipcode: ""
  });
  url = new URL(requests.at(-1).url);
  assert.equal(url.searchParams.get("name"), "Tina Mulholland");
  assert.equal(url.searchParams.has("zipcode"), false);
}

async function testContactUpdatePayload() {
  const context = createContext();
  const requests = [];
  context.scriptHandler = async (request) => {
    requests.push(request);
    const requestPath = new URL(request.url).pathname;
    return {
      ok: true,
      status: 200,
      payload: {
        status: "SUCCESS",
        data: requestPath === "/auth/users/profile" ? { username: "Yichong_Yu" } : {}
      }
    };
  };

  const addressRequestStart = requests.length;
  await context.updateContactInformation(1, {
    orderId: 179074242,
    field: "address",
    value: "604-425 Ballantrae Dr Winnipeg MB"
  });
  const addressRequests = requests.slice(addressRequestStart);
  assert.deepEqual(addressRequests.map((item) => new URL(item.url).pathname), [
    "/auth/users/profile",
    "/map/editorder",
    "/driver/insertoperationlog"
  ]);
  let request = addressRequests[1];
  assert.equal(request.url, "https://dispatch-api.uniuni.ca/map/editorder");
  assert.equal(request.method, "POST");
  assert.deepEqual(JSON.parse(request.bodyJson), {
    order_id: 179074242,
    address: "604-425 Ballantrae Dr Winnipeg MB"
  });
  assert.deepEqual(JSON.parse(addressRequests[2].bodyJson), {
    order_id: 179074242,
    operator: "Yichong_Yu",
    operation_code: 0,
    operation_type: 1,
    description: "EDIT_DESTINATION",
    memo: ""
  });

  const mobileRequestStart = requests.length;
  await context.updateContactInformation(1, {
    orderId: 179074242,
    field: "mobile",
    value: "+143177799300"
  });
  const mobileRequests = requests.slice(mobileRequestStart);
  assert.deepEqual(mobileRequests.map((item) => new URL(item.url).pathname), [
    "/auth/users/profile",
    "/map/editorder"
  ]);
  request = mobileRequests[1];
  assert.deepEqual(JSON.parse(request.bodyJson), {
    order_id: 179074242,
    mobile: "+143177799300"
  });

  const pinRequestStart = requests.length;
  await context.updateContactInformation(1, {
    orderId: 179828534,
    field: "pin",
    address: "14 Aspen Hill Pl, Winnipeg, MB R3Y 0E6",
    zipcode: "R3Y 0E6",
    lat: "49.91941713485138",
    lng: "-97.13420833141649"
  });
  const pinRequests = requests.slice(pinRequestStart);
  assert.deepEqual(pinRequests.map((item) => new URL(item.url).pathname), [
    "/auth/users/profile",
    "/map/editorder",
    "/driver/insertoperationlog"
  ]);
  request = pinRequests[1];
  assert.deepEqual(JSON.parse(request.bodyJson), {
    order_id: 179828534,
    address: "14 Aspen Hill Pl, Winnipeg, MB R3Y 0E6",
    lng: "-97.13420833141649",
    lat: "49.91941713485138",
    zipcode: "R3Y 0E6"
  });
  assert.deepEqual(JSON.parse(pinRequests[2].bodyJson), {
    order_id: 179828534,
    operator: "Yichong_Yu",
    operation_code: 0,
    operation_type: 1,
    description: "EDIT_DESTINATION",
    memo: ""
  });

  const weightRequestStart = requests.length;
  await context.updateContactInformation(1, {
    orderId: 180875641,
    field: "weight",
    totalWeight: "3.510",
    weightUom: "KGS"
  });
  const weightRequests = requests.slice(weightRequestStart);
  assert.deepEqual(weightRequests.map((item) => new URL(item.url).pathname), [
    "/auth/users/profile",
    "/map/editorder",
    "/driver/insertoperationlog"
  ]);
  assert.deepEqual(JSON.parse(weightRequests[1].bodyJson), {
    order_id: 180875641,
    total_weight: "3.510",
    weight_uom: "KGS"
  });
  assert.deepEqual(JSON.parse(weightRequests[2].bodyJson), {
    order_id: 180875641,
    operator: "Yichong_Yu",
    operation_code: 0,
    operation_type: 1,
    description: "EDIT_ORDER_WEIGHT",
    memo: ""
  });

  const zeroWeightRequestStart = requests.length;
  await context.updateContactInformation(1, {
    orderId: 180875641,
    field: "weight",
    totalWeight: "0",
    weightUom: "LBS"
  });
  const zeroWeightRequests = requests.slice(zeroWeightRequestStart);
  assert.deepEqual(JSON.parse(zeroWeightRequests[1].bodyJson), {
    order_id: 180875641,
    total_weight: "0",
    weight_uom: "LBS"
  });
  assert.deepEqual(JSON.parse(zeroWeightRequests[2].bodyJson), {
    order_id: 180875641,
    operator: "Yichong_Yu",
    operation_code: 0,
    operation_type: 1,
    description: "EDIT_ORDER_WEIGHT",
    memo: ""
  });

  await assert.rejects(
    context.updateContactInformation(1, {
      orderId: 179828534,
      field: "pin",
      address: "14 Aspen Hill Pl, Winnipeg, MB R3Y 0E6",
      zipcode: "R3Y 0E6",
      lat: "91",
      lng: "-97.13420833141649"
    }),
    (error) => error.code === "INVALID_PIN"
  );

  await assert.rejects(
    context.updateContactInformation(1, { orderId: 0, field: "mobile", value: "+12045551234" }),
    (error) => error.code === "INVALID_ORDER_ID"
  );

  await assert.rejects(
    context.updateContactInformation(1, {
      orderId: 180875641,
      field: "weight",
      totalWeight: "1.2345",
      weightUom: "KGS"
    }),
    (error) => error.code === "INVALID_WEIGHT"
  );
}

async function testDestinationUpdateDoesNotLogWhenEditFails() {
  const context = createContext();
  const requestPaths = [];
  context.scriptHandler = async (request) => {
    const requestPath = new URL(request.url).pathname;
    requestPaths.push(requestPath);
    if (requestPath === "/auth/users/profile") {
      return {
        ok: true,
        status: 200,
        payload: { status: "SUCCESS", data: { username: "Yichong_Yu" } }
      };
    }
    return {
      ok: true,
      status: 200,
      payload: { status: "FAIL", ret_msg: "edit rejected" }
    };
  };

  const updates = [
    {
      orderId: 180704118,
      field: "pin",
      address: "14 Aspen Hill Pl, Winnipeg, MB R3Y 0E6",
      zipcode: "R3Y 0E6",
      lat: "49.91941713485138",
      lng: "-97.13420833141649"
    },
    {
      orderId: 180704118,
      field: "address",
      value: "123 Updated Street"
    },
    {
      orderId: 180704118,
      field: "weight",
      totalWeight: "3.510",
      weightUom: "KGS"
    }
  ];

  for (const update of updates) {
    requestPaths.length = 0;
    await assert.rejects(
      context.updateContactInformation(1, update),
      (error) => error.code === "API_STATUS_FAILED"
    );
    assert.deepEqual(requestPaths, ["/auth/users/profile", "/map/editorder"]);
  }
}

async function testOperationLogService() {
  const context = createContext();
  const requests = [];
  context.executePageApiRequest = async (tabId, request) => {
    requests.push({ tabId, request });
    return { status: "SUCCESS", data: {} };
  };

  const authState = {
    authToken: "dispatch-token",
    profileState: { profile: { username: " Yichong_Yu " } }
  };
  await context.insertOperationLog(1, authState, {
    orderId: 180950606,
    operator: "Spoofed_User",
    operationType: 4,
    description: "TRANSFER_DRIVER"
  });
  assert.equal(requests[0].tabId, 1);
  assert.equal(
    requests[0].request.url,
    "https://dispatch-api.uniuni.ca/driver/insertoperationlog"
  );
  assert.equal(requests[0].request.method, "POST");
  assert.equal(requests[0].request.authToken, "dispatch-token");
  assert.deepEqual(JSON.parse(JSON.stringify(requests[0].request.body)), {
    order_id: 180950606,
    operator: "Yichong_Yu",
    operation_code: 0,
    operation_type: 4,
    description: "TRANSFER_DRIVER",
    memo: ""
  });

  assert.throws(
    () => context.createOperationLogPayload(authState, {
      orderId: 0,
      operationType: 4
    }),
    (error) => error.code === "INVALID_OPERATION_LOG"
  );
  assert.throws(
    () => context.createOperationLogPayload({
      authToken: "dispatch-token",
      profileState: { profile: { username: "" } }
    }, {
      orderId: 180950606,
      operationType: 4
    }),
    (error) => error.code === "INVALID_PROFILE_RESPONSE"
  );
  assert.throws(
    () => context.createOperationLogPayload(authState, { orderId: 180950606 }),
    (error) => error.code === "INVALID_OPERATION_LOG"
  );
}

async function testWeightExternalServiceHelpers() {
  const context = createContext();
  const imageDataUrl = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
  const parsed = context.parseWeightImageDataUrl(imageDataUrl);
  assert.equal(parsed.mimeType, "image/gif");
  assert.ok(parsed.byteLength > 0);
  assert.equal(context.getLocalDateString(new Date(2026, 9, 19)), "2026-10-19");
  assert.equal(context.getWeightFolderName(new Date(2026, 9, 15)), "1001-1015");
  assert.equal(context.getWeightFolderName(new Date(2026, 9, 16)), "1016-1031");
  assert.equal(context.getWeightFolderName(new Date(2026, 1, 28)), "0216-0228");
}

async function testWeightSheetsAppend() {
  const context = createContext();
  const currentDate = context.getLocalDateString(new Date());
  const requests = [];
  context.fetchHandler = async (url, options = {}) => {
    requests.push({ url: String(url), options });
    let payload;
    if (options.method === "PUT") {
      payload = {
        spreadsheetId: "1AaReCtojGzjpOqYSLClXZHOo8yZbt6FPrasRxNAfYZk",
        updatedRange: "'Weight Log'!A5073:E5073"
      };
    } else if (String(url).includes("/values/")) {
      payload = {
        range: "'Weight Log'!A1:I5072",
        majorDimension: "ROWS",
        values: Array.from({ length: 5072 }, (_, index) =>
          index === 5071 ? ["2026-10-19", "image", "N26EXISTING", "2.9KGS", "12.500KGS"] : []
        )
      };
    } else {
      payload = { sheets: [{ properties: { sheetId: 2078538954, title: "Weight Log" } }] };
    }
    return {
      ok: true,
      status: 200,
      async text() { return JSON.stringify(payload); }
    };
  };

  const result = await context.appendWeightAuditRow({
    trackingNo: "N26TEST",
    originalWeight: "3.510",
    originalWeightUom: "KGS",
    totalWeight: "4.2",
    weightUom: "LBS"
  });

  assert.equal(result.updatedRange, "'Weight Log'!A5073:E5073");
  assert.equal(requests.length, 3);
  const scanUrl = new URL(requests[1].url);
  assert.ok(decodeURIComponent(scanUrl.pathname).endsWith("/values/'Weight Log'!A:I"));
  assert.equal(scanUrl.searchParams.get("valueRenderOption"), "FORMATTED_VALUE");
  assert.equal(requests[2].options.method, "PUT");
  assert.equal(requests[2].options.headers.Authorization, "Bearer google-test-token");
  const updateUrl = new URL(requests[2].url);
  assert.ok(decodeURIComponent(updateUrl.pathname).endsWith("/values/'Weight Log'!A5073:E5073"));
  assert.equal(updateUrl.searchParams.get("valueInputOption"), "USER_ENTERED");
  assert.deepEqual(JSON.parse(requests[2].options.body), {
    majorDimension: "ROWS",
    values: [[
      currentDate,
      "",
      "N26TEST",
      "3.510KGS",
      "4.2LBS"
    ]]
  });
}

async function testWeightDriveUploadCreatesDateFolder() {
  const context = createContext();
  const imageDataUrl = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
  const requests = [];
  context.fetchHandler = async (url, options = {}) => {
    requests.push({ url: String(url), options });
    let payload;
    if (String(url).includes("uploadType=multipart")) {
      payload = { id: "file-123", name: "N26TEST" };
    } else if (options.method === "POST") {
      payload = { id: "folder-123", name: context.getWeightFolderName() };
    } else {
      payload = { files: [] };
    }
    return {
      ok: true,
      status: 200,
      async text() { return JSON.stringify(payload); }
    };
  };

  const result = await context.uploadWeightImageToDrive({
    trackingNo: "N26TEST",
    imageDataUrl
  });

  assert.equal(result.fileId, "file-123");
  assert.equal(result.folderId, "folder-123");
  assert.equal(requests.length, 3);
  assert.ok(requests[0].url.includes("drive/v3/files?"));
  assert.equal(requests[1].options.method, "POST");
  assert.equal(JSON.parse(requests[1].options.body).parents[0], "15ugBDgvOnwnU_apP2A4ktIngb0GCU6ti");
  assert.equal(requests[2].options.method, "POST");
  assert.equal(requests[2].options.headers.Authorization, "Bearer google-test-token");
  const multipart = await requests[2].options.body.text();
  assert.ok(multipart.includes('"name":"N26TEST"'));
  assert.ok(multipart.includes('"parents":["folder-123"]'));
}

async function testMisrouteWorkflow() {
  const context = createContext();
  const events = [];
  context.validateAuthentication = async () => ({
    authToken: "dispatch-test-token",
    profileState: { profile: { username: "Yichong_Yu" } }
  });
  context.executePageApiRequest = async (_tabId, request) => {
    const url = new URL(request.url);
    events.push({ kind: "dispatch", path: `${url.pathname}${url.search}`, request });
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
            type: 1,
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
  };
  context.fetchHandler = createMisrouteSheetsFetchHandler({
    marker: "OTHER",
    onRead(options) {
      events.push({ kind: "sheet-read", options });
    },
    onWrite({ spreadsheetId, options }) {
      events.push({ kind: "sheet", spreadsheetId, options });
    }
  });

  const result = await context.registerMisroute(1, { tno: " JY26CAA0U075475749 " });
  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    orderId: 180950606,
    trackingNo: "JY26CAA0U075475749",
    segment: "YYZ-YWG",
    orderTypeText: "GV B2C",
    driverTransferProcessed: true,
    deliverySecureProcessed: false,
    wrongCityProcessed: true
  });
  assert.deepEqual(events.map((event) => {
    if (event.kind === "sheet") return event.spreadsheetId;
    if (event.kind === "sheet-read") return "read:E7";
    return event.path;
  }), [
    "/map/getorderdetail?tno=JY26CAA0U075475749",
    "/map/assignorderstodriver",
    "/driver/insertoperationlog",
    "read:E7",
    "1r_lOS49MEttKEPcy_5ySOcnoNDBtASZmgiP4RAS2NH0",
    "1OXq9Hr5Vvsa8c4C4-oIh8UD5HX6hOeBk_FHtHRqDLnY",
    "/driver/updateshippingstatus",
    "/business/editexception?order_id=180950606&exception=11018",
    "/driver/insertoperationlog",
    "/driver/insertoperationlog"
  ]);

  const dispatchEvents = events.filter((event) => event.kind === "dispatch");
  assert.deepEqual(dispatchEvents.map((event) => event.request.method), [
    "GET", "POST", "POST", "POST", "POST", "POST", "POST"
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(dispatchEvents[1].request.body)), {
    orders: [180950606],
    to_driver: "150091",
    from_driver: 55517,
    operator: "Yichong_Yu"
  });
  assert.deepEqual(JSON.parse(JSON.stringify(dispatchEvents[2].request.body)), {
    order_id: 180950606,
    operator: "Yichong_Yu",
    operation_code: 0,
    operation_type: 4,
    description: "TRANSFER_DRIVER",
    memo: ""
  });
  assert.deepEqual(JSON.parse(JSON.stringify(dispatchEvents[3].request.body)), {
    order_id: 180950606,
    staff_id: 666,
    shipping_status: 0,
    scan_location: "Winnipeg Warehouse",
    send_sms: 0,
    storaged_warehouse: 16,
    parcel_info: {
      order_id: 180950606,
      extra_order_sn: "20261013180950606",
      transition: "FOUND_WRONG_ROUTE",
      status: 219,
      desc: "",
      extra_order_sn_ticket: "JY26CAA0U075475749",
      warehouse: 16
    },
    exception: 11018,
    failed_reason: null
  });
  assert.equal(
    dispatchEvents[4].request.url,
    "https://app.uniexpress.ca/business/editexception?order_id=180950606&exception=11018"
  );
  assert.deepEqual(JSON.parse(JSON.stringify(dispatchEvents[5].request.body)), {
    order_id: 180950606,
    operator: "Yichong_Yu",
    operation_code: 0,
    operation_type: 2,
    description: "OPERATION_EXCEPTION",
    memo: ""
  });
  assert.deepEqual(JSON.parse(JSON.stringify(dispatchEvents[6].request.body)), {
    order_id: 180950606,
    operator: "Yichong_Yu",
    operation_code: 219,
    operation_type: 0,
    description: "",
    memo: ""
  });

  const firstSheetRead = events.find((event) => event.kind === "sheet-read");
  assert.deepEqual(JSON.parse(firstSheetRead.options.body), {
    dataFilters: [{
      gridRange: {
        sheetId: 1762396679,
        startRowIndex: 6,
        endRowIndex: 7,
        startColumnIndex: 4,
        endColumnIndex: 5
      }
    }],
    majorDimension: "ROWS",
    valueRenderOption: "FORMATTED_VALUE"
  });

  const sheetEvents = events.filter((event) => event.kind === "sheet");
  const firstSheetBody = JSON.parse(sheetEvents[0].options.body);
  assert.deepEqual(firstSheetBody.requests[0].insertDimension.range, {
    sheetId: 1762396679,
    dimension: "ROWS",
    startIndex: 6,
    endIndex: 7
  });
  assert.deepEqual(firstSheetBody.requests[1].insertDimension.range, {
    sheetId: 1762396679,
    dimension: "ROWS",
    startIndex: 6,
    endIndex: 7
  });
  assert.equal(firstSheetBody.requests[2].copyPaste.pasteType, "PASTE_DATA_VALIDATION");
  assert.equal(firstSheetBody.requests[2].copyPaste.source.startRowIndex, 8);
  assert.equal(firstSheetBody.requests[2].copyPaste.source.endRowIndex, 9);
  const firstValues = firstSheetBody.requests[3].updateCells.rows[0].values
    .map((cell) => cell.userEnteredValue?.stringValue);
  assert.match(firstValues[0], /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(firstValues.slice(1), [
    "Marcus",
    "JY26CAA0U075475749",
    "Partner A",
    "YWG",
    "R3C 0V8",
    undefined,
    undefined,
    "123 Main St"
  ]);

  const secondSheetBody = JSON.parse(sheetEvents[1].options.body);
  assert.deepEqual(secondSheetBody.requests[0].insertDimension.range, {
    sheetId: 2061993819,
    dimension: "ROWS",
    startIndex: 3,
    endIndex: 4
  });
  const secondValues = secondSheetBody.requests[2].updateCells.rows[0].values
    .map((cell) => cell.userEnteredValue?.stringValue);
  assert.match(secondValues[0], /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(secondValues.slice(1), [
    "YYZ",
    "JY26CAA0U075475749",
    "分错城市，被运到其他城市",
    "YWG",
    "已更新219"
  ]);
}

async function testMisrouteSkipsWrongCityStepsForYwgSegments() {
  const context = createContext();
  const dispatchPaths = [];
  const sheetIds = [];
  context.validateAuthentication = async () => ({
    authToken: "dispatch-test-token",
    profileState: { profile: { username: "Dispatcher" } }
  });
  context.executePageApiRequest = async (_tabId, request) => {
    const url = new URL(request.url);
    dispatchPaths.push(url.pathname);
    if (url.pathname === "/map/getorderdetail") {
      return {
        status: "SUCCESS",
        data: {
          tracking: {
            order_id: 99,
            order_sn: "ORDER-99",
            tno: "TNO-99",
            segment: "YWG-YYZ"
          },
          orders: {
            order_id: 100,
            latest_status: 100,
            shipping_staff_id: 77,
            partner_name: "Partner B",
            zipcode: "R2C 1A1",
            address: "456 Other St"
          }
        }
      };
    }
    return { status: "SUCCESS", data: {} };
  };
  context.fetchHandler = createMisrouteSheetsFetchHandler({
    marker: "OTHER",
    onWrite({ spreadsheetId }) {
      sheetIds.push(spreadsheetId);
    }
  });

  const result = await context.registerMisroute(1, { tno: "TNO-99" });
  assert.equal(result.driverTransferProcessed, true);
  assert.equal(result.wrongCityProcessed, false);
  assert.deepEqual(dispatchPaths, [
    "/map/getorderdetail",
    "/map/assignorderstodriver",
    "/driver/insertoperationlog"
  ]);
  assert.deepEqual(sheetIds, ["1r_lOS49MEttKEPcy_5ySOcnoNDBtASZmgiP4RAS2NH0"]);
}

async function testMisrouteSkipsTransferForAssignedDriver() {
  const context = createContext();
  const dispatchPaths = [];
  const sheetIds = [];
  const sheetBodies = [];
  context.validateAuthentication = async () => ({
    authToken: "dispatch-test-token",
    profileState: { profile: { username: "Dispatcher" } }
  });
  context.executePageApiRequest = async (_tabId, request) => {
    const url = new URL(request.url);
    dispatchPaths.push(url.pathname);
    if (url.pathname === "/map/getorderdetail") {
      return {
        status: "SUCCESS",
        data: {
          tracking: {
            order_id: 100,
            order_sn: "ORDER-100",
            tno: "TNO-100",
            segment: "YWG-YYZ"
          },
          orders: {
            order_id: 101,
            latest_status: 100,
            shipping_staff_id: 150091,
            partner_name: "Partner C",
            zipcode: "R3P 1A1",
            address: "789 Assigned St"
          }
        }
      };
    }
    return { status: "SUCCESS", data: {} };
  };
  context.fetchHandler = createMisrouteSheetsFetchHandler({
    marker: "YWG",
    onWrite({ spreadsheetId, options }) {
      sheetIds.push(spreadsheetId);
      sheetBodies.push(JSON.parse(options.body));
    }
  });

  const result = await context.registerMisroute(1, { tno: "TNO-100" });
  assert.equal(result.driverTransferProcessed, false);
  assert.equal(result.wrongCityProcessed, false);
  assert.deepEqual(dispatchPaths, ["/map/getorderdetail"]);
  assert.deepEqual(sheetIds, ["1r_lOS49MEttKEPcy_5ySOcnoNDBtASZmgiP4RAS2NH0"]);
  assert.equal(sheetBodies[0].requests.length, 3);
  assert.ok(sheetBodies[0].requests[0].insertDimension);
  assert.ok(sheetBodies[0].requests[1].copyPaste);
  assert.ok(sheetBodies[0].requests[2].updateCells);
  assert.equal(sheetBodies[0].requests[1].copyPaste.source.startRowIndex, 7);
  assert.equal(sheetBodies[0].requests[1].copyPaste.source.endRowIndex, 8);
}

async function testMisrouteDeliverySecureFlow() {
  const context = createContext();
  const sequence = [];
  context.validateAuthentication = async () => ({
    authToken: "dispatch-test-token",
    profileState: { profile: { username: "Dispatcher" } }
  });
  context.executePageApiRequest = async (_tabId, request) => {
    const path = new URL(request.url).pathname;
    if (path === "/map/getorderdetail") {
      sequence.push(path);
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
            latest_status: 232,
            shipping_staff_id: 55517,
            partner_name: "Partner Secure",
            zipcode: "R3C 0V8",
            address: "123 Secure St"
          }
        }
      };
    }
    if (path === "/delivery/secure") {
      sequence.push("delivery-secure");
      assert.deepEqual(JSON.parse(JSON.stringify(request.body)), {
        order_id: 182779842,
        delivery_result: 1,
        failed_reason: 3
      });
      assert.equal(request.bodyType, "form");
      assert.equal(request.validateApiStatus, false);
      return { biz_code: "DELIVERY.SUBMIT.SUCCESS", biz_message: "ok" };
    }
    if (path === "/driver/insertoperationlog") {
      sequence.push(`log-${request.body.operation_code}-${request.body.operation_type}`);
    } else {
      sequence.push(path);
    }
    return { status: "SUCCESS", data: {} };
  };
  context.fetchHandler = createMisrouteSheetsFetchHandler({ marker: "YWG" });

  const result = await context.registerMisroute(1, { tno: "TNO-SECURE" });
  assert.equal(result.deliverySecureProcessed, true);
  assert.deepEqual(sequence.slice(0, 5), [
    "/map/getorderdetail",
    "delivery-secure",
    "log-211-0",
    "/map/assignorderstodriver",
    "log-0-4"
  ]);

  const failingContext = createContext();
  failingContext.validateAuthentication = context.validateAuthentication;
  const failurePaths = [];
  failingContext.executePageApiRequest = async (_tabId, request) => {
    const path = new URL(request.url).pathname;
    failurePaths.push(path);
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
    if (path === "/delivery/secure") {
      return { biz_code: "DELIVERY.AUTH.INVALID", biz_message: "Please login again" };
    }
    assert.fail(`unexpected request after failed delivery secure: ${path}`);
  };
  await assert.rejects(
    () => failingContext.registerMisroute(1, { tno: "TNO-SECURE" }),
    (error) => error.code === "DELIVERY_RELOGIN_REQUIRED" && error.message === "Please login again"
  );
  assert.deepEqual(failurePaths, ["/map/getorderdetail", "/delivery/secure"]);
}

async function testMisrouteReloginClearsCurrentCookie() {
  const context = createContext();
  let removedCookie;
  let clearedSessionKey;
  context.chrome.cookies.getAllCookieStores = async () => [{ id: "store-1", tabIds: [1] }];
  context.chrome.cookies.remove = async (details) => {
    removedCookie = details;
    return null;
  };
  context.chrome.storage.session.remove = async (key) => { clearedSessionKey = key; };

  await context.clearCurrentAuthToken(1);
  assert.deepEqual(JSON.parse(JSON.stringify(removedCookie)), {
    url: "https://dispatch-api.uniuni.ca/",
    name: "auth_token",
    storeId: "store-1"
  });
  assert.equal(clearedSessionKey, "uniuniDispatchState");
}

async function testConcurrentGoogleRequestsShareOneAuthFlow() {
  const context = createContext();
  let authCalls = 0;
  let releaseAuth;
  context.chrome.identity.getAuthToken = async () => {
    authCalls += 1;
    return new Promise((resolve) => {
      releaseAuth = () => resolve({ token: "shared-google-token" });
    });
  };

  const first = context.getGoogleAccessToken(true);
  const second = context.getGoogleAccessToken(true);
  assert.equal(authCalls, 1);
  assert.equal(first, second);

  releaseAuth();
  assert.equal(await first, "shared-google-token");
  assert.equal(await second, "shared-google-token");
}

async function testManifestDoesNotUseWebRequest() {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(__dirname, "..", "manifest.json"), "utf8")
  );
  assert.equal(manifest.permissions.includes("webRequest"), false);
  assert.equal(manifest.permissions.includes("scripting"), true);
  assert.equal(manifest.permissions.includes("identity"), true);
  assert.equal(
    manifest.oauth2.client_id,
    "368335089642-4a8gs6i6jaq5m3t42955gp8gvu46gu9s.apps.googleusercontent.com"
  );
  assert.ok(manifest.oauth2.scopes.includes("https://www.googleapis.com/auth/drive"));
  assert.ok(manifest.oauth2.scopes.includes("https://www.googleapis.com/auth/spreadsheets"));
  assert.equal(manifest.host_permissions.includes("https://api.imgbb.com/*"), false);
  assert.equal(manifest.host_permissions.includes("https://app.uniexpress.ca/*"), true);
  assert.equal(manifest.host_permissions.includes("https://delivery-service-api.uniuni.ca/*"), true);
  const extensionId = createHash("sha256")
    .update(Buffer.from(manifest.key, "base64"))
    .digest()
    .subarray(0, 16)
    .toString("hex")
    .replace(/[0-9a-f]/g, (digit) => "abcdefghijklmnop"[Number.parseInt(digit, 16)]);
  assert.equal(extensionId, "pnkmncobllpcelnbakbadpfppinfnegn");
  assert.equal(
    manifest.content_scripts.some((entry) => entry.js.includes("page-interceptor.js")),
    false
  );
  assert.equal(fs.existsSync(path.join(__dirname, "..", "page-interceptor.js")), false);
  assert.deepEqual(manifest.commands["toggle-dispatch-panel"].suggested_key, {
    default: "Ctrl+Period",
    mac: "MacCtrl+Period"
  });
  assert.equal(Object.hasOwn(manifest.commands, "toggle-panel"), false);
}

async function testServiceWorkerModulesAreSeparated() {
  const entrySource = fs.readFileSync(
    path.join(__dirname, "..", "service-worker.js"),
    "utf8"
  );
  assert.match(entrySource, /importScripts\([\s\S]*"service-worker-core\.js"/);
  assert.match(entrySource, /"contact-service\.js"/);
  assert.match(entrySource, /"google-weight-service\.js"/);
  assert.match(entrySource, /"operation-log-service\.js"/);
  assert.match(entrySource, /"misroute-service\.js"/);
  assert.match(entrySource, /"incident-batch-service\.js"/);
  assert.doesNotMatch(entrySource, /async function lookupContactInformation/);
  assert.doesNotMatch(entrySource, /async function searchIncidents/);

  const contactSource = fs.readFileSync(
    path.join(__dirname, "..", "contact-service.js"),
    "utf8"
  );
  const incidentSource = fs.readFileSync(
    path.join(__dirname, "..", "incident-batch-service.js"),
    "utf8"
  );
  assert.match(contactSource, /function createContactLookupUrl/);
  assert.match(contactSource, /function createOrderUpdatePayload/);
  assert.match(contactSource, /message\.field === "weight"/);
  const operationLogSource = fs.readFileSync(
    path.join(__dirname, "..", "operation-log-service.js"),
    "utf8"
  );
  assert.match(operationLogSource, /function createOperationLogPayload/);
  assert.match(operationLogSource, /async function insertOperationLog/);
  assert.match(incidentSource, /function isIncidentEligible/);
  assert.match(incidentSource, /function handleIncidentBatchPort/);
}

async function testPanelFontSizesAreEvenAndReadable() {
  const css = fs.readFileSync(path.join(__dirname, "..", "panel.css"), "utf8");
  const sizes = [
    ...css.matchAll(/font-size:\s*(\d+)px/g),
    ...css.matchAll(/font:\s*(\d+)px\//g)
  ].map((match) => Number(match[1]));

  assert.ok(sizes.length > 0, "expected explicit panel font sizes");
  for (const size of sizes) {
    assert.ok(size >= 12, `font size ${size}px must be at least 12px`);
    assert.equal(size % 2, 0, `font size ${size}px must be even`);
  }
  assert.match(css, /-webkit-font-smoothing:\s*antialiased/);
  assert.match(css, /text-rendering:\s*optimizeLegibility/);
}

async function testPanelProtectsFocusFromPageDialogs() {
  const source = fs.readFileSync(path.join(__dirname, "..", "focus-guard.js"), "utf8");
  assert.match(source, /const DIALOG_SELECTOR = "\.MuiDialog-root"/);
  assert.match(source, /managedDialogs\.set\(dialog, dialog\.hasAttribute\("inert"\)\)/);
  assert.match(source, /if \(!dialog\.inert\) dialog\.inert = true/);
  assert.match(source, /dialog\.removeAttribute\("inert"\)/);
  assert.match(source, /new MutationObserver\(syncDialogFocusState\)/);
  assert.doesNotMatch(source, /preventDefault|stopImmediatePropagation/);

  const manifest = JSON.parse(
    fs.readFileSync(path.join(__dirname, "..", "manifest.json"), "utf8")
  );
  const focusGuardEntry = manifest.content_scripts.find((entry) =>
    entry.js.includes("focus-guard.js")
  );
  assert.ok(focusGuardEntry, "focus guard must be registered as a content script");
  assert.equal(focusGuardEntry.world, "MAIN");
  assert.equal(focusGuardEntry.run_at, "document_start");
}

async function testPanelHasLocalShortcutFallback() {
  const shortcutSource = fs.readFileSync(
    path.join(__dirname, "..", "panel-shortcut.js"),
    "utf8"
  );
  const panelSource = fs.readFileSync(
    path.join(__dirname, "..", "content-script.js"),
    "utf8"
  );
  assert.match(shortcutSource, /window\.addEventListener\("keydown"/);
  assert.match(shortcutSource, /event\.ctrlKey/);
  assert.match(shortcutSource, /event\.code === "Period"/);
  assert.match(shortcutSource, /message\.source === "command"/);
  assert.match(shortcutSource, /new CustomEvent\(PANEL_TOGGLE_EVENT\)/);
  assert.match(panelSource, /document\.addEventListener\(PANEL_TOGGLE_EVENT/);
  assert.match(panelSource, /setPanelOpen\(!panelOpen\)/);

  const manifest = JSON.parse(
    fs.readFileSync(path.join(__dirname, "..", "manifest.json"), "utf8")
  );
  const panelEntry = manifest.content_scripts.find((entry) =>
    entry.js.includes("content-script.js")
  );
  assert.deepEqual(panelEntry.js, [
    "panel-shortcut.js",
    "dist/content/panel-bootstrap.js",
    "content-script.js"
  ]);
}

async function testPanelHasWeightWorkflow() {
  const source = fs.readFileSync(path.join(__dirname, "..", "content-script.js"), "utf8");
  const css = fs.readFileSync(path.join(__dirname, "..", "panel.css"), "utf8");
  assert.match(source, /data-field="weight-image"/);
  assert.match(source, /data-field="contact-weight"/);
  assert.match(source, /data-field="contact-weight-uom"/);
  assert.doesNotMatch(source, /WEIGHT_IMGBB_UPLOAD|ImgBB/);
  assert.match(source, /WEIGHT_DRIVE_UPLOAD/);
  assert.match(source, /WEIGHT_SHEETS_APPEND/);
  assert.match(source, /最多三位小数/);
  assert.match(source, /weightState\.totalWeight = totalWeight/);
  assert.match(source, /weightState\.weightUom = totalWeightUom === "LBS" \? "LBS" : "KGS"/);
  assert.match(css, /\.udh-weight-step-success/);
  assert.match(css, /\.udh-image-paste/);
}

async function testPanelDisablesUnchangedPinUpdate() {
  const source = fs.readFileSync(path.join(__dirname, "..", "content-script.js"), "utf8");
  assert.match(source, /function hasPinChanged\(detail\)/);
  assert.match(source, /function hasDestinationChanged\(detail\)/);
  assert.match(source, /contactBusy \|\| !hasDestinationChanged\(contactState\.detail\)/);
  assert.match(source, /syncPinUpdateButton\(root\)/);
  assert.match(source, /if \(!hasDestinationChanged\(contactState\.detail\)\) return/);
  assert.match(source, /data-field="contact-address"/);
  assert.match(source, /data-field="contact-postal-code"/);
  assert.match(source, /address,\s*zipcode,\s*lat: coordinates\.lat/);
}

async function testPanelProtectsCurrentOrderInContactResults() {
  const source = fs.readFileSync(path.join(__dirname, "..", "content-script.js"), "utf8");
  const css = fs.readFileSync(path.join(__dirname, "..", "panel.css"), "utf8");
  assert.match(source, /const isCurrentOrder = String\(item\?\.tno \|\| ""\)\.trim\(\)\.toUpperCase\(\) === currentTno/);
  assert.match(source, /updateLoading \|\| isCurrentOrder \? "disabled"/);
  assert.match(source, /String\(item\.tno \|\| ""\)\.trim\(\)\.toUpperCase\(\) === contactState\.tno\.trim\(\)\.toUpperCase\(\)/);
  assert.match(source, /item\?\.latest_status \?\? "—"/);
  assert.match(source, /<th>状态<\/th>/);
  assert.match(css, /\.udh-current-order-row td/);
}

async function testPanelHasMisrouteWorkflow() {
  const source = fs.readFileSync(path.join(__dirname, "..", "content-script.js"), "utf8");
  const coreSource = fs.readFileSync(path.join(__dirname, "..", "service-worker-core.js"), "utf8");
  assert.match(source, /错区\/超范围登记/);
  assert.match(source, /data-field="misroute-tno"/);
  assert.match(source, /MISROUTE_REGISTER/);
  assert.match(source, /MISROUTE_RELOGIN/);
  assert.match(source, /data-action="misroute-relogin"/);
  assert.match(source, /登记完成 · \$\{orderTypeText\}/);
  assert.match(source, /const confirmed = window\.confirm\(/);
  assert.match(source, /if \(!confirmed\) return;/);
  assert.ok(
    source.indexOf("window.confirm(") < source.indexOf('type: "MISROUTE_REGISTER"'),
    "confirmation must happen before the registration request"
  );
  assert.match(coreSource, /\/map\/assignorderstodriver/);
  assert.match(coreSource, /\/driver\/updateshippingstatus/);
  assert.match(coreSource, /\/business\/editexception/);
}

async function testUniExpressRequestUsesItsCorsContract() {
  const source = fs.readFileSync(path.join(__dirname, "..", "service-worker-core.js"), "utf8");
  assert.match(source, /if \(isUniExpressExceptionRequest\) \{[\s\S]*headers\["Content-Type"\] = "application\/json"/);
  assert.match(source, /\} else \{\s*headers\["Authorization"\] = `Bearer \$\{request\.authToken\}`/);
  assert.match(source, /credentials: isUniExpressExceptionRequest \? "omit" : "include"/);
}

Promise.resolve()
  .then(testPaginationAndFiltering)
  .then(testBatchPayloadAndResultMapping)
  .then(testCloseOnlyUsesSuccessfulIncidentIds)
  .then(testCloseFailureIsNotSwallowed)
  .then(testMissingCookieFailsClosed)
  .then(testProfileIsRequestedAndValidatedDirectly)
  .then(testContactLookupUrls)
  .then(testContactUpdatePayload)
  .then(testDestinationUpdateDoesNotLogWhenEditFails)
  .then(testOperationLogService)
  .then(testWeightExternalServiceHelpers)
  .then(testWeightSheetsAppend)
  .then(testWeightDriveUploadCreatesDateFolder)
  .then(testMisrouteWorkflow)
  .then(testMisrouteSkipsWrongCityStepsForYwgSegments)
  .then(testMisrouteSkipsTransferForAssignedDriver)
  .then(testMisrouteDeliverySecureFlow)
  .then(testMisrouteReloginClearsCurrentCookie)
  .then(testConcurrentGoogleRequestsShareOneAuthFlow)
  .then(testManifestDoesNotUseWebRequest)
  .then(testServiceWorkerModulesAreSeparated)
  .then(testPanelFontSizesAreEvenAndReadable)
  .then(testPanelProtectsFocusFromPageDialogs)
  .then(testPanelHasLocalShortcutFallback)
  .then(testPanelDisablesUnchangedPinUpdate)
  .then(testPanelProtectsCurrentOrderInContactResults)
  .then(testPanelHasWeightWorkflow)
  .then(testPanelHasMisrouteWorkflow)
  .then(testUniExpressRequestUsesItsCorsContract)
  .then(() => console.log("service-worker tests: OK"))
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });

// Legacy behavior baseline for migration tests. New code lives under src/background/features/incident/.
const INCIDENT_SEARCH_URL = "https://dispatch-api.uniuni.ca/incident/search";
const INCIDENT_PROGRESS_URL = "https://dispatch-api.uniuni.ca/incident/batch/progress";
const INCIDENT_CLOSE_URL = "https://dispatch-api.uniuni.ca/incident/batch/close";
const activeBatchTabs = new Set();

function isIncidentEligible(incident) {
  if (
    incident?.status !== 1 ||
    incident?.incident_type !== 2 ||
    !Number.isInteger(incident?.id)
  ) {
    return false;
  }

  return (
    incident.pathInfo === "DELIVERED" ||
    incident.pathInfo === "TRANSSHIPMENT_COMPLETE" ||
    incident.pathInfo === "WRONG_ROUTE_PARCEL" ||
    (incident.pathInfo === "GATEWAY_TRANSIT_OUT" && Number(incident.current_location) !== 16) ||
    (incident.pathInfo === "GATEWAY_TRANSIT" && Number(incident.current_location) !== 16)
  );
}

async function searchIncidents({ tabId, fromTimestamp, toTimestamp, authState, signal, postProgress }) {
  const matchedById = new Map();
  let page = 1;
  let totalPages = 1;
  let scanned = 0;

  do {
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");
    const payload = await requestReadOnlyWithOneAuthRefresh(tabId, authState, {
      url: INCIDENT_SEARCH_URL,
      method: "POST",
      body: {
        from_date: fromTimestamp,
        to_date: toTimestamp,
        status: 1,
        area: [16],
        destination_warehouse: [16],
        page
      }
    });

    const pageData = payload.data;
    if (!pageData || !Array.isArray(pageData.data)) {
      throw new DispatchError("INVALID_API_RESPONSE", `第 ${page} 页查询失败：响应缺少 data.data 数组`);
    }

    for (const incident of pageData.data) {
      scanned += 1;
      if (!isIncidentEligible(incident)) continue;
      matchedById.set(incident.id, {
        id: incident.id,
        trackingNo: String(incident.tracking_no || ""),
        pathInfo: incident.pathInfo
      });
    }

    const currentPage = Number(pageData.current_page);
    totalPages = Number(pageData.last_page);
    if (!Number.isInteger(currentPage) || !Number.isInteger(totalPages) || totalPages < 1) {
      throw new DispatchError("INVALID_API_RESPONSE", `第 ${page} 页查询失败：分页信息无效`);
    }
    if (totalPages > 10000) {
      throw new DispatchError("INVALID_API_RESPONSE", `接口返回了异常的总页数：${totalPages}`);
    }

    postProgress({
      type: "BATCH_PROGRESS",
      phase: "search",
      currentPage,
      totalPages,
      scanned,
      matched: matchedById.size
    });

    if (currentPage >= totalPages) break;
    page = currentPage + 1;
  } while (page <= totalPages);

  return [...matchedById.values()];
}

function createIncidentProgressPayload(incident) {
  return {
    incident_ids: [incident.id],
    handler: "1290",
    caused_by: incident.pathInfo === "DELIVERED" ? 1 : 2,
    caused_by_detail: null,
    root_cause: incident.pathInfo === "DELIVERED" ? 18 : 16,
    root_cause_detail: null,
    result_type: null,
    result_detail: null,
    corrective_action: 11,
    corrective_action_detail: null,
    investigation_notes: null,
    driver_penalty: "NO",
    check_complete: "YES"
  };
}

function createIncidentProgressPayloads(incidents) {
  const groupedPayloads = new Map();

  for (const incident of incidents) {
    const payload = createIncidentProgressPayload(incident);
    const groupingKey = JSON.stringify({
      handler: payload.handler,
      caused_by: payload.caused_by,
      root_cause: payload.root_cause,
      corrective_action: payload.corrective_action,
      driver_penalty: payload.driver_penalty,
      check_complete: payload.check_complete
    });

    const existing = groupedPayloads.get(groupingKey);
    if (existing) existing.incident_ids.push(incident.id);
    else groupedPayloads.set(groupingKey, payload);
  }

  return [...groupedPayloads.values()];
}

function validateIncidentProgressPayload(requestPayload) {
  if (
    !Array.isArray(requestPayload.incident_ids) ||
    requestPayload.incident_ids.length === 0 ||
    requestPayload.incident_ids.some((id) => !Number.isInteger(id))
  ) {
    throw new DispatchError(
      "INVALID_REQUEST_PAYLOAD",
      "批量处理请求体 incident_ids 必须是非空整数数组"
    );
  }

  const requiredNullFields = [
    "caused_by_detail",
    "root_cause_detail",
    "result_type",
    "result_detail",
    "corrective_action_detail",
    "investigation_notes"
  ];
  for (const field of requiredNullFields) {
    if (!Object.hasOwn(requestPayload, field) || requestPayload[field] !== null) {
      throw new DispatchError(
        "INVALID_REQUEST_PAYLOAD",
        `批量处理请求体字段 ${field} 必须存在且值为 null`
      );
    }
  }
}

async function submitBatchProgress({ tabId, incidents, authToken, signal }) {
  const requestPayloads = createIncidentProgressPayloads(incidents);
  for (const requestPayload of requestPayloads) {
    validateIncidentProgressPayload(requestPayload);
  }

  if (signal.aborted) throw new DOMException("Aborted", "AbortError");

  const resultById = new Map();
  for (const requestPayload of requestPayloads) {
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");

    // Production write requests are intentionally never retried automatically.
    const payload = await executePageApiRequest(tabId, {
      url: INCIDENT_PROGRESS_URL,
      method: "PUT",
      body: requestPayload,
      authToken
    });

    if (!Array.isArray(payload.data)) {
      throw new DispatchError("INVALID_API_RESPONSE", "批量处理请求失败：响应缺少 data 数组");
    }

    for (const result of payload.data) {
      resultById.set(Number(result.id), result.success === true);
    }
  }

  return incidents.map((incident) => ({
    id: incident.id,
    trackingNo: incident.trackingNo,
    pathInfo: incident.pathInfo,
    success: resultById.get(incident.id) === true,
    returned: resultById.has(incident.id)
  }));
}

async function closeBatchInTab({ tabId, incidents, authToken, signal }) {
  const successfulIncidents = incidents.filter((incident) => incident.success === true);
  if (successfulIncidents.length === 0) return incidents;
  if (signal.aborted) throw new DOMException("Aborted", "AbortError");

  // Production write requests are intentionally never retried automatically.
  await executePageApiRequest(tabId, {
    url: INCIDENT_CLOSE_URL,
    method: "PUT",
    body: {
      incident_ids: successfulIncidents.map((incident) => incident.id),
      review_type: 1
    },
    authToken
  });

  return incidents;
}

function validateBatchDateRange(message) {
  const fromTimestamp = Number(message.fromTimestamp);
  const toTimestamp = Number(message.toTimestamp);
  if (!Number.isInteger(fromTimestamp) || !Number.isInteger(toTimestamp)) {
    throw new DispatchError("INVALID_DATE", "日期转换结果无效");
  }
  if (fromTimestamp > toTimestamp) {
    throw new DispatchError("INVALID_DATE", "起始时间不能晚于结束时间");
  }
  return { fromTimestamp, toTimestamp };
}

function handleIncidentBatchPort(port) {
  if (port.name !== "incident-batch") return;

  const tabId = port.sender?.tab?.id;
  const tabUrl = port.sender?.tab?.url || "";
  if (!Number.isInteger(tabId) || !tabUrl.startsWith(`${DISPATCH_ORIGIN}/`)) {
    port.disconnect();
    return;
  }

  const abortController = new AbortController();
  let phase = "idle";
  let incidents = [];
  let authState = null;

  const post = (message) => {
    try {
      port.postMessage(message);
    } catch {
      // The tab may have navigated or closed.
    }
  };

  const finish = () => {
    phase = "finished";
    authState = null;
    activeBatchTabs.delete(tabId);
  };

  const fail = (error) => {
    finish();
    const batchError = toDispatchError(error);
    if (batchError.name === "AbortError") return;
    post({
      type: "BATCH_ERROR",
      code: batchError.code || "UNKNOWN_ERROR",
      error: batchError.message
    });
  };

  port.onMessage.addListener((message) => {
    if (message?.type === "START_BATCH_SEARCH" && phase === "idle") {
      if (activeBatchTabs.has(tabId)) {
        post({ type: "BATCH_ERROR", code: "BATCH_ALREADY_RUNNING", error: "此页面已有一个批处理正在运行" });
        return;
      }

      phase = "authenticating";
      activeBatchTabs.add(tabId);
      post({ type: "BATCH_PROGRESS", phase: "auth" });

      void (async () => {
        const { fromTimestamp, toTimestamp } = validateBatchDateRange(message);
        authState = await validateAuthentication(tabId);
        authState.hasRefreshed = false;
        phase = "searching";

        incidents = await searchIncidents({
          tabId,
          fromTimestamp,
          toTimestamp,
          authState,
          signal: abortController.signal,
          postProgress: post
        });

        phase = "confirming";
        post({ type: "BATCH_CONFIRMATION_REQUIRED", count: incidents.length });
      })().catch(fail);
      return;
    }

    if (message?.type === "CONFIRM_BATCH" && phase === "confirming") {
      if (incidents.length === 0) {
        finish();
        post({ type: "BATCH_COMPLETE", results: [] });
        return;
      }

      phase = "processing";
      post({ type: "BATCH_PROGRESS", phase: "put", count: incidents.length });
      void (async () => {
        const currentAuthToken = await readCurrentAuthToken(tabId);
        if (currentAuthToken !== authState.authToken) {
          throw new DispatchError(
            "AUTH_STATE_CHANGED",
            "查询完成后登录状态发生了变化。为避免使用不同会话写入，请重新运行批处理"
          );
        }

        const progressResults = await submitBatchProgress({
          tabId,
          incidents,
          authToken: currentAuthToken,
          signal: abortController.signal
        });
        post({
          type: "BATCH_PROGRESS",
          phase: "close",
          count: progressResults.filter((result) => result.success).length
        });
        return closeBatchInTab({
          tabId,
          incidents: progressResults,
          authToken: currentAuthToken,
          signal: abortController.signal
        });
      })().then((results) => {
        finish();
        post({ type: "BATCH_COMPLETE", results });
      }).catch(fail);
      return;
    }

    if (message?.type === "CANCEL_BATCH" && phase === "confirming") {
      finish();
      post({ type: "BATCH_CANCELLED" });
    }
  });

  port.onDisconnect.addListener(() => {
    abortController.abort();
    finish();
  });
}

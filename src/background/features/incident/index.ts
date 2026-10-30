import type { AuthService, AuthState, DispatchClient } from "../../ports.js";
import type {
  IncidentBatchEvent,
  IncidentBatchRequest,
  IncidentResult
} from "../../../shared/protocol.js";
import { DispatchError, toDispatchError } from "../../../shared/errors.js";
import { DISPATCH_ORIGIN } from "../../config.js";

const INCIDENT_SEARCH_URL = "https://dispatch-api.uniuni.ca/incident/search";
const INCIDENT_PROGRESS_URL = "https://dispatch-api.uniuni.ca/incident/batch/progress";
const INCIDENT_CLOSE_URL = "https://dispatch-api.uniuni.ca/incident/batch/close";

export interface Incident {
  id: number;
  trackingNo: string;
  pathInfo: string;
}

interface IncidentApiItem {
  id?: unknown;
  status?: unknown;
  incident_type?: unknown;
  tracking_no?: unknown;
  pathInfo?: unknown;
  current_location?: unknown;
}

interface IncidentSearchData {
  data?: IncidentApiItem[];
  current_page?: unknown;
  last_page?: unknown;
}

interface IncidentProgressApiResult {
  id?: unknown;
  success?: unknown;
}

export interface IncidentBatchService {
  handlePort(port: chrome.runtime.Port): void;
}

export function isIncidentEligible(incident: IncidentApiItem): boolean {
  if (incident.status !== 1 || incident.incident_type !== 2 || !Number.isInteger(incident.id)) return false;
  return (
    incident.pathInfo === "DELIVERED" ||
    incident.pathInfo === "TRANSSHIPMENT_COMPLETE" ||
    incident.pathInfo === "WRONG_ROUTE_PARCEL" ||
    (incident.pathInfo === "GATEWAY_TRANSIT_OUT" && Number(incident.current_location) !== 16) ||
    (incident.pathInfo === "GATEWAY_TRANSIT" && Number(incident.current_location) !== 16)
  );
}

export interface IncidentProgressPayload {
  incident_ids: number[];
  handler: string;
  caused_by: number;
  caused_by_detail: null;
  root_cause: number;
  root_cause_detail: null;
  result_type: null;
  result_detail: null;
  corrective_action: number;
  corrective_action_detail: null;
  investigation_notes: null;
  driver_penalty: "NO";
  check_complete: "YES";
}

export function createIncidentProgressPayload(incident: Incident): IncidentProgressPayload {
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

export function createIncidentProgressPayloads(incidents: Incident[]): IncidentProgressPayload[] {
  const grouped = new Map<string, IncidentProgressPayload>();
  for (const incident of incidents) {
    const payload = createIncidentProgressPayload(incident);
    const key = JSON.stringify({
      handler: payload.handler,
      caused_by: payload.caused_by,
      root_cause: payload.root_cause,
      corrective_action: payload.corrective_action,
      driver_penalty: payload.driver_penalty,
      check_complete: payload.check_complete
    });
    const existing = grouped.get(key);
    if (existing) existing.incident_ids.push(incident.id);
    else grouped.set(key, payload);
  }
  return [...grouped.values()];
}

export function validateIncidentProgressPayload(payload: IncidentProgressPayload): void {
  if (
    payload.incident_ids.length === 0 ||
    payload.incident_ids.some((id) => !Number.isInteger(id))
  ) {
    throw new DispatchError("INVALID_REQUEST_PAYLOAD", "批量处理请求体 incident_ids 必须是非空整数数组");
  }
}

export function validateBatchDateRange(message: { fromTimestamp: number; toTimestamp: number }) {
  const fromTimestamp = Number(message.fromTimestamp);
  const toTimestamp = Number(message.toTimestamp);
  if (!Number.isInteger(fromTimestamp) || !Number.isInteger(toTimestamp)) {
    throw new DispatchError("INVALID_DATE", "日期转换结果无效");
  }
  if (fromTimestamp > toTimestamp) throw new DispatchError("INVALID_DATE", "起始时间不能晚于结束时间");
  return { fromTimestamp, toTimestamp };
}

export function createIncidentBatchService({
  authService,
  dispatchClient
}: {
  authService: AuthService;
  dispatchClient: DispatchClient;
}): IncidentBatchService {
  const activeBatchTabs = new Set<number>();

  async function searchIncidents({
    tabId,
    fromTimestamp,
    toTimestamp,
    authState,
    signal,
    post
  }: {
    tabId: number;
    fromTimestamp: number;
    toTimestamp: number;
    authState: AuthState;
    signal: AbortSignal;
    post: (event: IncidentBatchEvent) => void;
  }): Promise<Incident[]> {
    const matchedById = new Map<number, Incident>();
    let page = 1;
    let totalPages = 1;
    let scanned = 0;
    do {
      if (signal.aborted) throw new DOMException("Aborted", "AbortError");
      const payload = await authService.requestReadOnly<IncidentSearchData>(tabId, authState, {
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
        const id = Number(incident.id);
        matchedById.set(id, {
          id,
          trackingNo: String(incident.tracking_no ?? ""),
          pathInfo: String(incident.pathInfo ?? "")
        });
      }
      const currentPage = Number(pageData.current_page);
      totalPages = Number(pageData.last_page);
      if (!Number.isInteger(currentPage) || !Number.isInteger(totalPages) || totalPages < 1) {
        throw new DispatchError("INVALID_API_RESPONSE", `第 ${page} 页查询失败：分页信息无效`);
      }
      if (totalPages > 10_000) {
        throw new DispatchError("INVALID_API_RESPONSE", `接口返回了异常的总页数：${totalPages}`);
      }
      post({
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

  async function submitProgress({
    tabId,
    incidents,
    authToken,
    signal
  }: {
    tabId: number;
    incidents: Incident[];
    authToken: string;
    signal: AbortSignal;
  }): Promise<IncidentResult[]> {
    const requestPayloads = createIncidentProgressPayloads(incidents);
    requestPayloads.forEach(validateIncidentProgressPayload);
    const resultById = new Map<number, boolean>();
    for (const body of requestPayloads) {
      if (signal.aborted) throw new DOMException("Aborted", "AbortError");
      const payload = await dispatchClient.request<IncidentProgressApiResult[]>(tabId, {
        url: INCIDENT_PROGRESS_URL,
        method: "PUT",
        body,
        authToken
      });
      if (!Array.isArray(payload.data)) {
        throw new DispatchError("INVALID_API_RESPONSE", "批量处理请求失败：响应缺少 data 数组");
      }
      for (const result of payload.data) resultById.set(Number(result.id), result.success === true);
    }
    return incidents.map((incident) => ({
      ...incident,
      success: resultById.get(incident.id) === true,
      returned: resultById.has(incident.id)
    }));
  }

  async function closeBatch({
    tabId,
    incidents,
    authToken,
    signal
  }: {
    tabId: number;
    incidents: IncidentResult[];
    authToken: string;
    signal: AbortSignal;
  }): Promise<IncidentResult[]> {
    const successful = incidents.filter((incident) => incident.success);
    if (successful.length === 0) return incidents;
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");
    await dispatchClient.request(tabId, {
      url: INCIDENT_CLOSE_URL,
      method: "PUT",
      body: { incident_ids: successful.map((incident) => incident.id), review_type: 1 },
      authToken
    });
    return incidents;
  }

  return {
    handlePort(port) {
      if (port.name !== "incident-batch") return;
      const tabId = port.sender?.tab?.id;
      const tabUrl = port.sender?.tab?.url ?? "";
      if (!Number.isInteger(tabId) || !tabUrl.startsWith(`${DISPATCH_ORIGIN}/`)) {
        port.disconnect();
        return;
      }
      const safeTabId = tabId as number;
      const abortController = new AbortController();
      let phase: "idle" | "authenticating" | "searching" | "confirming" | "processing" | "finished" = "idle";
      let incidents: Incident[] = [];
      let authState: AuthState | null = null;

      const post = (event: IncidentBatchEvent) => {
        try { port.postMessage(event); } catch { /* The tab may have closed. */ }
      };
      const finish = () => {
        phase = "finished";
        authState = null;
        activeBatchTabs.delete(safeTabId);
      };
      const fail = (error: unknown) => {
        finish();
        const batchError = toDispatchError(error);
        if (batchError.name === "AbortError") return;
        post({
          type: "BATCH_ERROR",
          code: batchError instanceof DispatchError ? batchError.code : "UNKNOWN_ERROR",
          error: batchError.message
        });
      };

      port.onMessage.addListener((rawMessage: unknown) => {
        const message = rawMessage as IncidentBatchRequest;
        if (message.type === "START_BATCH_SEARCH" && phase === "idle") {
          if (activeBatchTabs.has(safeTabId)) {
            post({ type: "BATCH_ERROR", code: "BATCH_ALREADY_RUNNING", error: "此页面已有一个批处理正在运行" });
            return;
          }
          phase = "authenticating";
          activeBatchTabs.add(safeTabId);
          post({ type: "BATCH_PROGRESS", phase: "auth" });
          void (async () => {
            const range = validateBatchDateRange(message);
            authState = await authService.validate(safeTabId);
            authState.hasRefreshed = false;
            phase = "searching";
            incidents = await searchIncidents({
              tabId: safeTabId,
              ...range,
              authState,
              signal: abortController.signal,
              post
            });
            phase = "confirming";
            post({ type: "BATCH_CONFIRMATION_REQUIRED", count: incidents.length });
          })().catch(fail);
          return;
        }

        if (message.type === "CONFIRM_BATCH" && phase === "confirming" && authState) {
          if (incidents.length === 0) {
            finish();
            post({ type: "BATCH_COMPLETE", results: [] });
            return;
          }
          phase = "processing";
          post({ type: "BATCH_PROGRESS", phase: "put", count: incidents.length });
          const capturedAuthState = authState;
          void (async () => {
            const currentAuthToken = await authService.readCurrentToken(safeTabId);
            if (currentAuthToken !== capturedAuthState.authToken) {
              throw new DispatchError(
                "AUTH_STATE_CHANGED",
                "查询完成后登录状态发生了变化。为避免使用不同会话写入，请重新运行批处理"
              );
            }
            const progressResults = await submitProgress({
              tabId: safeTabId,
              incidents,
              authToken: currentAuthToken,
              signal: abortController.signal
            });
            post({
              type: "BATCH_PROGRESS",
              phase: "close",
              count: progressResults.filter((result) => result.success).length
            });
            return closeBatch({
              tabId: safeTabId,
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

        if (message.type === "CANCEL_BATCH" && phase === "confirming") {
          finish();
          post({ type: "BATCH_CANCELLED" });
        }
      });

      port.onDisconnect.addListener(() => {
        abortController.abort();
        finish();
      });
    }
  };
}

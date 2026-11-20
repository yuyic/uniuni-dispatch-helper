import type { AuthService, DispatchClient, DispatchPayload } from "../../ports.js";
import type { ContactLookupRequest, ContactUpdateRequest } from "../../../shared/protocol.js";
import type { OperationLogService } from "../operation-log/index.js";
import { DispatchError } from "../../../shared/errors.js";

const ORDER_DETAIL_URL = "https://dispatch-api.uniuni.ca/map/getorderdetail";
const CONTACT_SEARCH_URL = "https://dispatch-api.uniuni.ca/map/getorderinfobypartnerandkey";
const EDIT_ORDER_URL = "https://dispatch-api.uniuni.ca/map/editorder";

export interface ContactService {
  lookup(tabId: number, request: ContactLookupRequest): Promise<DispatchPayload>;
  update(tabId: number, request: ContactUpdateRequest): Promise<DispatchPayload>;
}

export function normalizeContactPhone(value: unknown): string {
  let digits = String(value ?? "").replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("1")) digits = digits.slice(1);
  if (digits.length !== 10) {
    throw new DispatchError("INVALID_PHONE", "电话号码必须包含 10 位加拿大或美国号码");
  }
  return `+1${digits}`;
}

export function createContactLookupUrl(request: ContactLookupRequest): URL {
  if (request.lookupType === "detail") {
    const tno = String(request.tno ?? "").trim();
    if (!tno || tno.length > 100) throw new DispatchError("INVALID_TNO", "请输入有效的面单号");
    const requestUrl = new URL(ORDER_DETAIL_URL);
    requestUrl.searchParams.set("tno", tno);
    return requestUrl;
  }

  const value = String(request.value ?? "").trim();
  if (!value) throw new DispatchError("INVALID_CONTACT_QUERY", "缺少联系方式查询条件");
  const requestUrl = new URL(CONTACT_SEARCH_URL);
  requestUrl.searchParams.set("partner_id", "-1");
  requestUrl.searchParams.append("branch[]", "16");
  requestUrl.searchParams.set("extension_no", "-1");
  requestUrl.searchParams.set("customer_id", "-1");
  requestUrl.searchParams.set(
    request.queryBy === "phone" ? "mobile" : "name",
    request.queryBy === "phone" ? normalizeContactPhone(value) : value
  );
  const zipcode = String(request.zipcode ?? "").trim();
  if (zipcode) requestUrl.searchParams.set("zipcode", zipcode);
  requestUrl.searchParams.set("page_size", "80");
  requestUrl.searchParams.set("page", "1");
  return requestUrl;
}

export function createContactLookupUrls(request: ContactLookupRequest): URL[] {
  const requestUrl = createContactLookupUrl(request);
  if (request.lookupType !== "history") return [requestUrl];

  const zipcode = String(request.zipcode ?? "").trim();
  if (!zipcode) return [requestUrl];

  const compactZipcode = zipcode.replace(/\s+/g, "");
  const spacedZipcode = compactZipcode.length === 6
    ? `${compactZipcode.slice(0, 3)} ${compactZipcode.slice(3)}`
    : zipcode;
  const variants = [...new Set([spacedZipcode, compactZipcode].filter(Boolean))];
  return variants.map((variant) => {
    const variantUrl = new URL(requestUrl);
    variantUrl.searchParams.set("zipcode", variant);
    return variantUrl;
  });
}

export function mergeContactHistoryPayloads(
  payloads: DispatchPayload<Record<string, unknown>>[]
): DispatchPayload<Record<string, unknown>> {
  const firstPayload = payloads[0];
  if (!firstPayload) {
    throw new DispatchError("INVALID_API_RESPONSE", "联系方式查询没有返回结果");
  }

  const merged: unknown[] = [];
  const seenOrderIds = new Set<string>();
  for (const payload of payloads) {
    const pageData: Record<string, unknown> = payload.data && typeof payload.data === "object"
      ? payload.data
      : {};
    const rows = Array.isArray(pageData.data) ? pageData.data : [];
    for (const row of rows) {
      if (!row || typeof row !== "object") {
        merged.push(row);
        continue;
      }
      const orderId = (row as Record<string, unknown>).order_id;
      const dedupeKey = orderId === null || orderId === undefined || orderId === ""
        ? ""
        : String(orderId);
      if (dedupeKey && seenOrderIds.has(dedupeKey)) continue;
      if (dedupeKey) seenOrderIds.add(dedupeKey);
      merged.push(row);
    }
  }

  const firstData = firstPayload.data && typeof firstPayload.data === "object"
    ? firstPayload.data
    : {};
  return {
    ...firstPayload,
    data: {
      ...firstData,
      data: merged,
      total: merged.length,
      from: merged.length ? 1 : null,
      to: merged.length
    }
  };
}

export function createOrderUpdatePayload(request: ContactUpdateRequest): Record<string, string | number> {
  const orderId = Number(request.orderId);
  if (!Number.isInteger(orderId) || orderId <= 0) {
    throw new DispatchError("INVALID_ORDER_ID", "原始面单缺少有效的 order_id，请重新查询面单号");
  }

  if (request.field === "pin") {
    const address = String(request.address ?? "").trim();
    const zipcode = String(request.zipcode ?? "").trim();
    const lat = String(request.lat ?? "").trim();
    const lng = String(request.lng ?? "").trim();
    const latNumber = Number(lat);
    const lngNumber = Number(lng);
    if (
      !lat || !lng || !Number.isFinite(latNumber) || latNumber < -90 || latNumber > 90 ||
      !Number.isFinite(lngNumber) || lngNumber < -180 || lngNumber > 180
    ) {
      throw new DispatchError("INVALID_PIN", "Pin 必须包含有效的纬度和经度");
    }
    if (!address || !zipcode) {
      throw new DispatchError("INVALID_DESTINATION", "地址和邮编不能为空");
    }
    return { order_id: orderId, address, lng, lat, zipcode };
  }

  if (request.field === "weight") {
    const totalWeight = String(request.totalWeight ?? "").trim();
    if (!/^\d+(?:\.\d{1,3})?$/.test(totalWeight)) {
      throw new DispatchError("INVALID_WEIGHT", "重量必须是大于或等于 0、最多三位小数的数字");
    }
    if (!(["KGS", "LBS"] as const).includes(request.weightUom)) {
      throw new DispatchError("INVALID_WEIGHT_UOM", "重量单位必须是 KGS 或 LBS");
    }
    return { order_id: orderId, total_weight: totalWeight, weight_uom: request.weightUom };
  }

  const value = String(request.value ?? "").trim();
  if (!value) throw new DispatchError("INVALID_ORDER_UPDATE", "缺少要更新的地址或电话");
  return { order_id: orderId, [request.field]: value };
}

export function createContactService({
  authService,
  dispatchClient,
  operationLogService
}: {
  authService: AuthService;
  dispatchClient: DispatchClient;
  operationLogService: OperationLogService;
}): ContactService {
  return {
    async lookup(tabId, request) {
      const authState = await authService.validate(tabId);
      const requestUrls = createContactLookupUrls(request);
      const payloads = await Promise.all(requestUrls.map((url) => dispatchClient.request<Record<string, unknown>>(
        tabId,
        {
          url: url.toString(),
          method: "GET",
          body: null,
          authToken: authState.authToken
        }
      )));
      return payloads.length === 1 ? payloads[0]! : mergeContactHistoryPayloads(payloads);
    },

    async update(tabId, request) {
      const body = createOrderUpdatePayload(request);
      const authState = await authService.validate(tabId);
      const payload = await dispatchClient.request(tabId, {
        url: EDIT_ORDER_URL,
        method: "POST",
        body,
        authToken: authState.authToken
      });

      const isDestinationUpdate = request.field === "pin" || request.field === "address";
      const isWeightUpdate = request.field === "weight";
      if (isDestinationUpdate || isWeightUpdate) {
        await operationLogService.insert(tabId, authState, {
          orderId: Number(body.order_id),
          operationType: 1,
          description: isWeightUpdate ? "EDIT_ORDER_WEIGHT" : "EDIT_DESTINATION"
        });
      }
      return payload;
    }
  };
}

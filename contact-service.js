// Legacy behavior baseline for migration tests. New code lives under src/background/features/contact/.
const ORDER_DETAIL_URL = "https://dispatch-api.uniuni.ca/map/getorderdetail";
const CONTACT_SEARCH_URL = "https://dispatch-api.uniuni.ca/map/getorderinfobypartnerandkey";
const EDIT_ORDER_URL = "https://dispatch-api.uniuni.ca/map/editorder";

function normalizeContactPhone(value) {
  let digits = String(value || "").replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("1")) digits = digits.slice(1);
  if (digits.length !== 10) {
    throw new DispatchError("INVALID_PHONE", "电话号码必须包含 10 位加拿大或美国号码");
  }
  return `+1${digits}`;
}

function createContactLookupUrl(message) {
  if (message.lookupType === "detail") {
    const tno = String(message.tno || "").trim();
    if (!tno || tno.length > 100) {
      throw new DispatchError("INVALID_TNO", "请输入有效的面单号");
    }
    const requestUrl = new URL(ORDER_DETAIL_URL);
    requestUrl.searchParams.set("tno", tno);
    return requestUrl;
  }

  if (message.lookupType === "history") {
    const queryBy = message.queryBy === "phone" ? "phone" : message.queryBy === "name" ? "name" : "";
    const value = String(message.value || "").trim();
    if (!queryBy || !value) {
      throw new DispatchError("INVALID_CONTACT_QUERY", "缺少联系方式查询条件");
    }

    const requestUrl = new URL(CONTACT_SEARCH_URL);
    requestUrl.searchParams.set("partner_id", "-1");
    requestUrl.searchParams.append("branch[]", "16");
    requestUrl.searchParams.set("extension_no", "-1");
    requestUrl.searchParams.set("customer_id", "-1");
    requestUrl.searchParams.set(
      queryBy === "phone" ? "mobile" : "name",
      queryBy === "phone" ? normalizeContactPhone(value) : value
    );

    const zipcode = String(message.zipcode || "").trim();
    if (zipcode) requestUrl.searchParams.set("zipcode", zipcode);
    requestUrl.searchParams.set("page_size", "80");
    requestUrl.searchParams.set("page", "1");
    return requestUrl;
  }

  throw new DispatchError("INVALID_CONTACT_QUERY", "未知的联系方式查询类型");
}

function createContactLookupUrls(message) {
  const requestUrl = createContactLookupUrl(message);
  if (message.lookupType !== "history") return [requestUrl];

  const zipcode = String(message.zipcode || "").trim();
  if (!zipcode) return [requestUrl];

  const compactZipcode = zipcode.replace(/\s+/g, "");
  const spacedZipcode = compactZipcode.length === 6
    ? `${compactZipcode.slice(0, 3)} ${compactZipcode.slice(3)}`
    : zipcode;
  return [...new Set([spacedZipcode, compactZipcode].filter(Boolean))].map((variant) => {
    const variantUrl = new URL(requestUrl);
    variantUrl.searchParams.set("zipcode", variant);
    return variantUrl;
  });
}

function mergeContactHistoryPayloads(payloads) {
  const firstPayload = payloads[0];
  if (!firstPayload) {
    throw new DispatchError("INVALID_API_RESPONSE", "联系方式查询没有返回结果");
  }

  const merged = [];
  const seenOrderIds = new Set();
  for (const payload of payloads) {
    const pageData = payload?.data && typeof payload.data === "object" ? payload.data : {};
    const rows = Array.isArray(pageData.data) ? pageData.data : [];
    for (const row of rows) {
      if (!row || typeof row !== "object") {
        merged.push(row);
        continue;
      }
      const orderId = row.order_id;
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

async function lookupContactInformation(tabId, message) {
  const authState = await validateAuthentication(tabId);
  const requestUrls = createContactLookupUrls(message);
  const payloads = await Promise.all(requestUrls.map((url) => executePageApiRequest(tabId, {
    url: url.toString(),
    method: "GET",
    body: null,
    authToken: authState.authToken
  })));
  return payloads.length === 1 ? payloads[0] : mergeContactHistoryPayloads(payloads);
}

function createOrderUpdatePayload(message) {
  const orderId = Number(message.orderId);
  if (!Number.isInteger(orderId) || orderId <= 0) {
    throw new DispatchError("INVALID_ORDER_ID", "原始面单缺少有效的 order_id，请重新查询面单号");
  }

  if (message.field === "pin") {
    const address = String(message.address ?? "").trim();
    const zipcode = String(message.zipcode ?? "").trim();
    const lat = String(message.lat ?? "").trim();
    const lng = String(message.lng ?? "").trim();
    const latNumber = Number(lat);
    const lngNumber = Number(lng);
    if (
      !lat || !lng ||
      !Number.isFinite(latNumber) || latNumber < -90 || latNumber > 90 ||
      !Number.isFinite(lngNumber) || lngNumber < -180 || lngNumber > 180
    ) {
      throw new DispatchError("INVALID_PIN", "Pin 必须包含有效的纬度和经度");
    }
    if (!address || !zipcode) {
      throw new DispatchError("INVALID_DESTINATION", "地址和邮编不能为空");
    }
    return { order_id: orderId, address, lng, lat, zipcode };
  }

  if (message.field === "weight") {
    const totalWeight = String(message.totalWeight ?? "").trim();
    const weightUom = message.weightUom === "LBS" ? "LBS" : message.weightUom === "KGS" ? "KGS" : "";
    if (!/^\d+(?:\.\d{1,3})?$/.test(totalWeight)) {
      throw new DispatchError(
        "INVALID_WEIGHT",
        "重量必须是大于或等于 0、最多三位小数的数字"
      );
    }
    if (!weightUom) {
      throw new DispatchError("INVALID_WEIGHT_UOM", "重量单位必须是 KGS 或 LBS");
    }
    return { order_id: orderId, total_weight: totalWeight, weight_uom: weightUom };
  }

  const field = message.field === "address" ? "address" : message.field === "mobile" ? "mobile" : "";
  const value = String(message.value || "").trim();
  if (!field || !value) {
    throw new DispatchError("INVALID_ORDER_UPDATE", "缺少要更新的地址或电话");
  }
  return { order_id: orderId, [field]: value };
}

async function updateContactInformation(tabId, message) {
  const body = createOrderUpdatePayload(message);
  const authState = await validateAuthentication(tabId);
  const isDestinationUpdate = message.field === "pin" || message.field === "address";
  const isWeightUpdate = message.field === "weight";
  const shouldInsertOperationLog = isDestinationUpdate || isWeightUpdate;
  const updatePayload = await executePageApiRequest(tabId, {
    url: EDIT_ORDER_URL,
    method: "POST",
    body,
    authToken: authState.authToken
  });

  if (shouldInsertOperationLog) {
    await insertOperationLog(tabId, authState, {
      orderId: body.order_id,
      operationCode: 0,
      operationType: 1,
      description: isWeightUpdate ? "EDIT_ORDER_WEIGHT" : "EDIT_DESTINATION",
      memo: ""
    });
  }

  return updatePayload;
}

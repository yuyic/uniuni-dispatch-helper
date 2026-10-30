// Legacy behavior baseline for migration tests. New code lives under src/background/features/misroute/.
const MISROUTE_LOG_SPREADSHEET_ID = "1r_lOS49MEttKEPcy_5ySOcnoNDBtASZmgiP4RAS2NH0";
const MISROUTE_LOG_SHEET_ID = 1762396679;
const WRONG_CITY_SPREADSHEET_ID = "1OXq9Hr5Vvsa8c4C4-oIh8UD5HX6hOeBk_FHtHRqDLnY";
const WRONG_CITY_SHEET_ID = 2061993819;
const MISROUTE_DRIVER_ID = "150091";
const WINNIPEG_WAREHOUSE_ID = 16;
const DELIVERY_SECURE_STATUSES = new Set([202, 231, 232]);
const DELIVERY_SECURE_SUCCESS_CODE = "DELIVERY.SUBMIT.SUCCESS";

function requiredText(value, code, message) {
  const text = String(value ?? "").trim();
  if (!text) throw new DispatchError(code, message);
  return text;
}

function requiredPositiveInteger(value, code, message) {
  const number = Number(value);
  if (!Number.isInteger(number) || number <= 0) {
    throw new DispatchError(code, message);
  }
  return number;
}

function getOrderTypeText(value) {
  const orderType = typeof value === "number"
    ? value
    : typeof value === "string" && value.trim() !== ""
      ? Number(value)
      : Number.NaN;
  switch (orderType) {
    case 0:
    case 2:
      return "Local delivery";
    case 1:
      return "GV B2C";
    case 10:
      return "GV B2B";
    default:
      return "N/A";
  }
}

function normalizeMisrouteDetail(payload, requestedTrackingNo) {
  const tracking = payload?.data?.tracking;
  const orders = payload?.data?.orders;
  if (!tracking || !orders) {
    throw new DispatchError(
      "INVALID_ORDER_DETAIL",
      "面单详情响应缺少 data.tracking 或 data.orders"
    );
  }

  return {
    orderId: requiredPositiveInteger(
      tracking.order_id,
      "INVALID_ORDER_ID",
      "面单详情响应缺少有效的 data.tracking.order_id"
    ),
    deliveryOrderId: requiredPositiveInteger(
      orders.order_id,
      "INVALID_ORDER_ID",
      "面单详情响应缺少有效的 data.orders.order_id"
    ),
    orderTypeText: getOrderTypeText(orders.type),
    latestStatus: Number.isInteger(Number(orders.latest_status))
      ? Number(orders.latest_status)
      : null,
    fromDriver: requiredPositiveInteger(
      orders.shipping_staff_id,
      "INVALID_FROM_DRIVER",
      "面单详情响应缺少有效的 data.orders.shipping_staff_id"
    ),
    trackingNo: requiredText(
      tracking.tno || requestedTrackingNo,
      "INVALID_TNO",
      "面单详情响应缺少有效的 data.tracking.tno"
    ),
    orderSn: requiredText(
      tracking.order_sn,
      "INVALID_ORDER_SN",
      "面单详情响应缺少有效的 data.tracking.order_sn"
    ),
    segment: String(tracking.segment || "").trim(),
    partnerName: String(orders.partner_name || "").trim(),
    zipcode: String(orders.zipcode || "").trim(),
    address: String(orders.address || "").trim()
  };
}

function sheetStringCell(value) {
  return { userEnteredValue: { stringValue: String(value ?? "") } };
}

async function readMisrouteSheetCell({ spreadsheetId, sheetId, rowNumber, columnIndex }) {
  const rowIndex = rowNumber - 1;
  if (
    !Number.isInteger(sheetId) ||
    !Number.isInteger(rowIndex) || rowIndex < 0 ||
    !Number.isInteger(columnIndex) || columnIndex < 0
  ) {
    throw new DispatchError("INVALID_SHEET_TARGET", "Google Sheets 读取位置无效");
  }

  const response = await googleApiFetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values:batchGetByDataFilter`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        dataFilters: [{
          gridRange: {
            sheetId,
            startRowIndex: rowIndex,
            endRowIndex: rowIndex + 1,
            startColumnIndex: columnIndex,
            endColumnIndex: columnIndex + 1
          }
        }],
        majorDimension: "ROWS",
        valueRenderOption: "FORMATTED_VALUE"
      })
    }
  );
  const payload = await readJsonResponse(response, "读取 Google Sheets 单元格失败");
  return String(
    payload?.valueRanges?.[0]?.valueRange?.values?.[0]?.[0] ?? ""
  ).trim();
}

async function insertMisrouteSheetRow({
  spreadsheetId,
  sheetId,
  rowNumber,
  values,
  insertRowCount = 1
}) {
  const rowIndex = rowNumber - 1;
  if (
    !Number.isInteger(sheetId) ||
    !Number.isInteger(rowIndex) || rowIndex < 0 ||
    !Number.isInteger(insertRowCount) || insertRowCount < 1
  ) {
    throw new DispatchError("INVALID_SHEET_TARGET", "Google Sheets 写入位置无效");
  }

  const requests = [];
  for (let index = 0; index < insertRowCount; index += 1) {
    requests.push({
      insertDimension: {
        range: {
          sheetId,
          dimension: "ROWS",
          startIndex: rowIndex,
          endIndex: rowIndex + 1
        },
        inheritFromBefore: false
      }
    });
  }
  requests.push({
    copyPaste: {
      source: {
        sheetId,
        startRowIndex: rowIndex + insertRowCount,
        endRowIndex: rowIndex + insertRowCount + 1,
        startColumnIndex: 0,
        endColumnIndex: values.length
      },
      destination: {
        sheetId,
        startRowIndex: rowIndex,
        endRowIndex: rowIndex + 1,
        startColumnIndex: 0,
        endColumnIndex: values.length
      },
      pasteType: "PASTE_DATA_VALIDATION",
      pasteOrientation: "NORMAL"
    }
  });
  requests.push({
    updateCells: {
      rows: [{
        values: values.map((value) => value === undefined ? {} : sheetStringCell(value))
      }],
      fields: "userEnteredValue",
      start: {
        sheetId,
        rowIndex,
        columnIndex: 0
      }
    }
  });

  const response = await googleApiFetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}:batchUpdate`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requests })
    }
  );
  const payload = await readJsonResponse(response, "写入 Google Sheets 失败");
  if (payload?.spreadsheetId !== spreadsheetId) {
    throw new DispatchError("INVALID_SHEET_RESPONSE", "Google Sheets 没有确认插入结果");
  }
}

async function dispatchMisrouteRequest(tabId, authToken, path, body) {
  const url = path.startsWith("https://")
    ? path
    : `https://dispatch-api.uniuni.ca${path}`;
  return executePageApiRequest(tabId, {
    url,
    method: path.startsWith("/map/getorderdetail") ? "GET" : "POST",
    body,
    authToken
  });
}

async function submitDeliverySecure(tabId, authState, detail) {
  const payload = await executePageApiRequest(tabId, {
    url: "https://delivery-service-api.uniuni.ca/delivery/secure",
    method: "POST",
    body: {
      order_id: detail.deliveryOrderId,
      delivery_result: 1,
      failed_reason: 3
    },
    bodyType: "form",
    validateApiStatus: false,
    authToken: authState.authToken
  });
  if (payload?.biz_code !== DELIVERY_SECURE_SUCCESS_CODE) {
    throw new DispatchError(
      "DELIVERY_RELOGIN_REQUIRED",
      payload?.biz_message || "Delivery Secure 登录状态无效，请重新登录后重试"
    );
  }
  await insertOperationLog(tabId, authState, {
    orderId: detail.orderId,
    operationCode: 211,
    operationType: 0
  });
}

async function registerMisroute(tabId, message) {
  const requestedTrackingNo = requiredText(
    message?.tno,
    "INVALID_TNO",
    "请输入有效的面单号"
  );
  if (requestedTrackingNo.length > 100) {
    throw new DispatchError("INVALID_TNO", "面单号不能超过 100 个字符");
  }

  const authState = await validateAuthentication(tabId);
  const operator = requireProfileUsername(authState);
  const detailUrl = new URL("https://dispatch-api.uniuni.ca/map/getorderdetail");
  detailUrl.searchParams.set("tno", requestedTrackingNo);
  const detailPayload = await dispatchMisrouteRequest(
    tabId,
    authState.authToken,
    `${detailUrl.pathname}${detailUrl.search}`,
    null
  );
  const detail = normalizeMisrouteDetail(detailPayload, requestedTrackingNo);

  const driverTransferProcessed = String(detail.fromDriver) !== MISROUTE_DRIVER_ID;
  let deliverySecureProcessed = false;
  if (driverTransferProcessed) {
    const deliverySecureRequired =
      detail.segment.startsWith("YWG") &&
      detail.latestStatus !== null &&
      DELIVERY_SECURE_STATUSES.has(detail.latestStatus);
    if (deliverySecureRequired) {
      await submitDeliverySecure(tabId, authState, detail);
      deliverySecureProcessed = true;
    }
    await dispatchMisrouteRequest(tabId, authState.authToken, "/map/assignorderstodriver", {
      orders: [detail.orderId],
      to_driver: MISROUTE_DRIVER_ID,
      from_driver: detail.fromDriver,
      operator
    });
    await insertOperationLog(
      tabId,
      authState,
      {
        orderId: detail.orderId,
        operationType: 4,
        description: "TRANSFER_DRIVER"
      }
    );
  }

  const firstSheetMarker = await readMisrouteSheetCell({
    spreadsheetId: MISROUTE_LOG_SPREADSHEET_ID,
    sheetId: MISROUTE_LOG_SHEET_ID,
    rowNumber: 7,
    columnIndex: 4
  });
  await insertMisrouteSheetRow({
    spreadsheetId: MISROUTE_LOG_SPREADSHEET_ID,
    sheetId: MISROUTE_LOG_SHEET_ID,
    rowNumber: 7,
    insertRowCount: firstSheetMarker === "YWG" ? 1 : 2,
    values: [
      getLocalDateString(),
      // operator,
      "Marcus",
      requestedTrackingNo,
      detail.partnerName,
      "YWG",
      detail.zipcode,
      undefined,
      undefined,
      detail.address
    ]
  });

  const wrongCityProcessed = !detail.segment.startsWith("YWG");
  if (wrongCityProcessed) {
    await insertMisrouteSheetRow({
      spreadsheetId: WRONG_CITY_SPREADSHEET_ID,
      sheetId: WRONG_CITY_SHEET_ID,
      rowNumber: 4,
      values: [
        getLocalDateString(),
        detail.segment.slice(0, 3),
        requestedTrackingNo,
        "分错城市，被运到其他城市",
        "YWG",
        "已更新219"
      ]
    });

    await dispatchMisrouteRequest(
      tabId,
      authState.authToken,
      "/driver/updateshippingstatus",
      {
        order_id: detail.orderId,
        staff_id: 666,
        shipping_status: 0,
        scan_location: "Winnipeg Warehouse",
        send_sms: 0,
        storaged_warehouse: WINNIPEG_WAREHOUSE_ID,
        parcel_info: {
          order_id: detail.orderId,
          extra_order_sn: detail.orderSn,
          transition: "FOUND_WRONG_ROUTE",
          status: 219,
          desc: "",
          extra_order_sn_ticket: detail.trackingNo,
          warehouse: WINNIPEG_WAREHOUSE_ID
        },
        exception: 11018,
        failed_reason: null
      }
    );

    const exceptionUrl = new URL("https://app.uniexpress.ca/business/editexception");
    exceptionUrl.searchParams.set("order_id", String(detail.orderId));
    exceptionUrl.searchParams.set("exception", "11018");
    await dispatchMisrouteRequest(
      tabId,
      authState.authToken,
      exceptionUrl.toString(),
      null
    );

    await insertOperationLog(
      tabId,
      authState,
      {
        orderId: detail.orderId,
        operationType: 2,
        description: "OPERATION_EXCEPTION"
      }
    );
    await insertOperationLog(
      tabId,
      authState,
      {
        orderId: detail.orderId,
        operationCode: 219,
        operationType: 0
      }
    );
  }

  return {
    orderId: detail.orderId,
    trackingNo: requestedTrackingNo,
    segment: detail.segment,
    orderTypeText: detail.orderTypeText,
    driverTransferProcessed,
    deliverySecureProcessed,
    wrongCityProcessed
  };
}

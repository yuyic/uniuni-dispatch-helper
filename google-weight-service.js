// Legacy behavior baseline for migration tests. New code lives under src/background/features/weight-archive/.
const WEIGHT_SPREADSHEET_ID = "1AaReCtojGzjpOqYSLClXZHOo8yZbt6FPrasRxNAfYZk";
const WEIGHT_SHEET_ID = 2078538954;
const WEIGHT_DRIVE_ROOT_FOLDER_ID = "15ugBDgvOnwnU_apP2A4ktIngb0GCU6ti";
const DRIVE_FOLDER_MIME_TYPE = "application/vnd.google-apps.folder";
const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
const GOOGLE_AUTH_TIMEOUT_MS = 90 * 1000;

// Drive and Sheets can start at nearly the same time. Chrome only needs one
// interactive OAuth flow, so every concurrent Google request shares it.
let pendingGoogleAccessToken = null;

function parseWeightImageDataUrl(value) {
  const match = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=\s]+)$/i.exec(String(value || ""));
  if (!match) {
    throw new DispatchError(
      "INVALID_WEIGHT_IMAGE",
      "请粘贴 PNG、JPG、GIF 或 WEBP 图片"
    );
  }

  const mimeType = match[1].toLowerCase();
  const base64 = match[2].replace(/\s/g, "");
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  const byteLength = Math.floor(base64.length * 3 / 4) - padding;
  if (!base64 || byteLength <= 0 || byteLength > MAX_IMAGE_BYTES) {
    throw new DispatchError("INVALID_WEIGHT_IMAGE", "图片必须大于 0 且不超过 32 MB");
  }
  return { mimeType, base64, byteLength };
}

function weightImageBlob(imageDataUrl) {
  const parsed = parseWeightImageDataUrl(imageDataUrl);
  const binary = atob(parsed.base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return { ...parsed, blob: new Blob([bytes], { type: parsed.mimeType }) };
}

function getWeightFolderName(date = new Date()) {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  if (date.getDate() <= 15) return `${month}01-${month}15`;
  const lastDay = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  return `${month}16-${month}${String(lastDay).padStart(2, "0")}`;
}

function getLocalDateString(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function escapeDriveQueryValue(value) {
  return String(value).replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

async function readJsonResponse(response, fallbackMessage) {
  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    throw new DispatchError("INVALID_EXTERNAL_RESPONSE", `${fallbackMessage}：响应不是有效 JSON`, response.status);
  }

  if (!response.ok) {
    const detail = payload?.error?.message || payload?.message || `HTTP ${response.status}`;
    throw new DispatchError("EXTERNAL_REQUEST_FAILED", `${fallbackMessage}：${detail}`, response.status);
  }
  return payload;
}

async function requestGoogleAccessToken(interactive) {
  let timeoutId;
  let result;
  try {
    result = await Promise.race([
      chrome.identity.getAuthToken({ interactive }),
      new Promise((_, reject) => {
        timeoutId = setTimeout(() => {
          reject(new DispatchError(
            "GOOGLE_AUTH_TIMEOUT",
            "Google 授权等待超时，请关闭遗留的授权窗口后重试"
          ));
        }, GOOGLE_AUTH_TIMEOUT_MS);
      })
    ]);
  } catch (error) {
    if (error instanceof DispatchError) throw error;
    throw new DispatchError(
      "GOOGLE_AUTH_FAILED",
      `Google 授权失败：${error?.message || String(error)}`
    );
  } finally {
    clearTimeout(timeoutId);
  }
  const token = typeof result === "string" ? result : result?.token;
  if (!token) throw new DispatchError("GOOGLE_AUTH_FAILED", "Google 授权没有返回访问令牌");
  return token;
}

function getGoogleAccessToken(interactive = true) {
  if (pendingGoogleAccessToken) return pendingGoogleAccessToken;

  const request = requestGoogleAccessToken(interactive);
  pendingGoogleAccessToken = request;
  const clearPendingRequest = () => {
    if (pendingGoogleAccessToken === request) pendingGoogleAccessToken = null;
  };
  void request.then(clearPendingRequest, clearPendingRequest);
  return request;
}

async function googleApiFetch(url, options = {}, allowAuthRetry = true) {
  const token = await getGoogleAccessToken(true);
  const response = await fetch(url, {
    ...options,
    headers: {
      ...(options.headers || {}),
      Authorization: `Bearer ${token}`
    }
  });

  if (response.status === 401 && allowAuthRetry) {
    await chrome.identity.removeCachedAuthToken({ token });
    return googleApiFetch(url, options, false);
  }
  return response;
}

async function listDriveChildren(parentId, { name, mimeType } = {}) {
  const conditions = [
    `'${escapeDriveQueryValue(parentId)}' in parents`,
    "trashed = false"
  ];
  if (name) conditions.push(`name = '${escapeDriveQueryValue(name)}'`);
  if (mimeType) conditions.push(`mimeType = '${escapeDriveQueryValue(mimeType)}'`);

  const url = new URL("https://www.googleapis.com/drive/v3/files");
  url.searchParams.set("q", conditions.join(" and "));
  url.searchParams.set("fields", "files(id,name,mimeType)");
  url.searchParams.set("pageSize", "20");
  url.searchParams.set("supportsAllDrives", "true");
  url.searchParams.set("includeItemsFromAllDrives", "true");
  const response = await googleApiFetch(url.toString());
  const payload = await readJsonResponse(response, "读取 Google Drive 目录失败");
  return Array.isArray(payload.files) ? payload.files : [];
}

async function ensureWeightDriveFolder(folderName) {
  const existing = await listDriveChildren(WEIGHT_DRIVE_ROOT_FOLDER_ID, {
    name: folderName,
    mimeType: DRIVE_FOLDER_MIME_TYPE
  });
  if (existing[0]?.id) return existing[0].id;

  const response = await googleApiFetch(
    "https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&fields=id,name",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: folderName,
        mimeType: DRIVE_FOLDER_MIME_TYPE,
        parents: [WEIGHT_DRIVE_ROOT_FOLDER_ID]
      })
    }
  );
  const payload = await readJsonResponse(response, "创建 Google Drive 日期目录失败");
  if (!payload?.id) throw new DispatchError("INVALID_DRIVE_RESPONSE", "Google Drive 没有返回目录 ID");
  return payload.id;
}

async function uploadNewDriveFile({ blob, mimeType, trackingNo, folderId }) {
  const boundary = `dispatch_helper_${crypto.randomUUID().replace(/-/g, "")}`;
  const metadata = JSON.stringify({ name: trackingNo, parents: [folderId] });
  const body = new Blob([
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n`,
    `--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`,
    blob,
    `\r\n--${boundary}--`
  ], { type: `multipart/related; boundary=${boundary}` });

  const response = await googleApiFetch(
    "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,name",
    { method: "POST", headers: { "Content-Type": body.type }, body }
  );
  return readJsonResponse(response, "上传图片到 Google Drive 失败");
}

async function uploadWeightImageToDrive(message) {
  const trackingNo = String(message.trackingNo || "").trim();
  if (!trackingNo || trackingNo.length > 100) {
    throw new DispatchError("INVALID_TNO", "缺少有效的面单号");
  }
  const { mimeType, blob } = weightImageBlob(message.imageDataUrl);
  const folderName = getWeightFolderName();
  const folderId = await ensureWeightDriveFolder(folderName);
  const file = await uploadNewDriveFile({ blob, mimeType, trackingNo, folderId });

  if (!file?.id) throw new DispatchError("INVALID_DRIVE_RESPONSE", "Google Drive 没有返回文件 ID");
  return { fileId: file.id, folderId, folderName };
}

function weightString(weight, uom) {
  const normalizedWeight = String(weight ?? "").trim();
  const normalizedUom = String(uom ?? "").trim().toUpperCase();
  return `${normalizedWeight}${normalizedUom}`;
}

function quoteSheetTitle(title) {
  return `'${String(title).replace(/'/g, "''")}'`;
}

async function getNextWeightSheetRow(sheetTitle) {
  const scanRange = `${quoteSheetTitle(sheetTitle)}!A:I`;
  const scanUrl = new URL(
    `https://sheets.googleapis.com/v4/spreadsheets/${WEIGHT_SPREADSHEET_ID}/values/${encodeURIComponent(scanRange)}`
  );
  scanUrl.searchParams.set("majorDimension", "ROWS");
  scanUrl.searchParams.set("valueRenderOption", "FORMATTED_VALUE");

  const response = await googleApiFetch(scanUrl.toString());
  const payload = await readJsonResponse(response, "读取 Google Sheets 现有内容失败");
  const rows = Array.isArray(payload?.values) ? payload.values : [];
  let lastNonEmptyRowIndex = -1;
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const row = Array.isArray(rows[rowIndex]) ? rows[rowIndex] : [];
    if (row.some((value) => String(value ?? "").trim() !== "")) {
      lastNonEmptyRowIndex = rowIndex;
    }
  }
  return lastNonEmptyRowIndex + 2;
}

async function getWeightSheetTitle() {
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${WEIGHT_SPREADSHEET_ID}?fields=sheets.properties(sheetId,title)`;
  const response = await googleApiFetch(url);
  const payload = await readJsonResponse(response, "读取 Google Sheets 信息失败");
  const sheet = payload?.sheets?.find((item) => Number(item?.properties?.sheetId) === WEIGHT_SHEET_ID);
  if (!sheet?.properties?.title) {
    throw new DispatchError("WEIGHT_SHEET_NOT_FOUND", `找不到 gid=${WEIGHT_SHEET_ID} 的工作表`);
  }
  return sheet.properties.title;
}

async function appendWeightAuditRow(message) {
  const trackingNo = String(message.trackingNo || "").trim();
  const oldWeight = weightString(message.originalWeight, message.originalWeightUom);
  const newWeight = weightString(message.totalWeight, message.weightUom);
  if (
    !trackingNo ||
    !/^\d+(?:\.\d{1,3})?$/.test(String(message.totalWeight ?? "").trim()) ||
    !["KGS", "LBS"].includes(String(message.weightUom || "").toUpperCase())
  ) {
    throw new DispatchError("INVALID_SHEET_ROW", "Google Sheets 写入内容不完整");
  }

  const sheetTitle = await getWeightSheetTitle();
  const targetRow = await getNextWeightSheetRow(sheetTitle);
  const currentDate = getLocalDateString();
  const updateRange = `${quoteSheetTitle(sheetTitle)}!A${targetRow}:E${targetRow}`;
  const updateUrl = new URL(
    `https://sheets.googleapis.com/v4/spreadsheets/${WEIGHT_SPREADSHEET_ID}/values/${encodeURIComponent(updateRange)}`
  );
  updateUrl.searchParams.set("valueInputOption", "USER_ENTERED");
  const response = await googleApiFetch(
    updateUrl.toString(),
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        majorDimension: "ROWS",
        values: [[
          currentDate,
          "",
          trackingNo,
          oldWeight,
          newWeight
        ]]
      })
    }
  );
  const payload = await readJsonResponse(response, "写入 Google Sheets 失败");
  if (payload?.spreadsheetId !== WEIGHT_SPREADSHEET_ID) {
    throw new DispatchError("INVALID_SHEET_RESPONSE", "Google Sheets 没有确认写入结果");
  }
  return {
    updatedRange: payload?.updatedRange || updateRange
  };
}

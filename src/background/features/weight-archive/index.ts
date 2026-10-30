import type { Clock, GoogleClient } from "../../ports.js";
import type { WeightDriveUploadRequest, WeightSheetAppendRequest } from "../../../shared/protocol.js";
import { DispatchError } from "../../../shared/errors.js";
import { readJsonResponse } from "../../http.js";
import { getLocalDateString } from "../../date.js";

const WEIGHT_SPREADSHEET_ID = "1AaReCtojGzjpOqYSLClXZHOo8yZbt6FPrasRxNAfYZk";
const WEIGHT_SHEET_ID = 2078538954;
const WEIGHT_DRIVE_ROOT_FOLDER_ID = "15ugBDgvOnwnU_apP2A4ktIngb0GCU6ti";
const DRIVE_FOLDER_MIME_TYPE = "application/vnd.google-apps.folder";
const MAX_IMAGE_BYTES = 32 * 1024 * 1024;

export interface WeightArchiveService {
  uploadImage(message: WeightDriveUploadRequest): Promise<{
    fileId: string;
    folderId: string;
    folderName: string;
  }>;
  appendAuditRow(message: WeightSheetAppendRequest): Promise<{ updatedRange: string }>;
}

interface DriveFile {
  id?: string;
  name?: string;
  mimeType?: string;
}

export function parseWeightImageDataUrl(value: unknown) {
  const match = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=\s]+)$/i.exec(String(value ?? ""));
  if (!match?.[1] || !match[2]) {
    throw new DispatchError("INVALID_WEIGHT_IMAGE", "请粘贴 PNG、JPG、GIF 或 WEBP 图片");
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

export function weightImageBlob(imageDataUrl: string) {
  const parsed = parseWeightImageDataUrl(imageDataUrl);
  const binary = atob(parsed.base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return { ...parsed, blob: new Blob([bytes], { type: parsed.mimeType }) };
}

export function getWeightFolderName(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  if (date.getDate() <= 15) return `${month}01-${month}15`;
  const lastDay = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  return `${month}16-${month}${String(lastDay).padStart(2, "0")}`;
}

function escapeDriveQueryValue(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

function weightString(weight: string | number, uom: string): string {
  return `${String(weight).trim()}${String(uom).trim().toUpperCase()}`;
}

function quoteSheetTitle(title: string): string {
  return `'${title.replace(/'/g, "''")}'`;
}

export function createWeightArchiveService({
  googleClient,
  clock
}: {
  googleClient: GoogleClient;
  clock: Clock;
}): WeightArchiveService {
  async function listDriveChildren(
    parentId: string,
    options: { name?: string; mimeType?: string } = {}
  ): Promise<DriveFile[]> {
    const conditions = [`'${escapeDriveQueryValue(parentId)}' in parents`, "trashed = false"];
    if (options.name) conditions.push(`name = '${escapeDriveQueryValue(options.name)}'`);
    if (options.mimeType) conditions.push(`mimeType = '${escapeDriveQueryValue(options.mimeType)}'`);
    const url = new URL("https://www.googleapis.com/drive/v3/files");
    url.searchParams.set("q", conditions.join(" and "));
    url.searchParams.set("fields", "files(id,name,mimeType)");
    url.searchParams.set("pageSize", "20");
    url.searchParams.set("supportsAllDrives", "true");
    url.searchParams.set("includeItemsFromAllDrives", "true");
    const payload = await readJsonResponse<{ files?: DriveFile[] }>(
      await googleClient.fetch(url.toString()),
      "读取 Google Drive 目录失败"
    );
    return Array.isArray(payload.files) ? payload.files : [];
  }

  async function ensureFolder(folderName: string): Promise<string> {
    const existing = await listDriveChildren(WEIGHT_DRIVE_ROOT_FOLDER_ID, {
      name: folderName,
      mimeType: DRIVE_FOLDER_MIME_TYPE
    });
    if (existing[0]?.id) return existing[0].id;
    const payload = await readJsonResponse<{ id?: string }>(
      await googleClient.fetch(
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
      ),
      "创建 Google Drive 日期目录失败"
    );
    if (!payload.id) throw new DispatchError("INVALID_DRIVE_RESPONSE", "Google Drive 没有返回目录 ID");
    return payload.id;
  }

  async function uploadNewDriveFile({
    blob,
    mimeType,
    trackingNo,
    folderId
  }: {
    blob: Blob;
    mimeType: string;
    trackingNo: string;
    folderId: string;
  }): Promise<{ id?: string }> {
    const boundary = `dispatch_helper_${crypto.randomUUID().replace(/-/g, "")}`;
    const metadata = JSON.stringify({ name: trackingNo, parents: [folderId] });
    const body = new Blob([
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n`,
      `--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`,
      blob,
      `\r\n--${boundary}--`
    ], { type: `multipart/related; boundary=${boundary}` });
    return readJsonResponse<{ id?: string }>(
      await googleClient.fetch(
        "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,name",
        { method: "POST", headers: { "Content-Type": body.type }, body }
      ),
      "上传图片到 Google Drive 失败"
    );
  }

  async function getSheetTitle(): Promise<string> {
    const payload = await readJsonResponse<{
      sheets?: Array<{ properties?: { sheetId?: number; title?: string } }>;
    }>(
      await googleClient.fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${WEIGHT_SPREADSHEET_ID}?fields=sheets.properties(sheetId,title)`
      ),
      "读取 Google Sheets 信息失败"
    );
    const sheet = payload.sheets?.find((item) => Number(item.properties?.sheetId) === WEIGHT_SHEET_ID);
    const title = sheet?.properties?.title;
    if (!title) throw new DispatchError("WEIGHT_SHEET_NOT_FOUND", `找不到 gid=${WEIGHT_SHEET_ID} 的工作表`);
    return title;
  }

  async function getNextSheetRow(sheetTitle: string): Promise<number> {
    const scanRange = `${quoteSheetTitle(sheetTitle)}!A:I`;
    const scanUrl = new URL(
      `https://sheets.googleapis.com/v4/spreadsheets/${WEIGHT_SPREADSHEET_ID}/values/${encodeURIComponent(scanRange)}`
    );
    scanUrl.searchParams.set("majorDimension", "ROWS");
    scanUrl.searchParams.set("valueRenderOption", "FORMATTED_VALUE");
    const payload = await readJsonResponse<{ values?: unknown[][] }>(
      await googleClient.fetch(scanUrl.toString()),
      "读取 Google Sheets 现有内容失败"
    );
    const rows = Array.isArray(payload.values) ? payload.values : [];
    let lastNonEmptyRowIndex = -1;
    rows.forEach((row, rowIndex) => {
      if (Array.isArray(row) && row.some((value) => String(value ?? "").trim() !== "")) {
        lastNonEmptyRowIndex = rowIndex;
      }
    });
    return lastNonEmptyRowIndex + 2;
  }

  return {
    async uploadImage(message) {
      const trackingNo = String(message.trackingNo ?? "").trim();
      if (!trackingNo || trackingNo.length > 100) throw new DispatchError("INVALID_TNO", "缺少有效的面单号");
      const { mimeType, blob } = weightImageBlob(message.imageDataUrl);
      const folderName = getWeightFolderName(clock.now());
      const folderId = await ensureFolder(folderName);
      const file = await uploadNewDriveFile({ blob, mimeType, trackingNo, folderId });
      if (!file.id) throw new DispatchError("INVALID_DRIVE_RESPONSE", "Google Drive 没有返回文件 ID");
      return { fileId: file.id, folderId, folderName };
    },

    async appendAuditRow(message) {
      const trackingNo = String(message.trackingNo ?? "").trim();
      if (
        !trackingNo ||
        !/^\d+(?:\.\d{1,3})?$/.test(String(message.totalWeight ?? "").trim()) ||
        !["KGS", "LBS"].includes(String(message.weightUom ?? "").toUpperCase())
      ) {
        throw new DispatchError("INVALID_SHEET_ROW", "Google Sheets 写入内容不完整");
      }
      const sheetTitle = await getSheetTitle();
      const targetRow = await getNextSheetRow(sheetTitle);
      const updateRange = `${quoteSheetTitle(sheetTitle)}!A${targetRow}:E${targetRow}`;
      const updateUrl = new URL(
        `https://sheets.googleapis.com/v4/spreadsheets/${WEIGHT_SPREADSHEET_ID}/values/${encodeURIComponent(updateRange)}`
      );
      updateUrl.searchParams.set("valueInputOption", "USER_ENTERED");
      const payload = await readJsonResponse<{ spreadsheetId?: string; updatedRange?: string }>(
        await googleClient.fetch(updateUrl.toString(), {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            majorDimension: "ROWS",
            values: [[
              getLocalDateString(clock.now()),
              "",
              trackingNo,
              weightString(message.originalWeight, message.originalWeightUom),
              weightString(message.totalWeight, message.weightUom)
            ]]
          })
        }),
        "写入 Google Sheets 失败"
      );
      if (payload.spreadsheetId !== WEIGHT_SPREADSHEET_ID) {
        throw new DispatchError("INVALID_SHEET_RESPONSE", "Google Sheets 没有确认写入结果");
      }
      return { updatedRange: payload.updatedRange ?? updateRange };
    }
  };
}

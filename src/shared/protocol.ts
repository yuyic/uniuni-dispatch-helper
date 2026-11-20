export interface Profile {
  username?: string;
  [key: string]: unknown;
}

export interface SavedProfileState {
  profile: Profile;
  capturedAt: string;
  sourceTabId: number;
}

export type ContactLookupRequest =
  | { type: "CONTACT_LOOKUP"; lookupType: "detail"; tno: string }
  | {
      type: "CONTACT_LOOKUP";
      lookupType: "history";
      queryBy: "phone" | "name";
      value: string;
      zipcode?: string;
    };

export type ContactUpdateRequest =
  | { type: "CONTACT_UPDATE"; field: "address" | "mobile"; orderId: number; value: string }
  | {
      type: "CONTACT_UPDATE";
      field: "pin";
      orderId: number;
      address: string;
      zipcode: string;
      lat: string;
      lng: string;
    }
  | {
      type: "CONTACT_UPDATE";
      field: "weight";
      orderId: number;
      totalWeight: string;
      weightUom: "KGS" | "LBS";
    };

export interface WeightDriveUploadRequest {
  type: "WEIGHT_DRIVE_UPLOAD";
  trackingNo: string;
  imageDataUrl: string;
}

export interface WeightSheetAppendRequest {
  type: "WEIGHT_SHEETS_APPEND";
  trackingNo: string;
  originalWeight: string | number;
  originalWeightUom: string;
  totalWeight: string;
  weightUom: "KGS" | "LBS";
}

export interface MisrouteRegisterRequest {
  type: "MISROUTE_REGISTER";
  tno: string;
}

export type RuntimeRequest =
  | { type: "GET_STATE" }
  | { type: "REFRESH_PROFILE" }
  | { type: "MISROUTE_RELOGIN" }
  | ContactLookupRequest
  | ContactUpdateRequest
  | WeightDriveUploadRequest
  | WeightSheetAppendRequest
  | MisrouteRegisterRequest;

export type RuntimeResponse<T> =
  | { ok: true; data: T }
  | { ok: false; code: string; error: string };

export type IncidentBatchRequest =
  | { type: "START_BATCH_SEARCH"; fromTimestamp: number; toTimestamp: number }
  | { type: "CONFIRM_BATCH" }
  | { type: "CANCEL_BATCH" };

export type IncidentBatchEvent =
  | {
      type: "BATCH_PROGRESS";
      phase: "auth" | "search" | "put" | "close";
      currentPage?: number;
      totalPages?: number;
      scanned?: number;
      matched?: number;
      count?: number;
    }
  | { type: "BATCH_CONFIRMATION_REQUIRED"; count: number }
  | { type: "BATCH_COMPLETE"; results: IncidentResult[] }
  | { type: "BATCH_CANCELLED" }
  | { type: "BATCH_ERROR"; code: string; error: string };

export interface IncidentResult {
  id: number;
  trackingNo: string;
  pathInfo: string;
  success: boolean;
  returned: boolean;
}

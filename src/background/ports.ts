import type { Profile, SavedProfileState } from "../shared/protocol.js";

export interface DispatchRequest {
  url: string;
  method: "GET" | "POST" | "PUT";
  body?: unknown;
  authToken: string;
}

export interface DispatchPayload<T = unknown> {
  status: "SUCCESS";
  data: T;
  [key: string]: unknown;
}

export interface DispatchClient {
  request<T = unknown>(tabId: number, request: DispatchRequest): Promise<DispatchPayload<T>>;
}

export interface AuthState {
  authToken: string;
  profileState: SavedProfileState;
  hasRefreshed?: boolean;
}

export interface AuthService {
  validate(tabId: number): Promise<AuthState>;
  readCurrentToken(tabId: number): Promise<string>;
  clearCurrentToken(tabId: number): Promise<void>;
  requestReadOnly<T>(
    tabId: number,
    authState: AuthState,
    request: Omit<DispatchRequest, "authToken">
  ): Promise<DispatchPayload<T>>;
  requireUsername(authState: AuthState): string;
}

export interface DeliverySecureResponse {
  biz_code?: string;
  biz_message?: string;
  biz_data?: unknown;
}

export interface DeliverySecureClient {
  submit(
    tabId: number,
    fields: { orderId: number; deliveryResult: number; failedReason: number }
  ): Promise<DeliverySecureResponse>;
}

export interface ProfileStore {
  get(): Promise<SavedProfileState | null>;
  save(profile: Profile, tabId: number): Promise<SavedProfileState>;
  clear(): Promise<void>;
}

export interface GoogleClient {
  fetch(input: string, init?: RequestInit): Promise<Response>;
}

export interface Clock {
  now(): Date;
}

export const systemClock: Clock = {
  now: () => new Date()
};

import type { AuthService, AuthState, DispatchClient, DispatchPayload } from "../../ports.js";
import { DispatchError } from "../../../shared/errors.js";

const INSERT_OPERATION_LOG_URL = "https://dispatch-api.uniuni.ca/driver/insertoperationlog";

export interface OperationLogOptions {
  orderId: number;
  operationCode?: number;
  operationType: number;
  description?: string;
  memo?: string;
}

export interface OperationLogService {
  insert(tabId: number, authState: AuthState, options: OperationLogOptions): Promise<DispatchPayload>;
}

function nonNegativeInteger(value: unknown, fieldName: string): number {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0) {
    throw new DispatchError("INVALID_OPERATION_LOG", `操作日志缺少有效的 ${fieldName}`);
  }
  return number;
}

export function createOperationLogPayload(
  authService: AuthService,
  authState: AuthState,
  {
    orderId,
    operationCode = 0,
    operationType,
    description = "",
    memo = ""
  }: OperationLogOptions
) {
  const normalizedOrderId = Number(orderId);
  if (!Number.isInteger(normalizedOrderId) || normalizedOrderId <= 0) {
    throw new DispatchError("INVALID_OPERATION_LOG", "操作日志缺少有效的 order_id");
  }
  return {
    order_id: normalizedOrderId,
    operator: authService.requireUsername(authState),
    operation_code: nonNegativeInteger(operationCode, "operation_code"),
    operation_type: nonNegativeInteger(operationType, "operation_type"),
    description: String(description),
    memo: String(memo)
  };
}

export function createOperationLogService({
  authService,
  dispatchClient
}: {
  authService: AuthService;
  dispatchClient: DispatchClient;
}): OperationLogService {
  return {
    insert(tabId, authState, options) {
      return dispatchClient.request(tabId, {
        url: INSERT_OPERATION_LOG_URL,
        method: "POST",
        body: createOperationLogPayload(authService, authState, options),
        authToken: authState.authToken
      });
    }
  };
}

// Legacy behavior baseline for migration tests. New code lives under src/background/features/operation-log/.
const INSERT_OPERATION_LOG_URL = "https://dispatch-api.uniuni.ca/driver/insertoperationlog";

function operationLogInteger(value, fieldName) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0) {
    throw new DispatchError(
      "INVALID_OPERATION_LOG",
      `操作日志缺少有效的 ${fieldName}`
    );
  }
  return number;
}

function createOperationLogPayload(authState, {
  orderId,
  operationCode = 0,
  operationType,
  description = "",
  memo = ""
} = {}) {
  const normalizedOrderId = Number(orderId);
  if (!Number.isInteger(normalizedOrderId) || normalizedOrderId <= 0) {
    throw new DispatchError("INVALID_OPERATION_LOG", "操作日志缺少有效的 order_id");
  }

  const operator = requireProfileUsername(authState);

  return {
    order_id: normalizedOrderId,
    operator,
    operation_code: operationLogInteger(operationCode, "operation_code"),
    operation_type: operationLogInteger(operationType, "operation_type"),
    description: String(description ?? ""),
    memo: String(memo ?? "")
  };
}

async function insertOperationLog(tabId, authState, options) {
  const body = createOperationLogPayload(authState, options);
  return executePageApiRequest(tabId, {
    url: INSERT_OPERATION_LOG_URL,
    method: "POST",
    body,
    authToken: authState.authToken
  });
}

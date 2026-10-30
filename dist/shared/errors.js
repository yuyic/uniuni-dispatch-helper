export class DispatchError extends Error {
    code;
    httpStatus;
    constructor(code, message, httpStatus = null) {
        super(message);
        this.code = code;
        this.httpStatus = httpStatus;
        this.name = "DispatchError";
    }
}
export function errorMessage(error) {
    return error instanceof Error ? error.message : String(error);
}
export function toDispatchError(error, fallbackCode = "UNKNOWN_ERROR") {
    if (error instanceof DispatchError || error instanceof DOMException && error.name === "AbortError") {
        return error;
    }
    return new DispatchError(fallbackCode, errorMessage(error));
}
export function apiErrorMessage(payload, fallback) {
    if (payload && typeof payload === "object") {
        const value = payload;
        const detail = value.ret_msg ?? value.message;
        if (typeof detail === "string" && detail)
            return `${fallback}: ${detail}`;
        if (value.err_code !== undefined)
            return `${fallback}（错误码 ${String(value.err_code)}）`;
    }
    return fallback;
}

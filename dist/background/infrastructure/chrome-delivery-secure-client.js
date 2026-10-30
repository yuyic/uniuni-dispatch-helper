import { DispatchError, apiErrorMessage, errorMessage } from "../../shared/errors.js";
import { DISPATCH_ORIGIN } from "../config.js";
async function executeSecureRequestInPage(request) {
    if (window.location.origin !== "https://dispatch.uniuni.ca") {
        return { transportError: "请求页面来源无效" };
    }
    try {
        function readDerElement(bytes, offset) {
            const tag = bytes[offset];
            const firstLengthByte = bytes[offset + 1];
            if (tag === undefined || firstLengthByte === undefined)
                throw new Error("RSA 私钥格式无效");
            let contentLength = firstLengthByte;
            let contentStart = offset + 2;
            if ((firstLengthByte & 0x80) !== 0) {
                const lengthByteCount = firstLengthByte & 0x7f;
                if (lengthByteCount < 1 || lengthByteCount > 4)
                    throw new Error("RSA 私钥长度无效");
                contentLength = 0;
                for (let index = 0; index < lengthByteCount; index += 1) {
                    const value = bytes[offset + 2 + index];
                    if (value === undefined)
                        throw new Error("RSA 私钥格式不完整");
                    contentLength = contentLength * 256 + value;
                }
                contentStart += lengthByteCount;
            }
            const contentEnd = contentStart + contentLength;
            if (contentEnd > bytes.length)
                throw new Error("RSA 私钥格式不完整");
            return { tag, contentStart, contentEnd, nextOffset: contentEnd };
        }
        function readDerChildren(bytes, element) {
            const children = [];
            let offset = element.contentStart;
            while (offset < element.contentEnd) {
                const child = readDerElement(bytes, offset);
                children.push(child);
                offset = child.nextOffset;
            }
            if (offset !== element.contentEnd)
                throw new Error("RSA 私钥结构无效");
            return children;
        }
        function bytesToBigInt(bytes, start, end) {
            let value = 0n;
            for (let index = start; index < end; index += 1) {
                value = (value << 8n) | BigInt(bytes[index] ?? 0);
            }
            return value;
        }
        function modularPower(base, exponent, modulus) {
            let result = 1n;
            let factor = base % modulus;
            let power = exponent;
            while (power > 0n) {
                if ((power & 1n) === 1n)
                    result = (result * factor) % modulus;
                power >>= 1n;
                factor = (factor * factor) % modulus;
            }
            return result;
        }
        function privateEncryptBase64(privateKeyBody, value) {
            const normalizedKey = privateKeyBody
                .replace(/-----[^-]+-----/g, "")
                .replace(/\s/g, "");
            if (!normalizedKey)
                throw new Error("Dispatch 页面缺少 RSA 签名私钥，请刷新页面后重试");
            const binaryKey = atob(normalizedKey);
            const derBytes = new Uint8Array(binaryKey.length);
            for (let index = 0; index < binaryKey.length; index += 1) {
                derBytes[index] = binaryKey.charCodeAt(index);
            }
            const root = readDerElement(derBytes, 0);
            if (root.tag !== 0x30)
                throw new Error("RSA 私钥根节点无效");
            const rootChildren = readDerChildren(derBytes, root);
            const privateKeyOctet = rootChildren[2];
            const rsaSequence = privateKeyOctet?.tag === 0x04
                ? readDerElement(derBytes, privateKeyOctet.contentStart)
                : root;
            if (rsaSequence.tag !== 0x30)
                throw new Error("RSA 私钥结构无效");
            const rsaChildren = readDerChildren(derBytes, rsaSequence);
            const modulusElement = rsaChildren[1];
            const privateExponentElement = rsaChildren[3];
            if (modulusElement?.tag !== 0x02 || privateExponentElement?.tag !== 0x02) {
                throw new Error("RSA 私钥参数缺失");
            }
            let modulusStart = modulusElement.contentStart;
            while (modulusStart < modulusElement.contentEnd - 1 && derBytes[modulusStart] === 0) {
                modulusStart += 1;
            }
            const modulusLength = modulusElement.contentEnd - modulusStart;
            const modulus = bytesToBigInt(derBytes, modulusStart, modulusElement.contentEnd);
            const privateExponent = bytesToBigInt(derBytes, privateExponentElement.contentStart, privateExponentElement.contentEnd);
            const message = new TextEncoder().encode(JSON.stringify(value));
            if (message.length > modulusLength - 11)
                throw new Error("RSA 签名内容过长");
            const encodedMessage = new Uint8Array(modulusLength);
            encodedMessage[0] = 0;
            encodedMessage[1] = 1;
            const separatorIndex = modulusLength - message.length - 1;
            encodedMessage.fill(0xff, 2, separatorIndex);
            encodedMessage[separatorIndex] = 0;
            encodedMessage.set(message, separatorIndex + 1);
            const encrypted = modularPower(bytesToBigInt(encodedMessage, 0, encodedMessage.length), privateExponent, modulus);
            const encryptedBytes = new Uint8Array(modulusLength);
            let remaining = encrypted;
            for (let index = modulusLength - 1; index >= 0; index -= 1) {
                encryptedBytes[index] = Number(remaining & 0xffn);
                remaining >>= 8n;
            }
            let binary = "";
            for (const byte of encryptedBytes)
                binary += String.fromCharCode(byte);
            return btoa(binary);
        }
        function formatTimestamp(date) {
            const pad = (value) => String(value).padStart(2, "0");
            return [
                date.getFullYear(),
                "-",
                pad(date.getMonth() + 1),
                "-",
                pad(date.getDate()),
                " ",
                pad(date.getHours()),
                ":",
                pad(date.getMinutes()),
                ":",
                pad(date.getSeconds())
            ].join("");
        }
        const privateKey = window.localStorage.getItem("rsa_privacy_key") ?? "";
        const rawUserCity = window.localStorage.getItem("user_city");
        if (!rawUserCity) {
            return { transportError: "Dispatch 页面缺少 user_city，请重新登录并刷新页面" };
        }
        let warehouseId;
        try {
            warehouseId = JSON.parse(rawUserCity);
        }
        catch {
            return { transportError: "Dispatch 页面的 user_city 格式无效，请重新登录并刷新页面" };
        }
        const signature = privateEncryptBase64(privateKey, {
            timestamp: formatTimestamp(new Date()),
            client_id: "UMMN",
            warehouse_id: warehouseId
        });
        const formData = new FormData();
        formData.set("order_id", String(request.orderId));
        formData.set("delivery_result", String(request.deliveryResult));
        formData.set("failed_reason", String(request.failedReason));
        const response = await fetch("https://delivery-service-api.uniuni.ca/delivery/secure", {
            method: "POST",
            headers: {
                Accept: "application/json",
                "Client-id": "UMMN",
                "Sig-token": signature
            },
            body: formData,
            credentials: "include",
            referrer: `${window.location.origin}/`,
            referrerPolicy: "strict-origin-when-cross-origin"
        });
        const text = await response.text();
        let payload = null;
        try {
            payload = text ? JSON.parse(text) : null;
        }
        catch {
            return { ok: false, status: response.status, nonJson: true };
        }
        return { ok: response.ok, status: response.status, payload };
    }
    catch (error) {
        return { transportError: error instanceof Error ? error.message : String(error) };
    }
}
export function createChromeDeliverySecureClient(chromeApi = chrome) {
    return {
        async submit(tabId, fields) {
            const tab = await chromeApi.tabs.get(tabId);
            if (!tab.url?.startsWith(`${DISPATCH_ORIGIN}/`)) {
                throw new DispatchError("INVALID_TAB", "当前页面不是 UniUni Dispatch 页面");
            }
            let injectionResults;
            try {
                injectionResults = await chromeApi.scripting.executeScript({
                    target: { tabId, frameIds: [0] },
                    world: "MAIN",
                    func: executeSecureRequestInPage,
                    args: [{
                            orderId: fields.orderId,
                            deliveryResult: fields.deliveryResult,
                            failedReason: fields.failedReason
                        }]
                });
            }
            catch (error) {
                throw new DispatchError("PAGE_REQUEST_FAILED", `无法在 Dispatch 页面中执行 Delivery Secure 请求：${errorMessage(error)}`);
            }
            const result = injectionResults[0]?.result;
            if (!result)
                throw new DispatchError("PAGE_REQUEST_FAILED", "Dispatch 页面没有返回接口执行结果");
            if (result.transportError)
                throw new DispatchError("PAGE_REQUEST_FAILED", result.transportError);
            const status = result.status ?? 0;
            if (result.nonJson) {
                throw new DispatchError("INVALID_API_RESPONSE", `HTTP ${status}，接口响应不是有效 JSON`, status);
            }
            if (!result.ok) {
                if (status === 401) {
                    throw new DispatchError("AUTH_TOKEN_EXPIRED", apiErrorMessage(result.payload, "登录状态已失效，请重新登录并刷新 Dispatch 页面"), status);
                }
                if (status === 403) {
                    throw new DispatchError("AUTH_CONTEXT_REJECTED", apiErrorMessage(result.payload, "请求被服务端拒绝，请确认登录权限和页面状态"), status);
                }
                throw new DispatchError("API_REQUEST_FAILED", apiErrorMessage(result.payload, `HTTP ${status}`), status);
            }
            return (result.payload ?? {});
        }
    };
}

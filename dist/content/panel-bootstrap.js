"use strict";
const WEIGHT_STEP_LABELS = {
    dispatch: "更新 Dispatch 重量",
    drive: "上传 Google Drive",
    sheets: "写入 Google Sheets"
};
function createWeightSteps() {
    return Object.fromEntries(Object.keys(WEIGHT_STEP_LABELS).map((key) => [key, { status: "idle", message: "等待执行" }]));
}
function toDateInputValue(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
}
function createPanelState(now = new Date()) {
    const twoWeeksAgo = new Date(now);
    twoWeeksAgo.setDate(twoWeeksAgo.getDate() - 14);
    const batchState = {
        startDate: toDateInputValue(twoWeeksAgo),
        endDate: toDateInputValue(now),
        status: "idle",
        errorCode: "",
        message: "",
        authChanged: false,
        currentPage: 0,
        totalPages: 0,
        scanned: 0,
        matched: 0,
        results: []
    };
    const contactState = {
        tno: "",
        loading: "",
        error: "",
        notice: "",
        detail: null,
        includeZipcode: false,
        hasSearched: false,
        results: [],
        requestId: 0
    };
    const misrouteState = {
        tno: "",
        status: "idle",
        errorCode: "",
        error: "",
        result: null
    };
    const weightState = {
        imageDataUrl: "",
        totalWeight: "",
        weightUom: "KGS",
        busy: false,
        operation: null,
        steps: createWeightSteps()
    };
    const resetWeightState = () => {
        weightState.imageDataUrl = "";
        weightState.totalWeight = "";
        weightState.weightUom = "KGS";
        weightState.busy = false;
        weightState.operation = null;
        weightState.steps = createWeightSteps();
    };
    return {
        batchState,
        contactState,
        misrouteState,
        weightState,
        resetWeightState,
        createWeightSteps,
        weightStepLabels: WEIGHT_STEP_LABELS
    };
}
const runtimeClient = {
    sendMessage(message) {
        return chrome.runtime.sendMessage(message);
    },
    connectIncidentBatch() {
        return chrome.runtime.connect({ name: "incident-batch" });
    },
    onMessage(listener) {
        chrome.runtime.onMessage.addListener((message) => {
            listener(message);
            return false;
        });
    },
    lastErrorMessage() {
        return chrome.runtime.lastError?.message ?? "";
    }
};
globalThis.UniUniDispatch = {
    runtime: runtimeClient,
    createPanelState
};

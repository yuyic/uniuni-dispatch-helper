type RuntimeRequest = import("../shared/protocol.js").RuntimeRequest;

interface RuntimeClient {
  sendMessage<T = unknown>(message: RuntimeRequest): Promise<T>;
  connectIncidentBatch(): chrome.runtime.Port;
  onMessage(listener: (message: unknown) => void): void;
  lastErrorMessage(): string;
}

interface WeightStepState {
  status: "idle" | "running" | "success" | "error" | "blocked";
  message: string;
}

const WEIGHT_STEP_LABELS = {
  dispatch: "更新 Dispatch 重量",
  drive: "上传 Google Drive",
  sheets: "写入 Google Sheets"
} as const;

type WeightStep = keyof typeof WEIGHT_STEP_LABELS;

function createWeightSteps(): Record<WeightStep, WeightStepState> {
  return Object.fromEntries(
    Object.keys(WEIGHT_STEP_LABELS).map((key) => [key, { status: "idle", message: "等待执行" }])
  ) as Record<WeightStep, WeightStepState>;
}

function toDateInputValue(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function createPanelState(now: Date = new Date()) {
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
    results: [] as unknown[]
  };

  const contactState = {
    tno: "",
    loading: "",
    error: "",
    notice: "",
    detail: null as unknown,
    includeZipcode: false,
    hasSearched: false,
    results: [] as unknown[],
    requestId: 0
  };

  const misrouteState = {
    tno: "",
    status: "idle",
    errorCode: "",
    error: "",
    result: null as unknown
  };

  const weightState = {
    imageDataUrl: "",
    totalWeight: "",
    weightUom: "KGS",
    busy: false,
    operation: null as unknown,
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

const runtimeClient: RuntimeClient = {
  sendMessage<T>(message: RuntimeRequest): Promise<T> {
    return chrome.runtime.sendMessage(message) as Promise<T>;
  },

  connectIncidentBatch(): chrome.runtime.Port {
    return chrome.runtime.connect({ name: "incident-batch" });
  },

  onMessage(listener: (message: unknown) => void): void {
    chrome.runtime.onMessage.addListener((message) => {
      listener(message);
      return false;
    });
  },

  lastErrorMessage(): string {
    return chrome.runtime.lastError?.message ?? "";
  }
};

interface PanelPlatform {
  runtime: RuntimeClient;
  createPanelState: typeof createPanelState;
}

declare var UniUniDispatch: PanelPlatform | undefined;

globalThis.UniUniDispatch = {
  runtime: runtimeClient,
  createPanelState
};

(() => {
  const ROOT_ID = "uniuni-dispatch-helper-root";
  const PANEL_TOGGLE_EVENT = "uniuni-dispatch-helper:toggle-panel";

  let currentState = null;
  let profileLoading = false;
  let profileError = "";
  let profileRequestId = 0;
  let panelOpen = false;
  let batchPort = null;

  const panelPlatform = globalThis.UniUniDispatch;
  if (!panelPlatform) throw new Error("UniUni Dispatch panel bootstrap is unavailable");
  const runtimeClient = panelPlatform.runtime;
  const {
    batchState,
    contactState,
    misrouteState,
    weightState,
    resetWeightState,
    createWeightSteps,
    weightStepLabels: WEIGHT_STEP_LABELS
  } = panelPlatform.createPanelState();

  function batchStatusMarkup() {
    if (batchState.status === "authenticating") {
      return `
        <div class="udh-operation-status udh-operation-running">
          <span class="udh-spinner"></span>
          <div>
            <strong>正在验证登录状态</strong>
            <span>临时读取当前 auth_token，并通过 Profile 接口验证。</span>
          </div>
        </div>
      `;
    }
    if (batchState.status === "searching") {
      const pages = batchState.totalPages
        ? `第 ${batchState.currentPage}/${batchState.totalPages} 页`
        : "正在请求第 1 页";
      return `
        <div class="udh-operation-status udh-operation-running">
          <span class="udh-spinner"></span>
          <div>
            <strong>正在查询 Incident</strong>
            <span>${pages} · 已检查 ${batchState.scanned} 项 · 匹配 ${batchState.matched} 项</span>
          </div>
        </div>
      `;
    }
    if (batchState.status === "confirming") {
      return `
        <div class="udh-operation-status udh-operation-warning">
          <strong>查询完成</strong>
          <span>已找到 ${batchState.matched} 项，等待生产写入确认。</span>
        </div>
      `;
    }
    if (batchState.status === "processing") {
      return `
        <div class="udh-operation-status udh-operation-running">
          <span class="udh-spinner"></span>
          <div>
            <strong>正在提交批量处理</strong>
            <span>共 ${batchState.matched} 个 Incident，请勿关闭当前页面。</span>
          </div>
        </div>
      `;
    }
    if (batchState.status === "closing") {
      return `
        <div class="udh-operation-status udh-operation-running">
          <span class="udh-spinner"></span>
          <div>
            <strong>正在关闭 Incident</strong>
            <span>正在关闭已成功更新的 ${batchState.matched} 个 Incident，请勿关闭当前页面。</span>
          </div>
        </div>
      `;
    }
    if (batchState.status === "error") {
      const canRetryAuth = [
        "AUTH_COOKIE_MISSING",
        "AUTH_COOKIE_READ_FAILED",
        "AUTH_TOKEN_EXPIRED",
        "AUTH_CONTEXT_REJECTED",
        "AUTH_PROFILE_FAILED",
        "AUTH_STATE_CHANGED",
        "HOST_PERMISSION_MISSING",
        "PAGE_REQUEST_FAILED"
      ].includes(batchState.errorCode);
      return `
        <div class="udh-operation-status udh-operation-error">
          <strong>操作失败</strong>
          <span>${escapeHtml(batchState.message)}</span>
        </div>
        ${canRetryAuth ? '<button class="udh-secondary-button" data-action="start-batch">重新检测登录状态</button>' : ""}
      `;
    }
    if (batchState.status === "cancelled") {
      return `
        <div class="udh-operation-status udh-operation-warning">
          <strong>已取消</strong>
          <span>查询已完成，但没有发送生产环境 PUT 请求。</span>
        </div>
      `;
    }
    if (batchState.status === "complete") {
      const successCount = batchState.results.filter((result) => result.success).length;
      const failureCount = batchState.results.length - successCount;
      const rows = batchState.results.map((result) => `
        <tr>
          <td>${escapeHtml(result.id)}</td>
          <td title="${escapeHtml(result.trackingNo)}">${escapeHtml(result.trackingNo || "—")}</td>
          <td title="${escapeHtml(result.pathInfo || "")}">${escapeHtml(result.pathInfo || "—")}</td>
          <td><span class="udh-result ${result.success ? "udh-result-success" : "udh-result-failure"}">${result.success ? "成功" : (result.returned ? "失败" : "未返回")}</span></td>
        </tr>
      `).join("");

      return `
        <div class="udh-operation-status ${failureCount ? "udh-operation-warning" : "udh-operation-success"}">
          <strong>处理完成</strong>
          <span>成功 ${successCount} 项，失败或未返回 ${failureCount} 项。</span>
        </div>
        ${batchState.results.length ? `
          <div class="udh-results-wrap">
            <table class="udh-results-table">
              <thead><tr><th>ID</th><th>Tracking No.</th><th>pathInfo</th><th>结果</th></tr></thead>
              <tbody>${rows}</tbody>
            </table>
          </div>
        ` : '<div class="udh-empty udh-batch-empty">没有符合筛选条件的 Incident，未发送 PUT 请求。</div>'}
      `;
    }
    return "";
  }

  function batchSectionMarkup() {
    const running = ["authenticating", "searching", "confirming", "processing", "closing"].includes(batchState.status);
    const buttonLabel = running ? "Processing…" : "Batch Process";
    return `
      <section class="udh-batch-section">
        <div class="udh-section-heading udh-batch-heading">
          <h3>Incident 批量处理</h3>
        </div>
        <div class="udh-date-grid">
          <label>
            <span>起始时间</span>
            <input type="date" data-field="start-date" value="${escapeHtml(batchState.startDate)}" ${running ? "disabled" : ""}>
          </label>
          <label>
            <span>结束时间</span>
            <input type="date" data-field="end-date" value="${escapeHtml(batchState.endDate)}" ${running ? "disabled" : ""}>
          </label>
        </div>
        <button class="udh-primary-button" data-action="start-batch" ${running ? "disabled" : ""}>
          ${buttonLabel}
        </button>
        ${batchState.authChanged ? '<p class="udh-inline-warning">检测到登录 Cookie 已变化；下次操作会重新读取并验证，不会使用旧 Token。</p>' : ""}
        <div class="udh-batch-output">${batchStatusMarkup()}</div>
      </section>
    `;
  }

  function contactResultsMarkup() {
    if (contactState.loading === "history") {
      return `
        <div class="udh-operation-status udh-operation-running">
          <span class="udh-spinner"></span>
          <div><strong>正在查询关联面单</strong><span>正在读取最多 80 条结果。</span></div>
        </div>
      `;
    }
    const updateStatus = contactState.loading === "update" ? `
      <div class="udh-operation-status udh-operation-running">
        <span class="udh-spinner"></span>
        <div><strong>正在更新面单</strong><span>正在提交更新内容。</span></div>
      </div>
    ` : contactState.notice ? `
      <div class="udh-operation-status udh-operation-success">
        <strong>更新成功</strong><span>${escapeHtml(contactState.notice)}</span>
      </div>
    ` : "";
    if (!contactState.hasSearched) return updateStatus;
    if (!contactState.results.length) {
      return `${updateStatus}<div class="udh-empty udh-contact-empty">没有找到符合条件的面单。</div>`;
    }

    const updateLoading = contactState.loading === "update";
    const currentTno = contactState.tno.trim().toUpperCase();
    const rows = contactState.results.map((item, index) => {
      const isCurrentOrder = String(item?.tno || "").trim().toUpperCase() === currentTno;
      return `
      <tr class="${isCurrentOrder ? "udh-current-order-row" : ""}">
        <td title="${escapeHtml(item?.tno || "")}">${escapeHtml(item?.tno || "—")}</td>
        <td title="${escapeHtml(item?.latest_status ?? "")}">${escapeHtml(item?.latest_status ?? "—")}</td>
        <td title="${escapeHtml(item?.consignee || "")}">${escapeHtml(item?.consignee || "—")}</td>
        <td title="${escapeHtml(item?.address || "")}"><button type="button" class="udh-table-link" data-action="update-contact" data-result-index="${index}" data-update-field="address" ${!item?.address || updateLoading || isCurrentOrder ? "disabled" : ""}>${escapeHtml(item?.address || "—")}</button></td>
        <td title="${escapeHtml(item?.mobile || "")}"><button type="button" class="udh-table-link" data-action="update-contact" data-result-index="${index}" data-update-field="mobile" ${!item?.mobile || updateLoading || isCurrentOrder ? "disabled" : ""}>${escapeHtml(item?.mobile || "—")}</button></td>
        <td title="${escapeHtml(item?.zipcode || "")}">${escapeHtml(item?.zipcode || "—")}</td>
      </tr>
    `;
    }).join("");

    return `
      ${updateStatus}
      <p class="udh-contact-count">共找到 ${contactState.results.length} 条结果</p>
      <div class="udh-results-wrap udh-contact-results-wrap">
        <table class="udh-results-table udh-contact-results-table">
          <thead><tr><th>面单号</th><th>状态</th><th>收件人</th><th>地址</th><th>电话</th><th>邮编</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;
  }

  function isValidWeight(value) {
    return /^\d+(?:\.\d{1,3})?$/.test(String(value || ""));
  }

  function canStartWeightUpdate() {
    return Boolean(
      contactState.detail &&
      weightState.imageDataUrl &&
      isValidWeight(weightState.totalWeight) &&
      ["KGS", "LBS"].includes(weightState.weightUom) &&
      !weightState.busy &&
      !contactState.loading
    );
  }

  function canRetryWeightStep(step) {
    if (weightState.busy || !weightState.operation) return false;
    const status = weightState.steps[step]?.status;
    if (!['error', 'blocked'].includes(status)) return false;
    if (step === "dispatch") return true;
    if (weightState.steps.dispatch.status !== "success") return false;
    return true;
  }

  function weightStepStatusMarkup() {
    if (!weightState.operation) return "";
    const statusLabel = {
      idle: "待执行",
      running: "处理中",
      success: "成功",
      error: "失败",
      blocked: "未执行"
    };
    const rows = Object.entries(WEIGHT_STEP_LABELS).map(([step, label]) => {
      const result = weightState.steps[step];
      const retry = canRetryWeightStep(step)
        ? `<button type="button" class="udh-step-retry" data-action="retry-weight-step" data-step="${step}">重试</button>`
        : "";
      return `
        <li class="udh-weight-step udh-weight-step-${escapeHtml(result.status)}">
          <span class="udh-weight-step-dot"></span>
          <div><strong>${escapeHtml(label)}</strong><small>${escapeHtml(result.message || statusLabel[result.status] || "")}</small></div>
          <span class="udh-weight-step-label">${escapeHtml(statusLabel[result.status] || result.status)}</span>
          ${retry}
        </li>
      `;
    }).join("");
    const successCount = Object.values(weightState.steps).filter((step) => step.status === "success").length;
    const stepCount = Object.keys(WEIGHT_STEP_LABELS).length;
    const summary = successCount === stepCount
      ? '<p class="udh-weight-summary udh-weight-summary-success">全部完成</p>'
      : `<p class="udh-weight-summary">已完成 ${successCount}/${stepCount} 项</p>`;
    return `<div class="udh-weight-progress">${summary}<ul>${rows}</ul></div>`;
  }

  function weightRowMarkup(contactBusy) {
    const imageMarkup = weightState.imageDataUrl
      ? `<img src="${escapeHtml(weightState.imageDataUrl)}" alt="已粘贴的重量图片"><span>已粘贴，点击后可重新粘贴</span>`
      : '<span>点击此处后按 Ctrl+V 粘贴图片</span>';
    const originalSource = weightState.operation || contactState.detail;
    const originalWeight = originalSource
      ? `${originalSource.originalWeight ?? originalSource.totalWeight ?? "—"}${originalSource.originalWeightUom ?? originalSource.totalWeightUom ?? ""}`
      : "—";
    return `
      <div class="udh-contact-row udh-weight-row">
        <span>重量：</span>
        <div class="udh-weight-content">
          <div class="udh-weight-controls">
            <div class="udh-image-paste ${weightState.imageDataUrl ? "udh-image-paste-ready" : ""}"
                 data-field="weight-image" role="textbox" tabindex="${contactBusy ? "-1" : "0"}"
                 aria-label="粘贴重量图片" aria-required="true" aria-disabled="${contactBusy}">
              ${imageMarkup}
            </div>
            <input type="text" inputmode="decimal" pattern="[0-9]+(?:\\.[0-9]{1,3})?"
                   data-field="contact-weight" value="${escapeHtml(weightState.totalWeight)}"
                   placeholder="重量" autocomplete="off" required ${contactBusy ? "disabled" : ""}>
            <select data-field="contact-weight-uom" required ${contactBusy ? "disabled" : ""} aria-label="重量单位">
              <option value="KGS" ${weightState.weightUom === "KGS" ? "selected" : ""}>KGS</option>
              <option value="LBS" ${weightState.weightUom === "LBS" ? "selected" : ""}>LBS</option>
            </select>
            <button type="button" class="udh-pin-update-button udh-weight-update-button"
                    data-action="update-weight" ${canStartWeightUpdate() ? "" : "disabled"}>更新</button>
          </div>
          <small class="udh-weight-hint">原重量：${escapeHtml(originalWeight)}；重量允许为 0，最多三位小数。</small>
          ${weightStepStatusMarkup()}
        </div>
      </div>
    `;
  }

  function contactOutputMarkup() {
    const errorMarkup = contactState.error ? `
      <div class="udh-operation-status udh-operation-error">
        <strong>操作失败</strong><span>${escapeHtml(contactState.error)}</span>
      </div>
    ` : "";

    if (contactState.loading === "detail") {
      return `${errorMarkup}
        <div class="udh-operation-status udh-operation-running">
          <span class="udh-spinner"></span>
          <div><strong>正在查询面单</strong><span>正在读取联系方式。</span></div>
        </div>
      `;
    }
    if (!contactState.detail) return errorMarkup;

    const { phone, zipcode, consignee, address, pinInput } = contactState.detail;
    const contactBusy = Boolean(contactState.loading);
    return `
      ${errorMarkup}
      <div class="udh-contact-detail">
        <div class="udh-contact-row">
          <span>收件人：</span>
          <button type="button" class="udh-contact-link" data-action="lookup-name" ${!consignee || contactBusy ? "disabled" : ""}>${escapeHtml(consignee || "—")}</button>
        </div>
        <div class="udh-contact-row">
          <span>电话：</span>
          <button type="button" class="udh-contact-link" data-action="lookup-phone" ${!phone || contactBusy ? "disabled" : ""}>${escapeHtml(phone || "—")}</button>
        </div>
        <div class="udh-contact-row">
          <span>地址：</span>
          <input type="text" class="udh-contact-edit-input" data-field="contact-address" value="${escapeHtml(address)}" placeholder="请输入地址" autocomplete="off" ${contactBusy ? "disabled" : ""}>
        </div>
        <div class="udh-contact-row udh-contact-zip-row">
          <span>邮编：</span>
          <input type="text" class="udh-contact-edit-input" data-field="contact-postal-code" value="${escapeHtml(zipcode)}" placeholder="请输入邮编" autocomplete="off" ${contactBusy ? "disabled" : ""}>
          <label class="udh-zipcode-filter">
            <input type="checkbox" data-field="contact-zipcode" ${contactState.includeZipcode ? "checked" : ""} ${!zipcode || contactBusy ? "disabled" : ""} aria-label="关联查询时包含邮编">
            <small>查询时包含邮编</small>
          </label>
        </div>
        <div class="udh-contact-row udh-contact-pin-row">
          <span>Pin：</span>
          <input type="text" data-field="contact-pin" value="${escapeHtml(pinInput)}" placeholder="纬度, 经度" autocomplete="off" ${contactBusy ? "disabled" : ""}>
          <button type="button" class="udh-pin-update-button" data-action="update-pin" ${contactBusy || !hasDestinationChanged(contactState.detail) ? "disabled" : ""}>更新</button>
        </div>
        ${weightRowMarkup(contactBusy)}
      </div>
      ${contactResultsMarkup()}
    `;
  }

  function contactSectionMarkup() {
    const contactBusy = Boolean(contactState.loading);
    const detailLoading = contactState.loading === "detail";
    return `
      <section class="udh-batch-section udh-contact-section">
        <div class="udh-section-heading udh-batch-heading">
          <h3>联系方式查询</h3>
        </div>
        <form class="udh-contact-search" data-form="contact-lookup">
          <label>
            <span>面单号</span>
            <input type="text" data-field="contact-tno" value="${escapeHtml(contactState.tno)}" placeholder="请输入面单号" autocomplete="off" ${contactBusy ? "disabled" : ""}>
          </label>
          <button type="submit" class="udh-primary-button" ${contactBusy ? "disabled" : ""}>${detailLoading ? "查询中…" : "查询"}</button>
        </form>
        <div class="udh-contact-output">${contactOutputMarkup()}</div>
      </section>
    `;
  }

  function misrouteStatusMarkup() {
    if (misrouteState.status === "running") {
      return `
        <div class="udh-operation-status udh-operation-running">
          <span class="udh-spinner"></span>
          <div>
            <strong>正在登记</strong>
            <span>正在依次更新 Dispatch、操作日志和 Google Sheets，请勿重复提交。</span>
          </div>
        </div>
      `;
    }
    if (misrouteState.status === "error") {
      const reloginButton = misrouteState.errorCode === "DELIVERY_RELOGIN_REQUIRED"
        ? '<button type="button" class="udh-secondary-button" data-action="misroute-relogin">重新登录</button>'
        : "";
      return `
        <div class="udh-operation-status udh-operation-error">
          <strong>登记失败</strong>
          <span>${escapeHtml(misrouteState.error)}</span>
        </div>
        ${reloginButton}
      `;
    }
    if (misrouteState.status === "success") {
      const segment = misrouteState.result?.segment || "—";
      const orderTypeText = misrouteState.result?.orderTypeText || "N/A";
      const transferDetail = misrouteState.result?.driverTransferProcessed
        ? "已转至 150091。"
        : "当前已是 150091，已跳过转派和转派日志。";
      const routeDetail = misrouteState.result?.wrongCityProcessed
        ? `目标仓库 ${segment}，已完成 219 状态与异常登记。`
        : `目标仓库 ${segment}，未执行 219 状态与异常登记。`;
      return `
        <div class="udh-operation-status udh-operation-success">
          <strong>${escapeHtml(`登记完成 · ${orderTypeText}`)}</strong>
          <span>${escapeHtml(`${transferDetail} ${routeDetail}`)}</span>
        </div>
      `;
    }
    return "";
  }

  function misrouteSectionMarkup() {
    const running = misrouteState.status === "running";
    const disabled = running || profileLoading || !currentState?.profile;
    return `
      <section class="udh-batch-section udh-misroute-section">
        <div class="udh-section-heading udh-batch-heading">
          <h3>错区/超范围登记</h3>
        </div>
        <form class="udh-contact-search" data-form="misroute-register">
          <label>
            <span>面单号</span>
            <input type="text" data-field="misroute-tno" value="${escapeHtml(misrouteState.tno)}" placeholder="请输入面单号" autocomplete="off" ${disabled ? "disabled" : ""}>
          </label>
          <button type="submit" class="udh-primary-button" ${disabled ? "disabled" : ""}>${running ? "登记中…" : "登记"}</button>
        </form>
        <div class="udh-misroute-output">${misrouteStatusMarkup()}</div>
      </section>
    `;
  }

  function escapeHtml(value) {
    return String(value)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  function ensurePanel() {
    let root = document.getElementById(ROOT_ID);
    if (root) return root;

    root = document.createElement("div");
    root.id = ROOT_ID;
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-label", "UniUni Dispatch Helper");
    root.innerHTML = `
      <section class="udh-panel">
        <header class="udh-header">
          <div>
            <p class="udh-eyebrow">UniUni</p>
            <h2>Dispatch Helper</h2>
          </div>
          <button class="udh-icon-button" data-action="close" aria-label="关闭面板">×</button>
        </header>
        <div class="udh-content"></div>
      </section>
    `;

    root.addEventListener("click", (event) => {
      const actionTarget = event.target.closest("[data-action]");
      const action = actionTarget?.dataset.action;
      if (action === "close") setPanelOpen(false);
      if (action === "start-batch") startBatch();
      if (action === "lookup-phone") void lookupContactHistory("phone");
      if (action === "lookup-name") void lookupContactHistory("name");
      if (action === "update-pin") void updatePin();
      if (action === "update-weight") void startWeightUpdate();
      if (action === "retry-weight-step") void retryWeightStep(actionTarget.dataset.step);
      if (action === "misroute-relogin") void reloginForMisroute();
      if (action === "update-contact") {
        void updateContactField(actionTarget.dataset.resultIndex, actionTarget.dataset.updateField);
      }
    });

    root.addEventListener("submit", (event) => {
      const form = event.target.dataset?.form;
      if (form === "contact-lookup") {
        event.preventDefault();
        void lookupContactDetail();
      }
      if (form === "misroute-register") {
        event.preventDefault();
        void registerMisrouteOrder();
      }
    });

    root.addEventListener("input", (event) => {
      if (event.target.dataset?.field === "contact-tno") contactState.tno = event.target.value;
      if (event.target.dataset?.field === "misroute-tno") {
        misrouteState.tno = event.target.value;
        if (misrouteState.status !== "running") {
          misrouteState.status = "idle";
          misrouteState.errorCode = "";
          misrouteState.error = "";
          misrouteState.result = null;
        }
      }
      if (event.target.dataset?.field === "contact-pin" && contactState.detail) {
        contactState.detail.pinInput = event.target.value;
        syncPinUpdateButton(root);
      }
      if (event.target.dataset?.field === "contact-address" && contactState.detail) {
        contactState.detail.address = event.target.value;
        syncPinUpdateButton(root);
      }
      if (event.target.dataset?.field === "contact-postal-code" && contactState.detail) {
        contactState.detail.zipcode = event.target.value;
        syncPinUpdateButton(root);
        const zipcodeCheckbox = root.querySelector('[data-field="contact-zipcode"]');
        if (!event.target.value.trim()) contactState.includeZipcode = false;
        if (zipcodeCheckbox) {
          zipcodeCheckbox.checked = contactState.includeZipcode;
          zipcodeCheckbox.disabled = Boolean(contactState.loading) || !event.target.value.trim();
        }
      }
      if (event.target.dataset?.field === "contact-weight") {
        const sanitized = sanitizeWeightInput(event.target.value);
        if (event.target.value !== sanitized) event.target.value = sanitized;
        weightState.totalWeight = sanitized;
        syncWeightUpdateButton(root);
      }
    });

    root.addEventListener("paste", (event) => {
      if (!event.target.closest('[data-field="weight-image"]')) return;
      void handleWeightImagePaste(event);
    });

    root.addEventListener("change", (event) => {
      const field = event.target.dataset?.field;
      if (field === "start-date") batchState.startDate = event.target.value;
      if (field === "end-date") batchState.endDate = event.target.value;
      if (field === "contact-zipcode") contactState.includeZipcode = event.target.checked;
      if (field === "contact-weight-uom") {
        weightState.weightUom = event.target.value === "LBS" ? "LBS" : "KGS";
        syncWeightUpdateButton(root);
      }
    });

    document.documentElement.appendChild(root);
    return root;
  }

  function render() {
    const root = ensurePanel();
    root.classList.toggle("udh-visible", panelOpen);

    const content = root.querySelector(".udh-content");
    if (profileLoading) {
      content.innerHTML = `
        <div class="udh-status udh-status-waiting">
          <span class="udh-status-dot"></span>
          正在验证登录状态
        </div>
        <p class="udh-hint">扩展正在主动请求 Profile 接口，请稍候。</p>
        ${contactSectionMarkup()}
        ${misrouteSectionMarkup()}
        ${batchSectionMarkup()}
      `;
      return;
    }

    if (!currentState?.profile) {
      content.innerHTML = `
        <div class="udh-status udh-status-waiting">
          <span class="udh-status-dot"></span>
          未连接 Profile
        </div>
        <p class="udh-hint">
          ${escapeHtml(profileError || "打开面板时会主动验证当前登录状态。")}
        </p>
        <div class="udh-empty">未能获取有效的 Profile 数据</div>
        ${contactSectionMarkup()}
        ${misrouteSectionMarkup()}
        ${batchSectionMarkup()}
      `;
      return;
    }

    content.innerHTML = `
      <div class="udh-status udh-status-success">
        <span class="udh-status-dot"></span>
        Profile 已连接
      </div>

      ${contactSectionMarkup()}
      ${misrouteSectionMarkup()}
      ${batchSectionMarkup()}
    `;
  }

  async function registerMisrouteOrder() {
    if (misrouteState.status === "running") return;
    const tno = misrouteState.tno.trim();
    if (!tno) {
      misrouteState.status = "error";
      misrouteState.errorCode = "";
      misrouteState.error = "请输入面单号";
      misrouteState.result = null;
      render();
      return;
    }

    const confirmed = window.confirm(
      `确定要登记以下面单吗？\n\n${tno}\n\n确认后将开始更新 Dispatch 并写入 Google Sheets。`
    );
    if (!confirmed) return;

    misrouteState.tno = tno;
    misrouteState.status = "running";
    misrouteState.errorCode = "";
    misrouteState.error = "";
    misrouteState.result = null;
    render();

    try {
      const response = await runtimeClient.sendMessage({
        type: "MISROUTE_REGISTER",
        tno
      });
      if (!response?.ok) {
        misrouteState.status = "error";
        misrouteState.errorCode = response?.code || "";
        misrouteState.error = response?.error || "登记流程没有返回有效结果";
        render();
        return;
      }
      misrouteState.status = "success";
      misrouteState.result = response.data;
    } catch (error) {
      misrouteState.status = "error";
      misrouteState.errorCode = "";
      misrouteState.error = error?.message || String(error);
    }
    render();
  }

  async function reloginForMisroute() {
    const confirmed = window.confirm(
      "确定要重新登录吗？\n\n确认后将清除当前 auth_token 并刷新页面。"
    );
    if (!confirmed) return;

    misrouteState.status = "running";
    misrouteState.errorCode = "";
    misrouteState.error = "";
    render();
    try {
      const response = await runtimeClient.sendMessage({ type: "MISROUTE_RELOGIN" });
      if (!response?.ok) throw new Error(response?.error || "清除登录状态失败");
      window.location.reload();
    } catch (error) {
      misrouteState.status = "error";
      misrouteState.errorCode = "";
      misrouteState.error = error?.message || String(error);
      render();
    }
  }

  function localDateToUnixSeconds(value, endOfDay) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!match) throw new Error("请选择有效日期");

    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const date = new Date(
      year,
      month - 1,
      day,
      endOfDay ? 23 : 0,
      endOfDay ? 59 : 0,
      endOfDay ? 59 : 0,
      0
    );

    if (
      date.getFullYear() !== year ||
      date.getMonth() !== month - 1 ||
      date.getDate() !== day
    ) {
      throw new Error("请选择有效日期");
    }

    return Math.floor(date.getTime() / 1000);
  }

  async function sendContactLookup(message) {
    const response = await runtimeClient.sendMessage({ type: "CONTACT_LOOKUP", ...message });
    if (!response?.ok) throw new Error(response?.error || "查询接口没有返回有效结果");
    return response.data;
  }

  async function lookupContactDetail() {
    const tno = contactState.tno.trim();
    if (!tno) {
      contactState.error = "请输入面单号";
      render();
      return;
    }

    const requestId = ++contactState.requestId;
    contactState.tno = tno;
    contactState.loading = "detail";
    contactState.error = "";
    contactState.notice = "";
    contactState.detail = null;
    contactState.includeZipcode = false;
    contactState.hasSearched = false;
    contactState.results = [];
    resetWeightState();
    render();

    try {
      const data = await sendContactLookup({ lookupType: "detail", tno });
      if (requestId !== contactState.requestId) return;
      if (!data?.tracking || !data?.orders) throw new Error("面单详情响应缺少 tracking 或 orders 数据");
      const orderId = Number(data.orders.order_id);
      if (!Number.isInteger(orderId) || orderId <= 0) throw new Error("面单详情响应缺少有效的 order_id");
      const lat = data.orders.lat === null || data.orders.lat === undefined ? "" : String(data.orders.lat).trim();
      const lng = data.orders.lng === null || data.orders.lng === undefined ? "" : String(data.orders.lng).trim();
      const totalWeight = data.tracking.total_weight === null || data.tracking.total_weight === undefined
        ? ""
        : String(data.tracking.total_weight).trim();
      const totalWeightUom = String(data.tracking.weight_uom || "").trim().toUpperCase();
      contactState.detail = {
        orderId,
        address: String(data.orders.address || "").trim(),
        phone: String(data.tracking.phone || "").trim(),
        zipcode: String(data.tracking.zip || "").trim(),
        consignee: String(data.orders.consignee || "").trim(),
        totalWeight,
        totalWeightUom,
        lat,
        lng,
        pinInput: lat && lng ? `${lat}, ${lng}` : "",
        originalAddress: String(data.orders.address || "").trim(),
        originalZipcode: String(data.tracking.zip || "").trim()
      };
      weightState.totalWeight = totalWeight;
      weightState.weightUom = totalWeightUom === "LBS" ? "LBS" : "KGS";
    } catch (error) {
      if (requestId !== contactState.requestId) return;
      contactState.error = error?.message || String(error);
    } finally {
      if (requestId === contactState.requestId) {
        contactState.loading = "";
        render();
      }
    }
  }

  async function lookupContactHistory(queryBy) {
    const detail = contactState.detail;
    if (!detail || contactState.loading) return;
    const value = queryBy === "phone" ? detail.phone : detail.consignee;
    if (!value) return;

    const requestId = ++contactState.requestId;
    contactState.loading = "history";
    contactState.error = "";
    contactState.notice = "";
    contactState.hasSearched = false;
    contactState.results = [];
    render();

    try {
      const data = await sendContactLookup({
        lookupType: "history",
        queryBy,
        value,
        zipcode: contactState.includeZipcode ? detail.zipcode : ""
      });
      if (requestId !== contactState.requestId) return;
      if (!Array.isArray(data?.data)) throw new Error("关联面单响应缺少 data 数组");
      contactState.results = data.data;
      contactState.hasSearched = true;
    } catch (error) {
      if (requestId !== contactState.requestId) return;
      contactState.error = error?.message || String(error);
    } finally {
      if (requestId === contactState.requestId) {
        contactState.loading = "";
        render();
      }
    }
  }

  async function updateContactField(rawIndex, field) {
    if (contactState.loading || !contactState.detail) return;
    const index = Number(rawIndex);
    const item = Number.isInteger(index) ? contactState.results[index] : null;
    const normalizedField = field === "address" ? "address" : field === "mobile" ? "mobile" : "";
    const value = normalizedField ? String(item?.[normalizedField] || "").trim() : "";
    if (!item || !normalizedField || !value) return;
    if (String(item.tno || "").trim().toUpperCase() === contactState.tno.trim().toUpperCase()) return;

    const fieldLabel = normalizedField === "address" ? "地址" : "电话";
    const confirmed = window.confirm(
      `确定要将原始面单的${fieldLabel}更新为以下内容吗？\n\n${value}`
    );
    if (!confirmed) return;

    const requestId = ++contactState.requestId;
    contactState.loading = "update";
    contactState.error = "";
    contactState.notice = "";
    render();

    try {
      const response = await runtimeClient.sendMessage({
        type: "CONTACT_UPDATE",
        orderId: contactState.detail.orderId,
        field: normalizedField,
        value
      });
      if (requestId !== contactState.requestId) return;
      if (!response?.ok) throw new Error(response?.error || "更新接口没有返回有效结果");
      contactState.notice = `${fieldLabel}已更新为：${value}`;
      if (normalizedField === "mobile") contactState.detail.phone = value;
      if (normalizedField === "address") {
        contactState.detail.address = value;
        contactState.detail.originalAddress = value;
      }
    } catch (error) {
      if (requestId !== contactState.requestId) return;
      contactState.error = error?.message || String(error);
    } finally {
      if (requestId === contactState.requestId) {
        contactState.loading = "";
        render();
      }
    }
  }

  function parsePin(value) {
    const match = /^\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*,\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*$/.exec(String(value || ""));
    if (!match) throw new Error("Pin 格式应为“纬度, 经度”");

    const lat = match[1];
    const lng = match[2];
    const latNumber = Number(lat);
    const lngNumber = Number(lng);
    if (!Number.isFinite(latNumber) || latNumber < -90 || latNumber > 90) {
      throw new Error("纬度必须在 -90 到 90 之间");
    }
    if (!Number.isFinite(lngNumber) || lngNumber < -180 || lngNumber > 180) {
      throw new Error("经度必须在 -180 到 180 之间");
    }
    return { lat, lng };
  }

  function hasPinChanged(detail) {
    if (!detail) return false;
    const input = String(detail.pinInput ?? "").trim();
    const originalLat = String(detail.lat ?? "").trim();
    const originalLng = String(detail.lng ?? "").trim();
    if (!originalLat || !originalLng) return input !== "";

    try {
      const coordinates = parsePin(input);
      return (
        Number(coordinates.lat) !== Number(originalLat) ||
        Number(coordinates.lng) !== Number(originalLng)
      );
    } catch {
      // Invalid input remains actionable so updatePin can show its validation error.
      return true;
    }
  }

  function hasDestinationChanged(detail) {
    if (!detail) return false;
    return (
      String(detail.address ?? "").trim() !== String(detail.originalAddress ?? "").trim() ||
      String(detail.zipcode ?? "").trim() !== String(detail.originalZipcode ?? "").trim() ||
      hasPinChanged(detail)
    );
  }

  function syncPinUpdateButton(root = document.getElementById(ROOT_ID)) {
    const button = root?.querySelector('[data-action="update-pin"]');
    if (button) {
      button.disabled = Boolean(contactState.loading) || !hasDestinationChanged(contactState.detail);
    }
  }

  async function updatePin() {
    if (contactState.loading || !contactState.detail) return;
    if (!hasDestinationChanged(contactState.detail)) return;

    const address = String(contactState.detail.address || "").trim();
    const zipcode = String(contactState.detail.zipcode || "").trim();
    if (!address || !zipcode) {
      contactState.error = "地址和邮编不能为空";
      contactState.notice = "";
      render();
      return;
    }

    let coordinates;
    try {
      coordinates = parsePin(contactState.detail.pinInput);
    } catch (error) {
      contactState.error = error?.message || String(error);
      contactState.notice = "";
      render();
      return;
    }

    const requestId = ++contactState.requestId;
    contactState.loading = "update";
    contactState.error = "";
    contactState.notice = "";
    render();

    try {
      const response = await runtimeClient.sendMessage({
        type: "CONTACT_UPDATE",
        orderId: contactState.detail.orderId,
        field: "pin",
        address,
        zipcode,
        lat: coordinates.lat,
        lng: coordinates.lng
      });
      if (requestId !== contactState.requestId) return;
      if (!response?.ok) throw new Error(response?.error || "更新接口没有返回有效结果");
      contactState.detail.lat = coordinates.lat;
      contactState.detail.lng = coordinates.lng;
      contactState.detail.pinInput = `${coordinates.lat}, ${coordinates.lng}`;
      contactState.detail.address = address;
      contactState.detail.zipcode = zipcode;
      contactState.detail.originalAddress = address;
      contactState.detail.originalZipcode = zipcode;
      contactState.notice = "地址、邮编和 Pin 已更新";
    } catch (error) {
      if (requestId !== contactState.requestId) return;
      contactState.error = error?.message || String(error);
    } finally {
      if (requestId === contactState.requestId) {
        contactState.loading = "";
        render();
      }
    }
  }

  function sanitizeWeightInput(value) {
    const cleaned = String(value || "").replace(/[^\d.]/g, "");
    const dotIndex = cleaned.indexOf(".");
    if (dotIndex < 0) return cleaned;
    const integerPart = cleaned.slice(0, dotIndex);
    const decimalPart = cleaned.slice(dotIndex + 1).replace(/\./g, "").slice(0, 3);
    return `${integerPart}.${decimalPart}`;
  }

  function syncWeightUpdateButton(root = document.getElementById(ROOT_ID)) {
    const button = root?.querySelector('[data-action="update-weight"]');
    if (button) button.disabled = !canStartWeightUpdate();
  }

  async function handleWeightImagePaste(event) {
    if (weightState.busy || !contactState.detail) return;
    const imageFile = [...(event.clipboardData?.items || [])]
      .find((item) => item.kind === "file" && item.type.startsWith("image/"))
      ?.getAsFile();
    event.preventDefault();
    if (!imageFile) {
      contactState.error = "剪贴板中没有可用的图片";
      render();
      return;
    }
    if (!["image/png", "image/jpeg", "image/gif", "image/webp"].includes(imageFile.type)) {
      contactState.error = "图片格式必须是 PNG、JPG、GIF 或 WEBP";
      render();
      return;
    }
    if (imageFile.size <= 0 || imageFile.size > 32 * 1024 * 1024) {
      contactState.error = "图片必须大于 0 且不超过 32 MB";
      render();
      return;
    }

    try {
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.addEventListener("load", () => resolve(String(reader.result || "")), { once: true });
        reader.addEventListener("error", () => reject(new Error("读取剪贴板图片失败")), { once: true });
        reader.readAsDataURL(imageFile);
      });
      if (!dataUrl.startsWith("data:image/")) throw new Error("剪贴板图片内容无效");
      weightState.imageDataUrl = dataUrl;
      contactState.error = "";
      render();
      document.querySelector(`#${ROOT_ID} [data-field="contact-weight"]`)?.focus();
    } catch (error) {
      contactState.error = error?.message || String(error);
      render();
    }
  }

  function setWeightStep(step, status, message) {
    weightState.steps[step] = { status, message };
    render();
  }

  function createWeightOperation() {
    const detail = contactState.detail;
    if (!detail) throw new Error("请先查询面单号");
    if (!weightState.imageDataUrl) throw new Error("请先粘贴图片");
    if (!isValidWeight(weightState.totalWeight)) {
      throw new Error("重量必须是大于或等于 0、最多三位小数的数字");
    }
    return {
      orderId: detail.orderId,
      trackingNo: contactState.tno.trim(),
      imageDataUrl: weightState.imageDataUrl,
      totalWeight: weightState.totalWeight,
      weightUom: weightState.weightUom,
      originalWeight: detail.totalWeight,
      originalWeightUom: detail.totalWeightUom
    };
  }

  async function runWeightDispatchStep(operation) {
    setWeightStep("dispatch", "running", "正在调用 /map/editorder");
    try {
      const response = await runtimeClient.sendMessage({
        type: "CONTACT_UPDATE",
        orderId: operation.orderId,
        field: "weight",
        totalWeight: operation.totalWeight,
        weightUom: operation.weightUom
      });
      if (!response?.ok) throw new Error(response?.error || "重量更新接口没有返回有效结果");
      if (contactState.detail?.orderId === operation.orderId) {
        contactState.detail.totalWeight = operation.totalWeight;
        contactState.detail.totalWeightUom = operation.weightUom;
      }
      setWeightStep("dispatch", "success", `${operation.totalWeight}${operation.weightUom}`);
      return true;
    } catch (error) {
      setWeightStep("dispatch", "error", error?.message || String(error));
      return false;
    }
  }

  async function runWeightDriveStep(operation) {
    setWeightStep("drive", "running", "正在等待 Google 授权并上传原图");
    try {
      const response = await runtimeClient.sendMessage({
        type: "WEIGHT_DRIVE_UPLOAD",
        trackingNo: operation.trackingNo,
        imageDataUrl: operation.imageDataUrl
      });
      if (!response?.ok) throw new Error(response?.error || "Google Drive 上传失败");
      setWeightStep("drive", "success", `已保存到 ${response.data.folderName}`);
      return true;
    } catch (error) {
      setWeightStep("drive", "error", error?.message || String(error));
      return false;
    }
  }

  async function runWeightSheetsStep(operation) {
    setWeightStep("sheets", "running", "正在等待 Google 授权并追加表格记录");
    try {
      const response = await runtimeClient.sendMessage({
        type: "WEIGHT_SHEETS_APPEND",
        trackingNo: operation.trackingNo,
        originalWeight: operation.originalWeight,
        originalWeightUom: operation.originalWeightUom,
        totalWeight: operation.totalWeight,
        weightUom: operation.weightUom
      });
      if (!response?.ok) throw new Error(response?.error || "Google Sheets 写入失败");
      setWeightStep("sheets", "success", `已写入 ${response.data.updatedRange}`);
      return true;
    } catch (error) {
      setWeightStep("sheets", "error", error?.message || String(error));
      return false;
    }
  }

  function blockWeightDependents(message) {
    for (const step of ["drive", "sheets"]) {
      setWeightStep(step, "blocked", message);
    }
  }

  async function startWeightUpdate() {
    if (!canStartWeightUpdate()) return;
    try {
      weightState.operation = createWeightOperation();
    } catch (error) {
      contactState.error = error?.message || String(error);
      render();
      return;
    }

    weightState.steps = createWeightSteps();
    weightState.busy = true;
    contactState.loading = "weight";
    contactState.error = "";
    contactState.notice = "";
    render();

    try {
      const dispatchSucceeded = await runWeightDispatchStep(weightState.operation);
      if (!dispatchSucceeded) {
        blockWeightDependents("Dispatch 更新失败，未执行");
        return;
      }

      await Promise.all([
        runWeightSheetsStep(weightState.operation),
        runWeightDriveStep(weightState.operation)
      ]);
    } finally {
      weightState.busy = false;
      contactState.loading = "";
      render();
    }
  }

  async function retryWeightStep(step) {
    const operation = weightState.operation;
    if (!canRetryWeightStep(step) || !operation) return;
    weightState.busy = true;
    contactState.loading = "weight";
    render();
    try {
      if (step === "dispatch") {
        const dispatchSucceeded = await runWeightDispatchStep(operation);
        if (dispatchSucceeded) {
          const sheetsWrite = weightState.steps.sheets.status === "success"
            ? Promise.resolve(true)
            : runWeightSheetsStep(operation);
          const driveUpload = weightState.steps.drive.status === "success"
            ? Promise.resolve(true)
            : runWeightDriveStep(operation);
          await Promise.all([sheetsWrite, driveUpload]);
        }
      } else if (step === "drive") {
        await runWeightDriveStep(operation);
      } else if (step === "sheets") {
        await runWeightSheetsStep(operation);
      }
    } finally {
      weightState.busy = false;
      contactState.loading = "";
      render();
    }
  }

  function closeBatchPort() {
    if (!batchPort) return;
    try {
      batchPort.disconnect();
    } catch {
      // Already disconnected.
    }
    batchPort = null;
  }

  function handleBatchMessage(message) {
    if (message?.type === "BATCH_PROGRESS" && message.phase === "auth") {
      batchState.status = "authenticating";
      render();
      return;
    }

    if (message?.type === "BATCH_PROGRESS" && message.phase === "search") {
      batchState.status = "searching";
      batchState.currentPage = message.currentPage;
      batchState.totalPages = message.totalPages;
      batchState.scanned = message.scanned;
      batchState.matched = message.matched;
      render();
      return;
    }

    if (message?.type === "BATCH_CONFIRMATION_REQUIRED") {
      batchState.status = "confirming";
      batchState.matched = message.count;
      render();

      if (message.count === 0) {
        batchPort?.postMessage({ type: "CONFIRM_BATCH" });
        return;
      }

      const confirmed = window.confirm(
        `查询完成，共找到 ${message.count} 个符合条件的 Incident。\n\n` +
        "下一步将向生产环境发送批量更新请求，并关闭更新成功的 Incident。此操作会修改数据，确定继续吗？"
      );
      batchPort?.postMessage({ type: confirmed ? "CONFIRM_BATCH" : "CANCEL_BATCH" });
      return;
    }

    if (message?.type === "BATCH_PROGRESS" && message.phase === "put") {
      batchState.status = "processing";
      render();
      return;
    }

    if (message?.type === "BATCH_PROGRESS" && message.phase === "close") {
      batchState.status = "closing";
      batchState.matched = message.count;
      render();
      return;
    }

    if (message?.type === "BATCH_COMPLETE") {
      batchState.status = "complete";
      batchState.results = Array.isArray(message.results) ? message.results : [];
      render();
      closeBatchPort();
      return;
    }

    if (message?.type === "BATCH_CANCELLED") {
      batchState.status = "cancelled";
      render();
      closeBatchPort();
      return;
    }

    if (message?.type === "BATCH_ERROR") {
      batchState.status = "error";
      batchState.errorCode = message.code || "UNKNOWN_ERROR";
      batchState.message = message.error || "发生未知错误";
      render();
      closeBatchPort();
    }
  }

  function startBatch() {
    if (["authenticating", "searching", "confirming", "processing", "closing"].includes(batchState.status)) return;

    let fromTimestamp;
    let toTimestamp;
    try {
      fromTimestamp = localDateToUnixSeconds(batchState.startDate, false);
      toTimestamp = localDateToUnixSeconds(batchState.endDate, true);
      if (fromTimestamp > toTimestamp) {
        throw new Error("起始时间不能晚于结束时间");
      }
    } catch (error) {
      batchState.status = "error";
      batchState.message = error.message;
      render();
      return;
    }

    batchState.status = "authenticating";
    batchState.errorCode = "";
    batchState.message = "";
    batchState.authChanged = false;
    batchState.currentPage = 0;
    batchState.totalPages = 0;
    batchState.scanned = 0;
    batchState.matched = 0;
    batchState.results = [];
    render();

    closeBatchPort();
    batchPort = runtimeClient.connectIncidentBatch();
    batchPort.onMessage.addListener(handleBatchMessage);
    batchPort.onDisconnect.addListener(() => {
      const lastError = runtimeClient.lastErrorMessage();
      batchPort = null;
      if (["authenticating", "searching", "confirming", "processing", "closing"].includes(batchState.status)) {
        batchState.status = "error";
        batchState.errorCode = "BACKGROUND_DISCONNECTED";
        batchState.message = lastError || "扩展后台连接意外中断";
        render();
      }
    });
    batchPort.postMessage({
      type: "START_BATCH_SEARCH",
      fromTimestamp,
      toTimestamp
    });
  }

  function setPanelOpen(open) {
    panelOpen = open;
    if (open) {
      void refreshProfile();
    } else {
      render();
    }
  }

  async function refreshProfile() {
    const requestId = ++profileRequestId;
    profileLoading = true;
    profileError = "";
    render();

    try {
      const response = await runtimeClient.sendMessage({ type: "REFRESH_PROFILE" });
      if (requestId !== profileRequestId) return;
      if (!response?.ok) throw new Error(response?.error || "Profile 接口验证失败");
      currentState = response.state;
    } catch (error) {
      if (requestId !== profileRequestId) return;
      currentState = null;
      profileError = error?.message || String(error);
    } finally {
      if (requestId === profileRequestId) {
        profileLoading = false;
        render();
      }
    }
  }

  async function loadSavedState() {
    try {
      const response = await runtimeClient.sendMessage({ type: "GET_STATE" });
      if (response?.ok) {
        currentState = response.state;
        render();
      }
    } catch {
      // The extension may be reloading while the page is still open.
    }
  }

  document.addEventListener(PANEL_TOGGLE_EVENT, () => {
    setPanelOpen(!panelOpen);
  });

  runtimeClient.onMessage((message) => {
    if (message?.type === "AUTH_STATE_CHANGED") {
      batchState.authChanged = true;
      render();
    }
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      ensurePanel();
      void loadSavedState();
    }, { once: true });
  } else {
    ensurePanel();
    void loadSavedState();
  }

})();

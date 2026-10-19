(() => {
  const PANEL_TOGGLE_EVENT = "uniuni-dispatch-helper:toggle-panel";
  let lastLocalShortcutAt = 0;

  function requestPanelToggle() {
    document.dispatchEvent(new CustomEvent(PANEL_TOGGLE_EVENT));
  }

  window.addEventListener("keydown", (event) => {
    const isPanelShortcut =
      event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey &&
      !event.metaKey &&
      (event.code === "Period" || event.key === ".");
    if (!isPanelShortcut || event.repeat) return;

    lastLocalShortcutAt = Date.now();
    event.preventDefault();
    event.stopImmediatePropagation();
    requestPanelToggle();
  }, true);

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type !== "TOGGLE_PANEL") return;
    if (message.source === "command" && Date.now() - lastLocalShortcutAt < 500) return;
    requestPanelToggle();
  });
})();

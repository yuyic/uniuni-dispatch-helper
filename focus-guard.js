(() => {
  const ROOT_ID = "uniuni-dispatch-helper-root";
  const DIALOG_SELECTOR = ".MuiDialog-root";
  const managedDialogs = new Map();
  let observer = null;
  let isInteractingWithPanel = false;

  function isPanelOpen() {
    return document.getElementById(ROOT_ID)?.classList.contains("udh-visible") === true;
  }

  function makeDialogInert(dialog) {
    if (!managedDialogs.has(dialog)) {
      managedDialogs.set(dialog, dialog.hasAttribute("inert"));
    }
    if (!dialog.inert) dialog.inert = true;
  }

  function restoreDialogs() {
    for (const [dialog, wasInert] of managedDialogs) {
      if (wasInert) {
        dialog.setAttribute("inert", "");
      } else {
        dialog.removeAttribute("inert");
      }
    }
    managedDialogs.clear();
  }

  function syncDialogFocusState() {
    if (!isPanelOpen()) {
      isInteractingWithPanel = false;
      restoreDialogs();
      return;
    }

    if (!isInteractingWithPanel) {
      restoreDialogs();
      return;
    }

    for (const dialog of document.querySelectorAll(DIALOG_SELECTOR)) {
      makeDialogInert(dialog);
    }
  }

  function handleInteraction(event) {
    const root = document.getElementById(ROOT_ID);
    const interactionIsInsidePanel =
      root?.classList.contains("udh-visible") === true &&
      event.composedPath().includes(root);

    if (interactionIsInsidePanel === isInteractingWithPanel) return;
    isInteractingWithPanel = interactionIsInsidePanel;
    syncDialogFocusState();
  }

  function startObserver() {
    if (observer || !document.documentElement) return;
    observer = new MutationObserver(syncDialogFocusState);
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "inert"]
    });
    syncDialogFocusState();
  }

  startObserver();
  if (!observer) {
    document.addEventListener("readystatechange", startObserver);
  }

  document.addEventListener("pointerdown", handleInteraction, true);
  document.addEventListener("focusin", handleInteraction, true);
})();

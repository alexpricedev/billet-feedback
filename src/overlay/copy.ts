// The copy buttons on /admin/feedback. Each `[data-feedback-copy]` button
// names a read-only textarea, rendered by the server, holding the text.
//
// The clipboard API only exists in a secure context (HTTPS or localhost). On a
// plain-HTTP preview the textarea is shown and its text selected instead, so
// the admin can copy it by hand.

export const COPY_ATTR = "data-feedback-copy";

const flashLabel = (button: HTMLButtonElement, text: string): void => {
  const original = button.dataset.label ?? button.textContent ?? "";
  button.dataset.label = original;
  button.textContent = text;
  window.setTimeout(() => {
    button.textContent = original;
  }, 2000);
};

const selectForManualCopy = (
  button: HTMLButtonElement,
  area: HTMLTextAreaElement,
): void => {
  area.hidden = false;
  area.focus();
  area.select();
  flashLabel(button, "Selected: press Ctrl+C or ⌘C");
};

export const copyFrom = async (button: HTMLButtonElement): Promise<void> => {
  const id = button.getAttribute(COPY_ATTR);
  const area = id ? document.getElementById(id) : null;
  if (!(area instanceof HTMLTextAreaElement)) return;

  if (window.isSecureContext && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(area.value);
      flashLabel(button, "Copied");
      return;
    } catch {
      // Permission refused or the document lost focus: fall back below.
    }
  }
  selectForManualCopy(button, area);
};

/** Wire every copy button under `root`. Safe to call on any page. */
export const initCopyButtons = (root: ParentNode = document): void => {
  root.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const button = target.closest(`button[${COPY_ATTR}]`);
    if (button instanceof HTMLButtonElement) {
      event.preventDefault();
      void copyFrom(button);
    }
  });
};

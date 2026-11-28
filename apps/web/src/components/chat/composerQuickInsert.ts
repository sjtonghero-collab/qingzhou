export interface ComposerQuickActions {
  readonly insertText: (text: string) => boolean;
  readonly attachFiles: (files: ReadonlyArray<File>) => Promise<boolean>;
  readonly focusComposer: () => void;
}

const actionsByThreadKey = new Map<string, ComposerQuickActions>();

export function registerComposerQuickActions(
  threadKey: string,
  actions: ComposerQuickActions,
): () => void {
  actionsByThreadKey.set(threadKey, actions);
  return () => {
    if (actionsByThreadKey.get(threadKey) === actions) {
      actionsByThreadKey.delete(threadKey);
    }
  };
}

export function insertTextIntoThreadComposer(threadKey: string, text: string): boolean {
  const actions = actionsByThreadKey.get(threadKey);
  if (!actions) return false;
  const trimmed = text.trim();
  if (!trimmed) return false;
  const inserted = actions.insertText(trimmed);
  if (inserted) {
    actions.focusComposer();
  }
  return inserted;
}

export async function attachFilesToThreadComposer(
  threadKey: string,
  files: ReadonlyArray<File>,
  optionalText?: string,
): Promise<boolean> {
  const actions = actionsByThreadKey.get(threadKey);
  if (!actions) return false;
  let attached = false;
  if (files.length > 0) {
    attached = await actions.attachFiles(files);
  }
  const trimmed = optionalText?.trim() ?? "";
  let insertedText = false;
  if (trimmed.length > 0) {
    insertedText = actions.insertText(trimmed);
  }
  if (attached || insertedText) {
    actions.focusComposer();
    return true;
  }
  return false;
}

export async function fetchImageUrlAsFile(url: string, fileName: string): Promise<File | null> {
  try {
    const response = await fetch(url);
    if (!response.ok) return null;
    const blob = await response.blob();
    if (blob.size === 0) return null;
    const safeName = fileName.trim() || "image.png";
    const mimeType = blob.type && blob.type.startsWith("image/") ? blob.type : "image/png";
    return new File([blob], safeName, { type: mimeType });
  } catch {
    return null;
  }
}

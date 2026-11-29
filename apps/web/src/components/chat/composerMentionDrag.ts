import { PullRequestContextMetadata } from "@t3tools/contracts";
import { serializeComposerFileLink } from "@t3tools/shared/composerTrigger";
import { Option, Schema } from "effect";

export const COMPOSER_MENTION_DRAG_TYPE = "application/x-t3code-composer-mention";

export const COMPOSER_PULL_REQUEST_DRAG_TYPE = "application/x-t3code-pull-request";

export const COMPOSER_TODO_DRAG_TYPE = "application/x-t3code-personal-todo";

export const COMPOSER_ARTIFACT_IMAGE_DRAG_TYPE = "application/x-t3code-artifact-image";

export interface ArtifactImageDragPayload {
  readonly url: string;
  readonly name: string;
  readonly fallbackMention?: string | undefined;
}

export function encodeArtifactImageDragPayload(payload: ArtifactImageDragPayload): string {
  return JSON.stringify(payload);
}

function decodeArtifactImageDragPayload(raw: string): ArtifactImageDragPayload | null {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (typeof parsed.url !== "string" || typeof parsed.name !== "string") return null;
    if (!parsed.url.trim() || !parsed.name.trim()) return null;
    return {
      url: parsed.url,
      name: parsed.name,
      fallbackMention:
        typeof parsed.fallbackMention === "string" ? parsed.fallbackMention : undefined,
    };
  } catch {
    return null;
  }
}

export function formatPersonalTodoDragText(
  todo: { readonly title: string },
  incompleteSubtasks?: ReadonlyArray<{ readonly title: string }>,
): string {
  const mainTitle = todo.title.trim();
  if (!mainTitle) return "";
  const subtaskLines = (incompleteSubtasks ?? [])
    .map((item) => item.title.trim())
    .filter((line) => line.length > 0)
    .map((line) => `- ${line}`);
  if (subtaskLines.length === 0) {
    return mainTitle;
  }
  return `${mainTitle}\n${subtaskLines.join("\n")}`;
}

const PullRequestDragPayload = Schema.fromJsonString(PullRequestContextMetadata);
const decodePullRequestPayload = Schema.decodeUnknownOption(PullRequestDragPayload);

export const encodePullRequestDragPayload = Schema.encodeSync(PullRequestDragPayload);

export function composerMentionFromTreePath(treePath: string): string | null {
  const relativePath = treePath.replace(/\/+$/, "");
  if (relativePath.length === 0) {
    return null;
  }
  return serializeComposerFileLink(relativePath);
}

export function dataTransferHasComposerMention(types: ReadonlyArray<string>): boolean {
  return (
    types.includes(COMPOSER_MENTION_DRAG_TYPE) ||
    types.includes(COMPOSER_PULL_REQUEST_DRAG_TYPE) ||
    types.includes(COMPOSER_TODO_DRAG_TYPE) ||
    types.includes(COMPOSER_ARTIFACT_IMAGE_DRAG_TYPE)
  );
}

interface ComposerMentionDragTransfer {
  readonly types: ReadonlyArray<string>;
  getData(format: string): string;
  dropEffect: string;
}

interface ComposerMentionDragEvent {
  readonly dataTransfer: ComposerMentionDragTransfer;
  readonly nativeEvent: { stopPropagation(): void };
  preventDefault(): void;
  stopPropagation(): void;
}

/** Insertion focuses next frame; synchronous focus would overwrite the unreconciled mention. */
export interface ComposerMentionDropHost {
  insertMentionAtEnd(text: string): boolean;
  insertPullRequestAtEnd(pullRequest: PullRequestContextMetadata): boolean;
  insertArtifactImage?: (payload: ArtifactImageDragPayload) => void;
  setDragActive(active: boolean): void;
  onInsertRejected(): void;
}

interface ComposerMentionDragHandlers {
  onDragEnter(event: ComposerMentionDragEvent): void;
  onDragOver(event: ComposerMentionDragEvent): void;
  onDrop(event: ComposerMentionDragEvent): void;
}

export function makeComposerMentionDragHandlers(
  host: ComposerMentionDropHost,
): ComposerMentionDragHandlers {
  // Stop native propagation so the editor cannot process claimed drags.
  const claim = (event: ComposerMentionDragEvent): boolean => {
    if (!dataTransferHasComposerMention(event.dataTransfer.types)) {
      return false;
    }
    event.preventDefault();
    event.stopPropagation();
    event.nativeEvent.stopPropagation();
    return true;
  };
  return {
    onDragEnter(event) {
      if (claim(event)) {
        host.setDragActive(true);
      }
    },
    onDragOver(event) {
      if (!claim(event)) {
        return;
      }
      // Match the source's allowed effect so the browser delivers the drop.
      event.dataTransfer.dropEffect = event.dataTransfer.types.includes(COMPOSER_TODO_DRAG_TYPE)
        ? "copy"
        : "move";
      host.setDragActive(true);
    },
    onDrop(event) {
      if (!claim(event)) {
        return;
      }
      host.setDragActive(false);
      if (event.dataTransfer.types.includes(COMPOSER_PULL_REQUEST_DRAG_TYPE)) {
        const pullRequest = decodePullRequestPayload(
          event.dataTransfer.getData(COMPOSER_PULL_REQUEST_DRAG_TYPE),
        );
        if (Option.isSome(pullRequest) && !host.insertPullRequestAtEnd(pullRequest.value)) {
          host.onInsertRejected();
        }
        return;
      }
      if (event.dataTransfer.types.includes(COMPOSER_ARTIFACT_IMAGE_DRAG_TYPE)) {
        const artifactImage = decodeArtifactImageDragPayload(
          event.dataTransfer.getData(COMPOSER_ARTIFACT_IMAGE_DRAG_TYPE),
        );
        if (artifactImage) {
          if (host.insertArtifactImage) {
            host.insertArtifactImage(artifactImage);
          } else if (artifactImage.fallbackMention) {
            if (!host.insertMentionAtEnd(`${artifactImage.fallbackMention} `)) {
              host.onInsertRejected();
            }
          }
        }
        return;
      }
      if (event.dataTransfer.types.includes(COMPOSER_TODO_DRAG_TYPE)) {
        const todoText = event.dataTransfer.getData(COMPOSER_TODO_DRAG_TYPE).trim();
        if (todoText.length === 0) {
          return;
        }
        if (!host.insertMentionAtEnd(todoText)) {
          host.onInsertRejected();
        }
        return;
      }
      const mention = event.dataTransfer.getData(COMPOSER_MENTION_DRAG_TYPE);
      if (mention.length === 0) {
        return;
      }
      if (!host.insertMentionAtEnd(`${mention} `)) {
        host.onInsertRejected();
      }
    },
  };
}

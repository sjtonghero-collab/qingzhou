import type { ScopedThreadRef } from "@t3tools/contracts";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { HtmlRenderAnnotatePin, HtmlRenderElementPick } from "@t3tools/shared/htmlRender";
import { useGT } from "gt-react";
import { MapPinIcon, SendHorizontalIcon, XIcon } from "lucide-react";
import { useRef, useState } from "react";

import { cn } from "~/lib/utils";

import { Button } from "../ui/button";
import { insertTextIntoThreadComposer } from "./composerQuickInsert";

export interface SchematicAnnotationItem {
  readonly id: number;
  readonly quote: string;
  readonly tag: string;
  readonly comment: string;
  readonly x: number;
  readonly y: number;
}

function formatSchematicAnnotationsPrompt(
  items: ReadonlyArray<Pick<SchematicAnnotationItem, "quote" | "comment">>,
  headerLine: string,
): string {
  if (items.length === 0) return "";
  const lines = items.map((item, idx) => `${idx + 1}. [${item.quote}] ${item.comment}`);
  return `${headerLine}\n${lines.join("\n")}`;
}

export function useHtmlRenderAnnotations(props: {
  readonly title: string;
  readonly threadRef: ScopedThreadRef | undefined;
}) {
  const gt = useGT();
  const nextIdRef = useRef(1);
  const [annotateMode, setAnnotateMode] = useState(false);
  const [annotations, setAnnotations] = useState<SchematicAnnotationItem[]>([]);
  const [pendingPick, setPendingPick] = useState<HtmlRenderElementPick | null>(null);
  const [draftComment, setDraftComment] = useState("");

  const canAnnotate = props.threadRef !== undefined;

  const pins: ReadonlyArray<HtmlRenderAnnotatePin> = annotations.map((item, idx) => ({
    id: idx + 1,
    x: item.x,
    y: item.y,
  }));

  const toggleAnnotateMode = () => {
    setAnnotateMode((current) => {
      if (current) {
        setPendingPick(null);
        setDraftComment("");
      }
      return !current;
    });
  };

  const handleElementPick = (pick: HtmlRenderElementPick) => {
    if (!annotateMode) return;
    setPendingPick(pick);
    setDraftComment("");
  };

  const commitPendingPick = () => {
    if (!pendingPick) return;
    const comment = draftComment.trim();
    if (!comment) return;
    setAnnotations((current) => [
      ...current,
      {
        id: nextIdRef.current++,
        quote: pendingPick.quote,
        tag: pendingPick.tag,
        comment,
        x: pendingPick.x,
        y: pendingPick.y,
      },
    ]);
    setPendingPick(null);
    setDraftComment("");
  };

  const removeAnnotation = (id: number) => {
    setAnnotations((current) => current.filter((item) => item.id !== id));
  };

  const sendToComposer = () => {
    if (!props.threadRef || annotations.length === 0) return false;
    const text = formatSchematicAnnotationsPrompt(
      annotations,
      gt("Feedback for schematic “{title}”:", { title: props.title }),
    );
    const ok = insertTextIntoThreadComposer(scopedThreadKey(props.threadRef), text);
    if (ok) {
      setAnnotations([]);
      setPendingPick(null);
      setDraftComment("");
      setAnnotateMode(false);
    }
    return ok;
  };

  return {
    canAnnotate,
    annotateMode,
    annotations,
    pins,
    pendingPick,
    draftComment,
    setDraftComment,
    setPendingPick,
    toggleAnnotateMode,
    handleElementPick,
    commitPendingPick,
    removeAnnotation,
    sendToComposer,
  };
}

export function HtmlRenderAnnotateToolbar(props: {
  readonly annotateMode: boolean;
  readonly count: number;
  readonly onToggle: () => void;
  readonly onSend: () => void;
}) {
  const gt = useGT();
  return (
    <>
      <button
        type="button"
        aria-pressed={props.annotateMode}
        onClick={props.onToggle}
        className={cn(
          "inline-flex h-6 cursor-pointer items-center gap-1 rounded-full border px-2 text-2xs font-medium shadow-xs backdrop-blur-md transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          props.annotateMode
            ? "border-transparent bg-info text-white"
            : "border-border/80 bg-background/85 text-foreground hover:bg-background",
        )}
      >
        <MapPinIcon aria-hidden className="size-3" />
        <span>{props.annotateMode ? gt("Annotating") : gt("Annotate")}</span>
      </button>
      {props.count > 0 ? (
        <button
          type="button"
          onClick={props.onSend}
          className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-full border border-success/45 bg-success/15 px-2.5 text-2xs font-semibold text-success shadow-xs backdrop-blur-md transition-colors hover:bg-success/25 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <SendHorizontalIcon aria-hidden className="size-3" />
          <span>{gt("Quote to chat ({count})", { count: props.count })}</span>
        </button>
      ) : null}
    </>
  );
}

export function HtmlRenderAnnotateOverlay(props: {
  readonly annotateMode: boolean;
  readonly pendingPick: HtmlRenderElementPick | null;
  readonly draftComment: string;
  readonly annotations: ReadonlyArray<SchematicAnnotationItem>;
  readonly onChangeComment: (value: string) => void;
  readonly onCommit: () => void;
  readonly onCancelPick: () => void;
  readonly onRemoveAnnotation: (id: number) => void;
}) {
  const gt = useGT();
  if (!props.annotateMode && props.annotations.length === 0) return null;

  return (
    <>
      {props.pendingPick ? (
        <div
          data-schematic-comment-popover="true"
          className="absolute right-3 bottom-3 z-30 flex w-72 max-w-[calc(100%-1.5rem)] flex-col gap-2 rounded-xl border border-border/85 bg-popover/95 p-2.5 shadow-2xl backdrop-blur-md"
        >
          <div className="truncate rounded-md bg-info/12 px-2 py-1 text-2xs font-medium text-info">
            {gt("Quoted: {quote}", { quote: props.pendingPick.quote })}
          </div>
          <input
            type="text"
            autoFocus
            value={props.draftComment}
            onChange={(event) => props.onChangeComment(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                props.onCommit();
              } else if (event.key === "Escape") {
                event.preventDefault();
                props.onCancelPick();
              }
            }}
            placeholder={gt("What should change here?")}
            aria-label={gt("Element comment")}
            className="w-full rounded-md border border-border/80 bg-background px-2.5 py-1.5 text-xs text-foreground outline-none placeholder:text-muted-foreground focus:border-info"
          />
          <div className="flex items-center justify-between gap-2 text-3xs text-muted-foreground">
            <span>{gt("Enter to pin")}</span>
            <div className="flex items-center gap-1">
              <Button size="xs" variant="ghost" onClick={props.onCancelPick}>
                {gt("Cancel")}
              </Button>
              <Button
                size="xs"
                variant="default"
                disabled={!props.draftComment.trim()}
                onClick={props.onCommit}
              >
                {gt("Add")}
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {!props.pendingPick && props.annotations.length > 0 ? (
        <div
          data-schematic-pins-strip="true"
          className="absolute right-3 bottom-2 left-3 z-20 flex flex-wrap items-center gap-1 rounded-lg border border-border/75 bg-popover/90 px-2 py-1 shadow-lg backdrop-blur-md"
        >
          {props.annotations.map((item, idx) => (
            <span
              key={item.id}
              className="inline-flex max-w-52 items-center gap-1 rounded-full bg-secondary/90 px-2 py-0.5 text-3xs text-foreground"
            >
              <span className="inline-flex size-3.5 shrink-0 items-center justify-center rounded-full bg-info text-3xs font-bold text-white">
                {idx + 1}
              </span>
              <span className="truncate">{item.comment}</span>
              <button
                type="button"
                aria-label={gt("Remove annotation")}
                onClick={() => props.onRemoveAnnotation(item.id)}
                className="inline-flex shrink-0 cursor-pointer text-muted-foreground hover:text-foreground"
              >
                <XIcon aria-hidden className="size-2.5" />
              </button>
            </span>
          ))}
        </div>
      ) : null}
    </>
  );
}

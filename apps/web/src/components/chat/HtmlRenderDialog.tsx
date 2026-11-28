import type { ScopedThreadRef } from "@t3tools/contracts";
import {
  HTML_RENDER_COLUMN_WIDTH,
  htmlRenderFrameHeight,
  type HtmlRenderReference,
} from "@t3tools/shared/htmlRender";
import { useGT } from "gt-react";
import { MinusIcon, PlusIcon, XIcon } from "lucide-react";
import { useRef, useState } from "react";

import { observeResize } from "~/lib/observeResize";

import { HtmlRenderDocument } from "../files/BrowserDocumentFrame";
import { Button } from "../ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import {
  HtmlRenderAnnotateOverlay,
  HtmlRenderAnnotateToolbar,
  useHtmlRenderAnnotations,
} from "./HtmlRenderAnnotateControls";

export function HtmlRenderDialog(props: {
  readonly src: string;
  readonly htmlRender: HtmlRenderReference;
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { title } = props.htmlRender;
  const [zoom, setZoom] = useState(1);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const [width, setWidth] = useState(HTML_RENDER_COLUMN_WIDTH);
  // A callback ref, since the popup can mount after this component's first commit.
  const measureBox = (box: HTMLDivElement) => {
    setWidth(box.clientWidth);
    return observeResize(box, ([entry]) => {
      // Rounded like clientWidth, so the two writes agree at fractional widths.
      if (entry) setWidth(Math.round(entry.contentRect.width));
    });
  };
  const [contentHeight, setContentHeight] = useState<number>();
  const annotator = useHtmlRenderAnnotations({ title, threadRef: props.threadRef });
  // Zoom divides the page's layout width, so the page reflows to fill the card
  // at every level, and the frame is as tall as the page so only the card scrolls.
  const height = htmlRenderFrameHeight(props.htmlRender, width / zoom, contentHeight);
  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
      <DialogPopup
        variant="media"
        showCloseButton={false}
        bottomStickOnMobile={false}
        className="row-start-1"
        initialFocus={closeButtonRef}
      >
        <DialogTitle className="sr-only">{gt("Expanded {title} preview", { title })}</DialogTitle>
        {/* 1144px is the widest the server measures a page; pages are written for the reply column and stretch badly beyond it. */}
        <div className="relative w-[min(92vw,1176px)]">
          <div className="absolute right-0 -top-10 z-20 flex items-center gap-1.5">
            {annotator.canAnnotate ? (
              <HtmlRenderAnnotateToolbar
                annotateMode={annotator.annotateMode}
                count={annotator.annotations.length}
                onToggle={annotator.toggleAnnotateMode}
                onSend={() => {
                  if (annotator.sendToComposer()) {
                    props.onClose();
                  }
                }}
              />
            ) : null}
            <Button
              ref={closeButtonRef}
              aria-label={gt("Close")}
              size="icon-xs"
              variant="media-close"
              onClick={props.onClose}
            >
              <XIcon />
            </Button>
          </div>
          <div className="relative max-h-[min(86vh,calc(100vh-160px))] overflow-y-auto overscroll-contain rounded-lg bg-background p-4 shadow-2xl ring-1 ring-border/70">
            <div ref={measureBox}>
              <div style={{ zoom, height }}>
                <HtmlRenderDocument
                  src={props.src}
                  title={title}
                  threadRef={props.threadRef}
                  className="block size-full"
                  annotateMode={annotator.annotateMode}
                  annotatePins={annotator.pins}
                  onAnnotatePick={annotator.handleElementPick}
                  onContentHeight={setContentHeight}
                />
              </div>
            </div>
            <HtmlRenderAnnotateOverlay
              annotateMode={annotator.annotateMode}
              pendingPick={annotator.pendingPick}
              draftComment={annotator.draftComment}
              annotations={annotator.annotations}
              onChangeComment={annotator.setDraftComment}
              onCommit={annotator.commitPendingPick}
              onCancelPick={() => annotator.setPendingPick(null)}
              onRemoveAnnotation={annotator.removeAnnotation}
            />
          </div>
          <div className="mt-2 flex min-w-0 items-center justify-center gap-3 text-xs text-white/80">
            <span className="truncate">{title}</span>
            <div className="flex shrink-0 items-center gap-1">
              <Button
                aria-label={gt("Zoom out")}
                size="icon-sm"
                variant="overlay"
                disabled={zoom === 0.5}
                onClick={() => setZoom((value) => value - 0.25)}
              >
                <MinusIcon />
              </Button>
              <Button
                aria-label={gt("Reset zoom")}
                size="sm"
                variant="overlay"
                onClick={() => setZoom(1)}
              >
                {Math.round(zoom * 100)}%
              </Button>
              <Button
                aria-label={gt("Zoom in")}
                size="icon-sm"
                variant="overlay"
                disabled={zoom === 2}
                onClick={() => setZoom((value) => value + 0.25)}
              >
                <PlusIcon />
              </Button>
            </div>
          </div>
        </div>
      </DialogPopup>
    </Dialog>
  );
}

import { useGT } from "gt-react";
import {
  ArrowUpRightIcon,
  CircleIcon,
  RotateCcwIcon,
  SendHorizontalIcon,
  SquareIcon,
  Trash2Icon,
} from "lucide-react";
import { useRef, useState } from "react";

import { cn } from "~/lib/utils";

import { Button } from "../ui/button";

export type ImageAnnotationTool = "ellipse" | "rect" | "arrow";

export interface ImageAnnotationShape {
  readonly id: number;
  readonly tool: ImageAnnotationTool;
  /** Normalized coordinates (0..1) relative to the rendered image box. */
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function drawShapeOnCanvas(
  ctx: CanvasRenderingContext2D,
  shape: ImageAnnotationShape,
  width: number,
  height: number,
) {
  const x1 = shape.x1 * width;
  const y1 = shape.y1 * height;
  const x2 = shape.x2 * width;
  const y2 = shape.y2 * height;
  const strokeWidth = Math.max(3, Math.round(Math.min(width, height) * 0.0045));

  const paintPath = (strokeStyle: string, lineWidth: number) => {
    ctx.save();
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = lineWidth;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    if (shape.tool === "ellipse") {
      const cx = (x1 + x2) / 2;
      const cy = (y1 + y2) / 2;
      const rx = Math.max(2, Math.abs(x2 - x1) / 2);
      const ry = Math.max(2, Math.abs(y2 - y1) / 2);
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      ctx.stroke();
    } else if (shape.tool === "rect") {
      const left = Math.min(x1, x2);
      const top = Math.min(y1, y2);
      const w = Math.max(2, Math.abs(x2 - x1));
      const h = Math.max(2, Math.abs(y2 - y1));
      ctx.beginPath();
      ctx.roundRect(left, top, w, h, Math.max(4, strokeWidth * 1.5));
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      const angle = Math.atan2(y2 - y1, x2 - x1);
      const headLen = Math.max(14, strokeWidth * 4.2);
      const spread = Math.PI / 6;
      ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - headLen * Math.cos(angle - spread), y2 - headLen * Math.sin(angle - spread));
      ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - headLen * Math.cos(angle + spread), y2 - headLen * Math.sin(angle + spread));
      ctx.stroke();
    }
    ctx.restore();
  };

  // Subtle white halo behind red stroke keeps annotations readable on both dark and light screenshots.
  paintPath("rgba(255,255,255,0.8)", strokeWidth + 2);
  paintPath("#ef4444", strokeWidth);
}

/** Composites the source image and all vector annotations into a crisp PNG File. */
async function exportAnnotatedImageFile(
  img: HTMLImageElement,
  shapes: ReadonlyArray<ImageAnnotationShape>,
  originalName: string,
): Promise<File | null> {
  const naturalW = img.naturalWidth || img.width;
  const naturalH = img.naturalHeight || img.height;
  if (naturalW <= 0 || naturalH <= 0) return null;

  const maxSide = 2400;
  const scale = Math.min(1, maxSide / Math.max(naturalW, naturalH));
  const width = Math.max(1, Math.round(naturalW * scale));
  const height = Math.max(1, Math.round(naturalH * scale));

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  try {
    ctx.drawImage(img, 0, 0, width, height);
    for (const shape of shapes) {
      drawShapeOnCanvas(ctx, shape, width, height);
    }
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) return null;
    const base = originalName.replace(/\.[^.]+$/, "").trim() || "screenshot";
    return new File([blob], `${base}-annotated.png`, { type: "image/png" });
  } catch {
    return null;
  }
}

function renderSvgShape(shape: ImageAnnotationShape) {
  const x1 = shape.x1 * 1000;
  const y1 = shape.y1 * 1000;
  const x2 = shape.x2 * 1000;
  const y2 = shape.y2 * 1000;

  if (shape.tool === "ellipse") {
    const cx = (x1 + x2) / 2;
    const cy = (y1 + y2) / 2;
    const rx = Math.max(2, Math.abs(x2 - x1) / 2);
    const ry = Math.max(2, Math.abs(y2 - y1) / 2);
    return (
      <g key={shape.id}>
        <ellipse
          cx={cx}
          cy={cy}
          rx={rx}
          ry={ry}
          fill="none"
          stroke="currentColor"
          strokeWidth={6}
          vectorEffect="non-scaling-stroke"
          className="text-white/75"
        />
        <ellipse
          cx={cx}
          cy={cy}
          rx={rx}
          ry={ry}
          fill="none"
          stroke="currentColor"
          strokeWidth={3.5}
          vectorEffect="non-scaling-stroke"
          className="text-destructive"
        />
      </g>
    );
  }

  if (shape.tool === "rect") {
    const x = Math.min(x1, x2);
    const y = Math.min(y1, y2);
    const w = Math.max(2, Math.abs(x2 - x1));
    const h = Math.max(2, Math.abs(y2 - y1));
    return (
      <g key={shape.id}>
        <rect
          x={x}
          y={y}
          width={w}
          height={h}
          rx={6}
          fill="none"
          stroke="currentColor"
          strokeWidth={6}
          vectorEffect="non-scaling-stroke"
          className="text-white/75"
        />
        <rect
          x={x}
          y={y}
          width={w}
          height={h}
          rx={6}
          fill="none"
          stroke="currentColor"
          strokeWidth={3.5}
          vectorEffect="non-scaling-stroke"
          className="text-destructive"
        />
      </g>
    );
  }

  const angle = Math.atan2(y2 - y1, x2 - x1);
  const head = 28;
  const spread = Math.PI / 6;
  const ax = x2 - head * Math.cos(angle - spread);
  const ay = y2 - head * Math.sin(angle - spread);
  const bx = x2 - head * Math.cos(angle + spread);
  const by = y2 - head * Math.sin(angle + spread);
  const d = `M ${x1} ${y1} L ${x2} ${y2} M ${ax} ${ay} L ${x2} ${y2} L ${bx} ${by}`;

  return (
    <g key={shape.id}>
      <path
        d={d}
        fill="none"
        stroke="currentColor"
        strokeWidth={6}
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
        className="text-white/75"
      />
      <path
        d={d}
        fill="none"
        stroke="currentColor"
        strokeWidth={3.5}
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
        className="text-destructive"
      />
    </g>
  );
}

export function ImageAnnotatorStage(props: {
  readonly src: string;
  readonly name: string;
  readonly onSubmit: (file: File, note: string) => Promise<void>;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const imgRef = useRef<HTMLImageElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const nextIdRef = useRef(1);
  const [tool, setTool] = useState<ImageAnnotationTool>("ellipse");
  const [shapes, setShapes] = useState<ImageAnnotationShape[]>([]);
  const [draft, setDraft] = useState<ImageAnnotationShape | null>(null);
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const readPoint = (clientX: number, clientY: number) => {
    const rect = surfaceRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: clamp01((clientX - rect.left) / rect.width),
      y: clamp01((clientY - rect.top) / rect.height),
    };
  };

  const allShapes = draft ? [...shapes, draft] : shapes;

  const handleAttach = async () => {
    if (submitting || !imgRef.current) return;
    setSubmitting(true);
    try {
      const file = await exportAnnotatedImageFile(imgRef.current, shapes, props.name);
      if (file) {
        await props.onSubmit(file, note.trim());
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      data-image-annotator-stage="true"
      className="flex max-h-full max-w-[var(--media-width)] flex-col items-center gap-2.5"
    >
      <div
        ref={surfaceRef}
        className="relative inline-flex max-h-[calc(var(--media-height)-3.5rem)] max-w-full cursor-crosshair select-none items-center justify-center overflow-hidden rounded-lg border border-border/70 bg-black shadow-2xl"
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          const pt = readPoint(event.clientX, event.clientY);
          if (!pt) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          setDraft({
            id: nextIdRef.current++,
            tool,
            x1: pt.x,
            y1: pt.y,
            x2: pt.x,
            y2: pt.y,
          });
        }}
        onPointerMove={(event) => {
          if (!draft) return;
          const pt = readPoint(event.clientX, event.clientY);
          if (!pt) return;
          setDraft((current) => (current ? { ...current, x2: pt.x, y2: pt.y } : null));
        }}
        onPointerUp={() => {
          if (!draft) return;
          const dist = Math.hypot(draft.x2 - draft.x1, draft.y2 - draft.y1);
          if (dist >= 0.01) {
            setShapes((current) => [...current, draft]);
          }
          setDraft(null);
        }}
      >
        <img
          ref={imgRef}
          src={props.src}
          alt={props.name}
          crossOrigin="anonymous"
          draggable={false}
          className="block max-h-[calc(var(--media-height)-3.5rem)] max-w-[var(--media-width)] object-contain"
        />
        <svg
          aria-hidden="true"
          viewBox="0 0 1000 1000"
          preserveAspectRatio="none"
          className="pointer-events-none absolute inset-0 size-full"
        >
          {allShapes.map((shape) => renderSvgShape(shape))}
        </svg>
      </div>

      <div className="flex w-full max-w-2xl flex-wrap items-center justify-between gap-2 rounded-xl border border-border/80 bg-popover/95 px-2.5 py-2 text-xs shadow-xl backdrop-blur-md">
        <div className="flex items-center gap-1" role="group" aria-label={gt("Annotation tools")}>
          <button
            type="button"
            aria-pressed={tool === "ellipse"}
            onClick={() => setTool("ellipse")}
            className={cn(
              "inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors",
              tool === "ellipse"
                ? "bg-destructive/15 text-destructive ring-1 ring-inset ring-destructive/35"
                : "text-muted-foreground hover:bg-muted hover:text-foreground",
            )}
          >
            <CircleIcon aria-hidden className="size-3.5" />
            <span>{gt("Circle")}</span>
          </button>
          <button
            type="button"
            aria-pressed={tool === "rect"}
            onClick={() => setTool("rect")}
            className={cn(
              "inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors",
              tool === "rect"
                ? "bg-destructive/15 text-destructive ring-1 ring-inset ring-destructive/35"
                : "text-muted-foreground hover:bg-muted hover:text-foreground",
            )}
          >
            <SquareIcon aria-hidden className="size-3.5" />
            <span>{gt("Box")}</span>
          </button>
          <button
            type="button"
            aria-pressed={tool === "arrow"}
            onClick={() => setTool("arrow")}
            className={cn(
              "inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors",
              tool === "arrow"
                ? "bg-destructive/15 text-destructive ring-1 ring-inset ring-destructive/35"
                : "text-muted-foreground hover:bg-muted hover:text-foreground",
            )}
          >
            <ArrowUpRightIcon aria-hidden className="size-3.5" />
            <span>{gt("Arrow")}</span>
          </button>
          <button
            type="button"
            disabled={shapes.length === 0}
            aria-label={gt("Undo")}
            onClick={() => setShapes((current) => current.slice(0, -1))}
            className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
          >
            <RotateCcwIcon aria-hidden className="size-3.5" />
          </button>
          <button
            type="button"
            disabled={shapes.length === 0}
            aria-label={gt("Clear annotations")}
            onClick={() => setShapes([])}
            className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Trash2Icon aria-hidden className="size-3.5" />
          </button>
        </div>

        <input
          type="text"
          value={note}
          onChange={(event) => setNote(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void handleAttach();
            }
          }}
          placeholder={gt("Optional note about what to change…")}
          aria-label={gt("Annotation note")}
          className="min-w-44 flex-1 rounded-md border border-border/80 bg-background px-2.5 py-1 text-xs text-foreground outline-none placeholder:text-muted-foreground focus:border-info"
        />

        <div className="flex items-center gap-1.5">
          <Button size="xs" variant="ghost" onClick={props.onCancel}>
            {gt("Cancel")}
          </Button>
          <Button
            size="xs"
            variant="default"
            disabled={submitting}
            onClick={() => void handleAttach()}
          >
            <SendHorizontalIcon aria-hidden className="size-3" />
            <span>{gt("Attach to chat")}</span>
          </Button>
        </div>
      </div>
    </div>
  );
}

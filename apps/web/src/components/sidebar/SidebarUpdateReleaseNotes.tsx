import type { DesktopBridge, DesktopUpdateState } from "@t3tools/contracts";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { ExternalLinkIcon } from "lucide-react";

import {
  getDesktopUpdateReleaseHistoryUrl,
  getDesktopUpdateReleaseUrl,
} from "../desktopUpdate.logic";
import type { MessageResolver } from "../../i18n/messages";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { openDesktopUpdateReleaseNotes } from "../desktopUpdate.toast";

type DesktopUpdateShell = Pick<DesktopBridge, "openExternal">;

function keyReleaseNoteItems(items: ReadonlyArray<string>) {
  const occurrences = new Map<string, number>();
  return items.map((item) => {
    const occurrence = occurrences.get(item) ?? 0;
    occurrences.set(item, occurrence + 1);
    return { item, key: JSON.stringify([item, occurrence]) };
  });
}

/** Feed times read "3h ago"; build days from a prerelease version read "today" or "2d ago". */
function formatReleaseAge(releasedAt: string, resolve: MessageResolver): string {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(releasedAt);
  if (!day) return formatRelativeTimeLabel(releasedAt, undefined, resolve);
  const now = new Date();
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const days = Math.round(
    (today - Date.UTC(Number(day[1]), Number(day[2]) - 1, Number(day[3]))) / 86_400_000,
  );
  return days <= 0 ? resolve(msg("today")) : resolve(msg("{days}d ago", { days }));
}

function ReleaseLink({
  children,
  releaseUrl,
  shell,
}: {
  readonly children: string;
  readonly releaseUrl: string;
  readonly shell: DesktopUpdateShell | undefined;
}) {
  return (
    <a
      className="mt-1 inline-flex items-center gap-1 rounded-sm text-xs leading-5 text-muted-foreground underline-offset-2 outline-none transition-colors hover:text-foreground hover:underline focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      href={releaseUrl}
      onClick={(event) => {
        event.preventDefault();
        void openDesktopUpdateReleaseNotes(shell, releaseUrl);
      }}
    >
      {children}
      <ExternalLinkIcon aria-hidden className="size-3 shrink-0" strokeWidth={2} />
    </a>
  );
}

export function SidebarUpdateReleaseNotes({
  shell,
  state,
  tooltip,
  variant = "popover",
}: {
  readonly shell: DesktopUpdateShell | undefined;
  readonly state: DesktopUpdateState;
  readonly tooltip: string;
  readonly variant?: "popover" | "inline";
}) {
  const gt = useGT();
  const m = useMessages();
  if (state.releaseNotes.length === 0) {
    return variant === "inline" ? null : <>{tooltip}</>;
  }
  const releasedAt = state.releaseNotes.find(
    (releaseNote) => releaseNote.version === state.availableVersion,
  )?.releasedAt;
  const targetVersion = state.availableVersion ?? state.downloadedVersion;
  const isInline = variant === "inline";

  return (
    <div
      data-update-release-notes={variant}
      className={
        isInline
          ? "flex min-h-0 w-full flex-col rounded-lg border border-border/80 bg-card/60 p-3 text-left text-pretty"
          : "flex max-h-[calc(var(--available-height)-0.5rem)] min-h-0 w-fit max-w-[min(24rem,calc(100vw-2rem))] flex-col text-left text-pretty"
      }
    >
      <div className={isInline ? "shrink-0" : "shrink-0 px-1"}>
        {isInline ? (
          <div>
            <div className="text-xs leading-5 font-semibold text-foreground">
              <T>What&apos;s new compared to your current version</T>
            </div>
            {targetVersion ? (
              <div className="mt-0.5 font-mono text-2xs leading-4 text-muted-foreground tabular-nums">
                {`v${state.currentVersion} → v${targetVersion}`}
                {releasedAt ? ` · ${formatReleaseAge(releasedAt, m)}` : ""}
              </div>
            ) : null}
          </div>
        ) : state.status === "available" ? (
          <div>
            <div className="whitespace-nowrap text-sm leading-5 font-medium">
              <T>Update ready to download</T>
            </div>
            {state.availableVersion ? (
              <div className="mt-0.5 text-xs leading-4 text-muted-foreground">
                {state.currentVersion && state.currentVersion !== state.availableVersion
                  ? `v${state.currentVersion} → v${state.availableVersion}${releasedAt ? ` · ${formatReleaseAge(releasedAt, m)}` : ""}`
                  : releasedAt
                    ? `${state.availableVersion} · ${formatReleaseAge(releasedAt, m)}`
                    : state.availableVersion}
              </div>
            ) : null}
          </div>
        ) : (
          <div className="text-sm leading-5 font-medium">{tooltip}</div>
        )}
      </div>
      <div
        className={
          isInline
            ? "mt-2.5 min-h-0 max-h-72 overflow-y-auto pr-1"
            : "min-h-0 max-h-[min(28rem,calc(100vh-6rem))] overflow-y-auto px-1 pt-3 pb-1"
        }
      >
        {state.releaseNotes.map((releaseNote, index) => {
          const releaseUrl = getDesktopUpdateReleaseUrl(releaseNote.version);
          const omittedItemCount = Math.max(0, releaseNote.totalItems - releaseNote.items.length);
          const linkLabel =
            releaseNote.stats ??
            (omittedItemCount === 0
              ? gt("View release on GitHub")
              : gt(
                  "{count, plural, one {{count} more change on GitHub} other {{count} more changes on GitHub}}",
                  { count: omittedItemCount },
                ));

          const generated = releaseNote.stats !== undefined || releaseNote.intro !== undefined;
          return (
            <section className={index > 0 ? "mt-4" : undefined} key={releaseNote.version}>
              {generated ? (
                releaseNote.version !== state.availableVersion && (
                  <h3 className="mb-1 text-xs leading-4 font-medium text-muted-foreground">
                    {releaseNote.releasedAt
                      ? `${releaseNote.version} · ${formatReleaseAge(releaseNote.releasedAt, m)}`
                      : releaseNote.version}
                  </h3>
                )
              ) : (
                <h3 className="mb-2 text-foreground text-xs leading-4 font-semibold">
                  {index === 0 ? (
                    <T>What's changed</T>
                  ) : (
                    <T>
                      Changes in <Var>{releaseNote.version}</Var>
                    </T>
                  )}
                </h3>
              )}
              {releaseNote.intro ? (
                <p className="break-words text-xs leading-5 text-popover-foreground">
                  {releaseNote.intro}
                </p>
              ) : releaseNote.items.length > 0 ? (
                <ul className="space-y-1.5 pl-4 text-xs leading-5 text-popover-foreground/90">
                  {keyReleaseNoteItems(releaseNote.items).map(({ item, key }) => {
                    const highlight = /^\*\*([^*]+)\*\* (.+)$/.exec(item);
                    const badgeLabel = highlight?.[1];
                    const isQingzhouTag = badgeLabel === "青舟定制";
                    const isUpstreamTag = badgeLabel === "官方上游";
                    return (
                      <li className="list-disc break-words" key={key}>
                        {highlight ? (
                          isQingzhouTag || isUpstreamTag ? (
                            <>
                              <span
                                className={
                                  isQingzhouTag
                                    ? "mr-1.5 inline-flex items-center rounded bg-info/15 px-1.5 py-0.5 text-3xs font-semibold leading-none text-info"
                                    : "mr-1.5 inline-flex items-center rounded bg-muted px-1.5 py-0.5 text-3xs font-semibold leading-none text-muted-foreground"
                                }
                              >
                                {highlight[1]}
                              </span>
                              <span>{highlight[2]}</span>
                            </>
                          ) : (
                            <>
                              <strong>{highlight[1]}</strong> {highlight[2]}
                            </>
                          )
                        ) : (
                          item
                        )}
                      </li>
                    );
                  })}
                </ul>
              ) : null}
              {releaseNote.footer && (
                <p className="mt-2 text-xs leading-5 font-semibold">{releaseNote.footer}</p>
              )}
              {releaseUrl && (
                <ReleaseLink releaseUrl={releaseUrl} shell={shell}>
                  {linkLabel}
                </ReleaseLink>
              )}
            </section>
          );
        })}
        {state.omittedReleaseCount > 0 ? (
          <div className="mt-3">
            <ReleaseLink releaseUrl={getDesktopUpdateReleaseHistoryUrl()} shell={shell}>
              {gt(
                "{count, plural, one {{count} older release on GitHub} other {{count} older releases on GitHub}}",
                { count: state.omittedReleaseCount },
              )}
            </ReleaseLink>
          </div>
        ) : null}
      </div>
    </div>
  );
}

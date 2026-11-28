import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render, type Screen } from "../../../test/render";
import { registerComposerQuickActions } from "./composerQuickInsert";

const assetUrl = vi.hoisted(() => ({ current: "about:blank" }));

vi.mock(import("~/assets/longLivedAssetUrls"), () => ({
  useLongLivedAssetUrl: () => ({
    _tag: "Success",
    url: assetUrl.current,
    expiresAt: Date.now() + 60 * 60_000,
  }),
}));
vi.mock(import("~/assets/assetUrls"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAssetUrlRefresh: () => async () => "about:blank",
}));

import { HtmlRenderFrame } from "./HtmlRenderFrame";

function setup() {
  assetUrl.current = "about:blank";
}

const sizeChanged = (height: number) => ({
  jsonrpc: "2.0",
  method: "ui/notifications/size-changed",
  params: { height },
});

describe("HtmlRenderFrame", () => {
  it("reports leaving full screen when it unmounts while expanded", async () => {
    setup();
    const onFullscreenChange = vi.fn();
    await using screen = await render(
      <HtmlRenderFrame
        environmentId={EnvironmentId.make("environment")}
        htmlRender={{ attachmentId: "attachment", title: "Report", height: 200 }}
        threadRef={undefined}
        onFullscreenChange={onFullscreenChange}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Open full screen" }));
    await expect.element(screen.getByRole("dialog")).toBeVisible();
    expect(onFullscreenChange).toHaveBeenLastCalledWith(true);

    await screen.unmount();
    expect(onFullscreenChange).toHaveBeenLastCalledWith(false);
  });

  it("reopens at the page height it last measured", async () => {
    setup();
    using page = (() => {
      const html = `<script>parent.postMessage(${JSON.stringify(sizeChanged(1500))}, "*");</script>`;
      const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
      return { url, [Symbol.dispose]: () => URL.revokeObjectURL(url) };
    })();
    const frame = () => (
      <HtmlRenderFrame
        environmentId={EnvironmentId.make("environment")}
        htmlRender={{ attachmentId: "measured", title: "Mockup", height: 200 }}
        threadRef={undefined}
      />
    );
    const frameHeight = (screen: Screen) =>
      screen.getByTitle("Mockup").element().parentElement?.style.height;

    assetUrl.current = page.url;
    {
      await using first = await render(frame());
      await vi.waitFor(() => expect(frameHeight(first)).toBe("1500px"));
    }

    // A page that never reports its height, so only the remembered measurement can size the frame.
    assetUrl.current = "about:blank";
    await using second = await render(frame());
    expect(frameHeight(second)).toBe("1500px");
  });

  it("lets the user pick an element in annotate mode, add a comment, and quote it into the composer", async () => {
    setup();
    const threadRef = {
      environmentId: EnvironmentId.make("env-annot"),
      threadId: ThreadId.make("thread-annot"),
    };
    const insertedTexts: string[] = [];
    const unregister = registerComposerQuickActions(scopedThreadKey(threadRef), {
      insertText: (text) => {
        insertedTexts.push(text);
        return true;
      },
      attachFiles: async () => true,
      focusComposer: () => {},
    });

    using pageAsset = (() => {
      const html = `<!doctype html><html><body><div id="target">Weekly 15%</div><script>
        window.addEventListener("message", function(e) {
          if (e.data && e.data.method === "t3/qingzhou-annotate-mode" && e.data.params && e.data.params.enabled) {
            window.parent.postMessage({
              jsonrpc: "2.0",
              method: "t3/qingzhou-annotate-pick",
              params: { quote: "Weekly 15%", tag: "div", x: 40, y: 20, width: 120, height: 24 }
            }, "*");
          }
        });
      </script></body></html>`;
      const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
      return { url, [Symbol.dispose]: () => URL.revokeObjectURL(url) };
    })();

    assetUrl.current = pageAsset.url;
    try {
      await using screen = await render(
        <HtmlRenderFrame
          environmentId={threadRef.environmentId}
          htmlRender={{ attachmentId: "annot-1", title: "Quota Mockup", height: 200 }}
          threadRef={threadRef}
        />,
      );

      await userEvent.click(screen.getByRole("button", { name: "Annotate" }));
      await expect.element(screen.getByText("Quoted: Weekly 15%")).toBeVisible();
      await screen.getByRole("textbox", { name: "Element comment" }).fill("Make font larger");
      await userEvent.click(screen.getByRole("button", { name: "Add" }));

      await userEvent.click(screen.getByRole("button", { name: "Quote to chat (1)" }));
      expect(insertedTexts).toEqual([
        "Feedback for schematic “Quota Mockup”:\n1. [Weekly 15%] Make font larger",
      ]);
    } finally {
      unregister();
    }
  });
});

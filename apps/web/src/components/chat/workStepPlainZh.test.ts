import { describe, expect, it } from "vite-plus/test";

import { translateWorkStepToPlainZh } from "./workStepPlainZh";

describe("translateWorkStepToPlainZh", () => {
  it("translates common git, test, build, github, and adb commands into plain Chinese", () => {
    expect(
      translateWorkStepToPlainZh({
        command: "Set-Location D:\\repo; git status --short && git diff --stat",
      }),
    ).toMatchObject({
      label: "查看代码改动",
      hint: "git status --short",
    });

    expect(
      translateWorkStepToPlainZh({
        command:
          "$env:HOST = '127.0.0.1'\n.\\node_modules\\.bin\\vp.cmd test run apps/web/src/App.test.ts",
      }),
    ).toMatchObject({
      label: "运行自动化测试",
    });

    expect(
      translateWorkStepToPlainZh({
        command:
          "D:\\dev\\flutter\\bin\\flutter.bat build apk --release --target-platform android-arm64",
      }),
    ).toMatchObject({
      label: "打包构建应用",
    });

    expect(
      translateWorkStepToPlainZh({
        command: "gh workflow run qingzhou-sync-release.yml -f mode=build_only",
      }),
    ).toMatchObject({
      label: "触发 GitHub 云端构建",
    });

    expect(
      translateWorkStepToPlainZh({
        command: "adb install -r build/app-release.apk",
      }),
    ).toMatchObject({
      label: "安装应用到手机 / 模拟器",
    });
  });

  it("returns null for unmatched custom commands so callers fall back cleanly", () => {
    expect(translateWorkStepToPlainZh({ command: "my-custom-binary --flag 123" })).toBeNull();
    expect(translateWorkStepToPlainZh({ command: "   " })).toBeNull();
    expect(translateWorkStepToPlainZh({ command: null })).toBeNull();
  });
});

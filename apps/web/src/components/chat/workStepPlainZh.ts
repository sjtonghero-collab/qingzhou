/* oxlint-disable t3code/no-untranslated-copy -- Simplified Chinese plain-language shell command table applied strictly when the active locale is zh */
export interface PlainZhWorkStep {
  readonly label: string;
  readonly hint?: string | undefined;
}

interface CommandRule {
  readonly pattern: RegExp;
  readonly label: string;
}

const COMMAND_RULES: readonly CommandRule[] = [
  // GitHub CLI
  { pattern: /\bgh\s+workflow\s+run\b/i, label: "触发 GitHub 云端构建" },
  { pattern: /\bgh\s+run\s+(?:list|view|watch)\b/i, label: "查看 GitHub 构建进度" },
  { pattern: /\bgh\s+run\s+cancel\b/i, label: "取消 GitHub 构建任务" },
  { pattern: /\bgh\s+release\b/i, label: "管理 GitHub 发布版本" },
  { pattern: /\bgh\s+pr\b/i, label: "操作 GitHub 拉取请求" },
  { pattern: /\bgh\s+issue\b/i, label: "操作 GitHub 议题" },

  // Git
  { pattern: /\bgit\b(?:\s+-C\s+\S+)?\s+(?:status|diff)\b/i, label: "查看代码改动" },
  { pattern: /\bgit\b(?:\s+-C\s+\S+)?\s+commit\b/i, label: "提交代码改动" },
  { pattern: /\bgit\b(?:\s+-C\s+\S+)?\s+push\b/i, label: "推送代码到远程" },
  { pattern: /\bgit\b(?:\s+-C\s+\S+)?\s+(?:pull|fetch)\b/i, label: "拉取远程代码" },
  { pattern: /\bgit\b(?:\s+-C\s+\S+)?\s+grep\b/i, label: "搜索仓库代码" },
  { pattern: /\bgit\b(?:\s+-C\s+\S+)?\s+(?:log|show)\b/i, label: "查看提交记录" },
  { pattern: /\bgit\b(?:\s+-C\s+\S+)?\s+(?:checkout|switch|branch)\b/i, label: "切换或管理分支" },
  { pattern: /\bgit\b(?:\s+-C\s+\S+)?\s+(?:merge|rebase|cherry-pick)\b/i, label: "合并代码改动" },
  { pattern: /\bgit\b(?:\s+-C\s+\S+)?\s+(?:reset|revert|restore)\b/i, label: "回退代码改动" },
  { pattern: /\bgit\b(?:\s+-C\s+\S+)?\s+clone\b/i, label: "克隆代码仓库" },

  // Testing, linting, typechecking, formatting
  {
    pattern:
      /(?:\bvp(?:\.cmd)?|\bpnpm|\bnpm|\byarn|\bflutter(?:\.bat)?|\bpytest|\bvitest|\bcargo|\bgradlew(?:\.bat)?)\s+(?:run\s+)?test\b/i,
    label: "运行自动化测试",
  },
  {
    pattern: /(?:\bvp(?:\.cmd)?\s+lint\b|\boxlint\b|\beslint\b|\bflutter(?:\.bat)?\s+analyze\b)/i,
    label: "检查代码规范",
  },
  { pattern: /\b(?:typecheck|tsc|tsgo|effect-tsgo)\b/i, label: "检查代码类型" },
  { pattern: /\bknip(?::check)?\b/i, label: "检查冗余导出与依赖" },
  { pattern: /\bi18n:check\b/i, label: "校验多语言词表" },
  { pattern: /(?:\bvp(?:\.cmd)?\s+fmt\b|\bprettier\b|\bdart\s+format\b)/i, label: "格式化代码" },

  // Builds & packaging
  {
    pattern:
      /(?:\bflutter(?:\.bat)?\s+build\b|\bgradlew(?:\.bat)?\s+.*assemble|\belectron-builder\b|\b(?:vp(?:\.cmd)?|pnpm|npm|yarn|vite)\s+(?:run\s+)?build\b)/i,
    label: "打包构建应用",
  },

  // Package installation
  {
    pattern: /(?:\b(?:pnpm|npm|yarn|pip|pip3)\s+install\b|\bflutter(?:\.bat)?\s+pub\s+get\b)/i,
    label: "安装项目依赖",
  },

  // Android / device debugging
  { pattern: /\badb\b.*\binstall\b/i, label: "安装应用到手机 / 模拟器" },
  { pattern: /\badb\b.*\bdevices\b/i, label: "检查已连接设备" },
  { pattern: /\badb\b.*\bscreencap\b/i, label: "截取设备屏幕" },
  { pattern: /\badb\b.*\blogcat\b/i, label: "查看设备运行日志" },
  { pattern: /\badb\b/i, label: "执行手机 / 模拟器调试" },

  // Search & file listing / inspection
  { pattern: /^(?:rg|ripgrep|grep|select-string)\b/i, label: "搜索文件内容" },
  { pattern: /^(?:get-childitem|gci|ls|dir|find|tree)\b/i, label: "查看目录文件" },
  { pattern: /^(?:get-content|gc|cat|head|tail|type)\b/i, label: "读取文件内容" },
];

/**
 * Strips leading directory switches (`cd`, `Set-Location`) and inline env assignments
 * (`$env:FOO=...`, `FOO=bar`) so the real action command is matched accurately.
 */
function extractPrimaryCommand(rawCommand: string): string {
  const lines = rawCommand
    .replace(/\r\n/g, "\n")
    .split(/\n|;|&&/u)
    .map((segment) => segment.trim())
    .filter(Boolean);

  for (const segment of lines) {
    if (/^(?:set-location|sl|cd|pushd)\b/i.test(segment)) continue;
    if (/^\$env:[A-Za-z0-9_]+\s*=/i.test(segment)) continue;
    if (/^(?:set|export)\s+[A-Za-z0-9_]+=/i.test(segment)) continue;
    if (/^if\s*\(\s*\$lastexitcode\b/i.test(segment)) continue;
    return segment.replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=\S+\s+)+/u, "").trim();
  }

  return rawCommand.trim();
}

function buildCompactHint(primaryCommand: string): string | undefined {
  const collapsed = primaryCommand.replace(/\s+/g, " ").trim();
  if (!collapsed) return undefined;
  const cleaned = collapsed.replace(/^&\s*["']?[^"'\s]*[\\/]([^\\"'\s]+)["']?/u, "$1");
  return cleaned.length > 44 ? `${cleaned.slice(0, 43)}…` : cleaned;
}

/**
 * Read-only presentation translator for shell/tool commands in Simplified Chinese UI.
 * Returns null when no rule matches so callers fall back untouched to the original label.
 */
export function translateWorkStepToPlainZh(input: {
  readonly command?: string | null | undefined;
}): PlainZhWorkStep | null {
  const rawCommand = input.command?.trim();
  if (!rawCommand) return null;

  const primary = extractPrimaryCommand(rawCommand);
  const candidates = primary && primary !== rawCommand ? [primary, rawCommand] : [rawCommand];

  for (const candidate of candidates) {
    for (const rule of COMMAND_RULES) {
      if (rule.pattern.test(candidate)) {
        return {
          label: rule.label,
          hint: buildCompactHint(primary || rawCommand),
        };
      }
    }
  }

  return null;
}

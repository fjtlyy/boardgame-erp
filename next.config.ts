import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import type { NextConfig } from "next";

// HSTS 仅在公网部署（已经走 HTTPS）后开启；LAN 上线阶段保持关闭，避免误伤。
const ENABLE_HSTS = process.env.ENABLE_HSTS === "1";

// 版本信息构建时注入，控制台主页显示，方便核对是否已更新到最新。
// 优先级：部署脚本传入的 APP_BUILD_COMMIT / APP_BUILD_TIME
//   → 本地构建时 git 当前 commit（工作区脏时加 +dirty）
//   → 无 git 时仅 package.json 版本号降级。本地开发统一显示 dev。
// 运行时不联网查询 GitHub。
function buildVersionEnv(): Record<string, string> {
  if (process.env.NODE_ENV === "development") {
    return { NEXT_PUBLIC_APP_VERSION: "dev" };
  }
  let version = "0.0.0";
  try {
    const pkg = JSON.parse(
      readFileSync(path.join(process.cwd(), "package.json"), "utf8"),
    ) as { version?: string };
    if (pkg.version) version = pkg.version;
  } catch {
    // package.json 读不到时保留 0.0.0 降级，不阻断构建
  }
  let commit = process.env.APP_BUILD_COMMIT?.trim() ?? "";
  if (!commit) {
    try {
      commit = execSync("git rev-parse HEAD", { encoding: "utf8", timeout: 3000 }).trim();
      const dirty = execSync("git status --porcelain", {
        encoding: "utf8",
        timeout: 3000,
      }).trim();
      if (dirty) commit = `${commit}+dirty`;
    } catch {
      commit = "";
    }
  }
  const buildTime = process.env.APP_BUILD_TIME?.trim() || new Date().toISOString();
  return {
    NEXT_PUBLIC_APP_VERSION: version,
    NEXT_PUBLIC_BUILD_COMMIT: commit,
    NEXT_PUBLIC_BUILD_TIME: buildTime,
  };
}

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=()",
  },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
  ...(ENABLE_HSTS
    ? [
        {
          key: "Strict-Transport-Security",
          value: "max-age=31536000; includeSubDomains",
        },
      ]
    : []),
];

const nextConfig: NextConfig = {
  output: "standalone",
  // sharp 为原生模块，合同图片压缩在服务端直接加载，不打包
  serverExternalPackages: ["sharp"],
  poweredByHeader: false,
  experimental: {
    // 订单文件单文件上限 50MB（含 multipart 开销与批量多文件），放宽 Next.js 16 Middleware 默认 10MB 请求体缓冲上限
    proxyClientMaxBodySize: "100mb",
  },
  env: buildVersionEnv(),
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders,
      },
      // 文件预览需同源 iframe 内嵌（PDF/图片），仅放行同源，跨源仍拒绝
      {
        source: "/api/order-files/:id/download",
        headers: [
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'self'" },
        ],
      },
      {
        source: "/api/incoming-invoices/:id/pdf",
        headers: [
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'self'" },
        ],
      },
    ];
  },
};

export default nextConfig;

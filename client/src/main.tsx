import { spaceQueryClient } from "@hatch/space-sdk/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { Component, StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./theme.css";

// Last-resort boundary: a render throw must never leave a silent black
// screen on the phone. Inline styles so the fallback shows even if the
// stylesheet failed to load.
class BootErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    console.error("canvas space render failed", error);
  }
  render() {
    if (!this.state.failed) return this.props.children;
    const btn = {
      border: 0,
      borderRadius: 999,
      padding: "11px 22px",
      fontSize: 14,
      fontWeight: 600,
      cursor: "pointer",
    } as const;
    return (
      <div
        role="alert"
        style={{
          position: "fixed",
          inset: 0,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 14,
          background: "#0a0a0c",
          color: "#f4f4f6",
          textAlign: "center",
          padding: 24,
          fontFamily:
            '"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans SC",system-ui,sans-serif',
        }}
      >
        <div style={{ fontSize: 17, fontWeight: 600 }}>无限画布打开时出了点问题</div>
        <p style={{ margin: 0, fontSize: 13, lineHeight: 1.6, color: "#a7a7b4", maxWidth: 300 }}>
          你的项目和节点都还在，没有丢失。重新加载一次通常就能恢复；还不行就先回到项目首页再打开。
        </p>
        <button type="button" style={{ ...btn, background: "#fff", color: "#000" }} onClick={() => location.reload()}>
          重新加载
        </button>
        <button
          type="button"
          style={{ ...btn, background: "#26262f", color: "#f4f4f6" }}
          onClick={() => {
            try {
              localStorage.removeItem("canvas-space-project");
            } catch {
              // storage unavailable; reload anyway
            }
            location.reload();
          }}
        >
          回到项目首页
        </button>
      </div>
    );
  }
}

const rootEl = document.querySelector<HTMLElement>("[data-generated-space-root]");
if (!rootEl) {
  throw new Error("missing generated space root element");
}

// If you edit this file: keep `<QueryClientProvider client={spaceQueryClient}>`
// wrapping the app (every space shares the SDK's QueryClient), and keep
// BOTH the `hatch-space-root` class AND the `data-hatch-space-root`
// attribute on the outer div. The SDK styles select on
// `.hatch-space-root[data-hatch-space-root]` to apply mobile safe-area
// insets (notches, gesture bars, etc.), correct viewport sizing, and the
// hosting header/chrome offsets — dropping either breaks layout silently.
createRoot(rootEl).render(
  <StrictMode>
    <QueryClientProvider client={spaceQueryClient}>
      <div className="hatch-space-root" data-hatch-space-root>
        <BootErrorBoundary>
          <App />
        </BootErrorBoundary>
      </div>
    </QueryClientProvider>
  </StrictMode>,
);

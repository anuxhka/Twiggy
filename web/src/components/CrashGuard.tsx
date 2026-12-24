// If a screen crashes while drawing, React removes the whole page and leaves it blank.
// This shows a way out instead. The cart and orders live on the server, so a reload is safe.
import { Component, type ReactNode } from "react";

export class CrashGuard extends Component<{ children: ReactNode }, { crashed: boolean }> {
  state = { crashed: false };
  static getDerivedStateFromError() {
    return { crashed: true };
  }
  render() {
    if (!this.state.crashed) return this.props.children;
    return (
      <div role="alert" className="grid h-dvh place-items-center px-6 text-center text-stone-600">
        <div>
          <p>Something went wrong on this page. Your cart and orders are saved.</p>
          <button onClick={() => window.location.reload()} className="mt-3 rounded-lg border border-control bg-white px-4 py-1.5 text-sm hover:bg-stone-50">Reload</button>
        </div>
      </div>
    );
  }
}

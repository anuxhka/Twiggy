import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { CrashGuard } from "./components/CrashGuard";
import "./index.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <CrashGuard><App /></CrashGuard>
  </StrictMode>,
);

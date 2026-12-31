import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./base.css";
import "./fonts.css";
import "./themes.css";
import { takeToken } from "./lib/api";
import { followLinks } from "./lib/hooks";
import { App } from "./shell/app";

takeToken();
followLinks();
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

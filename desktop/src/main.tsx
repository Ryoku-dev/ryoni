import "@fontsource-variable/ibm-plex-sans";
import { IconContext } from "@phosphor-icons/react";
import { createRoot } from "react-dom/client";
import { TooltipProvider } from "./ui/tooltip";
import { App } from "./app";
import { renameSavedChoices } from "./components/chat/new-chat";
import "./styles.css";

renameSavedChoices();
createRoot(document.getElementById("root")!).render(
  <IconContext.Provider value={{ size: "1em", weight: "regular", "aria-hidden": true }}>
    <TooltipProvider delay={475} closeDelay={50} timeout={0}><App /></TooltipProvider>
  </IconContext.Provider>,
);

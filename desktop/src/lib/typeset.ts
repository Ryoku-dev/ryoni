// Loaded on first use: most chats never set a formula or draw a diagram.
import katex from "katex";
import "katex/dist/katex.min.css";

export function formulaHtml(text: string, display: boolean) {
  return katex.renderToString(text, { displayMode: display, throwOnError: false, strict: "ignore", trust: false });
}

let drawn = 0;
/** Draws a Mermaid diagram in the app's own colours. Throws on text that is not a diagram yet. */
export async function diagramSvg(text: string) {
  const { default: mermaid } = await import("mermaid");
  const style = getComputedStyle(document.documentElement), ink = (name: string) => style.getPropertyValue(name).trim();
  mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "base", fontFamily: getComputedStyle(document.body).fontFamily,
    themeVariables: { darkMode: document.documentElement.classList.contains("dark"), background: ink("--paper"), primaryColor: ink("--raised"),
      primaryTextColor: ink("--ink"), primaryBorderColor: ink("--edge"), lineColor: ink("--muted"), secondaryColor: ink("--surface"),
      tertiaryColor: ink("--surface"), textColor: ink("--ink"), mainBkg: ink("--raised"), nodeBorder: ink("--edge"), clusterBkg: ink("--surface"),
      clusterBorder: ink("--line"), titleColor: ink("--ink"), edgeLabelBackground: ink("--paper"), noteBkgColor: ink("--signal-wash"),
      noteTextColor: ink("--ink"), noteBorderColor: ink("--line"), actorBkg: ink("--raised"), actorBorder: ink("--edge"), actorTextColor: ink("--ink"),
      signalColor: ink("--muted"), signalTextColor: ink("--ink"), labelBoxBkgColor: ink("--raised"), labelBoxBorderColor: ink("--edge"),
      labelTextColor: ink("--ink"), loopTextColor: ink("--ink"), activationBkgColor: ink("--surface"), activationBorderColor: ink("--edge") } });
  return (await mermaid.render(`ryoni-diagram-${++drawn}`, text)).svg;
}

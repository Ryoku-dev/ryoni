// Loaded on first use: most chats never set a formula or draw a diagram.
import katex from "katex";
import "katex/dist/katex.min.css";

export function formulaHtml(text: string, display: boolean) {
  return katex.renderToString(text, { displayMode: display, throwOnError: false, strict: "ignore", trust: false });
}

let drawn = 0;
/** Draws a Mermaid diagram in the app's own colours. Throws on text that is not a diagram yet. */
export async function diagramSvg(text: string) {
  // The single-file build, not the 260 lazy pieces: older Hub updaters handle every file of the package by itself.
  // @ts-expect-error That build has no types of its own.
  await import("mermaid/dist/mermaid.min.js");
  const { mermaid } = globalThis as unknown as { mermaid: typeof import("mermaid").default };
  // The theme's colours are relative oklch() values, which Mermaid cannot read: paint each one and read it back as rgb.
  const probe = document.body.appendChild(document.createElement("i")), canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const pen = canvas.getContext("2d", { willReadFrequently: true })!;
  const ink = (name: string) => {
    probe.style.color = `var(${name})`;
    pen.clearRect(0, 0, 1, 1);
    pen.fillStyle = getComputedStyle(probe).color;
    pen.fillRect(0, 0, 1, 1);
    const [red, green, blue, alpha] = pen.getImageData(0, 0, 1, 1).data;
    return `rgba(${red}, ${green}, ${blue}, ${((alpha ?? 255) / 255).toFixed(2)})`;
  };
  mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "base", fontFamily: getComputedStyle(document.body).fontFamily,
    themeVariables: { darkMode: document.documentElement.classList.contains("dark"), background: ink("--paper"), primaryColor: ink("--raised"),
      primaryTextColor: ink("--ink"), primaryBorderColor: ink("--edge"), lineColor: ink("--muted"), secondaryColor: ink("--surface"),
      tertiaryColor: ink("--surface"), textColor: ink("--ink"), mainBkg: ink("--raised"), nodeBorder: ink("--edge"), clusterBkg: ink("--surface"),
      clusterBorder: ink("--line"), titleColor: ink("--ink"), edgeLabelBackground: ink("--paper"), noteBkgColor: ink("--signal-wash"),
      noteTextColor: ink("--ink"), noteBorderColor: ink("--line"), actorBkg: ink("--raised"), actorBorder: ink("--edge"), actorTextColor: ink("--ink"),
      signalColor: ink("--muted"), signalTextColor: ink("--ink"), labelBoxBkgColor: ink("--raised"), labelBoxBorderColor: ink("--edge"),
      labelTextColor: ink("--ink"), loopTextColor: ink("--ink"), activationBkgColor: ink("--surface"), activationBorderColor: ink("--edge") } });
  probe.remove();
  return (await mermaid.render(`ryoni-diagram-${++drawn}`, text)).svg;
}

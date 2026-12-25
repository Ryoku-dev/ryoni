// Models write math as \( \), \[ \], $ $ and $$ $$. All of it becomes $$ $$, the one form the
// reader is left to take as math: a single dollar is also a price.
const guarded = /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`)/g;

/** A formula, not two prices: it holds math's own marks, or is one short name such as x or n. */
const formula = (body: string) => !/[+\-*/<>=]$/.test(body)
  && (/[\\^_{}=]/.test(body) || /^[A-Za-z][A-Za-z0-9']{0,2}$/.test(body) || !/^\d/.test(body) && /[+\-*/<>]/.test(body));

export function mathMarks(text: string) {
  if (!/[$\\]/.test(text)) return text;
  return text.split(guarded).map((part, index) => index % 2 ? part : part
    .replace(/\\\[([\s\S]+?)\\\]/g, (_, body: string) => `\n$$\n${body.trim()}\n$$\n`)
    .replace(/\\\(([^\n]+?)\\\)/g, (_, body: string) => `$$${body.trim()}$$`)
    .replace(/(?<![$\\\w])\$(?![\s$])((?:[^$\n\\]|\\.){1,200}?)(?<![\s\\])\$(?![$\w])/g, (whole, body: string) => formula(body) ? `$$${body}$$` : whole)
    // A formula alone on its line is set apart, the way it would be on paper.
    .replace(/^([ \t]*)\$\$([^$\n]+)\$\$[ \t]*$/gm, (_, indent: string, body: string) => `${indent}$$\n${indent}${body.trim()}\n${indent}$$`)).join("");
}

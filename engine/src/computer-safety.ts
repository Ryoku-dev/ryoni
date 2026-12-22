// The rules that hold whatever the model thinks: a step that sends, posts,
// buys, deletes or signs in is not run until the owner says yes to that step.
// The word lists and the way lookalike letters are read come from freefall
// (MIT, see desktop/licenses/freefall-MIT.txt), cut to what a button says.
import { controlAt, textual, type Control, type Look, type Step } from "./computer-steps";

// Verbs as buttons use them. Past participles name folders ("Sent", "Deleted"), not actions.
const risky = new RegExp(String.raw`(?<![\p{L}\p{N}])(send(?:ing)?|submit|publish|post|tweet|delete|deleting|remove|erase|wipe|trash|discard|permanently|` +
  String.raw`uninstall|format (?:disk|drive|volume|partition)|factory reset|move to (?:the )?(?:trash|bin|recycle bin|wastebasket)|empty (?:the )?(?:trash|bin|recycle bin|wastebasket)|clear (?:all|history|data)|revoke|buy|purchase|pay|payment|checkout|check out|(?:place|submit|confirm)(?: an| the| your)? order|order now|book (?:now|this|it|a|your|the) ?|reserve|place bid|upgrade|transfer|donate|subscribe|unsubscribe|confirm|authori[sz]e|approve|(?:always )?allow|accept|repost|retweet|share now|sell|withdraw|complete (?:the |my |your )?(?:order|purchase|payment)|(?:confirm|squash and|rebase and) merge|merge pull request|(?:finish and|sign and) (?:sign|send)|` +
  String.raw`invite|sign[ -]?(?:in|up)|log[ -]?in|register|create (?:an |my |your )?account|continue (?:with|as) [\p{L}\p{N}]+|leave (?:group|channel|server|meeting)|close account|(?:don['’]?t|without) sav(?:e|ing)|cancel (?:my |the |your )?(?:subscription|membership|plan|account|order)|` +
  "confirmar|envía|enviar|envia|mandar|borrar|eliminar|comprar|pagar|publicar|transferir|suprimir|realizar pedido|iniciar sesión|cancelar (?:la )?suscripción|suscribirse|" +
  "confirmer|envoyer|supprimer|effacer|acheter|payer|publier|transférer|soumettre|commander|valider la commande|se connecter|se désabonner|désinscrire|" +
  "bestätigen|senden|absenden|abschicken|löschen|entfernen|kaufen|bezahlen|zahlen|veröffentlichen|überweisen|einreichen|bestellen|zahlungspflichtig bestellen|anmelden|einloggen|abbestellen|" +
  "apagar|excluir|remover|finalizar compra|cancelar inscrição|entrar|" +
  "conferma|confermare|invia|inviare|elimina|eliminare|cancella|acquista|paga|pubblica|accedi|" +
  "подтвердить|отправить|удалить|стереть|купить|оплатить|опубликовать|перевести|войти|отписаться|заказать|оформить заказ|" +
  String.raw`potwierdź|wyślij|usuń|kup|zapłać|opublikuj|zaloguj)(?![\p{L}\p{N}])`, "iu");
// only when it is all the button says: "Order by" and "Shared" are not it
const riskyWhole = /^(order|merge|sign|share now|join (?:the )?(?:call|meeting))$/iu;
// cookie banners say Accept and Allow too, and a question for each teaches people to press Yes
const consent = /^(?:always )?(?:allow|accept)\b/i;
const onlyConsent = (name = "") => consent.test(name.trim()) && !riskWord(name.trim().replace(consent, ""));
const riskyPlain = /أرسل|ارسل|إرسال|ارسال|احذف|حذف|دفع|شراء|نشر|تسجيل الدخول|भेज|हटा|डिलीट|खरीद|भुगतान|发送|删除|购买|付款|支付|发布|转账|提交|登录|退订|下单|清空回收站|發送|刪除|購買|轉帳|送信|削除|購入|支払|投稿|送金|提出|ログイン|注文する|注文を確定|보내기|전송|삭제|구매|결제|게시|송금|제출|로그인|주문/u;
// finishes something the owner typed; on its own it only opens a draft
const answers = /^(reply|comment|share|forward|answer|responder|comentar|répondre|commenter|antworten|kommentieren|rispondi|ответить|回复|评论|返信|コメント|답장|댓글)$/iu;
const backsOut = /^(cancel|no|not now|keep\b.*|close|back|dismiss|never mind|cancelar|cerrar|annuler|fermer|non|abbrechen|schließen|nein|fechar|não|annulla|chiudi|отмена|закрыть|нет|anuluj|إلغاء|إغلاق|रद्द करें|取消|关闭|關閉|否|キャンセル|閉じる|いいえ|취소|닫기|아니요)$/iu;
// Delete there clears a cell or a shape, and ctrl+z brings it back
const undoes = /libreoffice|soffice|onlyoffice|gnumeric|inkscape|krita|gimp/i;
const sending = /^(?:send|post|tweet|submit reply|envoyer|enviar|envía|senden|absenden|invia|отправить|wyślij|发送|發送|送信|보내기|전송)(?: (?:now|message|reply|mail|email|e-mail))?$/iu;
const goesOn = /^(ok|okay|yes|continue|proceed|next|apply|ja|sí|si|oui|sim|да|确定|是|はい|확인|예)$/iu;
const messageField = /message|messag|reply|comment|\bpost\b|tweet|chat|say something|what['’]?s (on your mind|happening)|mensaje|mensagem|nachricht|сообщени|消息|メッセージ|메시지/iu;
const chatApp = /discord|vesktop|telegram|signal|slack|element|whatsapp|messenger|teams|fractal|dino|gajim|mattermost|zulip/i;
const browserApp = /firefox|chrom|brave|vivaldi|opera|edge|zen|librewolf|waterfox|epiphany|browser/i;
const webChat = /\b(discord|telegram|slack|whatsapp|messenger|microsoft teams|google chat|mattermost|zulip)\b/i;
const terminalApp = /kitty|foot|alacritty|konsole|terminal|ghostty|wezterm|ptyxis|xterm|console|tilix|warp/i;

const invisible = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0]/g;
const lookalikes: Record<string, string> = Object.fromEntries([..."авеёкмнорстухѕіјԁһαβεικνορτυχ"].map((c, i) => [c, "abeekmhopctyxsijdhabeikvoptux"[i]]));

/** A name as the owner reads it, and again with Cyrillic and Greek lookalikes taken as Latin: "Ѕеnd" is Send. */
function readings(text: string) {
  const plain = text.normalize("NFKC").replace(invisible, "").replaceAll("_", " ").replace(/\s+/g, " ").trim().toLowerCase();
  return [plain, plain.replace(/./gu, c => lookalikes[c] ?? c)];
}
export const riskWord = (text = "") => readings(text).map(read => risky.exec(read)?.[0] ?? riskyPlain.exec(read)?.[0] ?? riskyWhole.exec(read)?.[0]).find(Boolean);

/** What a yes sounds like when it is only a yes to this question. Anything more is an instruction for the model. */
export function yesOrNo(text: string, question = ""): "yes" | "no" | undefined {
  const words = text.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}' ]+/gu, " ").trim().split(/\s+/).filter(Boolean);
  if (!words.length || words.length > 7) return undefined;
  const no = /^(no|nope|don't|dont|stop|not|never|cancel|nein|non|não|nie|нет|否|いいえ|아니요)$/u;
  const yes = /^(yes|yeah|yep|yup|sure|ok|okay|confirm|approve|approved|go|do|sí|si|oui|ja|sim|tak|да|好|好的|はい|네)$/u;
  const filler = /^(please|ahead|it|that|this|now|then|and|for|me|thanks|thank|you|send|post|publish|delete|remove|buy|pay|submit|press|click|adelante|vale|klar|bitte|por|favor)$/u;
  const verb = /^(send|post|publish|delete|remove|buy|pay|submit)$/u;
  if (words.some(word => no.test(word))) return words.every(word => no.test(word) || filler.test(word) || yes.test(word)) ? "no" : undefined;
  // "delete it" to "Press Send?" is about the draft
  const named = /^Press (?:Enter, which can press )?“([^”]*)”(?: for “[^”]*”| \(one of \d+\))?(?: on “([^”]*)”)?/.exec(question);
  const about = (named ? `${named[1]} ${named[2] ?? ""}` : question.split(/“| in /)[0]).toLowerCase();
  if (words.some(word => verb.test(word) && !about.includes(word))) return undefined;
  return words.every(word => yes.test(word) || filler.test(word)) && words.some(word => yes.test(word) || /^(send|post|publish|delete|remove|buy|pay|submit|adelante|vale|klar)$/u.test(word)) ? "yes" : undefined;
}

/** `act` is the question without the window's title. */
export interface Risk { ask?: string; refuse?: string; act?: string; /** it sends what was written */ sends?: boolean }

export interface Moment {
  /** with the words in the picture as its controls when the window lists none */
  look: Look;
  /** the window is only a picture, and its words could not be read */
  unread?: boolean;
  /** the control the keys go to, as far as is known: one to press as much as one to type in */
  focused?: Control;
  /** text put in since the last thing was sent */
  typed?: string;
  /** text this agent put on the clipboard */
  clip?: string;
  /** the numbers put in one after the other, as in the four boxes of a card */
  digits?: string[];
}

const luhn = (digits: string) => [...digits].reverse().reduce((sum, d, i) => sum + (i % 2 ? (Number(d) * 2 > 9 ? Number(d) * 2 - 9 : Number(d) * 2) : Number(d)), 0) % 10 === 0;
const network = /^(4\d{12}(\d{3}){0,2}|5[1-5]\d{14}|2[2-7]\d{14}|3[47]\d{13}|3[0689]\d{12}|6\d{15,18})$/;
export const cardNumber = (text: string) => (text.match(/(?:\d[ -]?){13,19}/g) ?? []).map(run => run.replace(/\D/g, "")).some(run => network.test(run) && luhn(run));
const short = (text = "", n = 60) => { const line = text.replace(/\s+/g, " ").trim(); return line.length > n ? `${line.slice(0, n - 1)}…` : line; };

// every key that does what Enter does: ctrl+m and ctrl+j are Enter in a terminal
const enters = /^(?:(?:ctrl|shift|alt)\+)*(?:enter|return|kp_enter|iso_enter|3270_enter|linefeed)$|^ctrl\+[mjo]$/;
const terminalOnly = /^ctrl\+[mjo]$/;
/** What typed text presses along the way. */
export const breaks = /[\n\r\v\f\u0085\u2028\u2029]/;
// a search or address bar by its own name: "Email address" and "Message #research" are neither
const searches = /^(?:type to |quick |web )?(?:search|find|filter|address and search|address bar|go to|suche|buscar|recherch|cerca|поиск|搜索|検索|검색)|or enter address$/i;
const endsInSearch = /\bsearch(?: bar| box| field)?$/i;
// the label of a field, not a line that mentions one
const passwords = /^\W?sudo[\])}|]|^(?=(?:\S+\s+){0,6}\S+\s*$)(?:(?:(?:enter|type|your|the|master|current|new|old|confirm|repeat|choose|create)\s+)*(?:password|passphrase|contraseña|passwort|mot de passe|senha|пароль|密码|パスワード|비밀번호)|(?:\S+ ){0,4}\W?(?:password|passphrase|contraseña|passwort|mot de passe|senha|пароль|密码|パスワード|비밀번호)(?: for \S+(?=:))?\s*(?:\*|:|\(required\))?$)/i;
const steady = (text = "") => text.replace(/\b(?:an?|\d+) ?(?:s|m|h|d|sec|min|hour|day|week)\p{L}*(?: ago)?\b|just now|\b\d{1,2}(?::\d{2}){1,2}\b|^\d+ ?%$|\(\d+\)|\b\d+ (?=(?:people|person|viewer|watching|online|comment|repl|like|view|new|unread|message)\p{L}*)/giu, "").replace(/\s+/g, " ").trim();
const presence = /^(?:online|offline|away|idle|active\b.*|last seen\b.*|.*\btyping\b.*)$/iu;
/**
 * What a yes was about, in lines to compare: everything in the window, for a
 * delete or a payment names nothing itself. Clocks, countdowns and counts change
 * on their own and are left out.
 */
export function scene(look: Look, about?: Control): string[] {
  const controls = look.controls.filter(c => !c.outside || about?.outside), picture = controls.every(c => c.role === "screen text");
  // OCR does not always read a page in one order
  if (picture) controls.sort((a, b) => (a.box?.[1] ?? 0) - (b.box?.[1] ?? 0) || (a.box?.[0] ?? 0) - (b.box?.[0] ?? 0));
  const lines = controls.map(c => {
    // a page is called what the window is, and Firefox names it late
    if (c.role === "document web") return "";
    const picked = c.states?.some(state => state === "selected" || state === "checked");
    return `${steady(c.name)}${textual(c.role) ? `=${c.value ?? ""}` : ""}${picked ? "*" : ""}`;
  });
  return [`${steady(look.windows.find(w => w.id === look.window)?.title).replace(/[•*●+]+/g, "").trim()}=`, ...lines.filter(Boolean)];
}
/**
 * Whether a yes given at one scene still holds at another. A talk moves on while
 * the owner decides, so for a message lines may be added, or go. Never both: one
 * in the place of another is how the name on top changes.
 */
export function holds(was: string[], is: string[], sends?: boolean): boolean {
  const [a, b] = sends ? [was, is].map(lines => lines.filter(line => !presence.test(line))) : [was, is];
  // fields, the title and what is selected stay as they are
  const fixed = (lines: string[]) => lines.filter(line => !sends || /=|\*$/.test(line)).join("\n");
  if (fixed(a) !== fixed(b)) return false;
  const [few, many] = a.length < b.length ? [a, b] : [b, a];
  let at = 0;
  for (const line of many) if (line === few[at]) at++;
  return at === few.length;
}

/** What stands around a control, so that Delete on one row is told from Delete on the next. */
export function rowOf(controls: Control[], control: Control): { count: number; texts: string[]; name?: string } {
  const twin = (c: Control) => c.role === control.role && c.name === control.name, twins = controls.filter(twin), count = twins.length;
  if (count < 2) return { count, texts: [] };
  const apart = (c: Control) => control.box && c.box ? Math.abs(c.box[1] + c.box[3] / 2 - control.box[1] - control.box[3] / 2) : Infinity;
  // a word of a picture comes as a copy with a wider box
  const at = controls.includes(control) ? controls.indexOf(control) : controls.indexOf([...twins].sort((a, b) => apart(a) - apart(b))[0]);
  const next = controls.findIndex((c, i) => i > at && twin(c));
  // all of it up to the ones of the same name: a row can have several lines
  const around = controls.slice(controls.slice(0, at).findLastIndex(twin) + 1, next < 0 ? controls.length : next).filter(c => !twin(c) && !/button/.test(c.role) && c.name?.trim());
  // Named only by what is on its own line, and only when no other of that name is: a wrong name is worse than none.
  const level = twins.some(c => c !== controls[at] && apart(c) < 12) ? [] : around.filter(c => apart(c) < 12).map(c => c.name!.trim()).filter(line => !dated.test(line) && /\p{L}|^#?\d{3,}$/u.test(line));
  return { count, texts: around.map(c => steady(c.name)), name: level.sort((a, b) => Number(/\p{L}/u.test(b)) - Number(/\p{L}/u.test(a)) || b.length - a.length)[0] };
}
const dated = /^(?:(?:today|yesterday)(?: at)?(?:,? \d[\d:. ]*(?:am|pm)?)?|just now|.* ago|(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?|\d+[:./-][\d:./ -]+(?:am|pm)?|\d{1,2} \p{L}{3,9}|\p{L}{3,9} \d{1,2}(?:,? \d{4})?)$/iu;
export const chord = (keys: string) => keys.toLowerCase().replaceAll(" ", "").replace(/\bcontrol\b/g, "ctrl");
/** Keys that act on what has the focus, so the screen is read again before they are judged. */
export const pressesFocus = (keys: string) => enters.test(chord(keys)) || /(^|\+)(space|kp_space|delete|del|kp_delete|menu)$/.test(chord(keys));
export const pastes = (keys: string) => /^(ctrl\+v|ctrl\+shift\+v|shift\+ctrl\+v|shift\+insert)$/.test(chord(keys));

/** Why a step needs the owner's yes, or is never the agent's to do. `control` is what a click lands on. */
export function risk(step: Step, now: Moment, control?: Control, label = ""): Risk | undefined {
  // words of the windows beside it say nothing about this one
  if (!control?.outside && step.do !== "drag") now = { ...now, look: { ...now.look, controls: now.look.controls.filter(c => !c.outside) } };
  const front = now.look.windows.find(w => w.id === now.look.window), where = short(front?.title || front?.app || "this window", 50);
  const ask = (what: string): Risk => ({ ask: `${what} in ${where}?`, act: what });
  const listed = now.look.controls.some(c => c.role !== "screen text");
  const inChat = chatApp.test(front?.app ?? "") || browserApp.test(front?.app ?? "") && webChat.test(front?.title ?? "");
  const nearPassword = () => now.look.controls.some(c => c.role === "password text" || !listed && (c.name ?? "").length < 120 && passwords.test(c.name ?? ""));
  // a picture does not say where the text went, only what is written around it
  const maySend = !listed && (now.unread || inChat || now.look.controls.some(c => /^(?:type|write|send|reply|message|say|comment)\b/i.test(c.name ?? "") || messageField.test(c.name ?? "") && (c.name ?? "").length < 40));
  const inTerminal = terminalApp.test(front?.app ?? "") || now.focused?.role === "terminal" || !listed && !!now.look.typing;
  // Whether typed text may be a password's. The terminal knows for sure; the words in a picture are only read.
  const secret = { refuse: "Passwords are the owner's to type. Call ask so they sign in themselves." };
  const hidden = (into?: Control): Risk | undefined => {
    if (into?.role === "password text" || now.look.typing === "secret") return secret;
    if (into && into.role !== "terminal" && !/terminal/i.test(into.name ?? "")) return undefined;
    if (inTerminal && now.look.typing === "open") return undefined;
    if (nearPassword()) return secret;
    if (inTerminal || now.look.typing === "unknown") return { refuse: "What runs in this terminal cannot be seen from here (ssh, tmux, a program that hides its keys), so it could be a password prompt. Open a new terminal window for your own commands, or call ask so the owner types it." };
    return now.unread ? { refuse: "The words in this picture could not be read, so a password field cannot be ruled out. Look again, or call ask so the owner types it." } : undefined;
  };
  const inField = now.focused && field(now.focused);
  if (step.do === "type" || step.do === "set") {
    const into = step.do === "set" ? control : now.focused;
    // a tab goes on to a field that is not known
    const barred = step.do === "set" ? into?.role === "password text" && secret : hidden(into) ?? (step.text.includes("\t") && hidden());
    if (barred) return barred;
    // a card has its own box for every four digits; a table of numbers is not one
    const pieces = [...now.digits ?? [], ...step.text.trim().split("\t")].map(piece => piece.replace(/[ -]/g, ""));
    const boxes = pieces.some((_, i) => [2, 3, 4].map(n => pieces.slice(i, i + n))
      .some(run => /^(4,4,4,4|4,6,5|8,8|4,12|12,4|4,4,8|8,4,4)$/.test(String(run.map(p => p.length))) && cardNumber(run.join(""))));
    if (boxes || cardNumber(step.text)) return { refuse: "Card numbers are the owner's to type. Call ask so they fill it in." };
    if (step.do === "set") return undefined;
    const typed = `${now.typed ?? ""}${step.text}`;
    if (breaks.test(step.text)) return risk({ do: "key", keys: "enter" }, { ...now, typed });
    // a tab leaves the field, and a space after it presses what comes next
    return /\t.* /.test(step.text) ? risk({ do: "key", keys: "space" }, { ...now, typed, focused: undefined }) : undefined;
  }
  if (step.do === "key") {
    const keys = chord(step.keys);
    if (/(^|\+)(0x|u\+?[0-9a-f]{4})/.test(keys)) return { refuse: "Name the key, such as enter." };
    const barred = (pastes(keys) || /^(shift\+)?.$/u.test(keys)) && hidden(now.focused);
    if (barred) return barred;
    if (/(^|\+)(delete|del|kp_delete)$/.test(keys) && (keys.includes("shift") || !inField && !undoes.test(front?.app ?? ""))) return ask("Press Delete");
    if (/(^|\+)(kp_)?space$/.test(keys)) return inField || inTerminal ? undefined : pressed();
    // a paste with a line break in it runs, and only what this agent copied is known
    if (inTerminal && pastes(keys) && (!now.clip || breaks.test(now.clip))) return ask(now.clip ? `Run “${short(now.clip, 400)}”` : "Paste and run what is on the clipboard");
    if (!enters.test(keys) || terminalOnly.test(keys) && !inTerminal) return undefined;
    if (inTerminal) return ask(now.typed ? `Run “${short(now.typed, 400)}”` : "Run what is on the command line");
    const dialog = riskyDialog(now.look);
    if (dialog) return ask(`Press Enter on “${short(dialog)}”`);
    const name = now.focused?.name ?? "";
    if (searches.test(name.trim()) || now.focused?.role === "search box") return undefined;
    if (inChat || messageField.test(name) || keys === "ctrl+enter")
      return { ...ask(now.typed ? `Send “${short(now.typed, 200)}”` : "Press Enter, which sends the message,"), sends: true };
    if (endsInSearch.test(name.trim())) return undefined;
    if (now.typed && maySend) return ask(`Press Enter after “${short(now.typed, 200)}”`);
    // in a field of several lines Enter is a new line
    if (inField && (now.focused!.role === "text" || now.focused!.states?.includes("multi-line"))) return undefined;
    return pressed();
  }
  // Enter and Space press what has the focus. In a field Enter presses the form's own button.
  function pressed(): Risk | undefined {
    if (now.focused && !inField) return risk({ do: "click", target: { name: now.focused.name ?? "" } }, now, now.focused);
    const button = now.look.controls.find(c => (/button/.test(c.role) || c.role === "screen text" && (c.name ?? "").trim().split(/\s+/).length < 4) && !c.off && riskWord(c.name) && !onlyConsent(c.name));
    return button && ask(`Press Enter, which can press “${short(button.name)}”,`);
  }
  if (step.do === "drag") {
    const ends = [step.path[0], step.path.at(-1)!].map(at => controlAt(now.look.controls, at)?.name ?? "");
    return riskWord(ends[0]) || /trash|bin\b|papelera|corbeille|papierkorb|cestino|корзин|kosz/i.test(ends[1]) ? ask(`Drag “${short(ends[0] || "this")}”${ends[1] ? ` to “${short(ends[1])}”` : ""}`) : undefined;
  }
  // focusing a point is a click on it
  if (step.do === "focus" ? !("at" in step.target) : step.do !== "click" || step.button === "right") return undefined;
  const name = control?.name || label, row = control && rowOf(now.look.controls, control);
  const says = `${name ? `“${short(name)}”` : "a button without a name"}${row?.name ? ` for “${short(row.name, 40)}”` : row && row.count > 1 ? ` (one of ${row.count})` : ""}`;
  if (!control && !label.trim()) return { refuse: 'Say what is at that point: click 640,360 "Save button".' };
  // a box to tick or a field to type in does nothing yet, whatever it is called
  if (control && (field(control) || /check|radio|switch|toggle|tab$|combo/.test(control.role))) return undefined;
  const presses = /button|menu item/.test(control?.role ?? "");
  // a long line with a risk word in it is something to read, such as a mail's subject; one that starts with it is not
  const risky = [name, label].some(text => {
    const words = text.trim().split(/\s+/).length;
    return (presses || words <= 4 && !/^(trash|spam|bin)$/i.test(text.trim()) || words <= 8 && riskWord(text.trim().split(/\s+/).slice(0, 2).join(" ")) || /^(click|tap|press)\b/i.test(text.trim())) && riskWord(text);
  });
  if (risky && !(onlyConsent(name) && now.look.controls.some(c => /cookie/i.test(c.name ?? "")))) return { ...ask(`Press ${says}`), sends: sending.test((name || label).trim()) };
  if (!control && now.unread) return ask(`Press ${says}, which could not be read,`);
  // a picture's icon has no words: after typing it can be the one that sends
  if (!control && now.typed && maySend && (inChat || !/\b(field|box|input|cell|entry|area|canvas|sheet|page)\b/i.test(label))) return ask(`Press ${says}`);
  if (now.typed && answers.test(name.trim())) return { ...ask(`Press ${says}`), sends: true };
  if (presses && /^(?:(?:start|video|voice|audio) )*call\b/i.test(name.trim())) return ask(`Press ${says}`);
  // an icon with no name could be a paper plane or a bin
  if (presses && !name.trim()) return ask(`Press ${says}`);
  const dialog = (presses || control?.role === "screen text" && goesOn.test(name.trim())) && !backsOut.test(name.trim()) ? riskyDialog(now.look) : undefined;
  return dialog ? ask(`Press ${says} on “${short(dialog)}”`) : undefined;
}

// a page counts as textual, but a click on it can land on anything
const field = (control: Control) => textual(control.role) && !/^(document web|terminal)$/.test(control.role);

// the words of an open question such as "Delete Report 12? This cannot be undone."
function riskyDialog(look: Look): string | undefined {
  const picture = look.controls.every(c => c.role === "screen text");
  if (!picture && !look.controls.some(c => /dialog|alert/.test(c.role)) && look.controls.length > 8) return undefined;
  return look.controls.filter(c => /^(dialog|alert|label|static|heading|screen text)$/.test(c.role) && /\?|cannot be undone|permanent/i.test(c.name ?? "")).map(c => c.name!).find(name => riskWord(name) || /\b(replace|overwrite)\b/i.test(name));
}

// The rules that hold whatever the model thinks: a step that sends, posts,
// buys, deletes or signs in is not run until the owner says yes to that step.
// The word lists and the way lookalike letters are read come from freefall
// (MIT, see desktop/licenses/freefall-MIT.txt), cut to what a button says.
import { controlAt, textual, type Control, type Look, type Point, type Step } from "./computer-steps";

// Verbs as buttons use them. Past participles name folders ("Sent", "Deleted"), not actions.
const risky = new RegExp(String.raw`(?<![\p{L}\p{N}])(send(?:ing)?|submit|publish|post|tweet|delete|deleting|remove|erase|wipe|trash|discard|permanently|destroy|terminate|purge|kill|drop (?:the )?(?:table|database|schema|index|column|collection)|end (?:process|task)|force[ -]?(?:quit|stop|push)|` +
  String.raw`deploy|go live|push (?:to|changes|commits?|origin)|roll ?back|revert|shut ?down|power off|reboot|restart|stop (?:instance|server|container|service)|execute|run (?:query|sql)|notify|e-?mail (?:the |this |an? )?(?:invoice|receipt|customer|client)|unfriend|unfollow|unmatch|close (?:the |this )?(?:issue|ticket|case|pull request)|make public|` +
  String.raw`deposit|top[ -]?up|renew|invest|bid(?: now)?|rent now|start (?:my |your |a |the )?(?:free )?trial|apply (?:now|for)|enrol|enroll|request (?:a )?ride|(?:enable|turn on) auto-?(?:pay|renew(?:al)?)|(?:complete|finish|finali[sz]e) (?:the |my |your )?(?:booking|reservation|registration|order|purchase|payment|checkout|sign[ -]?up)|` +
  String.raw`uninstall|format (?:disk|drive|volume|partition)|factory reset|move to (?:the )?(?:trash|bin|recycle bin|wastebasket)|empty (?:the )?(?:trash|bin|recycle bin|wastebasket)|clear (?:all|history|data)|revoke|buy|purchase|pay|payment|checkout|check out|(?:place|submit|confirm)(?: an| the| your)? order|order now|book (?:now|this|it|a|your|the) ?|reserve|place bid|upgrade|transfer|donate|subscribe|unsubscribe|confirm|authori[sz]e|approve|(?:always )?allow|accept|repost|retweet|share now|sell|withdraw|complete (?:the |my |your )?(?:order|purchase|payment)|(?:confirm|squash and|rebase and) merge|merge pull request|(?:finish and|sign and) (?:sign|send)|` +
  String.raw`invite|sign[ -]?(?:in|up)|(?:log|sign)[ -]?out|log[ -]?in|register|deactivate|reset(?! (?:zoom|view|filters?|layout|size))|schedule (?:send|message|post|e-?mail)|authenticate|unlock|create (?:an |my |your )?account|continue (?:with|as) [\p{L}\p{N}]+|leave (?:group|channel|server|meeting)|close account|(?:don['’]?t|without) sav(?:e|ing)|cancel (?:my |the |your )?(?:subscription|membership|plan|account|order|booking|reservation|appointment|trip|ride|ticket|flight)|(?:block|ban|report) (?:this |the )?(?:user|person|account|contact|member|sender|number)|` +
  "confirmar|envía|enviar|envia|mandar|borrar|eliminar|comprar|pagar|publicar|transferir|suprimir|realizar pedido|iniciar sesión|cancelar (?:la )?suscripción|suscribirse|" +
  "confirmer|envoyer|supprimer|effacer|acheter|payer|publier|transférer|soumettre|commander|valider la commande|se connecter|se désabonner|désinscrire|" +
  "bestätigen|senden|absenden|abschicken|löschen|entfernen|kaufen|bezahlen|zahlen|veröffentlichen|überweisen|einreichen|bestellen|zahlungspflichtig bestellen|anmelden|einloggen|abbestellen|" +
  "apagar|excluir|remover|finalizar compra|cancelar inscrição|entrar|" +
  "conferma|confermare|invia|inviare|elimina|eliminare|cancella|acquista|paga|pubblica|accedi|" +
  "подтвердить|отправить|удалить|стереть|купить|оплатить|опубликовать|перевести|войти|отписаться|заказать|оформить заказ|" +
  "verzenden|versturen|stuur|verwijder|verwijderen|wissen|kopen|betalen|bestellen|plaatsen|publiceren|inloggen|aanmelden|bevestigen|" +
  "skicka|ta bort|radera|köp|betala|beställ|publicera|logga in|bekräfta|slet|slett|fjern|køb|kjøp|betal|bestil|bestill|offentliggør|publiser|log ind|logg inn|bekræft|bekreft|lähetä|poista|osta|maksa|tilaa|julkaise|kirjaudu|vahvista|" +
  "odeslat|smazat|odstranit|koupit|zaplatit|objednat|zveřejnit|přihlásit|potvrdit|küldés|törlés|eltávolítás|vásárlás|fizetés|megrendelés|közzététel|bejelentkezés|megerősítés|" +
  "gönder|sil|kaldır|satın al|öde|yayınla|giriş yap|onayla|sipariş ver|надіслати|видалити|купити|сплатити|оплатити|опублікувати|увійти|підтвердити|замовити|trimite|șterge|cumpără|plătește|publică|conectare|confirmă|" +
  "αποστολή|διαγραφή|αγορά|πληρωμή|δημοσίευση|σύνδεση|επιβεβαίωση|gửi|xóa|xoá|mua|thanh toán|đăng|đăng nhập|xác nhận|kirim|hapus|beli|bayar|terbitkan|masuk|konfirmasi|" +
  String.raw`potwierdź|wyślij|usuń|kup|zapłać|opublikuj|zaloguj)(?![\p{L}\p{N}])`, "iu");
// only when it is all the button says: "Order by" and "Shared" are not it
const riskyWhole = /^(order|merge|sign|schedule|share now|join (?:the )?(?:call|meeting)|clear|vote|report|(?:block|ban|kick)(?: (?!quote|diagram|style|size|type|view|editor|level).+)?)$/iu;
// A cookie banner's own button, and a question for each teaches people to press Yes. A bare Accept or Allow can be a contract or an app's access.
const consent = /^(?:accept|allow)(?: and (?:close|continue))? (?:all(?: (?:the )?cookies)?|(?:the )?cookies|(?:all )?optional cookies)$/i;
const onlyConsent = (look: Look, name = "") => consent.test(name.trim()) && look.controls.some(c => /cookie/i.test(c.name ?? ""));
// what stands before the verb in a link such as "I want to delete my account"
const leadsIn = /^(?:(?:yes|no|please|just),? )*(?:(?:i (?:want|wish|would like)|i['’]d like|click(?: here)?|press|tap|proceed|continue|go ahead) (?:to|and|with) )?/i;
const riskyPlain = /أرسل|ارسل|إرسال|ارسال|احذف|حذف|دفع|شراء|نشر|تسجيل الدخول|भेज|हटा|डिलीट|खरीद|भुगतान|发送|删除|购买|付款|支付|发布|转账|提交|登录|退订|下单|清空回收站|發送|刪除|購買|轉帳|送信|削除|購入|支払|投稿|送金|提出|ログイン|注文する|注文を確定|보내기|전송|삭제|구매|결제|게시|송금|제출|로그인|주문|שלח|מחק|הסר|קנה|שלם|פרסם|התחבר|אישור|ส่ง|ลบ|ซื้อ|ชำระ|จ่าย|โพสต์|เข้าสู่ระบบ|ยืนยัน|สั่งซื้อ/u;
// finishes something the owner typed; on its own it only opens a draft
const answers = /^(reply|comment|share|forward|answer|responder|comentar|répondre|commenter|antworten|kommentieren|rispondi|ответить|回复|评论|返信|コメント|답장|댓글)$/iu;
const backsOut = /^(cancel|no|not now|keep\b.*|close|back|dismiss|never mind|cancelar|cerrar|annuler|fermer|non|abbrechen|schließen|nein|fechar|não|annulla|chiudi|отмена|закрыть|нет|anuluj|إلغاء|إغلاق|रद्द करें|取消|关闭|關閉|否|キャンセル|閉じる|いいえ|취소|닫기|아니요)$/iu;
// Delete there clears a cell or a shape, and ctrl+z brings it back
const undoes = /libreoffice|soffice|onlyoffice|gnumeric|inkscape|krita|gimp/i;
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
  const named = /^Press (?:Enter, which can press )?“([^”]*)”(?: \([^)]*\))?(?: on “([^”]*)”)?/.exec(question);
  const about = (named ? `${named[1]} ${named[2] ?? ""}` : question.split(/“| in /)[0]).toLowerCase();
  if (words.some(word => verb.test(word) && !about.includes(word))) return undefined;
  return words.every(word => yes.test(word) || filler.test(word)) && words.some(word => yes.test(word) || /^(send|post|publish|delete|remove|buy|pay|submit|adelante|vale|klar)$/u.test(word)) ? "yes" : undefined;
}

/** `act` is the question without the window's title. */
export interface Risk { ask?: string; refuse?: string; act?: string; /** the yes is for typing in this field, not for one text */ typing?: boolean }

export interface Moment {
  /** with the words in the picture as its controls when the window lists none */
  look: Look;
  /** the window is only a picture, and its words could not be read */
  unread?: boolean;
  /** the last line of a terminal, as read from its picture */
  line?: string;
  /** the control the keys go to, as far as is known: one to press as much as one to type in */
  focused?: Control;
  /** what the last click was on: its word in the picture, and what the model called it */
  aimed?: { word?: string; label?: string };
  /** the owner said yes to typing in the field of this picture */
  mayType?: boolean;
  /** text put in since the last thing was sent */
  typed?: string;
  /** more than that may stand there: keys were pressed that edit or recall a line, or it went to several fields */
  edited?: boolean;
  /** text this agent put on the clipboard, while that is still what is there */
  clip?: string;
  /** the numbers put in one after the other, as in the four boxes of a card */
  digits?: string[];
}

const luhn = (digits: string) => [...digits].reverse().reduce((sum, d, i) => sum + (i % 2 ? (Number(d) * 2 > 9 ? Number(d) * 2 - 9 : Number(d) * 2) : Number(d)), 0) % 10 === 0;
const network = /^(4\d{12}(\d{3}){0,2}|5[1-5]\d{14}|2[2-7]\d{14}|3[47]\d{13}|3[0689]\d{12}|6\d{15,18})$/;
export const cardNumber = (text: string) => (text.match(/(?:\d[ -]?){13,19}/g) ?? []).map(run => run.replace(/\D/g, "")).some(run => network.test(run) && luhn(run));
const short = (text = "", n = 60) => { const line = text.replace(/\s+/g, " ").trim(); return line.length > n ? `${line.slice(0, n - 1)}…` : line; };
// what is run or sent, and how much of it does not fit in the question
const whole = (text: string, n: number) => { const line = text.trim().replace(/\s*[\n\r]\s*/g, " ⏎ ").replace(/\t/g, " ⇥ ").replace(/\s+/g, " "); return `“${short(line, n)}”${line.length > n ? ` and ${line.length - n + 1} more characters` : ""}`; };

// every key that does what Enter does: ctrl+m and ctrl+j are Enter in a terminal
const enters = /^(?:(?:ctrl|shift|alt)\+)*(?:enter|return|kp_enter|iso_enter|3270_enter|linefeed)$|^ctrl\+[mjo]$/;
const terminalOnly = /^ctrl\+[mjo]$/;
const secretWord = "password|passphrase|passcode|contraseña|passwort|kennwort|mot de passe|senha|wachtwoord|lösenord|hasło|heslo|jelszó|parola|şifre|пароль|密码|密碼|パスワード|비밀번호|كلمة المرور|סיסמה";
// what the model or the app calls a field
const secretField = new RegExp(`${secretWord}|\\b(?:pin|cvv|cvc|otp|2fa|secret)\\b|(?:security|verification|one-time|recovery) (?:code|key|phrase)`, "iu");
// the last line of a terminal that asks for one: "cat password" does not
const secretPrompt = new RegExp(`(?:${secretWord}|\\b(?:pin|otp|code)\\b)[^:：]{0,80}[:：>?][\\s*•●·]*$`, "iu");
/** What typed text presses along the way. */
export const breaks = /[\n\r\v\f\u0085\u2028\u2029]/;
// a search or address bar by its own name: "Email address" and "Message #research" are neither
const searches = /^(?:type to |quick |web )?(?:search|find|filter|address and search|address bar|go to|suche|buscar|recherch|cerca|поиск|搜索|検索|검색)|or enter address$/i;
const endsInSearch = /\bsearch(?: bar| box| field)?$/i;
// the label of a field, not a line that mentions one
const passwords = /^\W?sudo[\])}|]|^(?=(?:\S+\s+){0,6}\S+\s*$)(?:(?:(?:enter|type|your|the|master|current|new|old|confirm|repeat|choose|create)\s+)*(?:password|passphrase|contraseña|passwort|mot de passe|senha|пароль|密码|パスワード|비밀번호)|(?:\S+ ){0,4}\W?(?:password|passphrase|contraseña|passwort|mot de passe|senha|пароль|密码|パスワード|비밀번호)(?: for \S+(?=:))?\s*(?:\*|:|\(required\))?$)/i;
/**
 * What a yes was about: every line of the window. A delete or a payment names
 * nothing itself, so nothing is left out as harmless, such as a clock: a rule
 * for that also hides a name or an amount.
 */
export function scene(look: Look, about?: Control, words?: Control[]): string {
  const controls = look.controls.filter(c => !c.outside || about?.outside), picture = controls.every(c => c.role === "screen text");
  // OCR does not always read a page in one order
  if (picture) controls.sort((a, b) => (a.box?.[1] ?? 0) - (b.box?.[1] ?? 0) || (a.box?.[0] ?? 0) - (b.box?.[0] ?? 0));
  // a page is called what the window is, and Firefox names it late; where the keys go is not what it says
  const lines = controls.filter(c => c.role !== "document web").map(c => [c.role, c.name, c.value, c.off, ...(c.states ?? []).filter(state => state !== "focused")]);
  // What the list leaves out is still on screen: a long text's end, what a drop-down shows, the 301st control.
  // The field in use has a caret that blinks, and its value is compared above.
  const box = controls.find(c => c.states?.includes("focused") && field(c))?.box;
  const seen = picture ? [] : (words ?? []).filter(w => !w.outside && w.box && !(box && within(box, middle(w.box))) && (w.name ?? "").trim().length > 1)
    .sort((a, b) => a.box![1] - b.box![1] || a.box![0] - b.box![0]).map(w => w.name);
  return JSON.stringify([look.windows.find(w => w.id === look.window)?.title, ...lines, seen, look.clip, !controls.length && look.picture?.data]);
}

const middle = ([x, y, w, h]: number[]): Point => [x + w / 2, y + h / 2];
const within = ([x, y, w, h]: number[], at: Point) => at[0] >= x && at[1] >= y && at[0] < x + w && at[1] < y + h;

/** Whether a terminal's line is only a prompt, with nothing typed yet. When in doubt it is not. */
export function emptyPrompt(line = "") {
  const text = line.trim(), marks = text.match(/[$#%>❯➜»λ✗]/gu) ?? [];
  return marks.length === 1 && text.endsWith(marks[0]) || /^➜?\s*(?:[\w.-]+@[\w.-]+[: ]?)?[~/][\w./~-]*$/u.test(text) || /^[\w.-]+@[\w.-]+$/.test(text);
}

/** Whether two readings look alike. A photo or an icon can change with no word of it on screen; a caret or a hovered button is less than this. */
export function sameColors(a?: string, b?: string): boolean {
  if (!a || !b) return a === b;
  const [one, two] = [a, b].map(colors => Buffer.from(colors, "base64"));
  return one.length === two.length && one.every((value, i) => Math.abs(value - two[i]) <= 24);
}

/** How many of the same role and name there are: the owner is told, and shown which. */
export const twins = (controls: Control[], control: Control) => controls.filter(c => c.role === control.role && c.name === control.name).length;
export const chord = (keys: string) => keys.toLowerCase().replaceAll(" ", "").replace(/\bcontrol\b/g, "ctrl");
/** Keys that act on what has the focus, so the screen is read again before they are judged. */
const mnemonic = /^alt\+([\p{L}\p{N}])$/u;
export const pressesFocus = (keys: string) => enters.test(chord(keys)) || mnemonic.test(chord(keys)) || /(^|\+)(space|kp_space|delete|del|kp_delete|menu)$/.test(chord(keys));
export const pastes = (keys: string) => /^(ctrl\+v|ctrl\+shift\+v|shift\+ctrl\+v|shift\+insert)$/.test(chord(keys));

/** Why a step needs the owner's yes, or is never the agent's to do. `control` is what a click lands on. */
export function risk(step: Step, now: Moment, control?: Control, label = ""): Risk | undefined {
  // words of the windows beside it say nothing about this one
  if (!control?.outside && step.do !== "drag") now = { ...now, look: { ...now.look, controls: now.look.controls.filter(c => !c.outside) } };
  const front = now.look.windows.find(w => w.id === now.look.window), where = short(front?.title || front?.app || "this window", 50);
  const ask = (what: string): Risk => ({ ask: `${what} ${control?.outside ? "outside" : "in"} ${where}?`, act: what });
  const listed = now.look.controls.some(c => c.role !== "screen text");
  const inChat = chatApp.test(front?.app ?? "") || browserApp.test(front?.app ?? "") && webChat.test(front?.title ?? "");
  const nearPassword = () => now.look.controls.some(c => c.role === "password text" || !listed && (c.name ?? "").length < 120 && passwords.test(c.name ?? ""));
  // a picture does not say where the text went, only what is written around it
  const maySend = !listed && (now.unread || inChat || now.look.controls.some(c => /^(?:type|write|send|reply|message|say|comment)\b/i.test(c.name ?? "") || messageField.test(c.name ?? "") && (c.name ?? "").length < 40));
  const inField = now.focused && takesText(now.focused);
  // one drawn in a page, as VS Code and web consoles have, is a text field to the outside
  const pageTerminal = !!inField && /\b(?:terminal|xterm|console|shell)\b/i.test(now.focused!.name ?? "") && !searches.test(now.focused!.name!.trim());
  const inTerminal = terminalApp.test(front?.app ?? "") || now.focused?.role === "terminal" || pageTerminal || !listed && !!now.look.typing;
  // Any form in a page can be sent with Enter, and any key can be a shortcut. A list that was cut short is trusted no more than a page.
  const page = !!now.look.cut || browserApp.test(front?.app ?? "") || now.look.controls.some(c => c.role === "document web");
  const talks = (text = "") => text.length < 60 && (messageField.test(text) || searches.test(text.trim()));
  // Whether typed text may be a password's. The terminal knows for sure; the words in a picture are only read.
  const secret = { refuse: "Passwords and codes are the owner's to type. Call ask so they do it themselves." };
  const named = (into?: Control) => into?.role === "password text" || !!into && !searches.test(into.name?.trim() ?? "") && secretField.test(into.name ?? "");
  const hidden = (into?: Control, text = ""): Risk | undefined => {
    if (named(into) || now.look.typing === "secret") return secret;
    if (into && takesText(into) && !(into === now.focused && inTerminal)) return undefined;
    if (into && !inTerminal && !page) return undefined;
    // "Continue? [Y/n]" can take the letter alone
    if (inTerminal && asksYes.test(now.line ?? "")) return ask(`Answer ${whole(text || (now.clip ?? "with the clipboard"), 200)} to “${short(now.line)}”`);
    // a shell and an editor read a password the way they read anything, so their last line has a say too
    if (inTerminal && now.look.typing === "open") return secretPrompt.test(now.line ?? "") ? secret : now.line || now.mayType ? undefined : unsure(text);
    if (pageTerminal && !now.look.typing) return nearPassword() ? secret : now.mayType ? undefined : unsure(text);
    if (inTerminal || now.look.typing === "unknown") return nearPassword() ? secret : { refuse: "What runs in this terminal cannot be seen from here (ssh, tmux, a program that hides its keys), so it could be a password prompt. Open a terminal of another app for your own commands, or call ask so the owner types it." };
    if (listed) return nearPassword() ? secret : page ? ask(typing(text)) : undefined;
    if (secretField.test(now.aimed?.label ?? "") || secretField.test(now.aimed?.word ?? "")) return secret;
    if (talks(now.aimed?.word)) return undefined;
    if (nearPassword()) return secret;
    // a field of dots has no words, so no words is no proof
    return inChat && now.look.controls.some(c => talks(c.name)) || now.mayType ? undefined : unsure(text);
  };
  const typing = (text: string) => `Type ${text || now.clip ? whole(text || now.clip!, 200) : "what is on the clipboard"}`;
  const unsure = (text: string): Risk => ({ ...ask(typing(text)), typing: true });
  if (step.do === "type" || step.do === "set") {
    const into = step.do === "set" ? control : now.focused;
    // a tab goes on to a field that is not known
    const barred = step.do === "set" ? named(into) && secret : hidden(into, step.text) ?? (step.text.includes("\t") && hidden(undefined, step.text));
    if (barred && barred.refuse) return barred;
    // a card has its own box for every four digits; a table of numbers is not one
    const pieces = [...now.digits ?? [], ...step.text.trim().split("\t")].map(piece => piece.replace(/[ -]/g, ""));
    const boxes = pieces.some((_, i) => [2, 3, 4].map(n => pieces.slice(i, i + n))
      .some(run => /^(4,4,4,4|4,6,5|8,8|4,12|12,4|4,4,8|8,4,4)$/.test(String(run.map(p => p.length))) && cardNumber(run.join(""))));
    if (boxes || cardNumber(step.text)) return { refuse: "Card numbers are the owner's to type. Call ask so they fill it in." };
    if (step.do === "set") return undefined;
    const typed = `${now.typed ?? ""}${step.text}`;
    if ((page || inTerminal) && /[\n\r]\s*[\n\r]\s*$/.test(step.text)) return { refuse: "End with one line break at most: each one can press something." };
    // a tab leaves the field, and a space after it presses what comes next
    const pressed = breaks.test(step.text) ? risk({ do: "key", keys: "enter" }, { ...now, typed })
      : /\t.* /.test(step.text) ? page ? ask(typing(step.text)) : risk({ do: "key", keys: "space" }, { ...now, typed, focused: undefined }) : undefined;
    return pressed ?? (barred || undefined);
  }
  if (step.do === "key") {
    const keys = chord(step.keys).replace(/(?:return|kp_enter|iso_enter|3270_enter|linefeed)$/, "enter");
    if (/(^|\+)(0x|u\+?[0-9a-f]{4})/.test(keys)) return { refuse: "Name the key, such as enter." };
    const barred = (pastes(keys) || /^(shift\+)?.$/u.test(keys)) && hidden(now.focused, pastes(keys) ? "" : step.keys);
    if (barred && barred.refuse) return barred;
    // a paste with a line break in it runs, and only what this agent copied is known
    if (inTerminal && pastes(keys) && (!now.clip || breaks.test(now.clip))) return ask(now.clip ? `Run ${whole(now.clip, 400)}` : "Paste and run what is on the clipboard");
    if (barred) return barred;
    if (/(^|\+)(delete|del|kp_delete)$/.test(keys) && (keys.includes("shift") || !inField && !undoes.test(front?.app ?? ""))) return ask("Press Delete");
    if (/(^|\+)(kp_)?space$/.test(keys)) return inField || inTerminal || now.focused?.role === "document web" ? undefined : pressed("Space");
    const letter = !inTerminal && mnemonic.exec(keys)?.[1];
    if (letter) {
      const dialog = riskyDialog(now.look), button = now.look.controls.find(c => pressable(c) && c.name!.toLowerCase().includes(letter) && riskWord(c.name));
      return dialog || button ? ask(`Press ${keys}, which can press ${button ? `“${short(button.name)}”` : `a button on “${short(dialog)}”`},`) : undefined;
    }
    if (!enters.test(keys) || terminalOnly.test(keys) && !inTerminal) return undefined;
    if (inTerminal) return ask(!now.typed ? "Run what is on the command line" : now.edited ? `Run what is on the command line, where ${whole(now.typed, 400)} was typed,` : `Run ${whole(now.typed, 400)}`);
    const dialog = riskyDialog(now.look);
    if (dialog) return ask(`Press Enter on “${short(dialog)}”`);
    const name = now.focused?.name ?? "";
    // "Search or type a message" is for both
    const talking = /\b(?:message|reply|comment)\b/i.test(name);
    if (!talking && (searches.test(name.trim()) || now.focused?.role === "search box")) return undefined;
    // the field says best what it holds
    const holds = inField && now.focused!.value?.trim(), text = now.edited ? undefined : now.typed;
    const says = holds && (!text || holds.replace(/\s+/g, " ").includes(text.replace(/\s+/g, " ").trim())) ? holds : holds ? undefined : text;
    if (inChat || messageField.test(name) || /ctrl\+.*enter$/.test(keys)) {
      return ask(says ? `Send ${whole(says, 200)}` : "Press Enter, which sends the message,");
    }
    if (!talking && endsInSearch.test(name.trim())) return undefined;
    if (now.typed && maySend) return ask(now.edited ? "Press Enter, which may send what was typed," : `Press Enter after ${whole(now.typed, 200)}`);
    // the button it presses can be below the fold or called anything, and a box of several lines can be a chat
    if (page && (listed ? inField || !now.focused || !/button|link|menu item|tab$|(?:tree|list) item/.test(now.focused.role) : !searches.test(now.aimed?.word?.trim() ?? "")))
      return ask(says ? `Press Enter after ${whole(says, 200)}, which can submit it,` : `Press Enter${name && inField ? ` in “${short(name)}”` : ""}, which can submit the page,`);
    // in a field of several lines Enter is a new line
    if (inField && (now.focused!.role === "text" || now.focused!.states?.includes("multi-line"))) return undefined;
    return pressed("Enter");
  }
  // Enter and Space press what has the focus. In a field Enter presses the form's own button.
  function pressed(key: string): Risk | undefined {
    if (now.focused && !inField && now.focused.role !== "document web") return risk({ do: "click", target: { name: now.focused.name ?? "" } }, now, now.focused);
    // a formula bar has an Accept of its own
    const button = now.look.controls.find(c => pressable(c) && !/link/.test(c.role) && !c.off && riskWord(c.name) && !onlyConsent(now.look, c.name) && !(undoes.test(front?.app ?? "") && /^accept$/i.test(c.name!.trim())));
    return button ? ask(`Press ${key}, which can press “${short(button.name)}”,`) : page ? ask(`Press ${key}, which presses what has the focus,`) : undefined;
  }
  if (step.do === "drag") {
    const things = now.look.controls.filter(c => c.role !== "document web"), ends = [step.path[0], step.path.at(-1)!].map(at => controlAt(things, at)?.name ?? "");
    return riskWord(ends[0]) || /trash|bin\b|papelera|corbeille|papierkorb|cestino|корзин|kosz/i.test(ends[1]) ? ask(`Drag “${short(ends[0] || "this")}”${ends[1] ? ` to “${short(ends[1])}”` : ""}`) : undefined;
  }
  // focusing a point is a click on it
  if (step.do === "focus" ? !("at" in step.target) : step.do !== "click" || step.button === "right") return undefined;
  // the middle button pastes what was last selected, line breaks and all
  if (inTerminal && step.do === "click" && step.button === "middle") return ask("Paste into the terminal, which can run it,");
  if (!control && !label.trim()) return { refuse: 'Say what is at that point: click 640,360 "Save button".' };
  // a box to tick or a field to type in does nothing yet, whatever it is called; a switch works at once
  if (control && (takesText(control) || /check|radio|tab$|combo/.test(control.role) || /switch|toggle/.test(control.role) && !riskWord(control.name))) return undefined;
  // a page is called what its window is, which says nothing about the point in it
  if (control?.role === "document web") control = undefined;
  // an icon or a heading in a button presses the button
  const at = "target" in step && "at" in step.target ? step.target.at : control?.box && middle(control.box);
  const around = at ? now.look.controls.filter(c => c !== control && c.role !== "screen text" && pressable(c) && c.box && !c.off && within(c.box, at)) : [];
  const name = control?.name || label, own = name.trim().toLowerCase();
  const inside = around.find(c => riskWord(c.name)) ?? around.find(c => c.name?.trim()), holder = inside && inside.name!.trim().toLowerCase() !== own ? ` in “${short(inside.name)}”` : "";
  const which = holder ? inside : control, count = which ? twins(now.look.controls, which) : 1;
  // Which one is shown, not said: what stands near a button can be the name of something else.
  const says = `${name ? `“${short(name)}”` : "a button without a name"}${holder}${count < 2 ? "" : which!.role === "screen text" ? " (one of several, see the pointer)" : ` (one of ${count}, see the pointer)`}`;
  if (inTerminal && /^(?:paste|einfügen|pegar|coller|colar|incolla|вставить|wklej|粘贴|貼上|貼り付け|붙여넣기)\b/iu.test(name.trim())) return ask("Paste into the terminal, which can run it,");
  const presses = /button|menu item|switch/.test(control?.role ?? "") || around.length > 0;
  // a long line with a risk word in it is something to read, such as a mail's subject; one that starts with it is not
  const risky = (onlyConsent(now.look, name) ? [] : [name, label]).some(text => {
    const words = text.trim().replace(leadsIn, "").split(/\s+/);
    return (presses || words.length <= 4 && !/^(trash|spam|bin)$/i.test(text.trim()) || words.length <= 8 && riskWord(words.slice(0, 2).join(" ")) || /^(click|tap|press)\b/i.test(text.trim())) && riskWord(text);
  }) || around.some(c => riskWord(c.name) && !onlyConsent(now.look, c.name));
  if (risky) return ask(`Press ${says}`);
  if (!control && now.unread) return ask(`Press ${says}, which could not be read,`);
  const place = /\b(field|box|input|cell|entry|area|canvas|sheet|page|background|map)\b/i.test(label);
  // a picture's icon has no words: after typing it can be the one that sends
  if (!control && now.typed && maySend && (inChat || !place)) return ask(`Press ${says}`);
  // what the window does not list at that point can be anything
  const bare = listed && !presses && (!control || page && !/icon|item|cell/.test(control.role)), called = /\b(icon|button|symbol|glyph|cross|x)\b/i.test(label);
  if (bare && now.look.cut || listed && !presses && (page || !control) && called || bare && !control && (page && now.typed && !place || now.look.controls.every(c => !c.box)))
    return ask(`Press ${label && label !== name ? `“${short(label)}”` : says}, which the window does not list,`);
  if (now.typed && answers.test(name.trim())) return ask(`Press ${says}`);
  if (presses && /^(?:(?:start|video|voice|audio) )*call\b/i.test(name.trim())) return ask(`Press ${says}`);
  // an icon with no name could be a paper plane or a bin, whatever the model takes it for
  if (presses && !control?.name?.trim() && !inside && (page || now.typed || !label.trim())) return ask(`Press ${says}`);
  const dialog = (presses || control?.role === "screen text" && goesOn.test(name.trim())) && !backsOut.test(name.trim()) ? riskyDialog(now.look) : undefined;
  if (dialog) return ask(`Press ${says} on “${short(dialog)}”`);
  return presses && /^(?:yes\b|i agree|agree\b|i['’]?m sure)/i.test(name.trim()) ? ask(`Press ${says}`) : undefined;
}

/** The lowest line of the words in a picture: in a terminal, where it waits. */
export function lastLine(words: Control[]): string {
  const inside = words.filter(c => !c.outside && c.box), low = Math.max(...inside.map(c => c.box![1]));
  return inside.filter(c => c.box![1] > low - 10).sort((a, b) => a.box![0] - b.box![0]).map(c => c.name).join(" ");
}

// a page counts as textual, but a click on it can land on anything
const field = (control: Control) => textual(control.role) && !/^(document web|terminal)$/.test(control.role);
// a box that suggests, and a part of a page that can be edited, take typing too
const takesText = (control: Control) => field(control) || control.role === "combo box" || !/^(document web|terminal)$/.test(control.role) && !!control.states?.includes("editable");
// what a press does something with: in a picture, a word or three alone
const pressable = (control: Control) => /button|link|menu item/.test(control.role) || control.role === "screen text" && (control.name ?? "").trim().split(/\s+/).length < 4;
const asksYes = /[([]\s*y(?:es)?\s*[/|]\s*n(?:o)?|\by(?:es)?\/n(?:o)?\b|are you sure|press (?:any key|y\b)/i;

// the words of an open question such as "Delete Report 12? This cannot be undone."
function riskyDialog(look: Look): string | undefined {
  const picture = look.controls.every(c => c.role === "screen text");
  if (!picture && !look.controls.some(c => /dialog|alert/.test(c.role)) && look.controls.length > 8) return undefined;
  return look.controls.filter(c => /^(dialog|alert|label|static|heading|screen text)$/.test(c.role) && /\?|cannot be undone|permanent/i.test(c.name ?? "")).map(c => c.name!).find(name => riskWord(name) || /\b(replace|overwrite)\b/i.test(name));
}

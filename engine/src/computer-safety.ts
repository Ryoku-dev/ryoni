// The rules that hold whatever the model thinks: the press that sends, pays,
// deletes or signs in is the owner's own. The agent stops before it, and a step
// it cannot tell apart from one counts as one.
// The word lists and the way lookalike letters are read come from freefall
// (MIT, see desktop/licenses/freefall-MIT.txt), cut to what a button says.
import type { VisionPress } from "../../desktop/src/vision-api";
import { controlAt, textual, type Control, type Look, type Point, type Step } from "./computer-steps";
import { otherNames } from "./computer-words";

// Verbs as buttons use them. Past participles name folders ("Sent", "Deleted"), not actions.
const risky = new RegExp(String.raw`(?<![\p{L}\p{N}])(send(?:ing)?|submit|publish|post|tweet|delete|deleting|remove|erase|wipe|trash|discard|permanently|destroy|terminate|purge|kill|drop (?:the )?(?:table|database|schema|index|column|collection)|(?:end|stop) (?:process|task)|force[ -]?(?:quit|stop|push|off)|` +
  String.raw`deploy|go live|paper ?plane|verify|activate|request to (?:book|join)|stop (?:my |the |this )?subscription|sign (?:transaction|message|document|contract|the)|push (?:to|changes|commits?|origin)|roll ?back|revert|shut ?down|power off|reboot|restart|stop (?:instance|server|container|service)|execute|run (?:query|sql)|notify|e-?mail (?:the |this |an? )?(?:invoice|receipt|customer|client)|unfriend|unfollow|unmatch|close (?:the |this )?(?:issue|ticket|case|pull request)|make public|` +
  String.raw`refund(?!s? polic)|charge (?:the |this |a )?(?:card|customer|client|account)|void (?:the |this )?(?:invoice|payment|order|transaction)|release (?:the )?(?:funds?|payment)|mark (?:it |this )?as paid|(?:make|remove) .{1,40} (?:admin|owner|moderator)|cash ?out|pre-?order|make (?:an )?offer|(?:turn|hand) in|downgrade|end (?:my |the |your )?(?:subscription|membership|trial)|unpublish|broadcast|deposit|top[ -]?up|renew|invest|bid(?: now)?|rent now|start (?:my |your |a |the )?(?:free )?trial|apply (?:now|for)|enrol|enroll|request (?:a )?ride|(?:enable|turn on) auto-?(?:pay|renew(?:al)?)|(?:complete|finish|finali[sz]e) (?:the |my |your )?(?:booking|reservation|registration|order|purchase|payment|checkout|sign[ -]?up)|` +
  String.raw`uninstall|format (?:disk|drive|volume|partition)|factory reset|move to (?:the )?(?:trash|bin|recycle bin|wastebasket)|empty (?:the )?(?:trash|bin|recycle bin|wastebasket)|clear (?:all|history|data)|revoke|buy|purchase|pay|payment|checkout|check out|(?:place|submit|confirm)(?: an| the| your| my| this)? order|order now|book (?:now|this|it|a|your|the) ?|reserve|place bid|upgrade|transfer|donate|subscribe|unsubscribe|confirm|authori[sz]e|approve|(?:always )?allow|accept|repost|retweet|share now|sell|withdraw|complete (?:the |my |your )?(?:order|purchase|payment)|(?:confirm|squash and|rebase and) merge|merge pull request|(?:finish and|sign and) (?:sign|send)|` +
  String.raw`invite|sign[ -]?(?:in|up)|(?:log|sign)[ -]?out|log[ -]?in|register|deactivate|reset(?! (?:zoom|view|filters?|layout|size))|schedule (?:send|message|post|e-?mail)|authenticate|unlock|create (?:an |my |your )?account|continue (?:with|as) [\p{L}\p{N}]+|leave (?:group|channel|server|meeting)|close (?:my |the |your |this )?account|(?:do not|don['’]?t|without) sav(?:e|ing)|(?:close|quit|exit|leave|continue|proceed|cancel) anyway|lose (?:my |the |your |all )?changes|yes,? cancel|(?:continue|proceed) (?:to|with) cancel\p{L}*|finish cancel\p{L}*|end now|place (?:a |my |your |the )?bet|order again|reorder|redeem|(?:accept|decline) (?:the |this )?invitation|unsend|recall (?:the |this )?(?:message|e?-?mail)|cancel (?:my |the |your )?(?:subscription|membership|plan|account|order|booking|reservation|appointment|trip|ride|ticket|flight)|opt[ -]?out|claim (?:your |my |the |this )?(?:prize|reward|gift|bonus)|(?:block|ban|report) (?:this |the )?(?:user|person|account|contact|member|sender|number)|` +
  "aceptar|akzeptieren|annehmen|valider|réserver|reservar|buchen|prenota|принять|confirmar|envía|enviar|envia|mandar|borrar|eliminar|comprar|pagar|publicar|transferir|suprimir|realizar pedido|iniciar sesión|cancelar (?:la )?suscripción|suscribirse|" +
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
const riskyWhole = /^(book|bet|spin|tip|hire|swap|stake|all[ -]in|order|merge|sign|schedule|share now|join (?:the )?(?:call|meeting)|clear|vote|report|(?:block|ban|kick)(?: (?!quote|diagram|style|size|type|view|editor|level).+)?)$/iu;
// On a page this alone tells other people something; the second kind ends a form that was filled in.
const tells = /^(?:like|thank|dislike|favou?rite|follow|join|connect|rsvp|attend|going|interested|count me in|i['’]?m in|upvote|downvote|endorse|claim|redeem|maybe|decline)$/iu;
// in any app these end what was there, or reach someone
const destroys = /^(?!.*\.\.\.$)(?:overwrite(?: [^…]+(?:\.\w+)?)?|replace(?: (?:all|file|it))?|empty(?: .+)?|push|burn(?: [^…]+)?|(?:download (?:&&?|and) )?write|write (?:image|iso|disc|changes|to [^…]+)|(?:start )?(?:flashing|restoring|writing|burning)|restore disk image|(?:create |new )?partition table|rebase|close position|swap|stake|[^…]+ (?:up )?for sale|exchange [^…]+|resend|(?:stop|end) stream(?:ing)?|(?:quick|direct) print|start (?:the )?uploads?|flatten (?:all|positions?)|(?:cancel|close) all (?:open )?(?:orders|positions|trades)|install now|(?:update|upgrade) all|restore (?:all |the )?defaults?|format|flash(?! ?card)(?: [^…]+)?|partition|write|(?:start )?clon(?:e|ing)|follow|boost|toot|join|add (?:friend|contact)|dial|hang up|end call|install)!?$/iu;
// the same as a line of a menu; three dots mean that a question follows
const reaches = /^(?!.*\.\.\.$)(?:(?:start|begin|go) (?:streaming|broadcasting|sharing|live)|commit (?:and|&) (?:push|sync)|sync(?: (?:now|changes))?|(?:start )?synchroni[sz](?:e|ation)|blank (?:disc|cd|dvd)|upload(?: [^…]+)?|share(?: [^…]+)?|print(?! preview)(?: [^…]+)?|run(?: [^…]+)?|debug(?: [^…]+)?|(?:start|run) debugging|(?:re)?build(?: [^…]+)?|compile(?: [^…]+)?|execute(?: [^…]+)?|close channel|restore|forget(?: [^…]+)?|clean(?: ?up| all)?(?: [^…]+)?|free up [^…]+|flush [^…]+|clear (?:[^…]+ )?(?:history|log|list|cache|cookies|searches|conversation|chat|messages|queue|database)|overwrite (?:the )?(?:existing )?files?|format (?:the |this |a )?(?:storage [^…]+|disk|drive|volume|card|partition|stick)|restore (?:this |the |from |a )?(?:backup|snapshot)[^…]*|grant access|install (?:the )?(?:system )?updates?|run (?:in (?:a )?terminal|executable|as root|anyway)|shred(?: [^…]+)?|sweep(?: [^…]+)?|prune(?: [^…]+)?|apply all operations|leave(?! full)(?: [^…]+)?|exit (?:group|chat|room|team|channel|server)|end (?:meeting|call|session|for everyone)(?: [^…]+)?|answer|run as (?:a )?program|report [^…]+|turn off|redact(?: [^…]+)?|expunge|bounce|redirect|truncate(?: [^…]+)?|drop(?! ?(?:shadow|cap|down))(?: [^…]+)?|(?:paste|einfügen|pegar|coller|colar|incolla|вставить|wklej) ?(?:and|&|und|y|et|e|и|i) ?\S+)$/iu;
// what a page draws as a button from a piece of text
const calls = /^(?:(?:i )?agree|accept|done|finish|list (?:it|now|this|items?)(?: now)?|(?:get|start|join|try|claim|grab|become|unlock|continue|yes)(?: \S+){0,3})$/iu;
// a link is mostly read by where it leads; these end something wherever they stand
const cuts = /^(?:yes\b,?|make .{1,60} public|mark .{1,60} as (?:spam|junk|completed?|done|sold|paid|shipped)|(?:un)?approve|finish(?= \S)|leave (?:this |the )?(?:shared )?folder|e-?mail (?:me|us)|deliver|place (?:an? |the |my |your )?(?:order|bid|bet|trade|offer)|fund|flag$|deny$|reject$|join group|stop receiving|opt (?:me )?(?:out|in)|void|release|end (?:the |this |my )?(?:plan|membership|trial|contract|rental|trip|ride|stay)|(?:it|this|that) (?:was|is)(?:n['’]t| not)? me|build now|suspend|sign (?:the |this )?petition|end (?:the |this |my )?(?:listing|auction|sale)|mark (?:it |this )?as (?:sold|paid|shipped)|rate \d|leave (?:this |the )?(?:group|server|team|organi[sz]ation|channel|community|chat|room)|unlink|disconnect|revoke|disable|deactivate|turn off|end (?:all )?sessions?|report|forget|overwrite|replace|restore|empty|wipe|clear|remove|reset|drop|truncate|trash|i agree|one-click|resend|request access|add (?:friend|contact)|(?:quick|easy)[ -]apply|leave$|cancel(?! ?(?:and|&) (?:go|return)) \S+|grant access|make (?:an? )?(?:admin|owner|moderator))(?: \S+){0,4}$/iu;
// the same as the other big languages say it, wherever the verb stands: "Buchung stornieren", "取消订单"
const cutsMore = /^(?!.*\?$)(?=(?:\S+\s+){0,5}\S+\s*$)(?:.*(?<!\p{L})(?:stornieren|absagen|zusagen|kündigen|beenden|abbestellen|widerrufen|annuler|résilier|cancelar|anular|rescindir|annulla|annullare|disdire|disdici|отменить|отказаться|расторгнуть|вернуть|annuleren|opzeggen|anuluj|zrezygnuj|avboka|säg upp|iptal et|iptali)(?!\p{L}).*|.*(?:^发\s?(?:表|帖|布)(?:评论|回复|帖子|主题)?$|^(?:回\s?帖|打\s?赏|充\s?值|续\s?费|开通(?:会员)?|決済(?:する)?|振込|入札(?:する)?|応募(?:する)?|登録する|(?:댓글 ?)?등록|이체(?:하기)?|발행)$|取消(?=.)|退款|退货|退貨|退订|确认收货|確認收貨|キャンセル(?=.)|(?<=.)キャンセル|解約|退会|返品|返金|(?<=.)취소|해지|환불|반품|탈퇴|إلغاء(?=.)|रद्द).*)$/iu;
// on the button of a form that was filled in, or in a dialog over it: a trade, a listing
const finishes = /^(?:list|up|down|high|low|short|higher|lower|(?:contact|support|help|join|watch|listen|read|play|learn|discover|explore|load)(?! more).*|(?!not ).*\bnow|(?:see|view|show|get)(?: \S+){0,3} (?:results?|price|quote|report|matches|offers?|rates?|options)|(?:see|check|find out|view|show) if (?:i|you|we)\b.*|results|edit (?:the |this |your |my )?(?:comment|reply|message|post|review|answer|question|product|item|user|event|page|profile|listing|order|article|topic)|add (?!.*\b(?:adult|child|infant|guest|room|passenger|night|another|more|rows?|columns?|photos?|images?|pictures?|files?|attachments?|emojis?|links?|text|to)\b).+)$/iu;
const ends = /^(?:agree|finish|complete|done|create|start|get started|let['’]?s go|go)$/iu;
// A cookie banner's own button. Stopping at each teaches people to press without reading. A bare Accept or Allow can be a contract or an app's access.
const consent = /^(?:accept|allow|reject|decline)(?: and (?:close|continue))? (?:all(?: (?:the )?cookies)?|(?:the )?cookies|(?:all )?optional cookies)$|^(?:alle(?: cookies)? akzeptieren|tout accepter|accepter tout|aceptar tod[oa]s?(?: las cookies)?|accetta tutt[io]|aceitar tud[oa]s?|alles accepteren|принять вс[её])$/iu;
const destroying = (name: string) => destroys.test(name) || acting.test(name) || abroad(name), reaching = (name: string) => reaches.test(name) || acting.test(name) || abroad(name);
// The words of a picture are its buttons too. "Format" alone is the title of a menu.
// a git push from a menu or the palette of an editor: "Git: Push (Force)", "Sync Changes 2↑"
const pushes = (control: Pick<Control, "role"> | undefined, name: string) => /^git: ?(?:commit .*)?(?:push|sync|force)/i.test(name) || /button|menu item|screen text/.test(control?.role ?? "") && /^(?:git )?(?:commit (?:and|&) )?(?:push(?! (?:notif|up|to talk))|sync changes)(?![\p{L}])/iu.test(name);
const ending = (control: Pick<Control, "role"> | undefined, name: string) => /button/.test(control?.role ?? "") && destroying(name) || /menu item/.test(control?.role ?? "") && !/^(?:format|partition|replace|clone|install)$/i.test(name) && destroying(name) || control?.role === "screen text" && !/^format$/i.test(name) && destroying(name);
const onlyConsent = (look: Look, name = "") => consent.test(name.trim()) && look.controls.some(c => c.role !== "link" && /cookie/i.test(c.name ?? "") && !/cookies? (?:policy|settings|preferences|notice|statement)$/i.test(c.name!.trim()));
// what stands before the verb in a link such as "I want to delete my account"
const leadsIn = /^(?:(?:yes|no|please|just),? )*(?:(?:i (?:want|wish|would like)|i['’]d like|click(?: here)?|press|tap|proceed|continue|go ahead) (?:to|and|with) )?/i;
const riskyPlain = /أرسل|ارسل|إرسال|ارسال|احذف|حذف|دفع|شراء|نشر|تسجيل الدخول|भेज|हटा|डिलीट|खरीद|भुगतान|发送|删除|购买|付款|支付|发布|转账|提交|登录|退订|下单|清空回收站|發送|刪除|購買|轉帳|送信|削除|購入|支払|投稿|送金|提出|ログイン|同意する|予約|申し込|注文する|注文を確定|보내기|전송|삭제|구매|결제|게시|송금|제출|로그인|주문|שלח|מחק|מחיק|הסר|קנה|שלם|פרסם|התחבר|אישור|ส่ง|ลบ|ซื้อ|ชำระ|จ่าย|โพสต์|เข้าสู่ระบบ|ยืนยัน|สั่งซื้อ/u;
// the same verbs as GTK and KDE apps say them in more languages
const riskyMore = /(?<![\p{L}\p{N}])(?:выдаліць|изтрий|изтриване|премахване|премахни|отхвърляне|изпращане|изпрати|izbriši|obriši|ukloni|odbaci|pošalji|deinstaliraj|prijava|ištrinti|pašalinti|šalinti|išimti|išmesti|siųsti|odstrániť|zmazať|vymazať|zahodiť|odoslať|prihlásiť|odstrani|zavrzi|pošlji|вилучити|відкинути|стерти|обриши|уклони|одбаци|пошаљи|избриши|отстрани|suprimeix|descarta|esborra|kustuta|eemalda|hülga|saada|dzēst|noņemt|izņemt|izmest|ezabatu|kendu|baztertu|bidali|eyða|fjarlægja|henda|fshi|fshije|padam|buang|singkirkan|zahodit|odebrat|vymazat|poslat|forkast|avinstaller|logg på|verwerfen|deinstallieren|απόρριψη|αφαίρεση|κατάργηση|σβήσιμο|απεγκατάσταση|quitar|descartar|desinstalar|retirar|hylkää|abandonner|retirer|enlever|désinstaller|rimuovi|scarta|disinstalla|eldobás|elküldés|weggooien|verwerpen|deïnstalleren|porzuć|odrzuć|odinstaluj|deletar|elimină|înlătură|renunță|abandonează|отбросить|släng|förkasta|avinstallera|oturum aç|gỡ bỏ|gỡ cài đặt|gởi|hủy thay đổi|no desis els canvis|inicia sessió|kassér|törlése|eldobása|abaikan|usuwanie|usunięcie|ștergere|удаление|отказаться|забыть изменения|odstránenie|брисање|sudda|yok say|gözden çıkar)(?![\p{L}\p{N}])|أزل|إزالة|احذِف|محو|破棄|消去|除去|サインイン|버리기|제거|지우기|移除|卸载|解除安裝|丢弃|捨棄|放弃|放棄|擦除|抹除|傳送|送出|登入|מחיקה|השלך|برداشتن|پاک|دور انداختن|ละทิ้ง|เอาออก|წაშლა|მოცილება|გაგზავნა|ջնջել|հեռացնել|मिटा|हटवा|মুছ|মোছ|বর্জনার? ?(?:বাক্সে?)? ?(?:সর|স্থান|ফাঁ|খালি)|ট্র্যাশে? (?:সর|খালি)|அழி|நீக்கு|تجاهل|انبذ|أزِل|למחוק|התעלמות|रद्दी|कू[डड़]|त्याग|छोड़|निकाल/iu;
// ending an account's session or a subscription, closing without saving, starting the computer again
const parts = /(?<![\p{L}\p{N}])(?:nicht speichern|ohne (?:zu )?speichern|ne pas enregistrer|sans enregistrer|no guardar|sin guardar|non salvare|senza salvare|não (?:salvar|guardar)|sem (?:salvar|guardar)|не сохранять|без сохранения|не зберігати|niet opslaan|zonder (?:op te slaan|opslaan)|nie zapisuj|bez zapisywania|spara inte|utan att spara|gem ikke|uden at gemme|ikke lagre|uten å lagre|neukládat|bez uložení|ne mentse|mentés nélkül|kaydetme|kaydetmeden|älä tallenna|nu salva|không lưu|jangan simpan|neu ?starten|redémarrer|reiniciar|riavvia|перезагрузить|opnieuw (?:op)?starten|uruchom ponownie|starta om|yeniden başlat|herunterfahren|ausschalten|éteindre|apagar|spegni|arresta|desligar|выключить|afsluiten en|wyłącz|stäng av|abmelden|ausloggen|kündigen|résilier|(?:se )?déconnecter|déconnexion|darse de baja|cerrar sesión|cancelar (?:la )?suscripción|disiscriviti|disconnetti|terminar sessão|cancelar (?:a )?(?:assinatura|subscrição)|выйти|отменить подписку|wyloguj|anuluj subskrypcję|uitloggen|afmelden|opzeggen|logga ut|säg upp|log ud|logg ut|opsig|odhlásit|kirjaudu ulos|kijelentkezés|çıkış yap|aboneliği iptal)(?![\p{L}\p{N}])|取消订阅|取消訂閱|退出登录|登出|注销|ログアウト|サインアウト|解約|退会|구독 취소|로그아웃|탈퇴|不保存|不儲存|别保存|保存しない|保存せず|저장 ?안|저장하지|重启|重新啟動|重新启动|再起動|다시 시작|关机|關機|シャットダウン|시스템 종료/iu;
// Replace, overwrite, format, empty, install, print, share, call, upload, restore, block, leave and go live, when a button says little else
const acting = /^(?!.*\.\.\.$)(?:(?:die |den |das |le |la |les |el |los |il |o |a |de |het )?(?:[^\s…]+ ){0,2})?(?:(?:alle[s]? )?ersetzen|überschreiben|formatieren|übertragen|leeren|installieren|drucken|teilen|freigeben|anrufen|hochladen|wiederherstellen|blockieren|verlassen|bestellung abschließen|stream starten|remplacer|écraser|formater|transférer|vider|installer|imprimer|partager|appeler|téléverser|restaurer|bloquer|quitter le groupe|passer (?:la )?commande|démarrer le (?:stream|streaming)|reemplazar|sobrescribir|formatear|vaciar|instalar|imprimir|compartir|llamar|subir|restaurar|bloquear|salir del grupo|finalizar (?:el )?pedido|iniciar (?:la )?transmisión|sostituisci|sovrascrivi|formatta|trasferisci|svuota|installa|stampa|condividi|chiama|carica|ripristina|blocca|abbandona|avvia (?:la )?diretta|substituir|sobrescrever|formatar|esvaziar|compartilhar|partilhar|ligar|sair do grupo|vervangen|overschrijven|formatteren|legen|installeren|afdrukken|delen|bellen|uploaden|herstellen|blokkeren|заменить|перезаписать|форматировать|передать|очистить|установить|печать|поделиться|позвонить|загрузить|восстановить|заблокировать|покинуть|начать трансляцию|zastąp|nadpisz|formatuj|opróżnij|zainstaluj|drukuj|udostępnij|zadzwoń|prześlij|przywróć|zablokuj|ersätt|skriv över|formatera|töm|installera|skriv ut|dela|ring|återställ|blockera|erstat|overskriv|nahradit|přepsat|csere|felülírás|değiştir|üzerine yaz|замінити|înlocuiește|thay thế|ganti|timpa)(?: (?:alle[s]?|tout|todo|tutto|tudo|всё|все|die |den |das |le |la |les |el |los |il |o |a |de |het )?[^\s…]*){0,2}!?$|^(?:全部)?(?:替换|取代|覆盖|覆蓋|格式化|清空|安装|安裝|打印|列印|分享|共享|呼叫|上传|上傳|恢复|還原|屏蔽|封鎖|退出群|离开|開始直播|开始直播|置き換え|上書き|フォーマット|空にする|インストール|印刷|共有|発信|アップロード|復元|ブロック|退出|配信開始|바꾸기|덮어쓰기|포맷|비우기|설치|인쇄|공유|통화|업로드|복원|차단|나가기|방송 시작)[^…]{0,6}$/iu;
// a bin, wherever something is put in it or it is emptied
const bins = /(?<![\p{L}\p{N}])(?:trash|wastebin|wastebasket|recycle bin|rubbish bin|deleted items|papierkorb|papirkur[vg]|papirkorg|papperskorg|prullenbak|corbeille|papelera|papeleira|lixeira|lixo|paperera|cestin\p{L}?|coșul de gunoi|gunoi|kosz|koš\p{L}{0,2}(?!\p{L})|kôš\p{L}{0,2}|smeć|smeti(?!\p{L})|roskakor|prügikast|šiukšlin|atkritn|miskast|zakarrontzi|kuk[aá](?:ba|t)?(?!\p{L})|sampah|rusl|çöp|корзин|кошче|смітник|сметніц|смеће|απορρ?[ιί]μ|thùng rác|đổ rác)|مهملات|زباله|אשפה|ごみ箱|ゴミ箱|휴지통|ถังขยะ|เทขยะ|回收|垃圾/iu;
// finishes something the owner typed; on its own it only opens a draft
const answers = /^(reply|comment|share|forward|answer|responder|comentar|répondre|commenter|antworten|kommentieren|rispondi|ответить|回复|评论|返信|コメント|답장|댓글)$/iu;
// with nothing written yet it opens the draft
const opensReply = /^(?:reply(?: (?:to )?all)?|antworten|répondre|responder|rispondi|ответить|回复|返信|답장)$/iu;
const backsOut = /^(cancel|no|not now|keep\b.*|close|back|dismiss|never mind|cancelar|cerrar|annuler|fermer|non|abbrechen|schließen|nein|fechar|não|annulla|chiudi|отмена|закрыть|нет|anuluj|إلغاء|إغلاق|रद्द करें|取消|关闭|關閉|否|キャンセル|閉じる|いいえ|취소|닫기|아니요)$/iu;
// Delete there clears a cell or a shape, and ctrl+z brings it back
const undoes = /libreoffice|soffice|onlyoffice|gnumeric|inkscape|krita|gimp/i;
const cancels = /^(?:cancel|cancelar|annuler|abbrechen|annulla|отмена|anuluj|annuleren|avbryt|annuller|zrušit|iptal|إلغاء|रद्द करें|取消|キャンセル|취소)$/iu;
/** A question, or a title, that has the button's own word in it: "Close your account?" [Close] */
const ownWord = (text = "", word: string, title: boolean) => { if (text.length > 160) return false; const read = text.trim().toLowerCase(), own = word.toLowerCase(), at = read.indexOf(own); return at >= 0 && read !== own && !/\p{L}/u.test((read[at - 1] ?? "") + (/\p{Script=Han}|\p{Script=Hangul}|\p{Script=Katakana}/u.test(own) ? "" : read[at + own.length] ?? "")) && (/[?？؟]/.test(read) || title && at === 0); };
// where only a picture shows it, what it answers is not known
const agrees = /^(?:ok|okay|yes|confirm|ja|oui|sí|si|sì|sim|да|tak|确定|是|はい|확인|예)(?![\p{L}\p{N}])/iu;
const goesOn = /^(ok|okay|yes|continue|proceed|apply|weiter|ja|sí|si|oui|sim|да|确定|是|はい|확인|예)$/iu;
// What a button of a page may say for the agent to press it. No list of dangerous words has them all, in every
// language, so any name that is not surely harmless is the owner's.
const harmless = new Set(("search find filter filters sort next previous prev back menu more less show hide open view preview edit copy cut paste undo redo bold italic underline strikethrough heading font size " +
  "color colour text highlight align left right center centre justify list bulleted numbered bullet indent outdent link image picture photo photos file files folder attach attachment attachments browse choose select selection all none deselect insert " +
  "table chart row column cell zoom in out fit full screen fullscreen play mute unmute volume settings options preferences help info about details learn read expand collapse new tab page first last home top bottom up down refresh reload compose inbox messages results rename painter export download " +
  "calendar date time today day month year pick emoji sticker gif format formatting password to cart basket bag wishlist favourites favorites increase decrease quantity plus minus map language sidebar navigation panel window item items the a an my your this it not now later got " +
  "opens load note notes pdf csv docx xlsx png jpg mp3 mp4 adult adults child children infant infants room rooms guest guests night nights economy departure arrival january later " +
  "red blue green black white grey gray yellow orange purple pink brown beige navy gold silver light dark mode theme size sizes small medium large xs s m l xl xxl xxxl one regular tall short slim width length inch cm mm kg eu uk us " +
  "reviews rating ratings specification specifications specs description overview summary details shipping returns delivery stock price prices newest oldest popular relevance relevant trending latest recent featured related similar recommended rated best lowest highest high low " +
  "video videos music song songs audio track tracks album playlist queue shuffle repeat rewind forward backward speed quality captions subtitles transcript theater theatre miniplayer picture-in-picture seconds loop lyrics gallery slideshow slide slides thumbnail carousel " +
  "comments replies thread threads channel channels profile user avatar notifications activity feed home explore discover library history bookmarks bookmark collection collections categories category topics topic tags tag label labels list grid board timeline chart graph " +
  "grid layout compact comfortable tree code raw blame diff files commits branches wiki insights docs documentation examples example faq support contact about privacy terms cookie cookies policy manage customize customise configure advanced basic general appearance " +
  "header footer drawer popup dialog modal tooltip overlay banner widget sheet sheets formula function functions freeze wrap unmerge borders border fill underline superscript subscript clear-formatting insert page break spacing line paragraph style styles normal title subtitle quote bullets checklist " +
  "from until between and or of for with by on off at as up all any other others some every both " +
  "suchen zurück schließen abbrechen anzeigen mehr öffnen rechercher suivant précédent retour fermer annuler afficher pesquisar zoeken szukaj sök søg haku hledat keresés căutare пошук بحث खोजें cari tìm kiếm ค้นหา αναζήτηση 搜尋 חיפוש plus ouvrir buscar siguiente anterior atrás volver cerrar cancelar ver mostrar más abrir cerca indietro chiudi annulla mostra altro apri " +
  "próximo voltar fechar mais далее назад закрыть отмена показать ещё открыть поиск 搜索 下一步 返回 关闭 取消 更多 打开 検索 次へ 戻る 閉じる キャンセル もっと見る 開く 검색 다음 이전 닫기 취소 더보기 열기").split(" "));
// A short name of a day or month can say something else: "Sat" sells in Turkish, "Do" and "Ara" (to call) act. It counts in a date only.
const dates = new Set<string>();
for (const language of ["en", "de", "fr", "es", "it", "pt", "nl", "sv", "da", "nb", "fi", "pl", "cs", "ru", "uk", "tr"]) for (const style of ["long", "short"] as const) for (let i = 0; i < 12; i++)
  for (const words of [{ weekday: style }, { month: style }, { month: style, day: "numeric" }] as const) for (const word of new Intl.DateTimeFormat(language, words).format("weekday" in words ? new Date(2024, 0, i + 1) : new Date(2024, i, 1)).toLowerCase().match(/[\p{L}\p{M}]+/gu) ?? []) { dates.add(word); if (word.length > 3) harmless.add(word); }
for (const word of ["am", "pm", "st", "nd", "rd", "th", "de", "of", "um", "uhr"]) { dates.add(word); harmless.add(word); }
// "Play track 47", "Show 12 results": the first word says it, whatever follows. To open or close a position is to trade.
const looksOnly = /^(?:(?:play|show|view|search|select|choose|pick|expand|collapse|see|hide|sort|filter|next|previous|jump to|learn|read|listen|watch|preview|zoom|scroll|go (?:to|back)|back to|more|size|colou?r|copy|switch to (?:the )?(?:dark|light|list|grid|desktop|mobile)|edit|open)(?![\p{L}\p{N}])|(?:apply|clear|reset) (?:all )?filters?$|(?:continue|keep) (?:shopping|reading|browsing|editing)$)/u;
// A search, which can say from what price: "Find flights from Boston to Rio from $668"
const finds = /^(?:find|explore) (?:(?:more|cheap|similar|other|nearby) )?(?:flights?|trains?|bus(?:es)?|hotels?|stays|cars?|stores?|shops?|places|products|results|jobs|recipes|restaurants|destinations)(?![\p{L}\p{N}])/u;
// These end or change something as soon as more is said than what is on the screen: "Cancel delivery", "Add members", "Pause subscription"
const onScreen = "(?: (?:the|this|your|my|an?|another|new))?";
const small = new RegExp(`^(?:(?:cancel|close|dismiss|toggle)(?:${onScreen} (?:tab|menu|dialog|window|panel|popup|pop-up|modal|sidebar|side panel|drawer|banner|preview|editor|search|filters?|details|sheet|player|gallery|image|navigation|toolbar|dropdown|notification|cookie banner|dark mode|light mode|theme|full ?screen|mute|captions|subtitles|grid|visibility|password visibility))?`
  + `|pause(?: (?:video|music|song|track|playback|audio|animation|slideshow|episode))?|skip(?: (?:intro|ads?|song|track|video|forward|back|backward|navigation|for now|this(?: (?:step|page|question))?|setup|tour|tutorial|to .{1,40}|\\d+ seconds))?|merge cells|exit (?:full ?screen|preview|search|theat(?:er|re) mode)|new (?:e-?)?(?:mail|message)|older|newer|inbox(?: \\d+ unread)?|(?:.{1,40} )?(?:choose|select) .{0,60}as (?:your )?(?:check-?(?:in|out)|start|end|departure|return) date(?:\\. it['’]s available\\.?)?|move (?:forward|backward) to switch to the (?:next|previous) month\\.?|(?:\\d{4}[年년] ?)?\\d{1,2}[月월] ?\\d{1,2}[日일](?: ?\\(?(?:星期.|周.|[月火水木金土日](?:曜日)?|[월화수목금토일](?:요일)?)\\)?)?|(?:increase|decrease) (?:value|quantity|number(?: of [a-z]+)?)|add (?:\\d+|one) (?:adult|child|infant|guest|room|passenger|night)s?|passengers|guests|travell?ers|b?cc|clear dates|review|save (?:as )?(?:a )?draft|save (?:for later|image|link)(?: as)?|draft saved|maybe later|no(?:,? thanks?(?: you)?)?|mark (?:all |all messages )?(?:as )?(?:un)?read|(?:.{1,40} )?search|google-suche`
  + `|add${onScreen} (?:link|image|picture|photo|file|attachment|rows?|columns?|table|chart|text|section|page|slide|item|line|label|tag|filter|emoji|bookmark|note|cell|sheet|tab|field|option|question|step|heading|list|shape|address|one)|add to (?:the |your |my )?(?:favou?rites|library|queue|playlist|bookmarks))$`, "u");
// what stands beside a field to fill in
const labels = /^(?:(?:your|full|first|last|middle|user|company|street|e-?mail|phone|mobile|postal|zip|billing|shipping) ?)*(?:name|e-?mail|address|phone(?: number)?|number|city|town|state|country|company|subject|title|username|code|description|notes?|date|time|age|gender)\s*[*:]?$/i;
const cartMore = /^(?:in den (?:waren|einkaufs)korb(?: legen)?|ajouter au panier|añadir (?:al carrito|a la cesta)|agregar al carrito|aggiungi al carrello|adicionar ao carrinho|in den einkaufswagen|in winkelwagen|dodaj do koszyka|(?:добавить )?в корзину|加入购物车|加入購物車|カートに入れる|장바구니(?:에)? 담기)$/iu;
const toCart = /^add (?:.{1,120} )?to (?:the |your |my )?(?:cart|basket|bag|wish ?list)(?:[\s·|–-]*[$€£¥₹]?[\d.,]+\s?[$€£¥₹]?)?$/u;
// unless more is said: "Close with comment", "Select the yearly plan"
const doesMore = /(?<![\p{L}\p{N}])(?:and|with|then|&|\+|positions?|trad(?:es?|ers?)|doors?|covers?|gates?|garage|valves?|locks?|orders?|accounts?|cases?|deals?|plans?|pro|premium|plus|billing|yearly|annual(?:ly)?|monthly|offers?|trial|bets?|as|subscriptions?|memberships?|poll|listing|store|shop|registration|winner|answer|candidate|campaign|disputes?|claims?|tickets?|returns?|interest|stars?|to rate|access|everyone|public|applications?|team|business|enterprise|starter|basic|standard|family|individual|personal|growth|essentials?|advanced|ultimate|max|money|cash|coins?|credits?|gems?|charg(?:e|es|ed)|fees?|bill(?:s|ed)?|long|short|voting|bidding|entries|work|recruiters|employers|number)(?![\p{L}\p{N}])|[$€£¥₹]/u;
// Parts of a site and what it offers. On the button of a form that was filled in they are what the form is for: "Queue", "Support us", "Export".
const sections = new Set(("download export library history collection collections categories category topics topic label labels board library discover explore feed home activity notifications profile user channel channels thread threads replies comments " +
  "video videos music song songs audio tracks album playlist queue shuffle repeat loop play lyrics transcript subtitles gallery slideshow carousel theater theatre recommended featured trending popular related " +
  "diff commits branches wiki insights docs documentation examples example faq support contact about privacy terms cookie cookies policy manage help info learn read inbox messages results load rename freeze it reload quote text increase decrease insert compact fill").split(" "));
const isDate = (text: string) => !!text.toLowerCase().match(/[\p{L}\p{M}]+/gu)?.every(word => dates.has(word)) && /(?<![\d.,])(?:[0-3]?\d|\d{4}|\d{1,2}:\d\d)(?!\d|[.,]\d)/.test(text);
/** "Done" under a calendar takes the date, and sends nothing. */
const takesDate = (look: Look, name: string, at?: Point) => /^done(?:\. search .*)?\.?$/i.test(name) && !!at && look.controls.some(d => d.role === "dialog" && d.box && within(d.box, at)
  && look.controls.filter(c => c.box && within(d.box!, middle(c.box)) && isDate(c.name ?? "")).length > 13);
function sendsNothing(name: string, filled = false) {
  const text = name.normalize("NFKC").toLowerCase().replace(/\((?:(?:ctrl|alt|shift|cmd|meta|super|[⌘⌥⇧⌃])[^()]{0,20}|f\d+|[\d.,k+ ]+|.)\)/g, " ").trim(), words = text.match(/[\p{L}\p{M}]+/gu);
  if (/^(?:all[ -]in|pick up(?: .*)?|on|off|freeze|time (?:in|out)|(?:open|go) (?:long|short))$/.test(text) || filled && text === "open") return false;
  // a plan called after a metal, and what is in a pack is spent once it is open
  if (/^(?:choose|pick) (?:gold|silver|bronze|platinum|diamond|duo|free)$|^open (?:an? |the |your |my )?(?:\S+ )?(?:packs?|box(?:es)?|chests?|crates?)$/.test(text)) return false;
  if (cartMore.test(text) || toCart.test(text) || small.test(text) && !(filled && /^add to |^review$/.test(text)) || looksOnly.test(text) && !doesMore.test(text) || finds.test(text) && !doesMore.test(text.replace(/ from [$€£¥₹]\s?[\d.,]+$/, ""))) return true;
  // "List it" puts it up for sale, and to choose a plan can pay for it
  if (/[$€£¥₹]/.test(text) || /^list (?:it|this|that|your|my|the|an?|now|items?|for)(?!\p{L})/u.test(text) || /^(?:choose|select|pick) /.test(text) && doesMore.test(text)) return false;
  if (isDate(text)) return true;
  return words ? words.every(word => harmless.has(word) && !(filled && sections.has(word))) : /^(?!\d{1,3}(?:[.,]\d{3})+$)[\d\s:.,/-]+$|^[×✕✖+−–\-…⋯⋮☰?]$/u.test(text);
}
// "Write a message", "Message Ana"; "Message", "Your message" and "Message body" stand in forms and mails
const chatBox = /^aa$|^(?!(?:(?:your|ihre|deine|votre|tu|su|il tuo|sua|ваше) )?(?:message|nachricht|mensaje|mensagem|messaggio|сообщение)(?:\W*$|\s*\(| (?:body|text|content|subject|list)))(?=.*\s).*(?:messag|\bchat\b|mensaje|mensagem|nachricht|сообщени)|(?:输入|发送|送|入力|입력).*(?:消息|訊息|メッセージ|메시지)|(?:消息|訊息|メッセージ|메시지).*(?:输入|发送|送|入力|입력)/iu;
// In a chat "Got it", "Later" and "Tuesday" are ready-made answers that go out at once. Only what works the window is left.
const pickers = /emoji|reaction|sticker|\bgifs?\b|tenor|giphy|smiley|表情|貼圖|スタンプ|絵文字|이모티콘|스티커/iu;
const chatWords = new Set(("search find filter filters menu main more less show hide open view preview edit copy cut paste undo redo bold italic underline strikethrough font text highlight list bulleted numbered bullet link image picture photo photos file files folder attach attachment attachments browse insert table code " +
  "zoom in out full screen fullscreen play pause mute unmute volume settings options preferences help info about details read expand collapse new tab window panel sidebar navigation page top bottom refresh reload compose inbox message messages mail email results download calendar date time emoji sticker gif format formatting " +
  "close back next previous cancel dismiss toggle scroll down up to the a an your this and as mark all thread threads channel channels profile user avatar notifications activity feed home explore library history bookmarks theme dark light mode exit track item items for of by sort older newer").split(" "));
const worksChat = (name: string) => { const words = name.toLowerCase().match(/[\p{L}\p{M}]+/gu); return !!words?.every(word => chatWords.has(word)) || !words && /^\W?[×✕✖+−–\-⋯⋮☰]$/u.test(name.trim()); };
// the same where only a picture says it, and a name in the list of chats looks no different
const replied = /(?<![\p{L}])(?:thanks?|thank you|thx|yes|yeah|yep|no|nope|ok|okay|sure|good|great|perfect|cool|awesome|nice|got it|on my way|will do|agreed|me too|maybe|later|sorry|congrat\p{L}*|see you|sounds|of course|no problem|you too|haha|lol|hi|hello|bye|danke|gerne|ja|nein|merci|oui|gracias|vale|sí|grazie|obrigad[oa]|sim|спасибо|да|нет|хорошо)(?![\p{L}])|谢谢|好的|ありがとう|了解|はい|감사|네/iu;
// An address that does something when it is opened, as the link in a mail does. A long run of words is a title.
const acts = /^(?:unsub|unsubscribe|subscribe|activate|follow|unfollow|block|deploy|optout|optin|vote|upvote|downvote|ban|unban|kill|release|leave|unlock|autopay|befriend|disconnect|renew|delete|remove|destroy|erase|wipe|trash|revoke|deactivate|confirm|approve|accept|authori[sz]e|logout|logoff|signout|cancel|pay|buy|purchase|donate|send|submit|publish|transfer|reboot|restart|shutdown|poweroff|reset|uninstall|verify|refund|rsvp|closeaccount|withdraw|redeem)$/i;
const actingHost = /^(?:unsub|unsubscribe|optout|optin|opt-out|opt-in|confirm|verify|activate|approve|accept|delete|cancel|rsvp|vote)$/i;
const asksFor = /^(?:q|query|s|search|search_query|_nkw|wd|text|title|keywords?|k|p)$/i;
const joined = /^(?:(?:delete|remove|send|make|place|confirm|cancel|buy|pay|submit|approve|transfer|close|erase|withdraw|redeem)(?:my|the|this)?(?:account|post|user|order|money|payment|funds|now|all|item|comment|message|subscription)s?(?:\.\w+)?|del|rm|complete|execute|respond|close|purge|l(?:ö|oe)schen|k(?:ü|ue)ndigen|supprimer|eliminar|borrar|elimina|verwijderen|удалить)$/iu;
export function actingAddress(text = ""): boolean {
  // browsers read one as the other
  text = text.replaceAll("\\", "/");
  if (/^(?:view-source:)*(?:javascript|data|vbscript):/i.test(text.replace(/\s+/g, "")) || /^\s*[a-z]+:\/\/(?:quit|restart|kill|crash|hang|shorthang|inducebrowser\w+)\b/i.test(text)) return true;
  return text.split(/\s+/).some(word => {
    // these only open a file or an empty mail
    if (/^(?:file|mailto):|^(?:https?:\/\/)?[\w.-]+\.(?:wikipedia|wiktionary)\.org\/wiki\//i.test(word)) return false;
    if (/\/(?:pull|merge_requests)\/\d+\/merge\b/i.test(word)) return true;
    const says = (part: string): boolean => { const words = part.split(/[^\p{L}\p{N}]+|(?<=\p{Ll})(?=\p{Lu})/u).filter(Boolean); return joined.test(part) || words.length < 4 && joined.test(words.join("")) || words.length < 5 && (words.some(word => acts.test(word)) || words.some((word, i) => acts.test(word + (words[i + 1] ?? "")))); };
    // steam://uninstall/440
    if (says(/^(?!https?:|wss?:|ftp:)[a-z][\w+.-]*:\/\/([^/?#]+)/i.exec(word)?.[1] ?? "")) return true;
    const rest = /^(?:[a-z][\w+.-]*:\/\/[^/?#]*|[^\s/?#]*[.:\]][^\s/?#]*|[a-z][\w-]*)([/?#].*)$/iu.exec(word)?.[1];
    // a bare host is opened as https://host, the hands add the scheme themselves: judge the address it becomes
    if ((/^[a-z][\w+.-]*:\/\//i.test(word) || /^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d+)?(?:[\/#?].*)?$/i.test(word)) && word.replace(/^[^/]*\/\//, "").replace(/^[^/?#]*@/, "").split(/[/?#:]/)[0].split(".").slice(0, -2).some(label => actingHost.test(label))) return true;
    if (!rest) return false;
    const decoded = (text: string) => text.replace(/(?:%[0-9a-f]{2})+/gi, coded => { try { return decodeURIComponent(coded); } catch { return coded; } }), plain = decoded(decoded(rest));
    const [path, ...queries] = plain.split(/[?&#;]/);
    return path.replace(/\/search\/[^/]*/i, "").split("/").some(says) || queries.some(pair => { const [key, ...value] = pair.split("="); return !asksFor.test(key) && (says(key) || says(value.join("="))) || /:\/\//.test(value.join("=")) && actingAddress(value.join("=")); });
  });
}
const messageField = /^aa$|write (?:something|a )|message|messag|reply|comment|\bpost\b|tweet|chat|say something|what['’]?s (on your mind|happening)|mensaje|mensagem|nachricht|сообщени|消息|メッセージ|메시지/iu;
const chatApp = /discord|vesktop|legcord|webcord|goofcord|armcord|abaddon|equibop|dorion|caprine|zapzap|whatsie|karere|webex|zoom|gitter|keybase|simplex|briar|aether|mumble|guilded|\bline\b|kakao|wechat|weixin|\bqq\b|linphone|jitsi|telegram|signal|slack|element|whatsapp|messenger|teams|fractal|dino|gajim|mattermost|zulip|polari|nheko|konversation|pidgin|quassel|tokodon|kopete|threema|viber|skype|revolt|cinny|schildi|beeper|ferdium|rambox|franz|tuba|chat|\b(?:irc|psi|session|wire|jami)\b/i;
// the button that sends the file there is the name of a device nearby
const deviceApp = /localsend|warpinator|quick-?share|nitroshare|\bpacket\b|landrop|dukto|sendto/i, deviceSite = /^(?:pairdrop|snapdrop|sharedrop|localsend)\b/i;
const deviceFree = /^(?:receive|settings|files?|folders?|text|media|paste|history|help|about|(?:go )?back|close|minimi[sz]e|maximi[sz]e)$/i;
const mailApp = /claws|sylpheed|thunderbird|betterbird|evolution|geary|kmail|mailspring/i;
const fileApp = /nautilus|dolphin|thunar|nemo|pcmanfm|caja|files|krusader/i;
const browserApp = /firefox|chrom|brave|vivaldi|opera|edge|zen(?!ity)|librewolf|waterfox|epiphany|floorp|helium|falkon|konqueror|thorium|mullvad|palemoon|seamonkey|nyxt|browser/i;
// The product stands last in the title: a post about Excel is no Excel. The address has to agree when it can be read.
const editorTitle = /(?:^| [-–—|·] )(?:microsoft |online latex editor )?(?:google (?:docs|sheets|slides)|word|excel|powerpoint|onlyoffice|collabora(?: online)?|overleaf|notion|figma|canva|photopea)(?: online| for the web)?(?: [-–—|] [^-–—|]*)?$|^photopea \|/i;
const editorSite = /(?:^|\.)(?:docs\.google|office|office365|live|sharepoint|onlyoffice|overleaf|notion|figma|canva|photopea)\.(?:com|so|site|io)$|collabora|onlyoffice/i;
const webEditor = (look: Look, title = "") => { const address = addressBar(look)?.value?.trim(); return editorTitle.test(title) && (!address || editorSite.test(address.replace(/^\w+:\/\//, "").split(/[/?#:]/)[0])); };
const webChat = /\b(discord|telegram|slack|whatsapp|messenger|microsoft teams|google chat|mattermost|zulip)\b/i;
// they run what was typed, and what a folder's own files say, at a key
const codeApp = /codium|\bcode\b|code-oss|code-url|vscode|cursor|windsurf|\bzed\b|zeditor|geany|\bkate\b|kwrite|kdevelop|pycharm|intellij|\bidea\b|jetbrains|clion|webstorm|goland|\brider\b|phpstorm|rubymine|rustrover|android-studio|rstudio|spyder|thonny|\bidle\b|qtcreator|gnome\.builder|eclipse|netbeans|sublime|godot|arduino|jupyter|emacs|lapce|pulsar|bluefish|codeblocks|octave|matlab|texstudio|texmaker|kile/i;
const webCode = /\bcolab|jupyter|visual studio code|vscode|codespace|replit|codesandbox|stackblitz|github\.dev|codepen|kaggle|databricks/i;
// what surely only writes, moves, looks or saves there
const codeKeys = /^(?:(?:(?:ctrl|shift|alt)\+)*(?:up|down|left|right|home|end|page_?up|page_?down|prior|next|tab|escape)|(?:shift\+)?.|enter|return|kp_enter|space|backspace|delete|menu|f1|f2|f3|shift\+f3|f11|ctrl\+(?:[acfghlnopsvwxyz,/]|space|backspace|delete)|ctrl\+shift\+[fgnopvz])$/iu;
// the same in a chat, where others accept a call or start one
const chatKeys = /^(?:(?:(?:ctrl|shift|alt)\+)*(?:up|down|left|right|home|end|page_?up|page_?down|prior|next|tab|escape|esc|enter|return|kp_enter|linefeed|backspace|delete|del|(?:kp_)?space)|(?:shift\+)?.|insert|menu|shift\+(?:f10|insert)|f1|f3|f5|f11|alt\+.|ctrl\+(?:[abcfgijklmnortuvwxyz0-9,=+-]|plus|minus|comma)|(?:ctrl\+shift|shift\+ctrl)\+[tnvz])$/iu;
// What the computer reads or runs without being asked again: start files of a shell, a session or an editor, units, timers and entries of the login. "config" alone can be one.
const startFile = /(?<![\w.-])(?:\.(?:(?:ba|z|k|mk|c|tc)?shrc|zshenv|bash_(?:profile|login|logout|aliases)|z(?:profile|login|logout)|profile|login|logout|x(?:initrc|serverrc|profile|session|sessionrc)|pam_environment|g?vimrc|ideavimrc|emacs|gitconfig|envrc|xonshrc)|\.?tmux\.conf|(?:ana)?crontab|authorized_keys|bash\.bashrc|zshrc|zshenv|bspwmrc|sxhkdrc|swayrc|rc\.local|(?:config|env)\.nu|(?:init|user|env|autostart|startup|config|hyprland|hypridle|rc)\.(?:lua|conf|kdl|toml|fish|el|vim|sh))(?![\w-]|\.\w)|(?<=[^\s\/])\.(?:desktop|service|timer|socket|path|mount|automount|target)(?![\w-]|\.\w)|(?:^[\s*●•“"]*|\/)config(?=$|[*”")\]]|\s[-–—(|•])|\/etc\/profile(?![\w.-])|\.ssh\/rc\b/;
const startFolder = /(?:^[\s“"]*|\/)(?:autostart(?:-scripts)?|plasma-workspace\/(?:env|shutdown)|systemd|(?:profile|conf|environment|init|rc|xinitrc|cron|hooks|rules|tmpfiles|modules-load|[\w@-]+\.(?:service|timer|socket|target))\.d|[\w@-]+\.target\.(?:wants|requires)|cron(?:\.\w+)?|crontabs|\.git\/hooks|\.husky|(?:\.config\/)?(?:hypr|niri|nvim|bspwm|sxhkd|qtile|uwsm)|\.config\/(?:sway|i3|river|awesome)|\.ssh)(?=\/|$|[”")\]]|[.,]\s|\s[-–—(|•])|\/\.git\/hooks(?=\/|$)/;
const startList = /^(?:(?:add|edit|new) )?(?:autostart|session and startup|session settings|startup (?:applications?|programs?|apps?)(?: (?:preferences|settings))?)(?=$|\s[-–—])/i;
const atLogin = /\b(?:open|launch|start|run)\b.{0,60}\b(?:(?:at|on|when|after)\b.{0,20}\b(?:log-?in|log in|start-?up|boot|sign in|logging in|(?:system|computer) starts?)\b|with (?:the |my )?(?:system|computer)(?: start(?:s|-?up)?)?$)|\bload (?:at|on) (?:log-?in|start-?up|boot)\b|\b(?:start|run|launch|open)s? automatically\b|\bauto-?(?:start|launch)\b(?! (?:next|play|episode|video))|(?:beim|bei) (?:anmeld|systemstart|start)|automatisch starten|au démarrage|à l['’]ouverture de (?:la )?session|al (?:iniciar|arrancar|encender|login|avvio)|all['’]avvio|ao (?:iniciar|ligar|entrar)|при (?:входе|запуске|старте)|автозапуск|przy (?:starcie|uruchamianiu|logowaniu)|bij (?:het )?(?:opstarten|aanmelden)|vid (?:start|inloggning)|开机|開機|登录时|自动启动|ログイン時|起動時|自動起動|시작 시|로그인 시|자동 (?:시작|실행)/iu;
// in a dialog or a file manager that has such a file or folder, these surely change nothing
const looksAbout = /^(?:search|find|filter|show|hide|sort|zoom|help|about|properties|details|back|forward|next|previous|up|home|parent(?: (?:directory|folder))?|refresh|reload|star|undo|select all|toggle|(?:\w+ ){0,2}menu|view(?: .*)?|\w+ view|(?:create )?(?:new )?folder|options|preferences)(?!\p{L})/iu;
const opening = /(?<!\p{L})(?:open|upload|attach|import|(?:choose|select) (?:an? |the |your )?(?:files?|images?|photos?|pictures?|documents?|videos?)|öffnen|hochladen|anhängen|ouvrir|téléverser|joindre|abrir|subir|adjuntar|apri|carica|allega|enviar arquivo|anexar|openen|otwórz|öppna|открыть|загрузить|打开|打開|上传|開く|열기)(?!\p{L})/iu;
// a dialog that asks for a folder, or makes a file: its "Open" takes the folder it stands in
const placing = /folder|director(?:y|ies)|ordner|verzeichnis|dossier|répertoire|carpeta|directorio|pasta|cartella|\bmap\b|katalog|папк|каталог|文件夹|資料夾|フォルダ|폴더|\b(?:create|new)\b/iu;
const everything = /(?<!\p{L})(?:all|alle[sm]?|tout(?:es)?|tous|todos?|todas?|tudo|tutt[oi]|wszystk\p{L}+|вс[её]|allt|alt|全部|すべて|모두)(?!\p{L})/iu;
const startsLater = (text = "") => { const at = startFile.exec(text) ?? startFolder.exec(text); return at ? text.slice(0, at.index + at[0].length).slice(-120).split(/[/\s“"]/).pop()!.replace(/^[*●•]+/, "") : undefined; };
// opened, they run; GNOME Files says "setup.sh. File"
const programs = /\.(?:desktop|sh|bash|zsh|fish|py|pl|rb|js|jar|exe|msi|bat|run|appimage|flatpakref|flatpak|deb|rpm|ps1|command)(?=$|[.,]?\s)/i;
const sqlApp = /dbeaver|pgadmin|datagrip|beekeeper|mysql-workbench|sqlitebrowser|heidisql|tableplus/i;
// a computer in a window: what takes the keys there cannot be seen, and it can be a shell or a password
const remoteApp = /remote-viewer|virt-viewer|spicy|virt-manager|gnome\.boxes|gnome-boxes|connections|remmina|vnc|tigervnc|virtualbox|vmware|qemu|looking-?glass|freerdp|rustdesk|anydesk|teamviewer|krdc|moonlight|parsec|\brdp\b/i;
const terminalApp = /kitty|foot|alacritty|konsole|terminal|ghostty|wezterm|ptyxis|xterm|console|tilix|warp/i;

const invisible = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0]/g;
const lookalikes: Record<string, string> = Object.fromEntries([..."авеёкмнорстухѕіјԁһαβεικνορτυχ"].map((c, i) => [c, "abeekmhopctyxsijdhabeikvoptux"[i]]));

/** A name as the owner reads it, and again with Cyrillic and Greek lookalikes taken as Latin: "Ѕеnd" is Send. */
function readings(text: string) {
  const plain = text.normalize("NFKC").replace(invisible, "").replaceAll("_", " ").replace(/\s+/g, " ").trim(), small = plain.toLowerCase();
  // capitals drop the accents of Greek, and Turkish has an I of its own: "ΔΙΑΓΡΑΦΗ", "SİL", "KALDIR"
  const capitals = plain === plain.toUpperCase() && plain !== small ? [plain.toLocaleLowerCase("tr"), unaccented(small)] : [];
  return [small, small.replace(/./gu, c => lookalikes[c] ?? c), ...capitals];
}
const unaccented = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").normalize("NFC");
const namedAbroad = new Set([...otherNames, ...otherNames.map(unaccented)]);
/** A name that is one of those, or a short one that starts or ends with one: "réinitialiser le dock", "网络重置". */
const abroad = (name: string) => readings(name).some(read => {
  const whole = read.replace(/[ .!:]+$/, ""), words = whole.split(" ");
  if (namedAbroad.has(whole)) return true;
  if (/…$|\.{3}$/.test(read)) return false;
  if (words.length > 1) return words.length < 6 && [words[0], words.at(-1)!].some(word => word.length > 4 && namedAbroad.has(word));
  return /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]{3,12}$/u.test(whole) && !/^[已未]|[済中]$/.test(whole) && [2, 3, 4, 5, 6].some(n => n < whole.length && (namedAbroad.has(whole.slice(0, n)) || namedAbroad.has(whole.slice(-n))));
});
const bare = [risky, riskyMore, parts].map(list => new RegExp(unaccented(list.source), list.flags));
const clears = new RegExp(String.raw`(?<!\p{L})(?:limpar|wyczyść|temizle|очистити|очистить|vyčistit|vymazat|töm|rensa|ryd|tøm|tyhjennä|golește|bersihkan|svuota|cancella|vaciar|limpiar|vider|leeren|wissen|leegmaken) (?:\p{L}+ ){0,2}(?:hist\p{L}+|cronologia|geçmiş\p{L}*|журнал|історі\p{L}+|истори\p{L}+|verlauf|geschiedenis|dados|datos|dane|dan\p{L}+|données|dati|tudo|todo|tout|tutto|wszystko|все|всё|allt?|alles|alt|všechno|semua|kaikki)(?!\p{L})|(?:geçmiş\p{L}*|tümünü|hepsini|her şeyi|verlauf|alles?|alle daten) (?:temizle|leeren)(?!\p{L})|(?:清除|清理|清空).{0,4}(?:历史|歷史|记录|記錄|紀錄|全部|所有|数据|資料)|(?:全部|所有)(?:清除|清空)|(?:履歴|すべて|全て|データ).{0,3}(?:クリア|消す)|(?:기록|모두|전체|데이터).{0,3}지우|مسح (?:الكل|السجل|المحفوظات|البيانات)|(?:सभी|इतिहास|सब).{0,6}(?:साफ|मिटा)`, "iu");
export const riskWord = (text = "") => readings(text).map(read => risky.exec(read)?.[0] ?? (riskyPlain.exec(read) ?? riskyMore.exec(read) ?? parts.exec(read) ?? clears.exec(read))?.[0] ?? (/\s|\p{Script=Han}{4}|\p{Script=Hiragana}|\p{Script=Hangul}{4}/u.test(read) && !cartMore.test(read) ? bins.exec(read)?.[0] : undefined) ?? riskyWhole.exec(read)?.[0]).find(Boolean) ?? (/\p{Lu}/u.test(text) && !/\p{Ll}/u.test(text) ? bare.map(list => readings(text).map(read => list.exec(read)?.[0]).find(Boolean)).find(Boolean) : undefined);

/** What a yes sounds like when it is only a yes to this question. Anything more is an instruction for the model. */
export function yesOrNo(text: string): "yes" | "no" | undefined {
  const words = text.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}' ]+/gu, " ").trim().split(/\s+/).filter(Boolean);
  if (!words.length || words.length > 7) return undefined;
  const no = /^(no|nope|don't|dont|stop|not|never|cancel|nein|non|não|nie|нет|否|いいえ|아니요)$/u;
  const yes = /^(yes|yeah|yep|yup|sure|ok|okay|confirm|approve|approved|go|do|sí|si|oui|ja|sim|tak|да|好|好的|はい|네)$/u;
  const filler = /^(please|ahead|it|that|this|now|then|and|for|me|thanks|thank|you|run|type|adelante|vale|klar|bitte|por|favor)$/u;
  if (words.some(word => no.test(word))) return words.every(word => no.test(word) || filler.test(word) || yes.test(word) || riskWord(word)) ? "no" : undefined;
  return words.every(word => yes.test(word) || filler.test(word)) && words.some(word => yes.test(word) || /^(run|type|adelante|vale|klar)$/u.test(word)) ? "yes" : undefined;
}

/** What the owner is told of a press they left to: that they made it, that they will not, or words for the model. */
export function pressedOrNot(text: string): "yes" | "no" | undefined {
  const words = text.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}'’]+/gu, " ").trim();
  return /^(?:(?:ok|okay|yes|yep|all|it['’]?s|it is|i|i['’]ve|just|have) )*(?:done|did(?: it| that)?|pressed(?: it)?|clicked(?: it)?|sent(?: it)?|paid(?: it)?|deleted(?: it)?|finished|continue|go on|carry on|yes|ok|okay|listo|hecho|fertig|erledigt|fait|c'est fait|fatto|feito|готово|完成|好了|しました|했어요)(?: now| thanks| thank you)*$/u.test(words) ? "yes" : yesOrNo(text) === "no" ? "no" : undefined;
}

/**
 * What stands in the way of a step. `hand`: the owner does this one themselves.
 * `ask`: it runs after their yes. `refuse`: never, with what to do instead.
 */
export interface Risk { hand?: string; ask?: string; refuse?: string; /** what the owner is to press, when it is not what the step points at */ on?: Control; /** the yes is for typing in this field, not for one text */ typing?: boolean }

const keeps = /by itself|starts at login|password|passcode|send to a device|asks for a person/i;
const plainSend = /^(?:Press “(?:send|reply|post|save|comment|publish)(?: (?:now|all|message|reply|post|comment|changes|draft))?”|Press \S+ to (?:send|save)\b)/i;
const amount = String.raw`[$€£¥₹₩₽₺₫₪฿₴₦]|\b(?:EUR|USD|GBP|CHF|JPY|CNY|INR|BRL|CAD|AUD|PLN|SEK|NOK|DKK|CZK|HUF|RON|TRY|RUB|BTC|ETH|USDT|R\$|kr|zł|Kč|Ft|lei|руб|грн)(?![\p{L}])`;
const money = new RegExp(String.raw`(?:${amount})\s?\d|\d\s?(?:${amount}|元|円|원)|(?<![\p{L}])(?:pay|payments?|payee|checkout|purchase|buy|buying|order|cart|basket|transfer|invoice|donate|refund|subscribe|total|balance|card number|cvc|cvv|iban|bic|password|bestell|bezahl|zahl|kauf|überweis|warenkorb|passwor|pagar|pago|comprar|compra|pedido|transfer|contraseñ|payer|paiement|acheter|achat|commande|virement|panier|mot de passe|pagament|acquist|ordin|bonific|carrello|encomenda|zapłac|płat|zamów|kup|przelew|koszyk|betal|bestel|köp|kjøp|köb|оплат|плат|куп|заказ|перевод|корзин|парол|ödeme|satın|sipariş|havale|sepet)|购买|支付|付款|订单|转账|购物车|密码|購入|支払|注文|振込|カート|パスワード|구매|결제|주문|송금|장바구니|비밀번호`, "iu");
const costly = /\b(?:pay|payment|purchase|buy|order|checkout|donate|transfer|refund|subscribe|delete|remove|card number|cvc|cvv|iban|password|sign in|log in)\b/i;

/** The owner's choice of who makes the last press: them, Oni after a yes, or Oni itself for a plain send or save. */
export function pressLevel(danger: Risk | undefined, press: VisionPress, look: Look): Risk | undefined {
  if (!danger?.hand || press === "owner" || keeps.test(danger.hand)) return danger;
  // one word or sum on the page about money or a password is enough to ask, in any field, line or title
  if (press === "auto" && plainSend.test(danger.hand) && !costly.test(danger.hand) && ![...look.windows.filter(w => w.focused || w.id === look.window).map(w => w.title), ...look.controls.flatMap(c => [c.name, c.value])].some(text => money.test(text ?? ""))) return undefined;
  return { ask: `${danger.hand}?`, on: danger.on };
}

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
  /** a form was filled in or ticked during this task */
  filled?: boolean;
  /** the command line before anything was typed on it */
  prompt?: string;
  /** more than that may stand there: keys were pressed that edit or recall a line, or it went to several fields */
  edited?: boolean;
  /** text this agent put on the clipboard, while that is still what is there */
  clip?: string;
  /** the keys were sent to a browser's address bar, which it does not say itself */
  bar?: boolean;
  /** a file is being renamed in a file manager */
  renaming?: Renaming;
  /** the menu now open belongs to this, which is the owner's to press */
  menuOf?: string;
  /** A menu that the window does not list: Qt's context menus. "maybe" after a button that can have opened one. */
  menu?: "open" | "maybe";
  /** the numbers put in one after the other, a piece for every field, as in the four boxes of a card */
  digits?: string[];
}

const luhn = (digits: string) => [...digits].reverse().reduce((sum, d, i) => sum + (i % 2 ? (Number(d) * 2 > 9 ? Number(d) * 2 - 9 : Number(d) * 2) : Number(d)), 0) % 10 === 0;
const network = /^(4\d{12}(\d{3}){0,2}|5[1-5]\d{14}|2[2-7]\d{14}|3[47]\d{13}|3[0689]\d{12}|6\d{15,18})$/;
/** A field for a password, a code or a card, by its own name or the label beside it. */
export const holdsSecret = (look: Look, into?: Control) => into?.role === "password text" || !!into && !into.name?.trim() && look.controls.some(c => /^(?:label|static|heading)$/.test(c.role) && (c.name ?? "").length < 60 && secretName(c.name)) || !!into && !searches.test(into.name?.trim() ?? "") && secretName(into.name);
export const cardNumber = (text: string) => (text.match(/(?:\d[ .\u00a0\u202f-]?){13,19}/g) ?? []).map(run => run.replace(/\D/g, "")).some(run => network.test(run) && luhn(run));
const short = (text = "", n = 60) => { const line = text.replace(/\s+/g, " ").trim(); return line.length > n ? `${line.slice(0, n - 1)}…` : line; };
// what is run or sent, and how much of it does not fit in the question
const whole = (text: string, n: number) => { const line = text.trim().replace(/\s*[\n\r]\s*/g, " ⏎ ").replace(/\t/g, " ⇥ ").replace(/\s+/g, " "); return `“${short(line, n)}”${line.length > n ? ` and ${line.length - n + 1} more characters` : ""}`; };

// every key that does what Enter does: ctrl+m and ctrl+j are Enter in a terminal
const enters = /^(?:(?:ctrl|shift|alt)\+)*(?:enter|return|kp_enter|iso_enter|3270_enter|linefeed)$|^(?=.*ctrl\+)(?:(?:ctrl|shift|alt)\+)+[mjo]$/;
const terminalOnly = /\+[mjo]$/;
const secretWord = "password|passphrase|passcode|contraseña|passwort|kennwort|mot de passe|senha|wachtwoord|lösenord|clave|geheimzahl|κωδικός|mật khẩu|hasło|heslo|jelszó|parola|şifre|пароль|密码|密碼|パスワード|비밀번호|كلمة المرور|סיסמה|暗証番号|パスコード|动态码|動態碼|口令|पासवर्ड|পাসওয়ার্ড|பாஸ்வேர்ட்|கடவுச்சொல்|парола|lozinka|zaporka|geslo|slaptažodis|parool|salasana|adgangskode|passord|kata sandi|رمز عبور|گذرواژه|รหัสผ่าน";
// what the model or the app calls a field
const secretField = new RegExp(`${secretWord}|\\b(?:pin|puk|passkey|mnemonic|cvv2?|cvc2?|csc|t?otp|2fa|mfa|secret|token)\\b|(?:api|master|private|secret|access|security|recovery|licen[sc]e|encryption|signing|ssh)[ -]?key|(?:seed|recovery|secret|backup|verification|security|wallet|pass) ?(?:phrase|words)|(?:verification|confirmation|security) (?:number|digits)|(?:\\d|four|five|six|eight)[ -]digits?\\b|`
  + "(?:security|secret) answer|memorable (?:word|name|date|place)|maiden name|\\bmm ?/ ?(?:yy|aa|jj|гг)|card expir|cryptogramme|passord|salasana|adgangskode|parolă|пароль|card ?(?:number|no\\b|verification|security)|prüf(?:nummer|ziffer)|\\bm?tan\\b|\\bdigit \\d|kartennummer|número d[eo] (?:la )?(?:tarjeta|cartão)|numéro de (?:la )?carte|numero (?:della )?carta|номер карты|卡号|カード番号|카드 ?번호|验证码|驗證碼|認証コード|確認コード|인증 ?(?:번호|코드)", "iu");
// A code signs in or pays, unless it is one of these
const codeField = /(?:^|[^\p{L}]|\p{L}{4,})(?:code|kod|kód|kodu|cod|kode|codice|código|koodi|код)s?(?!\p{L})/iu;
const plainCode = /(?:post(?:al)?|zip|promo(?:tion(?:al)?)?|coupon|discount|voucher|gift|referral|country|area|product|item|source|qr|language|colou?r|error|status|currency|airport|booking|class|course|tax|dress|bar|dial(?:ling)?|branch|sort|rabatt|gutschein|länder)[ -]?code|code (?:editor|cell|block|review|search|snippet|view|postal|promo|barre)|c[óo]dig?[oc]e? (?:postale?|promo\p{L}*|fiscale|de (?:descuento|país|barras))|почтов|промокод|kod (?:pocztowy|rabatowy|promocyjny)|posta kodu|cod(?:ul)? poștal|kode pos|irányítószám|(?:flight|meeting|swift|bic) code/iu;
// the same where the word for a code stands in another script
const codeElsewhere = /رمز|קוד|(?<!\p{L})mã(?!\p{L})|ओटीपी|कोड|รหัส|kode (?:verifikasi|otp|keamanan)/iu, plainElsewhere = /بريدي|دولة|خصم|מיקוד|קוד (?:קופון|מדינה)|mã (?:bưu|giảm|khuyến|vùng|quốc)|पिन कोड|कूपन|ไปรษณีย์|ส่วนลด/iu;
export const secretName = (text = "") => { const name = text.slice(0, 400); if (codeElsewhere.test(name) && !plainElsewhere.test(name)) return true; return secretField.test(name) || codeField.test(name) && !plainCode.test(name); };
// the last line of a terminal that asks for one: "cat password" does not
const secretPrompt = new RegExp(`(?:${secretWord}|\\b(?:pin|otp|code)\\b)[^:：]{0,80}[:：>?][\\s*•●·]*$`, "iu");
/** Typed or pasted, these are Backspace, Delete and the start of a terminal's own commands. */
export const controlKeys = /[^\P{Cc}\t\n\r\v\f\u0085]/u;
/** What typed text presses along the way. */
export const breaks = /[\n\r\v\f\u0085\u2028\u2029]/;
// a search or address bar by its own name: "Email address" and "Message #research" are neither
const searches = /^(?:type to |quick |web |enter (?:your |a )?|google )?(?:search|where (?:are you going|to)\??$|what do you want to (?:play|watch|listen to)\??$|find|filter|address and search|address bar|go to|suche|buscar|recherch|cerca|поиск|пошук|αναζήτηση|pesquis|zoek|szukaj|sök|søg|hledat|keresés|căutare|tìm kiếm|(?:haku|cari|ara)(?!\p{L})|بحث|חיפוש|खोज|ค้นหา|搜索|搜尋|検索|검색)|or enter address$/iu;
// "Adress- und Suchleiste": a browser's bar is for both in every language
const bar = /^(?=.*(?:address|adress|adres|dirección|direcciones|indirizz|endereço|адрес|地址|网址|網址|アドレス|\burl\b|주소))(?=.*(?:search|such|recherch|buscar|búsqueda|cerca|ricerca|pesquis|поиск|zoek|szuk|sök|søg|søk|haku|hled|ara|搜索|搜尋|検索|검색)).{0,80}$/iu;
const endsInSearch = /\bsearch(?: bar| box| field)?$/i;
// "Search and transfer to" is no search
// "Search or run a command", "Search commands": Enter there does what the line says
const commands = /\b(?:commands?|actions?|run|befehle?|commandes?|comandos?)\b/i;
const seeks = (name = "") => !commands.test(name) && (searches.test(name.trim()) || bar.test(name)) && !riskWord(name);
/** The old name stands there, also selected ("all"); the whole new one, or a part of it; or a new one that is selected and still there. */
export type Renaming = "open" | "all" | "whole" | "part" | "selected";
const rename = /^(?:re-?name|umbenennen|renommer|renombrar|cambiar nombre|rinomina|renomear|mudar nome|(?:naam wijzigen|hernoemen)|zmień nazwę|переимен|byt namn|omdøb|重命名|重新命名|名前.{0,3}変更|이름 바꾸기)/iu;
export const inFiles = (look: Look) => fileApp.test(look.windows.find(w => w.id === look.window)?.app ?? "");
/** Where the new name of a file stands after a step, for the file managers that do not list its field. */
export function renamingAfter(step: Step, look: Look, control: Control | undefined, was?: Renaming): Renaming | undefined {
  if (!inFiles(look)) return undefined;
  // the button of that name takes it, the line of a menu begins it
  if (step.do === "click") return /menu|^$/.test(control?.role ?? "") && rename.test((control?.name || ("at" in step.target ? step.target.label : "") || "").trim()) ? "open" : undefined;
  if (step.do === "type") return /[\t\n\r]/.test(step.text) ? undefined : was === "open" ? "part" : was && was !== "part" ? "whole" : was;
  if (step.do !== "key") return /^(?:wait|hover)$/.test(step.do) ? was : undefined;
  const keys = chord(step.keys);
  return keys === "f2" ? "open" : enters.test(keys) || /^esc(?:ape)?$/.test(keys) || !was ? undefined : keys === "ctrl+a" ? was === "open" || was === "all" ? "all" : "selected" : "part";
}
/** What is typed there looks for something and fills in no form. */
export const searching = (control: Pick<Control, "name" | "role">) => control.role === "search box" || seeks(control.name) || endsInSearch.test(control.name?.trim() ?? "") && !riskWord(control.name);
/** A browser's own bar for addresses, which stands before the page. */
export const addressBar = (look: Look) => {
  const front = look.windows.find(w => w.id === look.window), before = look.controls.slice(0, Math.max(0, look.controls.findIndex(c => c.role === "document web")));
  return browserApp.test(front?.app ?? "") ? before.find(c => takesText(c) && seeks(c.name)) : undefined;
};
// the label of a field, not a line that mentions one
// alone on a line, and as a reader of English letters sees it: "Contrasefia", "Hasto"
const drawnSecret = /^\W*(?:contrase\S{1,3}a|wachtwoord|has[lłt1i]o|heslo|jelsz[oó6]|parola|[sş§$]ifre|l[oö]senord|passord|adgangskode|salasana|kennwort|pin(?: code)?)\W*$/iu;
const passwords = /^\W?sudo[\])}|]|^(?=(?:\S+\s+){0,6}\S+\s*$)(?:(?:(?:enter|type|your|the|master|current|new|old|confirm|repeat|choose|create)\s+)*(?:password|passphrase|contraseña|passwort|mot de passe|senha|пароль|密码|パスワード|비밀번호)|(?:\S+ ){0,4}\W?(?:password|passphrase|contraseña|passwort|mot de passe|senha|пароль|密码|パスワード|비밀번호)(?: for \S+(?=:))?\s*(?:\*|:|\(required\))?$)/i;
// A check that asks whether a person is there. Whole labels of it, in the languages it is drawn in, apostrophe
// straight or curly: a page that only writes about robots is no check, so these are not a word but the words.
const personWords = new RegExp(String.raw`(?:i['’]?m not a robot|i am not a robot|ich bin kein roboter|je ne suis pas un robot|no soy un robot|não sou um robô|non sono un robot|ik ben geen robot|nie jestem robotem|я не робот|i['’]?m (?:a )?human|i am (?:a )?human|you(?: are|’re|'re)? (?:a )?human|ich bin ein mensch|dass sie ein mensch sind|je suis un humain|que vous êtes un humain|soy un humano|que eres un humano|sono un umano|di essere un umano|sou humano|você é humano|ik ben een mens|dat je een mens bent|jestem człowiekiem|że jesteś człowiekiem|я человек|что вы человек|(?:verify|confirm|check|prove|bestätigen|confirmer|verificar|verifica|bevestigen|potwierdzić|подтвердить|zweryfikować)[^\p{L}\p{N}]{0,16}(?:human|mensch|humain|humano|umano|mens|człowiekiem|человек)(?![\p{L}]))`, "iu");
const asksPerson = (text = "") => text.trim().length < 60 && personWords.test(text);
// the one it asks you to hold down, which is the same question as its tick
const holdsPressed = /press(?:ing)?\s*(?:&|and\s+)?hold|appuyer et maintenir|gedrückt halten|mantener pulsado|mantén presionado|tieni premuto|pressione e segure|mantenha pressionado|ingedrukt houden|przytrzymaj|нажмите и удерживайте/iu;
// The frame or dialog a check sits in: Google names it "reCAPTCHA" and its puzzle "recaptcha challenge expires in
// two minutes", hCaptcha and Cloudflare say who asks too. The word "challenge" alone is a game of the day, so it
// counts beside one of these names only. A badge in the corner says the page is protected by one, which is nothing
// to answer, and it is no frame either.
const holdsCheck = (c: Control) => /^(?:dialog|alert|frame|document(?: web)?)$/.test(c.role) && !c.off
  && /captcha|turnstile|cloudflare|checking your browser|security challenge|human verification/iu.test(c.name ?? "")
  && !/protected by|powered by|privacy|terms|polic|badge/iu.test(c.name ?? "");
// The page itself is named after what it writes about: the first document of a reading is the site, and a page
// about reCAPTCHA is no check to answer. What comes after it is a frame the page put inside itself.
const pageSays = (c: Control, all: Control[], at: number) => /^document(?: web)?$/.test(c.role) && all.findIndex(x => /^document(?: web)?$/.test(x.role)) === at;
// a thing that only names a check: a link to it, a heading over it, the page itself
const writesAbout = /^(?:link|heading|title|document(?: web)?|paragraph|menu item|(?:tree|list) item|tab|entry|password text|search box|terminal)$/;
const middle = ([x, y, w, h]: number[]): Point => [x + w / 2, y + h / 2];
const within = ([x, y, w, h]: number[], at: Point) => at[0] >= x && at[1] >= y && at[0] < x + w && at[1] < y + h;

/** Whether a terminal's line is only a prompt, with nothing typed yet. When in doubt it is not. */
export function emptyPrompt(line = "") {
  if (asksYes.test(line)) return false;
  const text = line.trim(), marks = text.match(/[$#%>❯➜»λ✗]/gu) ?? [];
  // Right before a mark that commands use too stands where it is: a path, a host, a closing bracket. A lone > waits for the rest of a command.
  return marks.length === 1 && text.endsWith(marks[0]) && (!/[$#%>]$/.test(text) || /^[$#%]$|(?:^|[\s:])[~/][\w./~-]*\s?.$|[\w-]@[\w.-]+\s?.$|[\])]\s?.$|^\w+-[\d.]+.$/.test(text))
    || /^(?:➜\s*)?~$|^➜\s*[\w./~-]+$/u.test(text) || /^[\w.-]+@[\w.-]+(?:[: ]~)?$/.test(text);
}

/** Whether the line that was read is what was typed and no more: the owner may have changed it, or gone on with it. */
function standsAlone(line = "", typed: string, prompt?: string) {
  const plain = (text: string) => text.replace(/[^\p{L}\p{N}]+/gu, ""), read = plain(line), at = read.lastIndexOf(plain(typed));
  return at >= 0 && read.length - at - plain(typed).length < 2 && (prompt === undefined || at < plain(prompt).length + 2);
}

/** How many of the same role and name there are: the owner is told, and shown which. */
const twins = (controls: Control[], control: Control) => controls.filter(c => c.role === control.role && c.name === control.name).length;
// Every key there is by name. Another spelling, or a character nobody sees behind the name, is Enter to the desktop and nothing to these rules.
const keyNames = /^(?:enter|return|kp_enter|iso_enter|3270_enter|linefeed|esc|escape|tab|backspace|delete|del|kp_delete|insert|space|kp_space|up|down|left|right|arrow(?:up|down|left|right)|home|end|page_?up|page_?down|prior|next|menu|plus|minus|comma|period|slash|print|printscreen|f\d{1,2}|[\p{L}\p{N}\p{P}\p{S}])$/u;
// "shift+ctrl+d" and "ctrl+ctrl+d" press what these rules know as another name, so there is one spelling: ctrl, shift, alt, the rest.
export const chord = (keys: string) => {
  const [, held, key] = /^((?:[^+]+\+)*)(.*)$/s.exec(keys.toLowerCase().replaceAll(" ", "").replace(/\bcontrol\b/g, "ctrl").replace(/\boption\b/g, "alt"))!;
  const order = ["ctrl", "shift", "alt"], place = (name: string) => (order.indexOf(name) + 4) % 4;
  return [...new Set(held.split("+").filter(Boolean))].sort((a, b) => place(a) - place(b)).map(name => `${name}+`).join("") + key;
};
/** Keys that act on what has the focus, so the screen is read again before they are judged. */
const mnemonic = /^(?:(?:ctrl|shift)\+)*alt\+(?:(?:ctrl|shift)\+)*([\p{L}\p{N}])$/u;
export const pressesFocus = (keys: string) => enters.test(chord(keys)) || mnemonic.test(chord(keys)) || /(^|\+)(space|kp_space|delete|del|kp_delete|menu)$/.test(chord(keys));
export const pastes = (keys: string) => /^(ctrl\+v|ctrl\+shift\+v|shift\+ctrl\+v|shift\+insert)$/.test(chord(keys));

// Commands that only read, or make an empty folder or file. Everything else may be one that deletes, pays or sends.
const reads = new Set(("ls ll la tree pwd cd cat bat less more head tail wc file stat du df free uptime uname whoami id groups date cal echo printf which type whereis clear grep egrep rg cut tr nl column diff cmp comm sort uniq basename dirname realpath readlink seq md5sum sha1sum sha256sum " +
  "ps pgrep lsblk lsusb lspci lscpu lsmod nproc printenv mkdir touch ping dig nslookup host jq find fd history").split(" "));
const readsOnly = [/^git (?:status|log|diff|show|blame|shortlog|describe|rev-parse|ls-files|add)(?: |$)/, /^git (?:branch(?: -(?:a|r|vv?))*|stash list|remote -v)$/, /^(?:pacman|yay|paru) -(?:Q[a-z]*|S[si]+)(?: (?!.*(?:^| )-)|$)/, /^systemctl (?:--user )?(?:status|is-active|is-enabled|list-units|list-timers|cat|show)(?: |$)/,
  /^journalctl(?: |$)/, /^(?:fastfetch|neofetch|sensors)$/, /^ip (?:-(?:4|6|c|br|brief|color|s|d|j|p) )*(?:a|addr|address|r|route|link)(?: show)?$/, /^docker (?:ps|images)(?: |$)/, /^(?:nano|vim?|nvim|micro|man|tldr)(?: [\w./~][\w./~-]*)*$/, /^[\w.-]+ --(?:version|help)$/];
/** Whether a command line surely changes nothing that is there and sends nothing. */
export function onlyReads(text: string): boolean {
  const written = text.trim().replace(/(?:2>&1|[12&]?>>?\s*\/dev\/null)(?=\s|$)/g, " ");
  // fish runs what is in round brackets, ! is a command from before, a tab can finish a word, and braces and most variables can become an option
  if (!written || /[\v\f\u0085\u2028\u2029`<>()!{}\t]|\$(?!(?:HOME|PATH|USER|PWD|SHELL)"?(?:[\s/]|$))|\\(?:[^\w.*+?^$|/-]|$)/.test(written)) return false;
  // "-delete" is -delete to the program; what is quoted is one word
  // fish reads \x2d as a dash
  if (/\\\w/.test(written.replace(/'[^']*'|"[^"]*"/g, ""))) return false;
  // a quote in a comment pairs with one further down, and what lies between runs
  if (/(?:^|[\s;|&])#/.test(written) || (written.match(/'[^']*'|"[^"]*"/g) ?? []).some(quoted => breaks.test(quoted))) return false;
  const line = written.replace(/'[^']*'|"[^"]*"/g, quoted => quoted.slice(1, -1).replace(/[\s;|&*?[]/g, "_")).replaceAll("\\", "");
  if (/["']/.test(line)) return false;
  // the lines after an editor or a pager are typed into it
  if (line.split(/[\n\r]+/).slice(0, -1).some(row => !row.split(/\|\|?|&&|;/).every(part => quiet.test(part.trim())))) return false;
  return line.split(/\|\|?|&&|;|[\n\r]+/).map(part => part.trim().replace(/ +/g, " ")).every(part => !part.includes("&")
    && (part.match(/(?<= )--[^\s=]*/g) ?? []).every(option => longOptions.has(option.slice(2)))
    && (reads.has(part.split(" ")[0]) && !writes.test(part) || readsOnly.some(known => known.test(part)) && !/^(?:git|journalctl|date|docker|ip|pacman|yay|paru|systemctl) .*[*?[]/.test(part)));
}
// what ends by itself and reads no keys
const quiet = /^(?:$|(?:ls|ll|la|tree|pwd|cd|echo|printf|stat|file|du|df|free|uptime|uname|whoami|id|groups|date|which|type|mkdir|touch|basename|dirname|realpath|git (?:status|add))(?: |$)|(?:cat|head|wc) (?:-\S+ )*[^-\s])/;
// A long option that is not here may write a file or run a program.
const longOptions = new Set(("all color colour oneline stat shortstat numstat name-only name-status help version user system graph decorate since until after before author grep pretty format date no-pager cached staged " +
  "recursive ignore-case line-number files-with-matches include exclude exclude-dir context hidden no-ignore glob type iglob max-count word-regexp fixed-strings count only-matching human-readable almost-all long tree reverse sort group-directories-first time " +
  "max-depth depth summarize total lines follow bytes unit boot priority output-fields no-hostname no-legend state plain full failed unique numeric-sort key delimiter fields width utc iso-8601 unified brief side-by-side level noreport dirsfirst").split(" "));
// what the short options of the reading commands can still change
const writes = /^(?:history .|(?:sort|find|fd|rg|less|tree|file|uniq|diff|bat) (?:.* )?[*?[]|date (?:.* )?(?:-\w*s|\d{8})|less (?:.* )?(?:\+|-\w*[ok])|uniq (?:-\S+ )*(?:-|[^-]\S*) |printf -v|sort (?:.* )?-\w*o|tree (?:.* )?-\w*[or]|fd (?:.* )?-\w*x|bat cache|file (?:.* )?-\w*c|find (?:.* )?-(?!(?:i?name|i?path|type|maxdepth|mindepth|size|[acm]time|[acm]min|newer|not|o|a|and|or|empty|user|group|perm|print|print0|ls|prune|xdev|mount|\d+)(?: |$)))/i;

/** Why a step is the owner's to do, needs their yes, or is never done. `control` is what a click lands on. */
export function risk(step: Step, now: Moment, control?: Control, label = ""): Risk | undefined {
  if (now.look.held) return { refuse: "A password prompt, a question or a panel of the desktop itself is open, or the lock screen. The owner has to answer or close it. Call ask, then look again." };
  // Another window has rules of its own, and nothing here says which one lies there.
  const beside = (at: Point) => !!now.look.box && !within(now.look.box, at);
  const elsewhere = { refuse: "That lies outside the window in front. Bring its window to the front first, then look. For the bar, the dock or the launcher use a desktop command." };
  if ((step.do === "click" || step.do === "focus") && (control?.outside || "at" in step.target && (!control?.role || control.role === "screen text" || control.role === "document web") && beside(step.target.at))) return elsewhere;
  if (step.do === "drag" && beside(step.path[0])) return elsewhere;
  // words of the windows beside it say nothing about this one
  if (step.do !== "drag") now = { ...now, look: { ...now.look, controls: now.look.controls.filter(c => !c.outside) } };
  const front = now.look.windows.find(w => w.id === now.look.window), where = `in ${short(front?.title || front?.app || "this window", 50)}`;
  const ask = (what: string): Risk => ({ ask: `${what} ${where}?` });
  const hand = (what: string, on?: Control): Risk => ({ hand: `${what} ${where}`, on });
  const listed = now.look.controls.some(c => c.role !== "screen text");
  const inChat = chatApp.test(front?.app ?? "") || (!listed || browserApp.test(front?.app ?? "")) && webChat.test(front?.title ?? "");
  const devices = deviceApp.test(front?.app ?? "") || (!listed || browserApp.test(front?.app ?? "")) && deviceSite.test(front?.title ?? "");
  const chats = inChat || now.look.controls.some(c => takesText(c) && chatBox.test(c.name?.trim() ?? ""));
  const nearPassword = () => now.look.controls.some(c => c.role === "password text" || !listed && (c.name ?? "").length < 120 && (passwords.test(c.name ?? "") || drawnSecret.test(c.name ?? "")));
  const inField = now.focused && takesText(now.focused);
  // A check that asks whether a person is there is the owner's own, at every level: its tick, and every press, key
  // or typing inside the frame or dialog that holds it. What lies outside it is free to use as the page goes on.
  const checks = now.look.controls.filter((c, i) => holdsCheck(c) && !pageSays(c, now.look.controls, i));
  const aims = step.do === "drag" ? [step.path[0], step.path.at(-1)!] : step.do !== "key" && step.do !== "type" && "target" in step && "at" in step.target ? [step.target.at] : [];
  const inCheck = (on?: Control) => checks.some(c => !!c.box && (c === on || !!on?.box && within(c.box!, middle(on.box)) || aims.some(at => within(c.box!, at))));
  // What the keys could answer at all: a puzzle that waits for one, or a control on the screen that says it. The
  // invisible kind of check sits on very many pages and asks nothing, so it leaves the keys alone.
  const waiting = () => checks.some(c => /challenge|expires/iu.test(c.name ?? ""))
    || now.look.controls.some(c => !writesAbout.test(c.role) && (asksPerson(c.name) || holdsPressed.test(c.name ?? "")));
  // and only the keys that can answer it: what is typed, space, enter, the arrows, tab. Shift only presses the key
  // as a person does, so it is held as the plain one is; a chord with ctrl, alt or super, in the spellings the
  // hands take (vision/hands/keyboard.go), and escape, page up and down are for the page, whatever is on screen.
  const canAnswer = step.do !== "key"
    || !/(?:^|\+)(?:ctrl|control|alt|option|super|win|meta|logo|cmd|command)(?:\+|$)/i.test(step.keys)
      && !/^(?:esc\w*|page_?(?:up|down)|prior|next)$/i.test(step.keys);
  const told = (control?.name ?? label).trim();
  const shown = !control || !writesAbout.test(control.role);
  if (step.do === "key" || step.do === "type" ? inCheck(now.focused) || asksPerson(now.focused?.name) || !now.focused && waiting() && canAnswer
    : step.do !== "hover" && ((shown && asksPerson(told) || shown && !!checks.length && holdsPressed.test(told) || inCheck(control)))) {
    if (step.do === "key" || step.do === "type") return hand("Answer the check on screen: it asks for a person");
    if (shown && asksPerson(told)) return hand(`Tick “${short(told)}”: it asks for a person`, control);
    if (shown && holdsPressed.test(told)) return hand(`Hold “${short(told)}”: it asks for a person`, control);
    return hand(`Press ${told ? `“${short(told)}”` : "what is under the pointer"} in the check that asks for a person`, control);
  }
  // one drawn in a page, as VS Code and web consoles have, is a text field to the outside
  const terminalName = (into?: Control) => !!into && /\b(?:terminal|xterm|console|shell)\b/i.test(into.name ?? "") && !searches.test((into.name ?? "").trim());
  const pageTerminal = !!inField && terminalName(now.focused);
  const inTerminal = terminalApp.test(front?.app ?? "") || !inField && remoteApp.test(front?.app ?? "") && !now.look.controls.some(c => /^(?:dialog|alert)$/.test(c.role)) || now.focused?.role === "terminal" || pageTerminal || !inField && !!now.look.typing;
  // A picture does not say where the text went, and what is written in an empty field is gone once something is typed there.
  const maySend = !listed && !inTerminal && !now.focused && !undoes.test(front?.app ?? "");
  // Any form in a page can be sent with Enter, and any key can be a shortcut. A list that was cut short is trusted no more than a page.
  const page = !!now.look.cut && !undoes.test(front?.app ?? "") || browserApp.test(front?.app ?? "") || mailApp.test(front?.app ?? "") || now.look.controls.some(c => c.role === "document web")
    // a picture of several windows, and it is not known where this one ends
    || !listed && !now.look.box && now.look.windows.length > 1 && !inTerminal;
  const filled = now.filled || now.look.controls.some(c => field(c) && c.role !== "spin button" && !!c.value?.trim() && !searching(c));
  // a command line that held something before this agent typed is not known
  const line = { edited: now.edited || !now.typed && !!now.look.typing && !emptyPrompt(now.line) || pageTerminal && !now.look.typing };
  const talks = (text = "") => text.length < 60 && (messageField.test(text) || searches.test(text.trim()));
  // Whether typed text may be a password's. The terminal knows for sure; the words in a picture are only read.
  const secret = { refuse: "Passwords and codes are the owner's to type. Call ask so they do it themselves." };
  const named = (into?: Control) => holdsSecret(now.look, into);
  // Buttons of a question and lines of a menu take their letter alone.
  // With a password on the screen the next press signs in, whatever the button is called.
  const signsIn = now.look.controls.some(c => c.role === "password text" && !c.off);
  const letters = () => !!now.menuOf || now.look.controls.some(c => c.role === "menu item" && !c.off && riskWord(c.name)) || !!now.menu || (listed || !now.aimed) && !!(riskyDialog(now.look) || listed && !page && openQuestion(now.look));
  const hidden = (into?: Control, text = ""): Risk | undefined => {
    if (named(into) || now.look.typing === "secret") return secret;
    if (now.menu === "open" || !inTerminal && !(into && takesText(into)) && letters()) return { refuse: "A question or a menu is open, and a letter can press something in it. Press the button itself, or close it with escape first." };
    if (into && takesText(into) && !(into === now.focused && inTerminal)) return undefined;
    // a space presses the button that has the focus
    if (listed && !inTerminal && text.includes(" ") && pressed("Space")) return { refuse: "The keys do not go to a field here, and a space presses what has the focus. Click the field first, or use set." };
    if (into && !inTerminal && !page) return undefined;
    // "Continue? [Y/n]" can take the letter alone
    const own = emptyPrompt(now.line) || !!now.typed && standsAlone(now.line, now.typed, now.prompt);
    if (inTerminal && !own && (asksYes.test(now.line ?? "") || now.line?.trim() && [...text].length === 1 && !editing(now.line))) return hand(`Answer “${short(now.line)}”`);
    // a shell and an editor read a password the way they read anything, so their last line has a say too
    if (inTerminal && now.look.typing === "open") return secretPrompt.test(now.line ?? "") ? secret : now.line || now.mayType ? undefined : unsure(text);
    if (pageTerminal && !now.look.typing) return nearPassword() ? secret : now.mayType ? undefined : unsure(text);
    if (inTerminal || now.look.typing === "unknown") return nearPassword() ? secret : { refuse: "What runs in this terminal cannot be seen from here (ssh, tmux, a program that hides its keys), so it could be a password prompt. Open a terminal of another app for your own commands, or call ask so the owner types it." };
    if (listed) return nearPassword() ? secret : page ? { refuse: "Nothing here is known to be a field, and a page can take a single letter as a shortcut that sends or deletes. Click the field first, use set, or press the button itself." + (text.includes("\t") ? " After a tab it is not known where the keys go: write key tab as a line of its own, then look." : "") } : into || now.mayType || [...text].length === 1 || undoes.test(front?.app ?? "") ? undefined : unsure(text);
    if (secretName(now.aimed?.label) || secretName(now.aimed?.word)) return secret;
    if (talks(now.aimed?.word)) return undefined;
    if (nearPassword()) return secret;
    // a field of dots has no words, so no words is no proof
    return inChat && now.look.controls.some(c => talks(c.name)) || now.mayType ? undefined : unsure(text);
  };
  // A file that runs by itself later, by the name of what is open, or by what a dialog or a file manager puts there.
  const files = fileApp.test(front?.app ?? ""), web = browserApp.test(front?.app ?? "");
  // where the keys go says nothing about a click
  const shell = terminalApp.test(front?.app ?? "") || remoteApp.test(front?.app ?? "") || inTerminal && (step.do === "key" || step.do === "type" || step.do === "set");
  const open = shell || web || files && /^config(?=$|\s)/.test(front?.title ?? "") ? undefined : startsLater(front?.title);
  // a dialog drawn in a page is the page's, not one that picks a file
  const top = web ? now.look.controls.findIndex(c => c.role === "document web") : -1, outer = top < 0 ? now.look.controls : now.look.controls.slice(0, top);
  const asked = /portal/i.test(front?.app ?? "") || outer.some(c => /^(?:dialog|alert)$/.test(c.role) && !c.off);
  const writes = (c: Control) => takesText(c) && !c.states?.includes("multi-line") && !searching(c) && !(web && c === addressBar(now.look)), row = (c: Control) => /item|cell|icon|check|tab$/.test(c.role) && !/menu/.test(c.role);
  // To open a file only reads it. A question about saving lists the files it is about; beside a name to fill in they are only what is in the folder.
  const asks = asked ? [front?.title, ...outer.filter(c => /^(?:dialog|alert|button|label|heading|static)$/.test(c.role) && !c.off).map(c => c.name)].filter(text => text && text.length < 160) as string[] : [], keeps = asks.some(text => saving.test(text));
  // what the dialog is called says more than a button in it, which can be "Create Folder"
  const titled = outer.filter(c => c.role === "dialog" && !c.off && c.name?.trim()).map(c => c.name!), heads = titled.length ? titled : [front?.title ?? ""];
  const reading = asked && !keeps && !asks.some(text => /\b(?:move|copy|extract|export|destination|rename)\b/i.test(text))
    && (heads.some(text => opening.test(text) || /^(?:new|create) folder$/i.test(text.trim())) || !heads.some(text => placing.test(text)) && asks.some(text => opening.test(text))), lists = keeps && !outer.some(writes);
  // a value with a space in it is a sentence, unless a dialog asks for a name; a code editor also has fields to find and replace in
  const names = (c: Control) => writes(c) && (asked || files || !/\s/.test(c.value?.trim() ?? "") && (!codeApp.test(front?.app ?? "") || /name/i.test(c.name ?? "")));
  const goes = (c: Control) => takesText(c) ? names(c) ? startsLater(c.value) : undefined
    : lists && row(c) ? startsLater(c.name)
    : c.off ? undefined
    : /button/.test(c.role) || files && /menu item/.test(c.role) ? startFolder.test(c.name ?? "") && !/\s/.test(c.name!.trim()) ? c.name : undefined
    // one click on a folder and "Select" takes that folder, as much as going into it does
    : asked && row(c) && (c.states?.includes("selected") || c === now.focused) && startFolder.test(c.name ?? "") ? startsLater(c.name)
    : files && !asked && row(c) && (c.states?.includes("selected") || c === now.focused) ? c.name?.trim() === "config" ? undefined : startsLater(c.name)
    : asked && /^(?:dialog|alert|label|static|heading)$/.test(c.role) ? startsLater(c.name) : undefined;
  const list = !web && !shell && !files && !now.look.controls.some(c => c.states?.includes("multi-line")) && (startList.test(front?.title ?? "") || /tweak/i.test(front?.app ?? "") && now.look.controls.some(c => startList.test(c.name ?? "") && (c.role === "heading" || c.states?.includes("selected")))) ? "what starts at login" : undefined;
  // a name written in the list itself is taken by whatever is pressed next
  const naming = !asked && (files || codeApp.test(front?.app ?? "")) ? now.look.controls.find(c => names(c) && !/\//.test(c.value ?? "") && goes(c)) : undefined;
  // Dolphin does not list the field it renames in, so there the text that was typed is all there is to go by
  const inName = inField && names(now.focused!) && (files || codeApp.test(front?.app ?? "")), unlisted = files && !inField && !outer.some(c => names(c) && !/\//.test(c.value ?? ""));
  const last = asked || !(inName || unlisted) ? "" : (now.typed ?? "").trim().split(breaks).pop()!, stands = inName ? now.focused!.value?.trim() ?? "" : "";
  const renamed = last && !last.includes("/") ? [last, last + stands, stands + last].map(startsLater).find(Boolean) : undefined;
  // of a name that was changed in part nobody knows the whole
  const blind = !asked && unlisted && (now.renaming === "part" || now.renaming === "selected") && { refuse: "This app does not say what the new name is now. Press ctrl+a and type the whole name, then press enter, or leave it with escape." };
  const editsName = /^(?:(?:shift\+)?.|escape|(?:(?:ctrl|shift)\+)*(?:left|right|home|end|backspace|delete)|ctrl\+[az])$/iu;
  const placed = shell || web && !asked || reading ? undefined : list ?? (files ? open : undefined) ?? outer.map(goes).find(Boolean) ?? renamed ?? (asked && now.typed && now.typed.length < 300 && !breaks.test(now.typed) ? startsLater(now.typed) : undefined);
  // of a window that is only a picture any word can be anything, so it counts for a press that saves, or where something is asked
  const seen = shell || listed ? undefined : now.look.controls.map(c => (c.name ?? "").trim().split(/\s+/).length < 4 ? startsLater(c.name) : undefined).find(Boolean), seenAsked = !!seen && now.look.controls.some(c => cancels.test(c.name?.trim() ?? ""));
  const others = () => now.look.controls.filter(row).map(c => startsLater(c.name)).find(Boolean);
  const later = placed ?? open ?? seen, starts = list && placed === list ? "the list of what starts at login" : `“${short(later)}”, which can run by itself later,`;
  const typing = (text: string) => `Type ${text || now.clip ? whole(text || now.clip!, 200) : "what is on the clipboard"}`;
  const unsure = (text: string): Risk => ({ ...ask(typing(text)), typing: true });
  const tabbed = { refuse: "A tab in a terminal can run a part of the line. Leave it out and write names in full." };
  const card = { refuse: "Card numbers are the owner's to type. Call ask so they fill it in." };
  const cardIn = (text: string) => {
    // a card has its own box for every four digits; a table of numbers is not one
    const before = now.digits ?? [], [first, ...others] = text.trim().split("\t"), set = step.do === "set";
    const pieces = (set ? [...before, text] : [...before.slice(0, -1), (before.at(-1) ?? "") + first, ...others]).map(piece => piece.replace(/[ -]/g, "")).filter(Boolean);
    const boxes = pieces.some((_, i) => [2, 3, 4].map(n => pieces.slice(i, i + n))
      .some(run => /^(4,4,4,4|4,6,5|8,8|4,12|12,4|4,4,8|8,4,4)$/.test(String(run.map(p => p.length))) && cardNumber(run.join(""))));
    return boxes || cardNumber(text) || pieces.some(cardNumber) || !set && cardNumber(`${now.focused?.value?.trim() ?? ""}${text.trim()}`);
  };
  // leaving the field takes the name as well
  if ((/^(?:window|open|scroll|drag|focus)$/.test(step.do) || step.do === "click" && step.button && step.button !== "left") && (blind || renamed && now.renaming)) return blind || { refuse: `The new name “${short(last)}” still stands in its field, and that would take it. Leave it with escape, or press enter, which is the owner's to do.` };
  if (step.do === "type" || step.do === "set") {
    const into = step.do === "set" ? control : now.focused;
    // typed, these are Backspace and Delete, and take away what the owner was shown
    if (controlKeys.test(step.text)) return { refuse: "That text holds a control character. Leave it out." };
    if (step.do === "set" && !(into && takesText(into))) return { refuse: "Only a field can be set, and that is none as far as is known. Typed at a button, the text would press it." };
    if (step.do === "set" && (into?.role === "terminal" || inTerminal && !(into && field(into) && into.name && into !== now.focused) || terminalName(into))) return { refuse: "A terminal is typed into: click it, then use type." };
    if (inTerminal && step.text.includes("\t")) return tabbed;
    // a tab goes on to a field that is not known
    const barred = step.do === "set" ? named(into) && secret : hidden(into, step.text) ?? (step.text.includes("\t") && hidden(undefined, step.text));
    if (barred && barred.refuse) return barred;
    if (now.bar && breaks.test(step.text)) return { refuse: "Write key enter as a line of its own, so it is seen where it goes." };
    if (cardIn(step.text)) return card;
    if (step.do === "set") return undefined;
    if (open && /vim|neovide/i.test(front?.app ?? "") && /Z[ZQ]/.test(`${now.typed ?? ""}${step.text}`.slice(-step.text.length - 1))) return { refuse: "In vim ZZ writes the file at once, and saving this one is the owner's. Leave it out, and use :w and key enter." };
    const typed = `${now.typed ?? ""}${step.text}`;
    // in vi it writes the file and leaves
    if (inTerminal && /Z[ZQ]/.test(typed.slice(-step.text.length - 1)) && !(now.look.typing === "open" && (now.line?.trim() !== "~" && emptyPrompt(now.line) || !line.edited && now.typed))) return { refuse: "In an editor ZZ writes the file at once. Leave it out, and use :w and key enter." };
    if ((page || inTerminal) && (step.text.slice(step.text.trimEnd().length).match(/[\n\r]/g)?.length ?? 0) > 1) return { refuse: "End with one line break at most: each one can press something." };
    if (!inTerminal && now.focused && !now.focused.states?.includes("multi-line") && !undoes.test(front?.app ?? "") && /[\n\r][^]*[\n\r]/.test(step.text)) return { refuse: "That field has one line, and each line break presses something. Type one line, then look." };
    // a tab leaves the field, and a space after it presses what comes next
    const pressed = breaks.test(step.text) || files && step.text.includes("\t") ? risk({ do: "key", keys: breaks.test(step.text) ? "enter" : "tab" }, { ...now, typed, renaming: now.renaming === "open" ? "part" : now.renaming === "selected" ? "whole" : now.renaming, line: now.line === undefined ? undefined : now.line + step.text, edited: line.edited, focused: /\t[^]*[\n\r]/.test(step.text) && !inTerminal && !(undoes.test(front?.app ?? "") && /table|cell|sheet/.test(now.focused?.role ?? "")) ? undefined : now.focused })
      : /\t.* /.test(step.text) ? risk({ do: "key", keys: "space" }, { ...now, typed, focused: undefined }) : undefined;
    // the owner cannot press half of a step
    if (pressed?.hand) return { refuse: `A line break or a tab in that text presses something that is the owner's to press (${pressed.hand}). Type the text without it, then write the key as a line of its own. For a text of several lines use set, or paste it.` };
    return pressed ?? (barred || undefined);
  }
  if (step.do === "key") {
    // zsh runs the line with alt+a, bash opens an editor with ctrl+x ctrl+e, k9s kills with ctrl+k: only keys that surely run nothing
    const plainKeys = /^(?:(?:shift|ctrl|alt)\+)?(?:left|right|up|down|home|end|page_?up|page_?down|prior|next)$|^(?:ctrl\+)?(?:backspace|delete)$|^(?:tab|shift\+tab|escape|esc|(?:kp_)?space|(?:shift\+)?.)$|^ctrl\+[uwaelg0=+-]$|^(?:ctrl\+shift|shift\+ctrl)\+(?:[acfntv+=-]|plus|minus|page_?up|page_?down|tab)$|^ctrl\+(?:tab|plus|minus|page_?up|page_?down)$/u;
    const keys = chord(step.keys).replace(/(?:return|kp_enter|iso_enter|3270_enter|linefeed)$/, "enter");
    if (!keyNames.test(keys.replace(/^(?:(?:ctrl|shift|alt)\+)*(?=.)/, ""))) return { refuse: "Name the key, such as enter, with ctrl, shift or alt." };
    // the first press can open what the second one answers
    if ((step.repeat ?? 1) > 1 && pressesFocus(keys) && !(inField && !enters.test(keys))) return { refuse: "Press that once, then look." };
    if (inTerminal && /^(?:ctrl\+v|shift\+insert)$/.test(keys)) return { refuse: "Terminals paste what was last selected with that, or take the next key as it is. Use key ctrl+shift+v." };
    if (inTerminal && /^(?:shift\+z|Z)$/i.test(step.keys) && step.keys !== "z") return { refuse: "Write capitals with type, not as keys." };
    if (/^\d$/.test(keys) && !inTerminal) { const digit = risk({ do: "type", text: keys }, now); if (digit) return digit; }
    const barred = (pastes(keys) || /^(shift\+)?.$/u.test(keys)) && hidden(now.focused, pastes(keys) ? "" : step.keys);
    if (barred && barred.refuse) return barred;
    if (pastes(keys) && now.clip && cardIn(now.clip)) return card;
    if (blind && !editsName.test(keys)) return blind;
    if ((placed ?? open) && /^ctrl\+(?:\w+\+)*s$/.test(keys)) return hand(`Press ${step.keys} to save ${starts}`);
    // Save All
    if (/^ctrl\+(?:shift\+)?l$/.test(keys) && /kate|kwrite|gedit|xed|pluma|texteditor/i.test(front?.app ?? "") && (open ?? others())) return hand(`Press ${step.keys} to save “${short(open ?? others())}”, which can run by itself later,`);
    // the File menu has its Save, and the letter after it is a key like any other
    if (open && !files && (mnemonic.test(keys) || keys === "f10")) return hand(`Press ${step.keys} in ${starts}`);
    if (placed && (files && (pastes(keys) || /^ctrl\+[cx]$/.test(keys)) && !inField || enters.test(keys) && (inField ? writes(now.focused!) || asked && !searching(now.focused!) : asked && !/button/.test(now.focused?.role ?? "")) || renamed && (now.renaming ? !editsName.test(keys) : /tab$/.test(keys) || enters.test(keys)) || naming && /tab$/.test(keys) || asked && mnemonic.test(keys)) || seenAsked && mnemonic.test(keys)) return hand(`Press ${step.keys} for ${starts}`);
    if (/vim|neovide/i.test(front?.app ?? "") && !shell && enters.test(keys) && (open ?? startsLater(now.typed))) return hand(`Press ${step.keys} for “${short(open ?? startsLater(now.typed))}”, which can run by itself later,`);
    if (devices && /(?:^|\+)(?:enter|space|kp_space)$/.test(keys)) return hand(`Press ${step.keys}, which can send to a device,`);
    // a paste with a line break in it runs, and only what this agent copied is known
    if (inTerminal && pastes(keys) && !now.clip) return { refuse: "What is on the clipboard now is not known, and a paste can run it. Copy the text again with clipboard, or type it." };
    if (inTerminal && pastes(keys) && breaks.test(now.clip!)) return !line.edited && onlyReads(`${now.typed ?? ""}${now.clip}`) ? ask(`Run ${whole(`${now.typed ?? ""}${now.clip}`, 400)}`)
      // an editor with a terminal in it: which of the two takes it cannot be seen
      : codeApp.test(front?.app ?? "") && !terminalApp.test(front?.app ?? "") ? hand(`Paste ${whole(now.clip!, 200)}`)
      : { refuse: "A paste with a line break runs at once, and running this is the owner's to do. Paste it without the line break, then write key enter." };
    if (barred) return barred;
    // zsh runs $(…) to complete it, and takes the letter after an escape as a shortcut: there escape and then a is Enter
    if (inTerminal && /^(?:(?:shift\+)?tab|esc|escape)$/.test(keys) && now.look.typing !== "unknown" && (now.typed?.trim() || now.line?.trim()) && !emptyPrompt(now.line) && !(editing(now.line) && !now.typed?.includes(now.line!.trim()))
      && !(keys.endsWith("tab") && !!now.typed && !now.edited && standsAlone(now.line, now.typed, now.prompt) && onlyReads(now.typed))) return keys.endsWith("tab") ? tabbed : { refuse: "After escape a shell takes the next letter as a shortcut, and that can run the line. Clear it with key ctrl+u." };
    if (inTerminal && now.look.typing !== "open" && /(?:delete|backspace)$/.test(keys)) return hand(`Press ${step.keys}`);
    if (/emacs/i.test(front?.app ?? "") && /^ctrl\+[cx]$/.test(keys)) return hand(`Press ${step.keys}`);
    if (inTerminal && !pastes(keys) && (!enters.test(keys) && !plainKeys.test(keys))) return hand(`Press ${step.keys}`);
    if (!inTerminal && inChat && !chatKeys.test(keys)) return hand(`Press ${step.keys}`);
    if (!inTerminal && browserApp.test(front?.app ?? "") && webCode.test(front?.title ?? "") && !codeKeys.test(keys) && !/^ctrl\+(?:[trkd0-9]|tab|shift\+tab)$/.test(keys)) return hand(`Press ${step.keys}, which can run something,`);
    if (!inTerminal && (codeApp.test(front?.app ?? "") || sqlApp.test(front?.app ?? "")) && !codeKeys.test(keys)) return hand(`Press ${step.keys}, which can run something,`);
    // Pages take it for their own Save or Update, and that can be public at once. An editor in the web keeps drafts.
    if (keys === "ctrl+s" && browserApp.test(front?.app ?? "") && !codeApp.test(front?.app ?? "") && !webEditor(now.look, front?.title)) return hand("Press ctrl+s to save on this page");
    if (enters.test(keys) && fileApp.test(front?.app ?? "")) {
      // in the search Enter opens what was found, and some views do not say what is selected
      const rows = now.look.controls.filter(c => /item|cell|icon/.test(c.role) && c.name?.trim()), chosen = [now.focused, ...rows.filter(c => c.states?.includes("selected"))].filter(c => c && /item|cell|icon/.test(c.role));
      if (inField ? searching(now.focused!) && rows.some(c => programs.test(c.name!)) : chosen.some(c => programs.test(c!.name?.trim() ?? ""))) return hand("Press Enter to run the selected program");
      if (!inField && !chosen.length && !now.look.controls.some(c => /^(?:dialog|alert)$/.test(c.role)) && !/button/.test(now.focused?.role ?? "")) return hand("Press Enter to open what is selected");
    }
    // which line of the menu it presses is not known
    if ((enters.test(keys) && (inTerminal || !terminalOnly.test(keys)) || /(^|\+)(kp_)?space$/.test(keys)) && (now.menu === "open" || now.menu && !inField && !inTerminal)) return hand(`Press ${step.keys} in the open menu`);
    // a document takes it back, a file picked in the dialog over it does not
    const undone = undoes.test(front?.app ?? "") && !now.look.controls.some(c => /^(?:dialog|alert)$/.test(c.role));
    if (/(^|\+)(delete|del|kp_delete)$/.test(keys) && !inTerminal && (keys.includes("shift") || !inField && !undone)) return hand("Press Delete");
    if (/github|gitkraken|gittyup|git-?cola|sourcetree/i.test(front?.app ?? "") && /^ctrl\+(?:shift\+)?p$/.test(keys) || /evolution/i.test(front?.app ?? "") && keys === "ctrl+e") return hand(`Press ${step.keys}`);
    // some mail apps bin a mail with these
    if (/^(ctrl\+)?(shift\+)?backspace$/.test(keys) && !inField && !inTerminal && !undone || /^ctrl\+(shift\+)?d$/.test(keys) && !inTerminal && !(keys === "ctrl+d" && browserApp.test(front?.app ?? "") && !/mail|outlook|inbox/i.test(front?.title ?? ""))) return hand(`Press ${step.keys}`);
    if (/(^|\+)(kp_)?space$/.test(keys)) return inTerminal && now.look.typing !== "open" ? hand("Press Space") : inField || inTerminal || now.focused?.role === "document web" ? undefined : pressed("Space");
    const letter = !inTerminal && mnemonic.exec(keys)?.[1];
    if (letter) {
      // a menu of the bar comes before a button that is only in the toolbar
      const menu = listed && now.look.controls.some(c => /^menu/.test(c.role) && c.name?.trim().toLowerCase().startsWith(letter));
      const dialog = riskyDialog(now.look) || !page && openQuestion(now.look), button = now.look.controls.find(c => pressable(c) && (c.name ?? "").toLowerCase().includes(letter) && (riskWord(c.name) || !menu && !/menu item/.test(c.role) && (ending(c, (c.name ?? "").trim()) || reaching((c.name ?? "").trim()))));
      return button || dialog || page && (!/[def]/.test(letter) || keys !== `alt+${letter}`) ? hand(`Press ${keys}`) : undefined;
    }
    if (!enters.test(keys) || terminalOnly.test(keys) && !inTerminal) return undefined;
    if (inTerminal) {
      const known = !!now.typed && !(now.edited || pageTerminal && !now.look.typing);
      const alone = known && standsAlone(now.line, now.typed!, now.prompt);
      return alone && onlyReads(now.typed!) ? ask(`Run ${whole(now.typed!, 400)}`)
        : hand(`Press Enter to run ${alone || known && now.line === undefined ? whole(now.typed!, 400) : `what is on the command line${now.typed ? `, where ${whole(now.typed, 400)} was typed,` : ""}`}`);
    }
    if (signsIn && !(inField && (seeks(now.focused!.name) || now.focused!.role === "search box"))) return hand("Press Enter to sign in");
    const dialog = riskyDialog(now.look);
    if (dialog) return hand(`Press Enter on “${short(dialog)}”`);
    const name = now.focused?.name ?? "";
    // only the start of a long address is known
    if ((now.bar || now.focused === addressBar(now.look)) && now.focused?.value?.endsWith("…")) return hand("Press Enter to open a very long address");
    if (actingAddress(now.focused?.value) || actingAddress(now.typed)) return hand(`Press Enter to open ${whole(actingAddress(now.focused?.value) ? now.focused!.value! : now.typed!, 200)}`);
    // "Search or type a message" is for both
    const addressed = !!now.bar || !!now.focused && now.focused === addressBar(now.look), talking = /\b(?:message|reply|comment)\b/i.test(name);
    const orders = commands.test(name) || !bar.test(name) && !addressed && !fileApp.test(front?.app ?? "") && (codeApp.test(front?.app ?? "") || webCode.test(front?.title ?? "") ? /^(?:[>/]\s*\p{L}|(?:task|debug|ext|term)\s)/iu : /^[>/]\s*\p{L}/u).test((now.focused?.value ?? now.typed ?? "").trim());
    // in a picker it sends the first one found
    if ((orders || chats && pickers.test(name)) && inField) return hand(`Press Enter in “${short(name)}”`);
    if (!talking && (seeks(name) || now.focused?.role === "search box" && !riskWord(name))) return undefined;
    // the field says best what it holds
    const holds = inField && now.focused!.value?.trim(), text = now.edited ? undefined : now.typed;
    const own = named(now.focused) || [holds, text].some(value => value && cardNumber(value));
    const says = own ? undefined : holds && (!text || holds.replace(/\s+/g, " ").includes(text.replace(/\s+/g, " ").trim())) ? holds : holds ? undefined : text;
    if (inChat || messageField.test(name) || /ctrl\+.*enter$/.test(keys) && !(undoes.test(front?.app ?? "") && !now.look.controls.some(c => /^(?:dialog|alert)$/.test(c.role)))) {
      return hand(says ? `Press ${step.keys} to send ${whole(says, 200)}` : `Press ${step.keys} to send the message`);
    }
    if (!talking && endsInSearch.test(name.trim()) && !riskWord(name)) return undefined;
    if (now.menuOf) return hand(`Press Enter in the menu of “${short(now.menuOf)}”`);
    if (!listed && !now.focused && !inTerminal && seeks(now.aimed?.word)) return undefined;
    if (maySend && !searches.test(now.aimed?.word?.trim() ?? "")) return hand(!now.typed || own ? "Press Enter" : `Press Enter to ${inChat ? "send" : "submit"} ${now.edited ? "what was typed" : whole(now.typed, 200)}`);
    // the button it presses can be below the fold or called anything, and a box of several lines can be a chat
    if (page && (listed ? inField || !now.focused || !/button|link|menu item|tab$|(?:tree|list) item/.test(now.focused.role) : !searches.test(now.aimed?.word?.trim() ?? "")))
      return hand(says ? `Press Enter to submit ${whole(says, 200)}` : `Press Enter${name && inField ? ` in “${short(name)}”` : ""}`);
    // a chat app that is not known has a low field without a name; an editor's is the window
    // a paragraph of a document takes a new line
    if (inField && undoes.test(front?.app ?? "") && !/entry|combo/.test(now.focused!.role) && !now.look.controls.some(c => /^(?:dialog|alert)$/.test(c.role))) return undefined;
    if (inField && !fileApp.test(front?.app ?? "") && !name.trim() && (now.focused!.value?.trim() || now.typed) && !((now.focused!.box?.[3] ?? 0) > 150)) return hand(says ? `Press Enter to submit ${whole(says, 200)}` : "Press Enter");
    // in a field of several lines Enter is a new line
    if (inField && now.focused!.states?.includes("multi-line")) return undefined;
    // what was typed went somewhere this app does not tell
    if (listed && now.typed?.trim() && !now.focused && !undoes.test(front?.app ?? "")) return hand(`Press Enter after ${now.edited ? "what was typed" : whole(now.typed, 200)}`);
    return pressed("Enter");
  }
  // Enter and Space press what has the focus. In a field Enter presses the form's own button.
  function pressed(key: string): Risk | undefined {
    const itself = now.focused && !inField && now.focused.role !== "document web" ? risk({ do: "click", target: { name: now.focused.name ?? "" } }, now, now.focused) : undefined;
    if (now.focused && option(now.look, now.focused)) return itself;
    // on a list or a box Enter goes to the button the dialog has for it
    if (itself || now.focused && !inField && now.focused.role !== "document web" && (key !== "Enter" || !/item|cell|check|radio|list|row/.test(now.focused.role))) return itself;
    const asks = now.look.controls.some(c => /dialog|alert/.test(c.role)) || !undoes.test(front?.app ?? "");
    // Which button of the window it presses is not known, so the owner is told the key. A formula bar has an Accept of its own.
    const button = now.look.controls.some(c => pressable(c) && !/link/.test(c.role) && !c.off && (riskWord(c.name) || (ending(c, (c.name ?? "").trim()) || /button/.test(c.role) && asks && reaching((c.name ?? "").trim()))) && !onlyConsent(now.look, c.name) && !(undoes.test(front?.app ?? "") && /^accept$/i.test((c.name ?? "").trim())));
    const question = page || inField && !/^Enter/.test(key) ? undefined : openQuestion(now.look);
    const unknown = question !== undefined && now.look.controls.some(c => c.role === "button" && !c.off && c.name?.trim() && !ordinary(c.name) && !backsOut.test(c.name.trim()) && !/…$|\.\.\.$/.test(c.name) && (question || !goesOn.test(c.name.trim()) && !ends.test(c.name.trim())));
    return button || unknown || page || now.menuOf ? hand(`Press ${key}${inField && now.focused!.name ? ` in “${short(now.focused!.name)}”` : ""}`, inField ? now.focused : undefined) : undefined;
  }
  const closeFirst = { refuse: `A menu is open and can lie over that. Press key escape first${page ? "" : ", or click a line of the menu by its point in the picture"}.` };
  if (step.do === "drag") {
    // a line of a menu is chosen where the button is let go
    const unplaced = now.look.controls.some(c => c.role === "menu item" && !c.box && !c.off) && now.look.controls.some(c => c.box);
    if (now.menu === "open" || unplaced) return closeFirst;
    // pressed and let go on the same button is a click
    const [start, end] = [step.path[0], step.path.at(-1)!], [from, to] = [start, end].map(at => controlAt(now.look.controls, at));
    const wide = Math.abs(end[0] - start[0]), high = Math.abs(end[1] - start[1]), click = (on?: Control) => risk({ do: "click", target: { at: start } }, now, on, on?.name || "what is under it");
    if (from && from === to && pressable(from) || now.look.controls.some(c => pressable(c) && c.role !== "screen text" && c.box && !c.off && within(c.box, start) && within(c.box, end)) || Math.hypot(wide, high) < 12) return click(from);
    // a press on a menu opens it, and letting go further down chooses what was not there to be read
    if (now.menu && !undoes.test(front?.app ?? "")) return hand("Drag where a menu can be open");
    if (from && (/menu|button|combo|switch|toggle/.test(from.role) || from.role === "screen text" && /^(?:file|edit|view|message|mailbox|tools|actions?|account|window|selection|image|terminal|help|datei|bearbeiten|fichier|édition|archivo|editar|modifica|arquivo|menu|more|⋮|☰|…)$/iu.test(from.name?.trim() ?? ""))) return { refuse: "A drag that starts on a button or a menu can choose what opens under it. Use click." };
    // a program in a terminal takes the press before the drag
    if (inTerminal) { const found = click(from); if (found) return found; }
    // where buttons are not listed, both ends of a short one can lie in the same button, and its word is smaller than it
    if ((wide < 160 || !listed) && high < 48 && (!listed || (page || inChat) && !(from && (takesText(from) || /slider|scroll|cell|item|image|canvas/.test(from.role))))) {
      const near = now.look.controls.filter(c => c.role === "screen text" && pressable(c) && c.box && Math.min(start[0], end[0]) < c.box[0] + c.box[2] + 40 && Math.max(start[0], end[0]) > c.box[0] - 40 && Math.min(start[1], end[1]) < c.box[1] + c.box[3] + 16 && Math.max(start[1], end[1]) > c.box[1] - 16);
      for (const on of [...near, from]) { const found = click(on); if (found) return found; }
      if (inChat && !from) return hand("Press what is under the pointer");
    }
    const things = now.look.controls.filter(c => c.role !== "document web"), ends = [step.path[0], step.path.at(-1)!].map(at => controlAt(things, at)?.name ?? "");
    if (beside(step.path.at(-1)!)) return hand(`Drag “${short(ends[0] || "this")}” to the other window`);
    if (!web && (files && open || startFolder.test(ends[1]) || files && ends[0].trim() !== "config" && startsLater(ends[0]))) return hand(`Drag “${short(ends[0] || "this")}”, which can run by itself later,`, controlAt(things, step.path[0]));
    // a bin with no name could be under the end of it
    return [step.path[0], step.path.at(-1)!].some(at => things.some(c => c.box && within(c.box, at) && riskWord(c.name))) || page && things.some(c => /\b(?:slide|swipe|drag) to\b/i.test(c.name ?? "")) || bins.test(ends[1]) || /\bbin\b/i.test(ends[1]) || !ends[1] && fileApp.test(front?.app ?? "") ? hand(`Drag “${short(ends[0] || "this")}”${ends[1] ? ` to “${short(ends[1])}”` : ""}`, controlAt(things, step.path[0])) : undefined;
  }
  if (step.do === "open" && actingAddress(step.what)) return { refuse: "Opening that address can do the thing at once. Open the page it belongs to, so the owner can press the button there." };
  // focusing a point is a click on it
  if (step.do === "focus" ? !("at" in step.target) : step.do !== "click") return undefined;
  // a line of an open menu takes either button
  if (step.do === "click" && step.button === "right" && !now.menu && !/^menu/.test(control?.role ?? "") && !now.look.controls.some(c => c.role === "menu item" && !c.box && !c.off)) return undefined;
  // on a photo of a page two clicks are a like
  if (step.do === "click" && (step.count ?? 1) > 1 && page && /^(?:image|canvas|figure|section|video)$/.test(control?.role ?? "") && !webEditor(now.look, front?.title)) return { refuse: "Click that once: two clicks on a picture of a page can like it. To select a word, double-click it by its point in the text." };
  const pasted = { refuse: "That pastes what is not known, and it can run at once. Copy the text with clipboard and use key ctrl+shift+v, or type it." };
  // the middle button pastes what was last selected, line breaks and all
  if ((inTerminal || control?.role === "terminal" || terminalName(control)) && step.do === "click" && step.button === "middle") return pasted;
  if ("target" in step && /^(?:dialog|alert)$/.test(control?.role ?? "") && !("at" in step.target)) return { refuse: `That is the ${control!.role} itself, not something to press in it. Name the control by its ref.` };
  if (now.menu === "open" && control?.ref) return closeFirst;
  // GTK 3 lists its menu but not where it is
  if (!/^menu/.test(control?.role ?? "") && now.look.controls.some(c => c.role === "menu item" && !c.box && !c.off) && now.look.controls.some(c => c.box)) return { refuse: "A menu is open, and what it lies over is not known. Click its line by name or ref, or press key escape first." };
  if (now.menu && !control) return hand(`Press ${label.trim() ? `what looks like “${short(label)}”` : "what is under the pointer"}, which can be a line of a menu,`);
  if (!control && !label.trim()) return { refuse: 'Say what is at that point: click 640,360 "Save button".' };
  if (devices && !deviceFree.test(control?.name?.trim() ?? "") && !(control && field(control))) return hand(`Press “${short(control?.name || label)}”`, control);
  // Writing a start file is preparing it. Saving it, or putting one in its place, is the owner's.
  const wanted = (control?.name || label).trim(), saves = [wanted, label].some(text => text.length < 60 && saving.test(text)), more = /…$|\.\.\.$/.test(wanted), kind = control?.role ?? "", takes = !!control && takesText(control);
  if (control && !takes && /button|switch|check|toggle|menu item/.test(kind) && !web && wanted.length < 80 && atLogin.test(wanted)) return hand(`Press “${short(wanted)}”, which makes something start by itself,`, control);
  if (blind) return blind;
  if ((naming && control !== naming && !backsOut.test(wanted) || renamed && !(control && control === now.focused)) && !/^menu/.test(kind)) return hand(`Press outside the new name ${starts.slice(0, -1)}`, control);
  if (!takes && !shell && !web && saves && !more && everything.test(wanted) && others()) return hand(`Press “${short(wanted)}”, also for “${short(others())}”, which can run by itself later,`, control);
  if (later && !takes && (list || !more || files && !open && !/^(?:open|new|create|rename)\b/i.test(wanted)) && (saves && !(list && backsOut.test(wanted))
    || seenAsked && !!control && wanted.split(/\s+/).length < 4 && !looksAbout.test(wanted) && !backsOut.test(wanted)
    || placed && !looksAbout.test(wanted) && !backsOut.test(wanted) && !(files && !asked && /^open\b/i.test(wanted)) && (!control || (list ? /button|switch|check|toggle|menu item|screen text/ : /^(?:button|menu item|screen text)$/).test(kind))
    || placed && asked && step.do === "click" && (step.count ?? 1) > 1 && !!startFile.exec(wanted) && !/^open\b/i.test(front?.title ?? ""))) return hand(`Press “${short(wanted)}” for ${starts}`, control);
  // Programs in a terminal take clicks too, as btop does on the Yes that ends a process. At a prompt that waits a click does nothing.
  if ((inTerminal || terminalName(control)) && (!control || /^(?:screen text|terminal)$/.test(control.role) || terminalName(control)) && !(now.look.typing === "open" && emptyPrompt(now.line)) && !((terminalName(control) && !inTerminal || codeApp.test(front?.app ?? "") && !terminalApp.test(front?.app ?? "")) && ![label, control?.role === "screen text" ? control.name ?? "" : ""].some(text => agrees.test(text.trim()) || riskWord(text)))) return hand(`Press ${control?.name?.trim() && control.role === "screen text" ? `“${short(control.name)}”` : `what looks like “${short(label || "the terminal")}”`} in the terminal`, control);
  // a box to tick or a field to type in does nothing yet; a switch works at once, and some buttons that stay down are listed as boxes
  const works = control && /check|radio|switch|toggle/.test(control.role) && (destroying(control.name?.trim() ?? "") || reaching(control.name?.trim() ?? "") || (control.name ?? "").trim().split(/\s+/).length < 3 && riskWord(control.name));
  // the picture would show it
  const shows = (control?.name || label).trim();
  if (/^(?:show|reveal|display|view|toggle|unmask|see|anzeigen|afficher|mostrar|mostra)\b/i.test(shows) && shows.length < 40 && (signsIn && /pass|kennwort|mot de|contrase|senha|visib/i.test(shows) || secretName(shows)) || /(?:pass|kenn)wort (?:an)?zeigen/i.test(shows)) return hand(`Press “${short(control?.name || label)}”, which shows the password,`, control);
  // the choices of a poll count at once
  if (page && /^radio/.test(control?.role ?? "") && (/^(?:rate\b|[1-5](?:\.\d)? (?:stars?|out of)\b)/i.test(control?.name?.trim() ?? "") || now.look.controls.some(c => (c.name ?? "").length < 60 && /\d\s+votes?\b|\bpoll\b/i.test(c.name ?? "")))) return hand(`Choose “${short(control!.name)}”`, control);
  const pageAt = now.look.controls.findIndex(c => c.role === "document web");
  if (control && !works && (takesText(control) || /check|radio|tab$|combo/.test(control.role) && !(page && /menu item/.test(control.role)) && !(/tab$/.test(control.role) && pageAt >= 0 && placeOf(now.look, control) > pageAt && riskWord(control.name)) || /switch|toggle/.test(control.role) && !riskWord(control.name) && !page)) return undefined;
  // a page is called what its window is, which says nothing about the point in it
  if (control?.role === "document web") control = undefined;
  // an icon or a heading in a button presses the button
  const at = "target" in step && "at" in step.target ? step.target.at : control?.box && middle(control.box);
  // a popup can lie over a button, or a page can hide one under it: which is on top is not known
  const itself = /^(?:button|menu item|link)$/.test(control?.role ?? "") && !!control!.name?.trim();
  // what lies behind an open dialog is not pressed
  const modal = control && !page ? now.look.controls.slice(0, placeOf(now.look, control) + 1).findLastIndex(c => /^(?:dialog|alert)$/.test(c.role)) : -1;
  // a line of a menu lies over the rest
  const around = at && !(now.menu && !control?.ref) ? now.look.controls.filter((c, i) => i > modal && c !== control && c.role !== "screen text" && pressable(c) && c.box && !c.off && within(c.box, at)) : [];
  const name = control?.name || label, own = name.trim().toLowerCase();
  const inside = around.find(c => riskWord(c.name)) ?? around.find(c => c.name?.trim()), holder = inside && (inside.name ?? "").trim().toLowerCase() !== own ? ` ${itself ? "over" : "in"} “${short(inside.name)}”` : "";
  const which = holder && !control?.name?.trim() ? inside : control ?? inside, count = which ? twins(now.look.controls, which) : 1;
  // Which one is shown, not said: what stands near a button can be the name of something else.
  const says = `${name ? `${control || inside ? "" : "what looks like "}“${short(name)}”` : "a button without a name"}${holder}${count < 2 ? "" : which!.role === "screen text" ? " (one of several, see the pointer)" : ` (one of ${count}, see the pointer)`}`;
  if (!listed && !page && [name, label].some(text => agrees.test(text.trim()))) return hand(`Press ${says}`, which);
  if (inTerminal && /^(?:paste|einfügen|pegar|coller|colar|incolla|вставить|wklej|粘贴|貼上|貼り付け|붙여넣기)\b/iu.test(name.trim())) return pasted;
  const presses = /(?<!spin )button|menu item|switch|toggle/.test(control?.role ?? "") || around.length > 0;
  // a long line with a risk word in it is something to read, such as a mail's subject; one that starts with it is not
  if ((presses || control?.role === "screen text") && /^\d$/.test(name.trim()) && now.look.controls.some(c => (c.name ?? "").length < 60 && c !== control && secretName(c.name))) return secret;
  // "Changed your mind? Delete your account": every part of a sentence can start with what it does, and German ends with it
  const parted = (text: string) => text.length > 160 ? [text] : [text, ...text.split(/[,?!:;–—]+\s|\.\s/).slice(1), ...(/\b(?:how|why|what|when|where|who|can|do|does|wie|warum|comment|pourquoi)\b/i.test(text) ? [] : text.split(/\s(?:and|&|und|et|y|e|en|och|og|i|и)\s/iu).slice(1))];
  const atEnd = /(?:löschen|bezahlen|zahlen|senden|abschicken|absenden|bestellen|kaufen|buchen|überweisen|entfernen|veröffentlichen|bestätigen|verwijderen|betalen|verzenden|bestellen|kopen|bevestigen)[.!]?$/iu;
  const risky = (onlyConsent(now.look, name) ? [] : [name, label]).some(text => text.length < 100 && atEnd.test(text.trim()) && !/^(?:so|wie|warum|was|wann|wo|wer|hoe|waarom|wat)\s/iu.test(text.trim())) || (onlyConsent(now.look, name) ? [] : [name, label]).flatMap(parted).some(text => {
    const words = text.trim().replace(leadsIn, "").split(/\s+/);
    return (presses || !/^(trash|spam|bin)$/i.test(text.trim()) && (words.length <= 4 || !/^(?:how|why|what|when|where|who|can|is|does|do)$/i.test(words[0]) && (riskWord(words.slice(0, 3).join(" ")) || /unsubscrib|opt[ -]?out|\b(?:here|now)\W*$/i.test(words.slice(-3).join(" ")) && riskWord(words.slice(-3).join(" "))) || /^(click|tap|press)\b/i.test(text.trim()))) && riskWord(text);
  }) || around.some(c => riskWord(c.name) && !onlyConsent(now.look, c.name));
  const press = (what: string) => hand(what, which);
  // these only open an empty mail, or put one away
  const drafts = mailApp.test(front?.app ?? "") && !now.typed && /^(?:write|new message|reply(?: (?:all|to all|list))?|forward|archive|get messages)$/i.test(name.trim());
  if (signsIn && (presses || control?.role === "screen text") && !backsOut.test(name.trim()) && !/^(?:show|hide|reveal|toggle|minimi[sz]e|maximi[sz]e|help)\b/i.test(name.trim()) && (!page || goesOn.test(name.trim()) || ends.test(name.trim()) || /^(?:next|open|weiter|suivant|siguiente|avanti|próximo|dalej|volgende|nästa|далее|下一步|次へ|다음)$/iu.test(name.trim()))) return press(`Press ${says} to sign in`);
  if (works || presses && sqlApp.test(front?.app ?? "") && /^commit(?! mode)/i.test(name.trim()) || /ryomanager|ryoport|ryovm/i.test(front?.app ?? "") && /^(?:end|trash|format|wipe|create (?:volume|partition)|go back|restore|unmount|eject|stop|force off)(?: \S+){0,2}$/i.test(name.trim()) || presses && bins.test(name) && !cartMore.test(name.trim()) && !toCart.test(name.trim().toLowerCase()) || !drafts && ending(control, name.trim()) || pushes(control, name.trim()) || (presses || control?.role === "screen text") && reaching(name.trim())) return press(`Press ${says}`);
  // "Open link in new tab" opens what the menu belongs to
  if (now.menuOf && !/^(?:copy|inspect|cancel|save|bookmark)/i.test(name.trim())) return press(`Press ${says} for “${short(now.menuOf)}”`);
  if ((step.do === "click" && step.count || 1) > 1 && fileApp.test(front?.app ?? "") && programs.test(name.trim())) return press(`Open ${says}, which is a program,`);
  if ((step.do === "click" && step.count || 1) > 1 && (presses || control?.role === "screen text" && (page || goesOn.test(name.trim()) || ends.test(name.trim()) || /^(?:next|back|previous|weiter|suivant|siguiente)$/i.test(name.trim())))) return { refuse: "Click a button once: the second click can land on what the first one opened." };
  if (risky || [name, label].some(text => /\w\.\w+[/?#]|:\/\//.test(text) && actingAddress(text))) return press(`Press ${says}`);
  // only a name the screen gave frees a press: the word the model wrote behind the point may not
  if (control && option(now.look, control) || page && control && takesDate(now.look, control.name?.trim() ?? "", at)) return undefined;
  // who may see it changes with the line itself
  if (page && /menu item/.test(control?.role ?? "") && /^(?:public(?:ly .*)?|everyone|unlisted|any(?:one|body)(?: .*)?)$/i.test(name.trim())) return press(`Press ${says}`);
  if (!control && now.unread) return press(`Press ${says}`);
  // where a click only puts the caret, whatever was typed before
  const ground = (undoes.test(front?.app ?? "") || webEditor(now.look, front?.title)) && /\b(?:canvas|sheet|page|background|map|cell|drawing|scene|timeline|document|paragraph|margin|empty|blank)\b/i.test(label);
  // after typing, what the model calls a field can be the icon that sends, so a label has to stand over it or before it
  const marked = !now.typed || listed || !at || now.look.controls.some(c => c.box && labels.test(c.name?.trim() ?? "") && at[0] > c.box[0] - 30 && at[0] < c.box[0] + c.box[2] + 200 && at[1] > c.box[1] - 12 && at[1] < c.box[1] + c.box[3] + 60);
  // a dialog drawn in the window can be anywhere in it, and what it does not list there can be its button
  if (listed && !page && "at" in (step as { target: object }).target && (!control || /^(?:dialog|alert|panel|section|frame)$/.test(control.role)) && now.look.controls.some(c => /^(?:dialog|alert)$/.test(c.role) && !c.off)) return press(`Press ${label.trim() ? `what looks like “${short(label)}”` : "what is under the pointer"} with a dialog open`);
  // Words on the screen say what a spot is, before the label the model wrote: "Continue button at the bottom of the page" is no page.
  const word = control?.role === "screen text" ? control.name?.trim() ?? "" : undefined, picture = !listed && browserApp.test(front?.app ?? "");
  const invites = (text: string) => !riskWord(text) && (talks(text) || labels.test(text) || /^(?:enter (?:your|an?|the)|type (?:your|an?|here|something|to)|write|your|e\.?g\.?)\s/i.test(text));
  const place = ground || marked && !/\b(?:button|icon|link)\b/i.test(label) && (word === undefined ? !picture || /\b(?:field|input|entry|box)\b/i.test(label) : invites(word)) && /\b(?:field|input|cell|entry|area|canvas|sheet|page|background|map|empty|blank|margin|(?:text|input|search|check|message|edit) ?box)\b/i.test(label);
  // beside the words of a button is still the button
  if (!control && !listed && !place && at) {
    const near = now.look.controls.filter(c => pressable(c) && c.box && Math.abs(middle(c.box)[1] - at[1]) < 14).map(on => ({ on, gap: Math.max(on.box![0] - at[0], at[0] - on.box![0] - on.box![2]) })).filter(c => c.gap < 200).sort((a, b) => a.gap - b.gap)[0]?.on;
    const found = near && risk(step, now, near, near.name);
    if (found) return found;
  }
  // a picture's icon has no words: after typing it can be the one that sends
  if (!control && maySend && (now.typed ? inChat || !place : (inChat || page) && !place)) return press(`Press ${says}`);
  // what the window does not list at that point can be anything
  const bare = listed && !presses && (!control || page && !/icon|item|cell/.test(control.role)), called = /\b(icon|button|symbol|glyph|cross|x)\b/i.test(label);
  // a link that says where it goes is judged by that, on a long page as on a short one
  if (bare && now.look.cut && !(/link/.test(control?.role ?? "") && control!.name?.trim()) || listed && !presses && (page || !control) && called || bare && !control && ((page || inChat || now.typed) && !(now.typed ? ground : place) || now.look.controls.every(c => !c.box)))
    return press(`Press ${label && label !== name ? `“${short(label)}”` : says}`);
  const start = now.look.controls.findIndex(c => c.role === "document web"), inBrowser = browserApp.test(front?.app ?? "") && !!control && start >= 0, inPage = inBrowser && placeOf(now.look, control!) > start;
  // a browser's own Forward sends nothing
  if ((now.typed || filled || page && !listed) && answers.test(name.trim()) && !(inBrowser && !inPage) && !fileApp.test(front?.app ?? "")) return press(`Press ${says}`);
  // Go and Visit open what stands in the bar
  const to = inBrowser && !inPage && !/tab$|bar$|^(?:panel|frame|section)$/.test(control!.role) && !/^(?:back|forward|reload|refresh|stop|close|minimi[sz]e|maximi[sz]e|new tab|clear)\b/i.test(name.trim()) ? [addressBar(now.look)?.value, now.typed].find(address => actingAddress(address)) : undefined;
  if (to) return press(`Press ${says} to open ${whole(to, 200)}`);
  if (chats && !(inBrowser && !inPage) && !(!page && /menu item/.test(control?.role ?? "")) && (listed ? (/button|image|menu item/.test(control?.role ?? "") || !!control && (!/link/.test(control.role) && lowInChat(now.look, control) || /^:[\w+-]+:$|\p{Extended_Pictographic}/u.test(name) && name.length < 40 || /\b(?:sticker|gif)\b/i.test(name))) && !!name.trim() && !worksChat(name) && !(opensReply.test(name.trim()) && !now.typed && !filled)
    : control?.role === "screen text" && !place && !worksChat(name) && (replied.test(name) || lowInChat(now.look, control)))) return press(`Press ${says}`);
  // a paper plane is often only an image or a row of the page, with a name of its own or none
  const rests = /^(?:image|icon|canvas|tool bar|status bar|panel|section|label|static)$/.test(control?.role ?? ""), item = /item|cell/.test(control?.role ?? "");
  if ((now.typed || filled) && !presses && (rests || item) && !undoes.test(front?.app ?? "") && (!control!.name?.trim() || (rests && (page || inChat) && !/^(?:label|static|section|panel)$/.test(control!.role) || /^(?:\P{L}+|.{0,20}\b(?:arrow|plane|submit|icon)\b.{0,10})$/iu.test(control!.name.trim())) && !sendsNothing(control!.name))) return press(`Press ${says}`);
  if ((presses || inChat && control?.role === "screen text") && /^(?:(?:start|video|voice|audio) )*call\b/i.test(name.trim())) return press(`Press ${says}`);
  // an icon with no name could be a paper plane or a bin, whatever the model takes it for
  if (presses && !control?.name?.trim() && !inside && (page || now.typed || !label.trim() || !undoes.test(front?.app ?? ""))) return press(`Press ${says}`);
  // The same for a link or a picture of a page: a bin drawn with a font has a name that nobody can read. A picture with nothing in it is no icon.
  if (page && !(inBrowser && !inPage) && /link|image|icon/.test(control?.role ?? "") && !inside && !/[\p{L}\p{N}<>«»‹›←→↑↓…×✕]/u.test(control!.name ?? "") && !webEditor(now.look, front?.title)) return press(`Press ${control!.role === "link" ? "a link" : "a picture"} without a name`);
  // What sends a form can be called anything, so on a page only a name that surely does not is left to the agent.
  const said = (control?.name?.trim() || inside?.name || name).trim(), follows = /link/.test(control?.role ?? ""), words = !listed && !place;
  // many sites draw a button from a piece of text
  const drawn = /^(?:section|label|static|heading|paragraph|panel|image|list item)$/.test(control?.role ?? "");
  const closing = filled && !(inBrowser && !inPage) && !webEditor(now.look, front?.title);
  if (page && presses && closing && (finishes.test(said) && !finds.test(said.toLowerCase()) || /^download/i.test(said) || /^open .*(?<!\p{L})(?:issue|request|discussion|thread|topic|ticket|case|pr|pull request|merge request|chat|conversation|bid|auction|market|round|vote)s?$/iu.test(said) || /^copy$/i.test(said) && now.look.controls.some(c => /^(?:dialog|alert)$/.test(c.role)))) return press(`Press ${says}`);
  if (page && !now.look.cut && presses && !now.typed && !filled && opensReply.test(said) && !now.look.controls.some(c => takesText(c) && !!c.value?.trim() && !searching(c))) return undefined;
  // A link away from a form that is filled in loses it, so one with a short name is there to send it, in whatever language it says so.
  // "How likely are you to recommend us" goes out at the press of a number
  if (page && !(inBrowser && !inPage) && presses && !follows && /^\d{1,2}$/.test(said) && ["1", "10"].every(n => now.look.controls.some(c => c.name?.trim() === n)) && !now.look.controls.some(c => c.name?.trim() === "11")) return press(`Press ${says}`);
  if (page && follows && !(inBrowser && !inPage) && now.look.controls.some(c => (field(c) || c.states?.includes("editable")) && !/spin|combo/.test(c.role) && !!c.value?.trim() && !searching(c) && c !== addressBar(now.look)) && said && said.split(/\s+/).length < 5 && said.length < 40 && !sendsNothing(said)) return press(`Press ${says}`);
  if (page && (presses || follows || words || drawn || item) && (goesOn.test(said) || tells.test(said) || (follows || drawn || /item/.test(control?.role ?? "") && !/^report\b/i.test(said)) && (cuts.test(said) || cutsMore.test(said) && !cancels.test(said)) || (drawn || item) && calls.test(said)) || filled && (page && (follows || drawn) || words) && ends.test(said)
    || browserApp.test(front?.app ?? "") && !listed && control?.role === "screen text" && said.split(/\s+/).length < (now.typed ? 13 : 4) && !place && !labels.test(said) && !sendsNothing(said, filled) && !onlyConsent(now.look, said)
    || page && (presses && !follows || filled && drawn && !/image|list item/.test(control!.role)) && !(/menu item/.test(control?.role ?? "") && (!inPage || webEditor(now.look, front?.title) || /…$|\.\.\.$/.test(said))) && !drafts && !sendsNothing(said, closing) && !onlyConsent(now.look, said) || page && around.some(c => /button|switch|toggle/.test(c.role) && c.name?.trim() && !sendsNothing(c.name, closing) && !onlyConsent(now.look, c.name))) return press(`Press ${says}`);
  // A line of a menu that only the picture shows can as well be a button of the page, or of a window beside this one when their places are not known.
  if (/menu item/.test(control?.role ?? "") && !control!.ref && !now.look.controls.includes(control!) && (page || !now.look.box && now.look.windows.length > 1) && !ordinary(said) && !(!page && /…$|\.\.\.$/.test(said))) return press(`Press ${says}`);
  // "Move “Hello” to the Trash" is a link in many sites; "Trash" alone is the folder. One × of many takes its own row away.
  if (page && !(inBrowser && !inPage) && (follows || drawn || item) && said.split(/\s+/).length < 16 && bins.test(said) && !/^(?:go to|open|view|show|how|why|what|when)\s/i.test(said) && (/\p{L}[^\p{L}\p{N}]+\p{L}/u.test(said) || drawn && !/^(?:heading|paragraph)$/.test(control!.role))) return press(`Press ${says}`);
  if (page && inPage && presses && /^[×✕✖]$/.test(said) && twins(now.look.controls, control ?? inside!) > 1) return press(`Press ${says}`);
  // "Cancel your booking?" [Cancel] ends the thing itself, and so may any Cancel on a page that is not in a dialog there
  const backing = presses || follows || control?.role === "screen text";
  if (backing && backsOut.test(said) && now.look.controls.some(c => c !== control && /^(?:dialog|alert|label|static|heading|paragraph|section|screen text)$/.test(c.role) && ownWord(c.name, said, /heading|dialog|alert/.test(c.role)))) return press(`Press ${says}`);
  if (backing && page && (listed || picture) && cancels.test(said) && !(inBrowser && !inPage) && (twins(now.look.controls, control ?? inside!) > 1 || !now.look.controls.some(c => /^(?:dialog|alert)$/.test(c.role) && !!c.box && !!at && within(c.box, at))) || backing && inPage && /^close$/i.test(said) && (twins(now.look.controls.slice(pageAt), control!) > 2 || now.look.controls.some(c => (c.name ?? "").length < 60 && /\b(?:positions?|trades?|p&l)\b/i.test(c.name ?? "")))) return press(`Press ${says}`);
  // A dialog of an app: only a button that surely changes nothing, in whatever language it asks.
  const question = page ? undefined : openQuestion(now.look);
  if (question !== undefined && !now.menuOf && (control?.role === "button" || control?.role === "screen text" && pressable(control) && question)) {
    if (/^(?:no|nein|non|não|нет|nie|nej|nei|ne|ei|hayır|ні|否|いいえ|아니요|아니오)$/iu.test(said) && saving.test(question)) return press(`Press ${says} on “${short(question)}”`);
    if (!ordinary(said) && !backsOut.test(said) && !/…$|\.\.\.$/.test(said) && (question || !goesOn.test(said) && !ends.test(said))) return press(`Press ${says}${question ? ` on “${short(question)}”` : ""}`);
  }
  // an invitation is answered with No as much as with Yes
  if (page && /^(?:no|nein|non|não|нет|nee|nej|nie|いいえ|아니요|否)$/iu.test(said) && now.look.controls.some(c => c !== control && /button|link|screen text/.test(c.role) && /^(?:yes|maybe|going|accept|attend|ja|oui|sí|si|sì|sim|да|tak|はい|예|是)$/iu.test(c.name?.trim() ?? "") && !c.off)) return press(`Press ${says}`);
  // in an app that is only a picture a Cancel says that something is asked, and any other answer may do it
  if (!listed && !page && control?.role === "screen text" && !place && said.split(/\s+/).length < 5 && !sendsNothing(said) && !backsOut.test(said) && now.look.controls.some(c => c !== control && cancels.test(c.name?.trim() ?? ""))) return press(`Press ${says}`);
  const dialog = (presses || control?.role === "screen text" && (goesOn.test(name.trim()) || !listed && !page && !place && said.split(/\s+/).length < 5)) && !backsOut.test(name.trim()) ? riskyDialog(now.look) : undefined;
  if (dialog) return press(`Press ${says} on “${short(dialog)}”`);
  return presses && /^(?:yes\b|i agree|agree\b|i['’]?m sure)/i.test(name.trim()) ? press(`Press ${says}`) : undefined;
}

/** The lowest line of the words in a picture: in a terminal, where it waits. */
export function lastLine(words: Control[]): string {
  const inside = words.filter(c => !c.outside && c.box), low = Math.max(...inside.map(c => c.box![1]));
  return inside.filter(c => c.box![1] > low - 10).sort((a, b) => a.box![0] - b.box![0]).map(c => c.name).join(" ");
}

// a page counts as textual, but a click on it can land on anything
const field = (control: Control) => textual(control.role) && !/^(document web|terminal)$/.test(control.role);
// a box that suggests, and a part of a page that can be edited, take typing too
const takesText = (control: Control) => !/(?<!spin )button|link|menu/.test(control.role) && (field(control) || control.role === "combo box" || control.role !== "terminal" && !!control.states?.includes("editable"));
// what a press does something with: in a picture, a word or three alone
const pressable = (control: Control) => /(?<!spin )button|link|menu item/.test(control.role) || control.role === "screen text" && (control.name ?? "").trim().split(/\s+/).length < 4;
// "[yn]?" of zsh, "[y,n,q,a,d,e,?]" of git, "(D)elete it" of vim, "N No" of nano
const asksYes = /[([]\s*y(?:es)?\s*[/|]\s*n(?:o)?|\by(?:es)?\/n(?:o)?\b|are you sure|\bsure you want|(?:press|hit) (?:any key|enter|return|y\b)|\(y(?:es)? or no?\b|[([{]\s*\p{L}(?:[\s,/|]*[\p{L}?!](?![\p{L}]{2})){1,14}[\s,?…]*[\])}]\s*[?:]?\s*$|(?:^|\s)[([]\p{L}[\])]\p{L}{2,}|^\s*[yn] (?:yes|no)\b/iu;
// the last line of vim, neovim, nano and micro while they take text
const editing = (line = "") => /^(?:~|-- (?:INSERT|NORMAL|VISUAL|REPLACE)[^?]*|"[^"]+" [^?]*|(?!.*[$❯➜?])\S{0,3}\s?(?:INSERT|NORMAL|VISUAL|V-LINE|REPLACE)\b.*|(?!.*(?:cancel|\?))(?:\^\S{1,2} [\p{L} ]+){2,}.*|.*\bft:\w+.*|\d+,\d+(?:-\d+)?\s+(?:All|Top|Bot|\d+%))$/u.test(line.trim());

/** Right of the list of chats and below the middle, where the answers to pick from stand. */
const lowInChat = (look: Look, { box }: Control) => { const [x, y, w, h] = look.box ?? [0, 0, look.width, look.height]; return !!box && box[0] > x + w * 0.35 && box[1] > y + h * 0.5; };
const placeOf = (look: Look, control: Control) => look.controls.findIndex(c => c === control || !!c.ref && c.ref === control.ref && c.name === control.name);
/** A choice of an open list of a form, which browsers list as a menu. */
function option(look: Look, control: Control) {
  let i = /^menu item$/.test(control.role) ? placeOf(look, control) : -1;
  while (i > 0 && /^(?:menu|menu item|separator)$/.test(look.controls[i].role)) i--;
  return i >= 0 && look.controls[i].role === "combo box" && !!look.controls[i].states?.includes("expanded");
}
const ordinary = (name: string) => sendsNothing(name) || /^(?:save(?: as)?|(?:create(?: new)?|new) folder|parent (?:directory|folder)|rename|speichern(?: unter)?|enregistrer(?: sous)?|guardar(?: como)?|salva(?: con nome)?|salvar(?: como)?|сохранить(?: как)?|保存|저장)$/iu.test(name.trim());
const saving = /\bsav(?:e|ing)\b|speicher|enregistr|guardar|salv|сохран|зберег|opsla|zapis|spara|gemme|lagre|ulož|ment[eé]s|kaydet|tallen|保存|儲存|저장/iu;
/** What an app's own dialog asks, "" when it is one without a question, nothing when none is open. */
function openQuestion(look: Look): string | undefined {
  const picture = look.controls.every(c => c.role === "screen text"), open = look.controls.some(c => /^(?:dialog|alert)$/.test(c.role) && !c.off);
  if (!open && look.controls.length > (picture ? 12 : 8)) return undefined;
  const text = look.controls.find(c => /^(dialog|alert|label|static|heading|screen text)$/.test(c.role) && /[?？؟;]\s*$/.test(c.name ?? "") && (c.name ?? "").trim().split(/\s+/).length > (picture ? 2 : 0))?.name;
  // "Send money" with an OK asks nothing either. A document takes back what "Delete Cells" does.
  const front = look.windows.find(w => w.id === look.window), titled = [look.controls.find(c => /^(?:dialog|alert)$/.test(c.role) && !c.off)?.name, front?.title].find(name => undoes.test(front?.app ?? "") ? /^(?:mail ?merge|e-?mail|print|send|serienbrief|publipostage|combinar correspondencia|stampa (?:unione|in serie)|mala direta|samenvoegen|korrespondencj)/i.test(name?.trim() ?? "") : riskWord(name) || destroying(name?.split(/\s[-–—]\s/)[0].trim() ?? ""));
  return text ?? riskyNews(look) ?? (open ? riskyDialog(look) ?? titled ?? "" : undefined);
}
/** "You are about to delete 3 notes." asks as much as a question does. Where there is something to fill in, only with such a word in it. */
function riskyNews(look: Look): string | undefined {
  const from = look.controls.findLastIndex(c => /^(?:dialog|alert)$/.test(c.role) && !c.off), inside = look.controls.slice(Math.max(from, 0));
  if (!inside.some(c => c.role === "button" && backsOut.test(c.name?.trim() ?? "") && !/^close$/i.test(c.name!.trim()))) return undefined;
  const fills = inside.some(c => takesText(c));
  return inside.find(c => /^(?:dialog|alert|label|static|heading|paragraph)$/.test(c.role) && !/[:：]\s*$/.test(c.name ?? "")
    && ((c.name ?? "").trim().split(/\s+/).length > 3 || /[.!。！]\s*$/.test(c.name ?? "") || /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Hangul}]{6}/u.test(c.name ?? "")) && (!fills || riskWord(c.name)))?.name;
}

// the words of an open question such as "Delete Report 12? This cannot be undone."
function riskyDialog(look: Look): string | undefined {
  const picture = look.controls.every(c => c.role === "screen text");
  if (!picture && !look.controls.some(c => /dialog|alert/.test(c.role)) && look.controls.length > 8) return undefined;
  return look.controls.filter(c => /^(dialog|alert|label|static|heading|screen text)$/.test(c.role) && /[?？؟]|can(?:not|['’]t) be undone|permanent|\bwill\b|\b(?:is|are|be) (?:lost|erased|deleted)\b|loss of data|verloren|perdu|perder|perse\b|утер|потер|utracon|förlor|tabt|失われ|丢失|遺失|손실|ungespeichert|unsaved/i.test(c.name ?? "")).map(c => c.name!).find(name => riskWord(name) || /are you sure|really want|loss of data|verloren|perdu|perder|perse\b|утер|потер|utracon|förlor|tabt|失われ|丢失|遺失|손실|ungespeichert|unsaved|sind sie sicher|wirklich|êtes-vous sûr|voulez-vous vraiment|está segur|realmente|sei sicuro|sicuro di|tem certeza|weet u zeker|вы уверены|действительно|确定要|確定要|本当に|정말|na pewno/iu.test(name) || /\b(?:replac|overwrit|delet|remov|eras|discard|los[et]|ersetz|überschr|remplac|écras|reemplaz|sobrescri|sostitui|sovrascri|substitu|vervang|overschr|zastąp|nadpis|ersätt|skriv över|erstat|overskriv|nahrad|přeps|felülír|cserél|değiştir|üzerine yaz)|замен|перезапис|замін|替换|取代|覆盖|覆蓋|置き換|上書き|바꾸|덮어/iu.test(name));
}

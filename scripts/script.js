/* ============================================================
   Dagin Bank — липовый банковский терминал
   Касса (ПК) <-> Терминал (телефон) через PeerJS (WebRTC).
   Адрес кассы в сети = "dagin-<код кассы>-<код терминала>".
   ============================================================ */

const PEER_PREFIX = "dagin-";
const RESULT_SHOW_MS = 5000;      // сколько терминал показывает результат
const RETRY_MS = 3000;            // пауза перед повторным подключением терминала

const RESULTS = {
    success:      { ok: true,  icon: "✅", text: "Оплата прошла успешно" },
    no_funds:     { ok: false, icon: "❌", text: "Недостаточно средств" },
    card_error:   { ok: false, icon: "❌", text: "Ошибка чтения карты" }
};

const screen = document.getElementById("picking");

/* ---------- маленькие помощники для отрисовки ---------- */
function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
}
function button(text, cls, onClick) {
    const b = el("button", "pick " + (cls || ""), text);
    b.addEventListener("click", onClick);
    return b;
}
function input(placeholder, extra) {
    const i = el("input", "input");
    i.type = "text";
    i.placeholder = placeholder;
    if (extra) Object.assign(i, extra);
    return i;
}
function show(...nodes) {
    screen.replaceChildren(...nodes);
}
function randomCode() {
    return String(Math.floor(1000 + Math.random() * 9000));
}
function formatMoney(value) {
    return value.toLocaleString("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " ₽";
}
function parseAmount(str) {
    const s = str.trim().replace(/\s/g, "").replace(",", ".");
    if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
    const n = parseFloat(s);
    return n > 0 && n <= 9999999.99 ? n : null;
}
function store(key, value) {
    try { localStorage.setItem(key, value); } catch (e) {}
}
function load(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
}

/* ============================================================
   ВЫБОР УСТРОЙСТВА
   ============================================================ */
function renderPicking() {
    show(
        el("h3", "", "Какое устройство вы используете?"),
        button("💻Касса", "", startKassa),
        el("p"),
        button("📱Терминал", "", startTerminal)
    );
}

/* ============================================================
   КАССА (ПК)
   ============================================================ */
let kassaPeer = null;
let kassaConn = null;         // соединение с терминалом
let kassaCodes = null;        // { kassa, terminal }
let currentPayment = null;    // { id, amount } — ожидает результата

function startKassa() {
    kassaCodes = {
        kassa: load("dagin_kassa_code") || randomCode(),
        terminal: load("dagin_terminal_code") || randomCode()
    };
    openKassaPeer();
}

function openKassaPeer() {
    store("dagin_kassa_code", kassaCodes.kassa);
    store("dagin_terminal_code", kassaCodes.terminal);
    renderKassaWaiting("Подключение к сети…");

    if (typeof Peer === "undefined") {
        renderKassaWaiting("Не удалось загрузить PeerJS. Проверьте интернет.");
        return;
    }

    kassaPeer = new Peer(PEER_PREFIX + kassaCodes.kassa + "-" + kassaCodes.terminal);

    kassaPeer.on("open", () => renderKassaWaiting("Ожидание терминала…"));

    kassaPeer.on("error", (err) => {
        if (err.type === "unavailable-id") {
            // такой код уже занят — генерируем новые
            kassaPeer.destroy();
            kassaCodes = { kassa: randomCode(), terminal: randomCode() };
            openKassaPeer();
        } else {
            renderKassaWaiting("Ошибка связи: " + err.type);
        }
    });

    kassaPeer.on("connection", (conn) => {
        // новый терминал заменяет старый
        if (kassaConn && kassaConn.open) kassaConn.close();
        kassaConn = conn;
        currentPayment = null;

        conn.on("open", () => renderKassaAmount());
        conn.on("data", (msg) => {
            if (msg && msg.type === "hello") renderKassaAmount();
        });
        conn.on("close", () => {
            if (kassaConn === conn) {
                kassaConn = null;
                currentPayment = null;
                renderKassaWaiting("Терминал отключился. Ожидание…");
            }
        });
    });
}

function kassaSend(msg) {
    if (kassaConn && kassaConn.open) kassaConn.send(msg);
}

/* Экран кассы: показ кодов и ожидание терминала */
function renderKassaWaiting(statusText) {
    const codes = el("div", "codes");
    [["Код кассы", kassaCodes.kassa], ["Код терминала", kassaCodes.terminal]].forEach(([label, value]) => {
        const box = el("div", "code-box");
        box.append(el("div", "code-label", label), el("div", "code-value", value));
        codes.append(box);
    });
    show(
        el("h3", "", "Касса"),
        codes,
        el("p", "status", statusText),
        el("p", "hint", "Введите эти коды на телефоне, выбрав «Терминал»")
    );
}

/* Экран кассы: ввод суммы */
function renderKassaAmount(error) {
    const moneyInput = input("Введите сумму", { inputMode: "decimal" });
    moneyInput.style.textAlign = "right";

    const pay = () => {
        const amount = parseAmount(moneyInput.value);
        if (amount === null) {
            renderKassaAmount("Введите корректную сумму");
            return;
        }
        currentPayment = { id: Date.now(), amount };
        kassaSend({ type: "pay", id: currentPayment.id, amount });
        renderKassaPending();
    };
    moneyInput.addEventListener("keydown", (e) => { if (e.key === "Enter") pay(); });

    show(
        el("h3", "", "Касса"),
        el("p", "status ok-text", "📱 Терминал подключён"),
        moneyInput,
        error ? el("p", "status err-text", error) : el("p"),
        button("Запросить оплату", "", pay)
    );
    moneyInput.focus();
}

/* Экран кассы: оплата ждёт результата — кнопки управления */
function renderKassaPending() {
    const { amount } = currentPayment;
    const finish = (status) => {
        kassaSend({ type: "result", id: currentPayment.id, status });
        renderKassaResult(status, amount);
        currentPayment = null;
    };
    const cancel = () => {
        kassaSend({ type: "cancel", id: currentPayment.id });
        currentPayment = null;
        renderKassaAmount();
    };

    show(
        el("h3", "", "К оплате"),
        el("div", "amount", formatMoney(amount)),
        el("p", "status", "Терминал ждёт карту. Выберите результат:"),
        button("Успешно", "btn-ok", () => finish("success")),
        button("Недостаточно средств", "btn-warn", () => finish("no_funds")),
        button("Ошибка чтения карты", "btn-err", () => finish("card_error")),
        button("Отмена", "btn-ghost", cancel)
    );
}

/* Экран кассы: результат */
function renderKassaResult(status, amount) {
    const r = RESULTS[status];
    show(
        el("div", "big-icon", r.icon),
        el("h3", r.ok ? "ok-text" : "err-text", r.text),
        el("div", "amount", formatMoney(amount)),
        button("Новая оплата", "", () => renderKassaAmount())
    );
}

/* ============================================================
   ТЕРМИНАЛ (телефон)
   ============================================================ */
let termPeer = null;
let termConn = null;
let termTarget = null;        // id кассы
let termRetryTimer = null;
let termResultTimer = null;
let termConnected = false;

function startTerminal() {
    renderTerminalConnect();
}

/* Экран терминала: ввод кодов */
function renderTerminalConnect(error) {
    const kassaInput = input("Код кассы", { inputMode: "numeric", maxLength: 4 });
    const termInput = input("Код терминала", { inputMode: "numeric", maxLength: 4 });
    kassaInput.value = load("dagin_t_kassa") || "";
    termInput.value = load("dagin_t_terminal") || "";
    termInput.style.marginTop = "10px";

    const connect = () => {
        const k = kassaInput.value.trim();
        const t = termInput.value.trim();
        if (!/^\d{4}$/.test(k) || !/^\d{4}$/.test(t)) {
            renderTerminalConnect("Коды состоят из 4 цифр");
            return;
        }
        store("dagin_t_kassa", k);
        store("dagin_t_terminal", t);
        termTarget = PEER_PREFIX + k + "-" + t;
        connectTerminal();
    };
    termInput.addEventListener("keydown", (e) => { if (e.key === "Enter") connect(); });

    show(
        el("h3", "", "Подключение к кассе"),
        kassaInput,
        termInput,
        error ? el("p", "status err-text", error) : el("p"),
        button("Подключиться", "", connect)
    );
}

function connectTerminal() {
    clearTimeout(termRetryTimer);
    termConnected = false;
    show(
        el("div", "spinner"),
        el("p", "status", "Подключение к кассе…"),
        button("Отмена", "btn-ghost", disconnectTerminal)
    );

    if (typeof Peer === "undefined") {
        renderTerminalConnect("Не удалось загрузить PeerJS. Проверьте интернет.");
        return;
    }

    if (termPeer) termPeer.destroy();
    termPeer = new Peer();

    termPeer.on("open", () => {
        termConn = termPeer.connect(termTarget, { reliable: true });

        termConn.on("open", () => {
            termConnected = true;
            termConn.send({ type: "hello" });
            renderTerminalIdle();
        });
        termConn.on("data", onTerminalMessage);
        termConn.on("close", () => {
            if (termConnected) {
                termConnected = false;
                scheduleReconnect("Связь с кассой потеряна");
            }
        });
    });

    termPeer.on("error", (err) => {
        if (err.type === "peer-unavailable") {
            renderTerminalConnect("Касса с такими кодами не найдена");
        } else {
            scheduleReconnect("Ошибка связи");
        }
    });
}

function scheduleReconnect(message) {
    clearTimeout(termResultTimer);
    show(
        el("div", "spinner"),
        el("p", "status err-text", message),
        el("p", "status", "Переподключение…"),
        button("Отмена", "btn-ghost", disconnectTerminal)
    );
    termRetryTimer = setTimeout(connectTerminal, RETRY_MS);
}

function disconnectTerminal() {
    clearTimeout(termRetryTimer);
    clearTimeout(termResultTimer);
    termConnected = false;
    if (termPeer) { termPeer.destroy(); termPeer = null; }
    renderTerminalConnect();
}

/* Сообщения от кассы */
let termPaymentId = null;
function onTerminalMessage(msg) {
    if (!msg) return;
    clearTimeout(termResultTimer);

    if (msg.type === "pay") {
        termPaymentId = msg.id;
        renderTerminalPay(msg.amount);
    } else if (msg.type === "result" && msg.id === termPaymentId && RESULTS[msg.status]) {
        renderTerminalResult(msg.status);
        termResultTimer = setTimeout(renderTerminalIdle, RESULT_SHOW_MS);
    } else if (msg.type === "cancel") {
        termPaymentId = null;
        renderTerminalIdle();
    }
}

/* Экран терминала: ожидание оплаты */
function renderTerminalIdle() {
    show(
        el("div", "big-icon", "💳"),
        el("h3", "", "Терминал готов"),
        el("p", "status ok-text", "Подключён к кассе"),
        el("p", "hint", "Ожидание оплаты…"),
        button("Отключиться", "btn-ghost", disconnectTerminal)
    );
}

/* Экран терминала: оплата */
function renderTerminalPay(amount) {
    show(
        el("h3", "", "К оплате"),
        el("div", "amount", formatMoney(amount)),
        el("div", "spinner"),
        el("p", "status", "Приложите карту…")
    );
}

/* Экран терминала: результат */
function renderTerminalResult(status) {
    const r = RESULTS[status];
    show(
        el("div", "big-icon", r.icon),
        el("h3", r.ok ? "ok-text" : "err-text", r.text)
    );
}

/* ============================================================
   СТАРТ
   ============================================================ */
renderPicking();

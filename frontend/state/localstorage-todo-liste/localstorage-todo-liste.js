/*
 * Todo-Liste mit localStorage: Laden mit Fallback, Sortieren, Filtern, Drag and Drop
 *
 * Wozu:      Kleine Listen-App ganz ohne Server: Die Aufgaben liegen als JSON unter einem Key in
 *            localStorage. Zeigt die Bausteine, die jede solche Liste braucht.
 * Ablauf:    1. loadTasks(): JSON lesen; kaputt oder kein Array -> leere Liste, kein Absturz.
 *            2. Jede Änderung: Array ändern -> saveTasks() -> render(). Gezeichnet wird immer komplett neu
 *               aus dem Array; das DOM ist nie die Quelle der Wahrheit.
 *            3. Ansicht = Filter und Sortierung auf einer KOPIE; die gespeicherte Reihenfolge bleibt die
 *               von Hand gezogene.
 *            4. Drag and Drop sortiert im Array um (obere/untere Hälfte des Ziels = davor/dahinter).
 *            5. Ein Klick-Listener auf der Liste bedient alle Zeilen (Ereignis-Delegation).
 * Herkunft:  eigenes Projekt (privat): JavaScript/jQuery/ToDo.js (Zeilen 1-60, 145-260, 465-532; dort mit jQuery)
 * Braucht:   nichts (reines DOM statt jQuery). Gehört zu localstorage-todo-liste.html.
 * Starten:   localstorage-todo-liste.html im Browser öffnen
 * Geprüft:   ja, am 2026-11-15 mit Playwright (headless Chromium): anlegen, Priorität, Sortieren, Filtern,
 *            Ziehen, Neuladen, kaputtes JSON im Speicher, HTML im Aufgabentext
 */
'use strict';

(() => {
    const STORAGE_KEY = 'demo-todo-tasks';
    /* Klick auf den Punkt geht reihum durch diese Liste. Der Rang zum Sortieren ist die Position. */
    const PRIORITY_CYCLE = [null, 'low', 'medium', 'high'];

    /* ---------- Speicher ---------- */
    function loadTasks() {
        try {
            const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY));
            /* JSON.parse(null) ist null, und jemand kann "{}" hineingeschrieben haben:
               nur ein Array durchlassen, und darin nur Einträge mit id und text. */
            if (!Array.isArray(parsed)) return [];
            /* Fehlende oder falsch typisierte Felder (alte Version, von Hand bearbeitet) auf Standard setzen,
               sonst wirft die Sortierung (createdAt.localeCompare) oder das Notizfeld zeigt "undefined". */
            return parsed
                .filter((t) => t && typeof t.id === 'string' && typeof t.text === 'string')
                .map((t) => ({
                    id: t.id,
                    text: t.text,
                    done: t.done === true,
                    favorite: t.favorite === true,
                    priority: PRIORITY_CYCLE.includes(t.priority) ? t.priority : null,
                    notes: typeof t.notes === 'string' ? t.notes : '',
                    createdAt: typeof t.createdAt === 'string' ? t.createdAt : '',
                }));
        } catch {
            return [];   /* kaputtes JSON oder gesperrter Speicher */
        }
    }

    function saveTasks() {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(tasks));
        } catch {
            /* Speicher voll oder privater Modus: Liste funktioniert bis zum Neuladen weiter. */
        }
    }

    function createTask(text) {
        return {
            /* Zeit + Zufall: ohne Server eindeutig genug, auch bei zwei Aufgaben in derselben Millisekunde.
               Wo verfügbar (https/localhost), ist crypto.randomUUID() die bessere Wahl. */
            id: Date.now().toString(36) + Math.random().toString(36).slice(2),
            text,
            done: false,
            favorite: false,
            priority: null,
            notes: '',
            createdAt: new Date().toISOString(),
        };
    }

    /* ---------- Zustand ---------- */
    let tasks = loadTasks();
    let filter = 'all';          /* all | open | done */
    let sortKey = null;          /* null = Reihenfolge von Hand | date | priority | favorite */
    let sortDir = 'asc';
    let dragSourceId = null;

    /* ---------- Ansicht berechnen ---------- */
    const rank = (task) => Math.max(0, PRIORITY_CYCLE.indexOf(task.priority));

    function visibleTasks() {
        const shown = tasks.filter((t) => filter === 'all' || (filter === 'done') === t.done);
        if (!sortKey) return shown;
        /* .filter() hat schon eine Kopie gebaut. Wer direkt `tasks.sort()` ruft, sortiert das Original
           um und speichert beim nächsten saveTasks() die Sortierung als neue Hand-Reihenfolge. */
        return shown.sort((a, b) => {
            let cmp = 0;
            if (sortKey === 'date') cmp = a.createdAt.localeCompare(b.createdAt);   /* ISO-Zeit sortiert als Text richtig */
            else if (sortKey === 'priority') cmp = rank(a) - rank(b);
            else if (sortKey === 'favorite') cmp = Number(a.favorite) - Number(b.favorite);
            return sortDir === 'asc' ? cmp : -cmp;
        });
    }

    /* ---------- Zeichnen ---------- */
    const listEl = document.getElementById('taskList');
    const inputEl = document.getElementById('taskInput');

    function el(tag, props = {}, ...children) {
        const node = Object.assign(document.createElement(tag), props);
        node.append(...children);
        return node;
    }

    function renderTask(task) {
        /* Texte über textContent/value, nie als HTML-String. Das Original baute die Zeile per
           Template-String zusammen; eine Aufgabe "<img src=x onerror=...>" wäre als HTML gelaufen. */
        const li = el('li', { className: 'task' + (task.favorite ? ' favorite' : ''), draggable: true });
        li.dataset.id = task.id;

        const dot = el('button', { type: 'button', className: 'priority-dot', title: 'Priorität wechseln' });
        dot.dataset.action = 'priority';
        dot.dataset.priority = task.priority ?? 'none';

        const check = el('input', { type: 'checkbox', checked: task.done });
        check.dataset.action = 'done';
        check.setAttribute('aria-label', 'Erledigt');

        const text = el('span', { className: 'task-text' + (task.done ? ' done' : ''), textContent: task.text });

        const star = el('button', { type: 'button', textContent: task.favorite ? '★' : '☆', title: 'Favorit' });
        star.dataset.action = 'favorite';

        const remove = el('button', { type: 'button', textContent: '✕', title: 'Löschen' });
        remove.dataset.action = 'delete';

        /* Ein Textfeld in einem draggable-Element: ohne draggable="false" startet das Markieren von
           Text mit der Maus einen Drag der ganzen Zeile, und man kann nichts mehr markieren. */
        const notes = el('textarea', { className: 'task-notes', placeholder: 'Notiz …', value: task.notes });
        notes.setAttribute('draggable', 'false');

        li.append(el('div', { className: 'task-top' }, dot, check, text, star, remove), notes);
        return li;
    }

    function render() {
        listEl.replaceChildren(...visibleTasks().map(renderTask));
        for (const b of document.querySelectorAll('[data-filter]')) b.setAttribute('aria-pressed', String(b.dataset.filter === filter));
        for (const b of document.querySelectorAll('[data-sort]')) {
            const active = b.dataset.sort === sortKey;
            b.setAttribute('aria-pressed', String(active));
            b.textContent = b.dataset.label + (active ? (sortDir === 'asc' ? ' ↑' : ' ↓') : '');
        }
    }

    function change(fn) {
        fn();
        saveTasks();
        render();
    }

    const findTask = (node) => tasks.find((t) => t.id === node.closest('.task')?.dataset.id);

    /* ---------- Bedienung ---------- */
    document.getElementById('addForm').addEventListener('submit', (e) => {
        e.preventDefault();   /* Formular statt Klick-Handler: Enter im Feld funktioniert von selbst */
        const text = inputEl.value.trim();
        if (!text) return;
        change(() => tasks.push(createTask(text)));
        inputEl.value = '';
    });

    /* Ein Listener für alle Zeilen. Die Zeilen werden bei jedem render() neu gebaut; Listener an den
       einzelnen Knöpfen müsste man jedes Mal neu anhängen. */
    listEl.addEventListener('click', (e) => {
        const action = e.target.dataset?.action;
        const task = findTask(e.target);
        if (!action || !task) return;
        if (action === 'priority') {
            change(() => { task.priority = PRIORITY_CYCLE[(PRIORITY_CYCLE.indexOf(task.priority) + 1) % PRIORITY_CYCLE.length]; });
        } else if (action === 'done') change(() => { task.done = !task.done; });
        else if (action === 'favorite') change(() => { task.favorite = !task.favorite; });
        else if (action === 'delete') change(() => { tasks = tasks.filter((t) => t !== task); });
    });

    /* Notizen: speichern, aber NICHT neu zeichnen, sonst verliert das Textfeld bei jedem Buchstaben den Fokus. */
    listEl.addEventListener('input', (e) => {
        const task = e.target.classList.contains('task-notes') && findTask(e.target);
        if (task) { task.notes = e.target.value; saveTasks(); }
    });

    for (const b of document.querySelectorAll('[data-filter]')) {
        b.addEventListener('click', () => { filter = b.dataset.filter; render(); });
    }
    for (const b of document.querySelectorAll('[data-sort]')) {
        b.dataset.label = b.textContent;
        b.addEventListener('click', () => {
            /* gleicher Knopf noch einmal: Richtung drehen; dritter Klick: zurück zur Hand-Reihenfolge */
            if (sortKey !== b.dataset.sort) { sortKey = b.dataset.sort; sortDir = 'asc'; }
            else if (sortDir === 'asc') sortDir = 'desc';
            else sortKey = null;
            render();
        });
    }

    /* ---------- Drag and Drop ---------- */
    const clearMarks = () => { for (const n of listEl.querySelectorAll('.drag-over-top, .drag-over-bottom')) n.classList.remove('drag-over-top', 'drag-over-bottom'); };
    const upperHalf = (li, e) => { const r = li.getBoundingClientRect(); return e.clientY < r.top + r.height / 2; };

    listEl.addEventListener('dragstart', (e) => {
        const li = e.target.closest?.('.task');
        if (!li) return;
        dragSourceId = li.dataset.id;
        li.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', li.dataset.id);   /* Firefox startet ohne setData keinen Drag */
    });

    listEl.addEventListener('dragover', (e) => {
        const li = e.target.closest?.('.task');
        if (!li || !dragSourceId) return;
        e.preventDefault();   /* ohne preventDefault ist das Element kein Ablageziel, drop feuert nie */
        clearMarks();
        if (li.dataset.id !== dragSourceId) li.classList.add(upperHalf(li, e) ? 'drag-over-top' : 'drag-over-bottom');
    });

    listEl.addEventListener('drop', (e) => {
        const li = e.target.closest?.('.task');
        if (!li || !dragSourceId || li.dataset.id === dragSourceId) return;
        e.preventDefault();
        const before = upperHalf(li, e);
        const targetId = li.dataset.id;
        const sourceId = dragSourceId;
        change(() => {
            const [moved] = tasks.splice(tasks.findIndex((t) => t.id === sourceId), 1);
            /* Zielindex erst NACH dem Herausnehmen suchen, sonst ist er um eins verschoben. */
            const target = tasks.findIndex((t) => t.id === targetId);
            tasks.splice(before ? target : target + 1, 0, moved);
            /* Von Hand ziehen und gleichzeitig sortiert anzeigen widerspricht sich: Sortierung aus. */
            sortKey = null;
        });
    });

    /* dragend kommt immer, auch wenn außerhalb losgelassen wurde: der richtige Ort zum Aufräumen. */
    listEl.addEventListener('dragend', () => {
        dragSourceId = null;
        clearMarks();
        listEl.querySelector('.dragging')?.classList.remove('dragging');
    });

    /* Hinweis: HTML5-Drag-and-Drop gibt es auf Touch-Geräten und per Tastatur nicht. Wer das braucht,
       ergänzt "nach oben/unten"-Knöpfe, die dieselbe splice-Logik aufrufen. */

    render();
})();

"use strict";

const { Plugin, Notice, TextFileView, MarkdownView, MarkdownRenderer, Component, Menu } = require("obsidian");

const PLAN_VIEW = "plan-pages-view";

// Eine Notiz ist eine Plan-Notiz, wenn in den Properties "cssclasses: plan" steht.
function istPlanNotiz(app, datei) {
  if (!datei || datei.extension !== "md") return false;
  const fm = app.metadataCache.getFileCache(datei)?.frontmatter;
  if (!fm) return false;
  let klassen = fm.cssclasses ?? fm.cssclass ?? [];
  if (typeof klassen === "string") klassen = klassen.split(/[\s,]+/);
  if (!Array.isArray(klassen)) return false;
  return klassen.some((k) => String(k).trim().toLowerCase() === "plan");
}

// ---------- Notiz lesen ----------

const STATUS = {
  " ": "offen",
  "/": "arbeit",
  w: "wartet",
  W: "wartet",
  x: "erledigt",
  X: "erledigt",
};
const ZEICHEN = { offen: " ", arbeit: "/", wartet: "w", erledigt: "x" };
const NAMEN = { erledigt: "Erledigt", arbeit: "In Arbeit", wartet: "Wartet", offen: "Offen" };

// Aufgabe ganz links (nicht eingerückt), nur mit bekanntem Status.
const AUFGABE = /^[-*+] \[([ \/wWxX])\]\s+(.*)$/;
const CODE = /^\s*(```|~~~)/;

function trenneFrontmatter(text) {
  const zeilen = text.replace(/\r\n/g, "\n").split("\n");
  if (zeilen[0]?.trim() === "---") {
    const ende = zeilen.findIndex((z, i) => i > 0 && z.trim() === "---");
    if (ende > 0) return { fm: zeilen.slice(1, ende), body: zeilen.slice(ende + 1), versatz: ende + 1 };
  }
  return { fm: [], body: zeilen, versatz: 0 };
}

// Reste der alten CSS-Lösung ausblenden (Kopfzeile, Balken, Zähler in Phasen-Überschriften).
// Die Zeilen bleiben als Leerzeilen stehen, damit die Zeilennummern zur Datei passen.
function entferneAltesHtml(zeilen) {
  return zeilen.map((z) =>
    /^\s*<div class="(plan-|pf-)/.test(z) ? "" : z.replace(/\s*<span class="plan-[^"]*">.*?<\/span>/g, "")
  );
}

function leseAufgaben(zeilen) {
  const aufgaben = [];
  let imCode = false;
  for (const z of zeilen) {
    if (CODE.test(z)) imCode = !imCode;
    if (imCode) continue;
    const m = z.match(/^\s*[-*+] \[(.)\]\s+(.*)$/);
    if (!m) continue;
    const status = STATUS[m[1]];
    if (!status) continue; // z. B. [-] abgebrochen zählt nicht
    aufgaben.push({ status, text: m[2].trim() });
  }
  return aufgaben;
}

function leseProperty(fmZeilen, name) {
  const re = new RegExp("^" + name + ":\\s*(.*)$", "i");
  for (const z of fmZeilen) {
    const m = z.match(re);
    if (m) return m[1].trim().replace(/^["']|["']$/g, "");
  }
  return "";
}

function datumDeutsch(wert) {
  const m = String(wert).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : String(wert);
}

function ohneMarkdown(text) {
  return text
    .replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, "$2")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`~]/g, "");
}

// Teilt den Inhalt: Titel + erster Absatz kommen über den Fortschrittsbalken, der Rest darunter.
function teileOben(zeilen) {
  const titel = zeilen.findIndex((z) => /^# /.test(z));
  if (titel < 0) return { oben: [], unten: zeilen };
  let i = titel + 1;
  while (i < zeilen.length && zeilen[i].trim() === "") i++;
  while (i < zeilen.length && zeilen[i].trim() !== "" && !/^\s*(\||#)/.test(zeilen[i])) i++;
  return { oben: zeilen.slice(0, i), unten: zeilen.slice(i) };
}

// Zerlegt den Rest in normale Markdown-Stücke und Aufgaben-Blöcke (mit Phasen-Überschrift).
// start = Zeilennummer von zeilen[0] in der Datei.
function teileInAbschnitte(zeilen, start) {
  const abschnitte = [];
  let md = [];
  const weg = () => {
    if (md.length) abschnitte.push({ typ: "md", zeilen: md });
    md = [];
  };
  const naechsteNichtLeer = (j) => {
    while (j < zeilen.length && zeilen[j].trim() === "") j++;
    return j;
  };

  let imCode = false;
  let i = 0;
  while (i < zeilen.length) {
    const z = zeilen[i];
    if (CODE.test(z)) imCode = !imCode;

    if (!imCode) {
      let titel = null;
      let j = i;
      const h = z.match(/^#{2,6}\s+(.*)$/);
      if (h) {
        const k = naechsteNichtLeer(i + 1);
        if (k < zeilen.length && AUFGABE.test(zeilen[k])) {
          titel = h[1].trim();
          j = k;
        }
      }

      if (titel !== null || AUFGABE.test(z)) {
        weg();
        const aufgaben = [];
        while (j < zeilen.length) {
          const m = zeilen[j].match(AUFGABE);
          if (m) {
            aufgaben.push({ zeile: start + j, status: STATUS[m[1]], text: m[2].trim(), details: [] });
            j++;
            continue;
          }
          // Eingerückte Zeile unter einer Aufgabe, z. B. "    - Check: ..."
          if (/^\s+\S/.test(zeilen[j]) && aufgaben.length) {
            aufgaben[aufgaben.length - 1].details.push(zeilen[j].trim().replace(/^[-*+]\s+/, ""));
            j++;
            continue;
          }
          // Leerzeile zwischen zwei Aufgaben gehört noch zum Block.
          if (zeilen[j].trim() === "") {
            const k = naechsteNichtLeer(j);
            if (k < zeilen.length && AUFGABE.test(zeilen[k])) {
              j = k;
              continue;
            }
          }
          break;
        }
        abschnitte.push({ typ: "aufgaben", titel, aufgaben });
        i = j;
        continue;
      }
    }

    md.push(z);
    i++;
  }
  weg();
  return abschnitte;
}

// ---------- Plan-Ansicht ----------

class PlanView extends TextFileView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.inhalt = null;
    this.contentEl.addClass("pp-ansicht");
    // Phasen, die du selbst auf- oder zugeklappt hast (Titel → offen ja/nein).
    this.aufgeklappt = new Map();
    this.addAction("pencil", "Bearbeiten", () => this.plugin.zeigeMarkdown(this.leaf));
  }

  getViewType() {
    return PLAN_VIEW;
  }

  getDisplayText() {
    return this.file?.basename ?? "Plan";
  }

  getIcon() {
    return "layout-list";
  }

  getViewData() {
    return this.data;
  }

  setViewData(data) {
    this.data = data;
    this.zeichne();
  }

  clear() {
    this.data = "";
  }

  async onClose() {
    this.inhalt?.unload();
  }

  md(text, el) {
    MarkdownRenderer.render(this.app, text, el, this.file?.path ?? "", this.inhalt);
  }

  zeichne() {
    const scroll = this.contentEl.scrollTop;
    this.inhalt?.unload();
    this.inhalt = new Component();
    this.inhalt.load();

    const { fm, body, versatz } = trenneFrontmatter(this.data ?? "");
    const zeilen = entferneAltesHtml(body);
    const { oben, unten } = teileOben(zeilen);

    this.contentEl.empty();
    const seite = this.contentEl.createDiv({ cls: ["pp-seite", "markdown-rendered"] });

    // Kopfzeile
    const teile = ["Plan"];
    const gestartet = leseProperty(fm, "Created");
    if (gestartet) teile.push("gestartet " + datumDeutsch(gestartet));
    seite.createDiv({ cls: "pp-kicker", text: teile.join(" · ") });

    // Titel und kurze Beschreibung
    this.md(oben.join("\n"), seite.createDiv({ cls: "pp-oben" }));

    // Fortschritt
    this.zeichneFortschritt(seite, leseAufgaben(zeilen));

    // Rest: Aufgaben schön, alles andere als normales Markdown
    const rest = seite.createDiv({ cls: "pp-rest" });
    const abschnitte = teileInAbschnitte(unten, versatz + oben.length);

    // Die nächste Aufgabe: zuerst "in Arbeit", sonst die erste offene.
    const alle = abschnitte.filter((a) => a.typ === "aufgaben").flatMap((a) => a.aufgaben);
    const fokus = alle.find((a) => a.status === "arbeit") ?? alle.find((a) => a.status === "offen");

    for (const a of abschnitte) {
      if (a.typ === "md") this.md(a.zeilen.join("\n"), rest.createDiv());
      else this.zeichneAufgaben(rest, a, fokus);
    }

    this.contentEl.scrollTop = scroll;
  }

  zeichneFortschritt(seite, aufgaben) {
    const zahl = { erledigt: 0, arbeit: 0, wartet: 0, offen: 0 };
    for (const a of aufgaben) zahl[a.status]++;
    const gesamt = aufgaben.length;

    const karte = seite.createDiv({ cls: "pp-fortschritt" });
    const kopf = karte.createDiv({ cls: "pp-fortschritt-kopf" });
    kopf.createDiv({
      cls: "pp-fortschritt-titel",
      text: gesamt ? `${zahl.erledigt} von ${gesamt} Aufgaben erledigt` : "Noch keine Aufgaben",
    });
    const naechste = aufgaben.find((a) => a.status === "arbeit") ?? aufgaben.find((a) => a.status === "offen");
    if (naechste) kopf.createDiv({ cls: "pp-naechstes", text: "Als Nächstes: " + ohneMarkdown(naechste.text) });

    const balken = karte.createDiv({ cls: "pp-balken" });
    for (const s of ["erledigt", "arbeit", "wartet"]) {
      if (!zahl[s]) continue;
      const teil = balken.createDiv({ cls: "pp-balken-teil pp-" + s });
      teil.style.width = (zahl[s] / gesamt) * 100 + "%";
    }

    const legende = karte.createDiv({ cls: "pp-legende" });
    for (const s of ["erledigt", "arbeit", "wartet", "offen"]) {
      const eintrag = legende.createSpan({ cls: "pp-legende-eintrag" });
      eintrag.createSpan({ cls: "pp-punkt pp-" + s });
      eintrag.appendText(`${NAMEN[s]} ${zahl[s]}`);
    }
  }

  zeichneAufgaben(rest, abschnitt, fokus) {
    const { titel, aufgaben } = abschnitt;
    const fertig = aufgaben.filter((a) => a.status === "erledigt").length;
    const ganzFertig = fertig === aufgaben.length;

    if (titel !== null) {
      // Standard: nur die Phase mit der nächsten Aufgabe ist offen. Antippen klappt um.
      const aktiv = aufgaben.includes(fokus);
      const offen = this.aufgeklappt.get(titel) ?? aktiv;

      const kopf = rest.createDiv({ cls: ["pp-phase-titel", offen ? "pp-auf" : "pp-zu"] });
      if (ganzFertig) kopf.addClass("pp-phase-fertig");
      kopf.createSpan({ cls: "pp-pfeil", text: offen ? "▾" : "▸" });
      kopf.createSpan({ cls: "pp-phase-name", text: ohneMarkdown(titel) });
      kopf.createSpan({ cls: "pp-phase-zahl", text: (ganzFertig ? "✓ " : "") + `${fertig} / ${aufgaben.length}` });
      kopf.addEventListener("click", () => {
        this.aufgeklappt.set(titel, !offen);
        this.zeichne();
      });
      if (!offen) return;
    }

    const karte = rest.createDiv({ cls: "pp-phase-karte" });
    for (const a of aufgaben) {
      const zeile = karte.createDiv({ cls: ["pp-aufgabe", "pp-" + a.status] });
      if (a === fokus) zeile.addClass("pp-fokus");
      const inhalt = zeile.createDiv({ cls: "pp-aufgabe-inhalt" });
      this.md(a.text, inhalt.createDiv({ cls: "pp-aufgabe-text" }));
      // Bei Erledigtem keine Check-Zeile mehr, das ist nur Ballast.
      if (a.status !== "erledigt") {
        for (const d of a.details) this.md(d, inhalt.createDiv({ cls: "pp-check" }));
      }

      const schild = zeile.createEl("button", { cls: ["pp-schild", "pp-" + a.status], text: NAMEN[a.status] });
      schild.addEventListener("click", (e) => {
        const menu = new Menu();
        for (const s of ["offen", "arbeit", "wartet", "erledigt"]) {
          menu.addItem((item) =>
            item
              .setTitle(NAMEN[s])
              .setChecked(s === a.status)
              .onClick(() => this.setzeStatus(a.zeile, s))
          );
        }
        menu.showAtMouseEvent(e);
      });
    }
  }

  // Schreibt den neuen Status in die Notiz zurück: "- [ ]" → "- [x]" usw.
  setzeStatus(zeile, status) {
    const zeilen = this.data.split("\n");
    const alt = zeilen[zeile];
    if (alt === undefined) return;
    const neu = alt.replace(/^(\s*[-*+] \[)[ \/wWxX](\])/, "$1" + ZEICHEN[status] + "$2");
    if (neu === alt) return;
    zeilen[zeile] = neu;
    this.data = zeilen.join("\n");
    this.requestSave();
    this.zeichne();
  }
}

// ---------- Plugin ----------

module.exports = class PlanPagesPlugin extends Plugin {
  onload() {
    // Notizen, die gerade bewusst als Text bearbeitet werden (nicht automatisch umschalten).
    this.imEditor = new Set();

    this.registerView(PLAN_VIEW, (leaf) => new PlanView(leaf, this));

    // Plan-Notiz geöffnet → automatisch Plan-Ansicht.
    this.registerEvent(this.app.workspace.on("file-open", () => window.setTimeout(() => this.pruefeAlleTabs(), 0)));
    this.registerEvent(this.app.metadataCache.on("changed", () => this.pruefeAlleTabs(false)));
    this.app.workspace.onLayoutReady(() => this.pruefeAlleTabs());

    this.addCommand({
      id: "ist-plan-notiz",
      name: "Ist das eine Plan-Notiz?",
      callback: () => {
        const datei = this.app.workspace.getActiveFile();
        new Notice(istPlanNotiz(this.app, datei) ? "Ja, das ist eine Plan-Notiz." : "Nein, keine Plan-Notiz.");
      },
    });

    // Nur bei Plan-Notizen verfügbar.
    this.addCommand({
      id: "plan-ansicht",
      name: "Plan-Ansicht öffnen",
      checkCallback: (pruefen) => {
        const view = this.app.workspace.getActiveViewOfType(MarkdownView);
        if (!view?.file || !istPlanNotiz(this.app, view.file)) return false;
        if (!pruefen) this.zeigePlan(view.leaf);
        return true;
      },
    });
  }

  onunload() {
    // Offene Plan-Ansichten wieder zu normalen Notizen machen.
    for (const leaf of this.app.workspace.getLeavesOfType(PLAN_VIEW)) {
      const pfad = leaf.view.file?.path;
      if (pfad) leaf.setViewState({ type: "markdown", state: { file: pfad } });
    }
  }

  // umschalten = false: nur den Knopf ergänzen, nicht die Ansicht wechseln.
  pruefeAlleTabs(umschalten = true) {
    this.app.workspace.iterateAllLeaves((leaf) => {
      const view = leaf.view;
      if (!(view instanceof MarkdownView) || !istPlanNotiz(this.app, view.file)) return;
      if (!view.ppKnopf) {
        view.ppKnopf = view.addAction("layout-list", "Plan-Ansicht", () => {
          if (istPlanNotiz(this.app, view.file)) this.zeigePlan(view.leaf);
          else new Notice("Das ist keine Plan-Notiz.");
        });
      }
      if (umschalten && !this.imEditor.has(view.file.path)) this.zeigePlan(leaf, false);
    });
  }

  zeigePlan(leaf, aktiv = true) {
    const pfad = leaf.view.file?.path;
    if (!pfad) return;
    this.imEditor.delete(pfad);
    leaf.setViewState({ type: PLAN_VIEW, state: { file: pfad }, active: aktiv });
  }

  zeigeMarkdown(leaf) {
    const pfad = leaf.view.file?.path;
    if (!pfad) return;
    this.imEditor.add(pfad);
    leaf.setViewState({ type: "markdown", state: { file: pfad }, active: true });
  }
};

module.exports.istPlanNotiz = istPlanNotiz;

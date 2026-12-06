"use strict";

const { Plugin, Notice, TextFileView, MarkdownView, MarkdownRenderer, Component } = require("obsidian");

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

function trenneFrontmatter(text) {
  const zeilen = text.replace(/\r\n/g, "\n").split("\n");
  if (zeilen[0]?.trim() === "---") {
    const ende = zeilen.findIndex((z, i) => i > 0 && z.trim() === "---");
    if (ende > 0) return { fm: zeilen.slice(1, ende), body: zeilen.slice(ende + 1) };
  }
  return { fm: [], body: zeilen };
}

// Reste der alten CSS-Lösung entfernen (Kopfzeile, Balken, Zähler in Phasen-Überschriften).
function entferneAltesHtml(zeilen) {
  return zeilen
    .filter((z) => !/^\s*<div class="(plan-|pf-)/.test(z))
    .map((z) => z.replace(/\s*<span class="plan-[^"]*">.*?<\/span>/g, ""));
}

function leseAufgaben(zeilen) {
  const aufgaben = [];
  let imCode = false;
  for (const z of zeilen) {
    if (/^\s*(```|~~~)/.test(z)) imCode = !imCode;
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

// ---------- Plan-Ansicht ----------

class PlanView extends TextFileView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.inhalt = null;
    this.contentEl.addClass("pp-ansicht");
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

  zeichne() {
    const pfad = this.file?.path ?? "";
    this.inhalt?.unload();
    this.inhalt = new Component();
    this.inhalt.load();

    const { fm, body } = trenneFrontmatter(this.data ?? "");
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
    const obenEl = seite.createDiv({ cls: "pp-oben" });
    MarkdownRenderer.render(this.app, oben.join("\n"), obenEl, pfad, this.inhalt);

    // Fortschritt
    this.zeichneFortschritt(seite, leseAufgaben(zeilen));

    // Alles andere (kommt in den nächsten Schritten in schön)
    const untenEl = seite.createDiv({ cls: "pp-rest" });
    MarkdownRenderer.render(this.app, unten.join("\n"), untenEl, pfad, this.inhalt);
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
    const namen = { erledigt: "Erledigt", arbeit: "In Arbeit", wartet: "Wartet", offen: "Offen" };
    for (const s of ["erledigt", "arbeit", "wartet", "offen"]) {
      const eintrag = legende.createSpan({ cls: "pp-legende-eintrag" });
      eintrag.createSpan({ cls: "pp-punkt pp-" + s });
      eintrag.appendText(`${namen[s]} ${zahl[s]}`);
    }
  }
}

// ---------- Plugin ----------

module.exports = class PlanPagesPlugin extends Plugin {
  onload() {
    // Notizen, die gerade bewusst als Text bearbeitet werden (nicht automatisch umschalten).
    this.imEditor = new Set();

    this.registerView(PLAN_VIEW, (leaf) => new PlanView(leaf, this));

    // Plan-Notiz geöffnet → automatisch Plan-Ansicht.
    this.registerEvent(
      this.app.workspace.on("file-open", (datei) => {
        window.setTimeout(() => this.pruefeAlleTabs(), 0);
      })
    );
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

    this.addCommand({
      id: "plan-ansicht",
      name: "Plan-Ansicht öffnen",
      checkCallback: (pruefen) => {
        const view = this.app.workspace.getActiveViewOfType(MarkdownView);
        if (!view?.file) return false;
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
        view.ppKnopf = view.addAction("layout-list", "Plan-Ansicht", () => this.zeigePlan(view.leaf));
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
